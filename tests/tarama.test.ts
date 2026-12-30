/** Taranmış sayfayı yazıya çevirme: zor sayfalarda hiçbir yazı atlanmamalı, sayfa aynı görünmeli. */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { rgb, type PDFFont, type PDFPage } from '@cantoo/pdf-lib'
import { beforeAll, expect, test } from 'vitest'
import { newDocument } from '../src/engine/appearance'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { imagesToPdf, type Env } from '../src/worker/jobs'
import { png } from '../src/worker/layout'
import { formulas, type Dash, type Token } from '../src/worker/formula'
import { ocr } from '../src/worker/ocr'
import { Reader } from '../src/worker/reader'
import { misread, readScan, type Metric, type Raw } from '../src/worker/scan-edit'

let env: Env
beforeAll(async () => { env = { m: await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), progress: () => undefined } })

type Bitmap = ReturnType<PdfDocument['render']>
type Color = [number, number, number]
type Put = (t: string, x: number, y: number, size: number, color?: Color) => void
const [W, H] = [420, 300]
/** Çizilen sayfa, tarayıcıdan çıkmış gibi kumlu ve hafif sarı tek bir görüntüye çevrilir. */
async function scan(dpi: number, draw: (p: PDFPage, put: Put, font: PDFFont) => void): Promise<Uint8Array> {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([W, H])
  draw(p, (t, x, y, size, c = [0.1, 0.1, 0.1]) => p.drawText(t, { x, y: H - y, size, font, color: rgb(...c) }), font)
  const d = PdfDocument.open(env.m, await doc.save())
  const b = d.render(0, dpi / 72); d.close()
  let seed = 7
  const noise = (): number => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 16 }
  for (let i = 0; i < b.data.length; i += 4) { const n = noise(); for (let k = 0; k < 3; k++) b.data[i + k] = Math.max(0, Math.min(255, b.data[i + k] * 0.95 + (k === 2 ? -4 : 4) + n)) }
  return imagesToPdf(env, [png(b.width, b.height, b.data)], 'fit')
}
async function convert(src: Uint8Array): Promise<{ text: string; before: Bitmap; after: Bitmap; d: PdfDocument; k: number }> {
  const [r] = await readScan(env, src, '', [0], 'tur+eng')
  const d = PdfDocument.open(env.m, src)
  const k = d.info().pages[0].width / W
  const before = d.render(0, 2 / k)
  await d.edit({ type: 'lift', page: 0, dpi: r.dpi, words: r.words, picture: r.picture, rules: r.rules })
  const text = d.editPage(0).blocks.filter((b) => b.kind === 'text').map((b) => b.lines.map((l) => l.runs.map((q) => q.text).join('')).join(' ')).join(' ').replace(/\s+/g, ' ')
  return { text, before, after: d.render(0, 2 / k), d, k }
}
const lacking = (text: string, words: string[]): string[] => words.filter((w) => !text.includes(w))
/** İki kat ölçekli görüntüde bir alandaki ortalama renk farkı. */
function apart(a: Bitmap, b: Bitmap, x0: number, y0: number, x1: number, y1: number): number {
  let [s, n] = [0, 0]
  for (let y = y0 * 2; y < y1 * 2; y++) for (let x = x0 * 2; x < x1 * 2; x++) { const [i, j] = [(y * a.width + x) * 4, (y * b.width + x) * 4]; for (let c = 0; c < 3; c++) { s += Math.abs(a.data[i + c] - b.data[j + c]); n++ } }
  return s / n
}

test('koyu zemindeki açık yazı, renkli kutu ve soluk yazı da çevrilir; sayfa aynı görünür', async () => {
  const src = await scan(150, (p, put) => {
    p.drawRectangle({ x: 0, y: H - 50, width: W, height: 50, color: rgb(0.08, 0.2, 0.42) })
    put('Yıllık Faaliyet Özeti', 30, 32, 18, [1, 1, 1])
    p.drawRectangle({ x: 250, y: H - 150, width: 150, height: 80, color: rgb(0.85, 0.35, 0.1) })
    ;['Müşteri görüşleri', 'yüzde doksan', 'olumlu bulundu'].forEach((t, i) => put(t, 262, 92 + i * 20, 11, [1, 1, 1]))
    ;['Şirketimiz bu yıl büyüdü.', 'Çalışan sayısı arttı,', 'gider ise azaldı.'].forEach((t, i) => put(t, 30, 92 + i * 20, 11))
    ;['Dipnot: değerler yuvarlanmıştır.', 'Kaynak olarak şirket kayıtları kullanıldı.'].forEach((t, i) => put(t, 30, 190 + i * 16, 9, [0.62, 0.62, 0.62]))
    p.drawRectangle({ x: 30, y: 30, width: 360, height: 18, color: rgb(0.2, 0.2, 0.22) })
    ;['Kalem', 'Miktar', 'Tutar'].forEach((t, i) => put(t, 40 + i * 120, 265, 10, [1, 1, 1]))
  })
  const { text, before, after, d } = await convert(src)
  expect(lacking(text, ['Yıllık', 'Faaliyet', 'Özeti', 'Müşteri', 'görüşleri', 'doksan', 'olumlu', 'Şirketimiz', 'büyüdü', 'Çalışan', 'azaldı', 'Dipnot', 'yuvarlanmıştır', 'kayıtları', 'kullanıldı', 'Kalem', 'Miktar', 'Tutar'])).toEqual([])
  // Zemin renkleri ve boş yerler olduğu gibi kalır.
  expect(apart(before, after, 300, 5, 410, 45)).toBeLessThan(6)
  expect(apart(before, after, 0, 0, W, H)).toBeLessThan(9)
  // Yazılar silinince altta eski harf kalmaz: aynı yazı iki kez görünmüyor.
  for (;;) { const b = d.editPage(0).blocks.find((x) => x.kind === 'text'); if (!b) break; await d.edit({ type: 'block', page: 0, block: b.index, guard: b.guard, change: { do: 'delete' }, force: true }) }
  const bare = d.render(0, 2 / (d.info().pages[0].width / W))
  const spread = (x0: number, y0: number, x1: number, y1: number): number => { let [lo, hi] = [255, 0]; for (let y = y0 * 2; y < y1 * 2; y++) for (let x = x0 * 2; x < x1 * 2; x++) { const v = bare.data[(y * bare.width + x) * 4 + 1]; lo = Math.min(lo, v); hi = Math.max(hi, v) } return hi - lo }
  expect(spread(30, 14, 230, 40)).toBeLessThan(60)
  expect(spread(258, 80, 390, 136)).toBeLessThan(60)
  expect(spread(28, 80, 200, 136)).toBeLessThan(60)
  d.close()
}, 60_000)

test('çizgili birim tablosu: her hücre çevrilir, üst simgeler yerinde kalır, çizgiler silinmez', async () => {
  const pink = rgb(0.93, 0.6, 0.72)
  const rows = [['Alan', '1 m² = 10⁴ cm²', '1 ft² = 0,0929 m²'], ['Yoğunluk', '1 g/cm³ = 1 kg/L', '1 lbm = 0,4536 kg'], ['Isı akısı', '1 W/cm² = 10⁴ W/m²', '1 kW = 3412 Btu/h'], ['Kuvvet', '1 N = 1 kg·m/s²', '1 lbf = 32,174 ft/s²'], ['Uzunluk', '1 m = 100 cm', '1 ft = 12 in']]
  const src = await scan(200, (p, put) => {
    put('Birim Dönüşüm Çarpanları', 20, 30, 14, [0.75, 0.1, 0.35])
    for (const x of [110, 260]) p.drawLine({ start: { x, y: H - 50 }, end: { x, y: 40 }, thickness: 0.5, color: pink })
    for (const y of [50, 260]) p.drawLine({ start: { x: 20, y: H - y }, end: { x: 400, y: H - y }, thickness: 0.6, color: pink })
    rows.forEach((r, i) => r.forEach((t, k) => put(t, [26, 118, 268][k], 80 + i * 36, 9)))
  })
  const { text, before, after, d } = await convert(src)
  const plain = text.replace(/\s/g, '')
  const flat = (t: string): string => t.normalize('NFKC').replace(/\s/g, '')
  expect(lacking(plain, ['Birim Dönüşüm Çarpanları', ...rows.flat()].map(flat))).toEqual([])
  const ups = d.editPage(0).blocks.flatMap((b) => b.lines.flatMap((l) => l.runs)).filter((r) => r.style.rise)
  expect(ups.map((r) => r.text.trim()).sort().join('')).toBe('22222222344')
  const line = (b: Bitmap): number => { let n = 0; for (let y = 110; y < 500; y++) { const i = (y * b.width + 220) * 4; if (Math.min(b.data[i + 1], b.data[i + 5], b.data[i - 3]) < 215) n++ } return n }
  expect(line(before)).toBeGreaterThan(300)
  expect(line(after)).toBeGreaterThan(line(before) * 0.95)
  d.close()
}, 60_000)

test('arama katmanında üst simge sözcüğün parçasıdır; boş sayfada hiçbir şey uydurulmaz', async () => {
  const [r] = await ocr(env, await scan(200, (_, put) => { put('Basınç 1 kPa = 10³ N/m² olarak alınır.', 40, 100, 12) }), '', [0], 'tur+eng', true)
  const text = r.items.map((i) => i.kind === 'text' ? i.text : '').join('')
  expect(lacking(text, ['Basınç', 'kPa', '10³', 'N/m²', 'alınır'])).toEqual([])
  const [none] = await ocr(env, await scan(150, () => undefined), '', [0], 'tur+eng', true)
  expect(none).toMatchObject({ items: [], words: 0 })
}, 60_000)

const boxes = (d: PdfDocument): string[] => d.editPage(0).blocks.filter((b) => b.kind === 'text').map((b) => b.lines.map((l) => l.runs.map((q) => q.text).join('')).join(' ').replace(/\s+/g, ' ').trim())

test('Türkçe harfler, alt simgeler, nokta ve alt çizgi doğru okunur; 1,5 aralıklı paragraf tek kutudur', async () => {
  const lines = ['Geçen döneme göre artış yüzde altıdır; ölçüm', 'sıcaklığı değişince gözenek ağı küçülür ve yoğunluk', 'düşüşü görülür. Işık şiddeti, çığır açıcı ölçüde', 'güçlü bağlarla İzmir örneğinde de doğrulanmıştır.']
  const src = await scan(200, (_, put, font) => {
    lines.forEach((t, i) => put(t, 40, 40 + i * 18, 12))
    // Alt simge küçük ve aşağıda çizilir: Fe₂O₃
    let x = 40
    for (const [t, low] of [['Karışımda Fe', 0], ['2', 1], ['O', 0], ['3', 1], [' oranı (%61,37) ağ. olarak alındı.', 0]] as [string, number][]) { put(t, x, 150 + low * 2, low ? 8 : 12); x += font.widthOfTextAtSize(t, low ? 8 : 12) }
    put('Tartım (V_su) ile yapıldı, birim kg·m olarak yazıldı.', 40, 190, 12)
  })
  const { text, d } = await convert(src)
  expect(lacking(text, lines.join(' ').split(' '))).toEqual([])
  const flat = text.replace(/\s/g, '')
  expect(lacking(flat, ['KarışımdaFe2O3oranı(%61,37)ağ.olarak', '(V_su)ile', 'kg·molarak'])).toEqual([])
  expect(text).not.toMatch(/[>«»]|\(\(/)
  expect(boxes(d)[0]).toBe(lines.join(' '))
  d.close()
}, 60_000)

test('çizgili tabloda başlık ve hücreler ayrı kutulardır; kaydedip açınca da öyledir ve sayfa değişmez', async () => {
  const cells = [['Ürün', 'Oran', 'Yoğunluk'], ...Array.from({ length: 11 }, (_, i) => [`Örnek ${'ABCDEFGHJKL'[i]}`, `${20 + i * 3}`, `${2 + (i % 4)},${547 + i * 32}`])]
  const src = await scan(200, (p, put) => {
    put('Çizelge 6. Ürünlerin ölçülen ağırlıkları', 30, 26, 11)
    for (let i = 0; i <= 12; i++) p.drawLine({ start: { x: 30, y: H - 32 - i * 18 }, end: { x: 330, y: H - 32 - i * 18 }, thickness: 0.6 })
    for (const x of [30, 130, 230, 330]) p.drawLine({ start: { x, y: H - 32 }, end: { x, y: H - 32 - 216 }, thickness: 0.6 })
    cells.forEach((r, i) => r.forEach((t, k) => put(t, 36 + k * 100, 45 + i * 18, 10)))
  })
  const { before, after, d } = await convert(src)
  const want = ['Çizelge 6. Ürünlerin ölçülen ağırlıkları', ...cells.flat()].sort()
  expect(boxes(d).sort()).toEqual(want)
  expect(apart(before, after, 0, 0, W, H)).toBeLessThan(9)
  const again = PdfDocument.open(env.m, d.save(false))
  expect(boxes(again).sort()).toEqual(want)
  const [r] = await readScan(env, src, '', [0], 'tur+eng')
  expect(r.rules.length).toBeGreaterThan(10)
  // Taşınan çizgiler resmin altındadır: onlarsız sayfayla aynı görünür.
  const bare = PdfDocument.open(env.m, src)
  await bare.edit({ type: 'lift', page: 0, dpi: r.dpi, words: r.words, picture: r.picture })
  expect(apart(bare.render(0, 2 / (bare.info().pages[0].width / W)), after, 0, 0, W, H)).toBe(0)
  for (const x of [d, again, bare]) x.close()
}, 60_000)

test('formüller görüntü olarak kalır; çizgili tablo ve altı çizili başlık yine çevrilir', () => {
  const t = (text: string, x: number, y: number, w: number, line: number, slant = 0.8, h = 10): Token => ({ text, line, slant, ink: { x, y, w, h } })
  const run = (list: Token[], bars: Dash[] = [], walls: Dash[] = []): string[] => {
    const zones = formulas(list, list.map((q) => q.ink), bars, walls)
    return list.filter((q) => !zones.some((z) => q.ink.x + q.ink.w / 2 > z.x && q.ink.x + q.ink.w / 2 < z.x + z.w && q.ink.y + 5 > z.y && q.ink.y + 5 < z.y + z.h)).map((q) => q.text)
  }
  const prose = (y: number, line: number): Token[] => ['Saçılan', 'fotonun', 'enerjisi', 'aşağıda', 'verilmiştir'].map((s, i) => t(s, 20 + i * 60, y, 50, line))
  const words = [...prose(20, 1), ...prose(110, 9)]
  // μ_kompozit = a / b (5): numarası ve çevresindeki paragraf yazı kalır.
  const equation = [t('E', 100, 60, 7, 2, 1.4), t('kompozit', 108, 67, 24, 2, 0.8, 6), t('=', 136, 63, 7, 2, 0.97, 5), t('hv', 160, 50, 12, 3, 1.4), t('mc', 160, 70, 12, 4, 1.4), t('(5)', 300, 60, 14, 2)]
  expect(run([...words, ...equation], [{ at: 65, a: 156, b: 176 }])).toEqual([...words.map((w) => w.text), '(5)'])
  expect(run([...words, t('I', 100, 60, 5, 2, 1.5), t('=', 110, 63, 7, 2, 0.97, 5), t('ab', 122, 60, 12, 2, 1.4)])).toEqual(words.map((w) => w.text))
  // Birim tablosunda harfler diktir; tablo satırlarının arasındaki çizgi kesir çizgisi değildir.
  const table = [t('1', 30, 50, 4, 2), t('m²', 40, 50, 14, 2), t('=', 60, 53, 7, 2, 0.97, 5), t('10⁴', 72, 50, 16, 2), t('A', 50, 70, 8, 3), t('12', 120, 70, 10, 3), t('B', 50, 90, 8, 4), t('15', 120, 90, 10, 4)]
  expect(run([...words, ...table], [{ at: 85, a: 28, b: 150 }], [{ at: 28, a: 65, b: 105 }, { at: 100, a: 65, b: 105 }])).toEqual([...words, ...table].map((w) => w.text))
  const title = [t('Deney', 100, 50, 34, 2), t('Sonuçları', 138, 50, 50, 2), t('Birinci', 110, 66, 34, 3), t('bölüm', 148, 66, 30, 3)]
  expect(run([...words, ...title], [{ at: 61, a: 100, b: 188 }])).toEqual([...words, ...title].map((w) => w.text))
})

test('düşük çözünürlük: i ile ı karışmaz, dar koyu şeritteki açık yazı açık kalır', async () => {
  const lines = ['Sınır şartı için iki bilinmeyenli denklem yazılır,', 'ısı iletimi katı cisimlerin içinde hızlı ilerler.', 'Birimi belirtilen değişkenler tabloda verilmiştir.']
  const { text, after, d, k } = await convert(await scan(107, (p, put) => {
    p.drawRectangle({ x: 0, y: H - 27, width: 200, height: 13, color: rgb(0.95, 0.2, 0.55) })
    p.drawRectangle({ x: 0, y: H - 39, width: 200, height: 12, color: rgb(0.15, 0.16, 0.18) })
    put('TEMEL KAVRAMLAR', 40, 37, 9.5, [1, 1, 1])
    lines.forEach((t, i) => put(t, 40, 90 + i * 22, 11))
  }))
  const words = lines.join(' ').split(' ')
  expect(words.filter((w) => !text.includes(w)).length, text).toBeLessThan(3)
  for (const b of d.editPage(0).blocks) for (const r of b.lines.flatMap((l) => l.runs)) if (b.rect.y / k < 42) expect(Math.min(...r.style.color), r.text).toBeGreaterThan(150)
  let bright = 0
  for (let y = 58; y < 76; y++) for (let x = 80; x < 280; x++) if (after.data[(y * after.width + x) * 4] > 150) bright++
  expect(bright).toBeGreaterThan(250)
  d.close()
}, 60_000)

test('yerine sığmayan sayı yanlış okunmuş sayılır, yazıya çevrilmez', () => {
  const each = (t: string): number => [...t].reduce((n, c) => n + (c === '.' ? 0.3 : 0.55), 0)
  const m: Metric = { width: each, area: each, top: () => 0.7, left: () => 0, ink: each }
  const word = (text: string, line: number, real = text): Raw => { const ink = { x: 50, y: line * 20, w: each(real) * 10, h: 7 }; return { text, conf: 90, ink, cover: ink, base: line * 20 + 7, line, area: 10, slant: 1, color: [0, 0, 0] } }
  const good = ['0.09', '0.14', '3.0', '0.17', '9.2', '11.5', '0.65', '0.88', '5.0'].map((t, i) => word(t, i))
  expect(misread([...good, word('857', 10, '8.2'), word('0.165', 11, '0.16')], m).map((w) => w.text)).toEqual(['857', '0.165'])
})

test('çizgisi harflere değen türev, paydasından tanınıp bütün olarak görüntü kalır', () => {
  const word = (text: string, x: number, y: number, w: number, line: number): Token => ({ text, ink: { x, y, w, h: 8 }, slant: 1, line })
  const prose = ['Sıcaklık', 'dağılımı', 'aşağıdaki', 'eşitlikle', 'verilir'].map((t, i) => word(t, 20 + i * 45, 20, 40, 0))
  const under = word('ax', 104, 62, 10, 1)
  const marks = [...prose.map((t) => t.ink), under.ink, { x: 100, y: 50, w: 18, h: 10 }]
  const [zone, ...more] = formulas([...prose, under], marks, [], [])
  expect(more).toEqual([])
  expect(zone.y).toBeLessThanOrEqual(50); expect(zone.y + zone.h).toBeGreaterThanOrEqual(70); expect(zone.y).toBeGreaterThan(30)
  // Üstünde yazı olmayan aynı parça sıradan sözcüktür.
  expect(formulas([...prose, under], [...prose.map((t) => t.ink), under.ink], [], [])).toEqual([])
})

test('okuyucu bir parçada çökerse sayfa kaybolmaz, o parça atlanıp baştan okunur', async () => {
  interface Inner { json(): unknown; care: { asked: string }; digits(p: unknown, lines: unknown[]): void }
  const inner = Reader.prototype as unknown as Inner
  const real = inner.json
  const asked: string[] = []
  inner.json = function (this: Inner) { if (this.care.asked) { asked.push(this.care.asked); if (asked.length === 1) throw Object.assign(new Error('Aborted()'), { name: 'RuntimeError' }) } return real.call(this) }
  try {
    const src = await scan(150, (_, put) => { put('Ölçüm sonuçları aşağıda verilmiştir.', 30, 60, 12); put('Hız = 12,5 m/s ve K-7Qx = %38', 30, 90, 12); put('Isı akısı ile ısı iletimi ilişkilidir.', 30, 120, 12) })
    const { text, d } = await convert(src); d.close()
    expect(asked.length).toBeGreaterThan(1)
    expect(asked.slice(1)).not.toContain(asked[0])
    expect(lacking(text, ['Ölçüm', 'sonuçları', 'verilmiştir', 'iletimi'])).toEqual([])
  } finally { inner.json = real }
  // Ters dönmüş simge kutusu bütün sayfayı okunmaz kılmaz.
  const reader = await Reader.start('eng')
  expect(() => (reader as unknown as Inner).digits({ w: 10, h: 10, gray: new Uint8Array(100) }, [{ words: [{ text: '', conf: 0, low: true, box: { x0: 8, y0: 1, x1: 3, y1: 5 } }] }])).not.toThrow()
}, 60_000)
