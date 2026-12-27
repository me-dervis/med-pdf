import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { beforeAll, expect, test } from 'vitest'
import { PDFName, PDFRawStream, rgb } from '@cantoo/pdf-lib'
import { FONTS, newDocument } from '../src/engine/appearance'
import { glyphs, subset, tables } from '../src/engine/subset'
import { pushDown, type Thing } from '../src/engine/push'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { modelOf, outLines, plainText } from '../src/shared/edit-model'
import type { BlockChange, EditBlock } from '../src/shared/types'
import { imagesToPdf, type Env } from '../src/worker/jobs'
import { png } from '../src/worker/layout'
import { readScan, scannedPages } from '../src/worker/scan-edit'
import { PNG } from './fixtures'

let env: Env
beforeAll(async () => { env = { m: await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), progress: () => undefined } })

const PARA = ['Bu paragraf birkaç satırdan oluşur ve düzenlenince', 'sözcükler sonraki satıra kendiliğinden geçer. Şimdi', 'ğ, ş, ı harfleri de doğru kalmalıdır.']
async function sample(): Promise<PdfDocument> {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  p.drawText('Başlık', { x: 70, y: 760, size: 22, font })
  PARA.forEach((t, i) => p.drawText(t, { x: 70, y: 700 - i * 15, size: 12, font }))
  p.drawText('Altta duran ayrı satır', { x: 70, y: 560, size: 12, font })
  p.drawImage(await doc.embedPng(PNG), { x: 70, y: 300, width: 200, height: 70 })
  return PdfDocument.open(env.m, await doc.save())
}
const textOf = (b: EditBlock): string => plainText(modelOf(b))
const find = (d: PdfDocument, t: string): EditBlock => { const b = d.editPage(0).blocks.find((x) => x.kind === 'text' && textOf(x).includes(t)); if (!b) throw new Error(`kutu yok: ${t}`); return b }
const change = (d: PdfDocument, b: EditBlock, c: BlockChange): unknown => d.edit({ type: 'block', page: 0, block: b.index, guard: b.guard, change: c })
/** Kutudaki sözü uygulamanın yaptığı gibi metin modeli üstünden değiştirir. */
function rewrite(b: EditBlock, from: string, to: string): BlockChange {
  const m = modelOf(b)
  for (const p of m.paras) { const at = p.chars.map((c) => c.c).join('').indexOf(from); if (at >= 0) p.chars.splice(at, from.length, ...[...to].map((c) => ({ c, s: p.chars[at].s }))) }
  return { do: 'text', lines: outLines(b, m), align: b.align, spread: 1 }
}

test('sayfa başlık, paragraf ve resim kutularına ayrılır', async () => {
  const d = await sample()
  const e = d.editPage(0)
  expect(e.scanned).toBe(false)
  expect(e.blocks.filter((b) => b.kind === 'image')).toHaveLength(1)
  expect(e.blocks.filter((b) => b.kind === 'text').map(textOf)).toEqual(['Başlık', PARA.join(' '), 'Altta duran ayrı satır'])
})
test('metin modeli değişmeyen satırları aynen bırakır', async () => {
  const b = find(await sample(), 'Bu paragraf')
  expect(outLines(b, modelOf(b)).every((l) => l.same)).toBe(true)
  const lines = (rewrite(b, 'doğru', 'eksiksiz') as Extract<BlockChange, { do: 'text' }>).lines
  expect(lines.map((l) => l.same)).toEqual([true, true, false])
})
test('uzayan paragraf satırlara yeniden dağılır, öteki kutular yerinde kalır', async () => {
  const d = await sample()
  const before = find(d, 'Altta').rect
  const b = find(d, 'Bu paragraf')
  await change(d, b, rewrite(b, 'birkaç satırdan', 'uzunluğu sonradan artırılan birçok satırdan ve çığ gibi sözcüklerden'))
  const again = PdfDocument.open(env.m, d.save(false))
  const now = find(again, 'uzunluğu sonradan')
  expect(textOf(now)).toBe(PARA.join(' ').replace('birkaç satırdan', 'uzunluğu sonradan artırılan birçok satırdan ve çığ gibi sözcüklerden'))
  expect(now.lines.length).toBeGreaterThan(b.lines.length)
  expect(now.rect.w).toBeLessThan(b.rect.w * 1.05)
  expect(find(again, 'Altta').rect.y).toBeCloseTo(before.y, 1)
})
test('biçim değişir; belgede olmayan yazı tipi gömülür', async () => {
  const d = await sample()
  const b = find(d, 'Başlık')
  const m = modelOf(b)
  m.styles[0] = { ...m.styles[0], bold: true, size: 30, color: [200, 0, 0], family: d.editPage(0).families[0] }
  await change(d, b, { do: 'text', lines: outLines({ ...b, lines: b.lines }, m).map((l) => ({ ...l, same: false, runs: [{ text: 'Büyük Başlık', style: m.styles[0] }] })), align: b.align, spread: 1 })
  const st = find(PdfDocument.open(env.m, d.save(false)), 'Büyük').lines[0].runs[0].style
  expect(st).toMatchObject({ bold: true, color: [200, 0, 0] })
  expect(st.size).toBeCloseTo(30, 0)
})
test('resim taşınır, boyutlanır, silinir; yanlış kutuya dokunulmaz', async () => {
  const d = await sample()
  const image = (): EditBlock => d.editPage(0).blocks.find((b) => b.kind === 'image')!
  const a = image()
  await change(d, a, { do: 'move', dx: 40, dy: -25 })
  expect(image().rect.x).toBeCloseTo(a.rect.x + 40, 0)
  expect(image().rect.y).toBeCloseTo(a.rect.y - 25, 0)
  await change(d, image(), { do: 'fit', rect: { x: 100, y: 400, w: 300, h: 105 } })
  expect(image().rect.w).toBeCloseTo(300, 0)
  expect(() => change(d, { ...image(), guard: 'baska' }, { do: 'delete' })).toThrow()
  await change(d, image(), { do: 'delete' })
  expect(image()).toBeUndefined()
})
test('boş yere metin eklenir', async () => {
  const d = await sample()
  await d.edit({ type: 'addText', page: 0, x: 80, y: 600, width: 300, align: 'left', lines: [[{ text: 'Sonradan eklenen İLK satır', style: { source: -1, family: 'Arial', near: 'Arial', size: 14, color: [0, 0, 0], bold: false, italic: false, stretch: 1, track: 0 } }]] })
  expect(textOf(find(d, 'Sonradan'))).toBe('Sonradan eklenen İLK satır')
})

test('taranmış sayfa düzenlenebilir olur: yazılar yazıya döner, çizgi ve renkli leke görüntüde kalır', async () => {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  const lines = ['Sayın Müşterimiz, bu belge taranmıştır.', 'Şubat ayı faturanız ektedir. Ödeme için teşekkür ederiz.', 'Toplam tutar 1.250,75 TL olarak belirlenmiştir.']
  lines.forEach((t, i) => p.drawText(t, { x: 70, y: 700 - i * 18, size: 12, font }))
  p.drawLine({ start: { x: 60, y: 640 }, end: { x: 540, y: 640 }, thickness: 1 })
  p.drawEllipse({ x: 400, y: 300, xScale: 60, yScale: 25 })
  const s = PdfDocument.open(env.m, await doc.save())
  const b = s.render(0, 200 / 72)
  const scan = await imagesToPdf(env, [png(b.width, b.height, b.data)], 'fit')
  expect(await scannedPages(env, scan, '', [0])).toEqual([0])
  const [r] = await readScan(env, scan, '', [0], 'tur+eng')
  expect(r.confidence).toBeGreaterThan(85)
  const d = PdfDocument.open(env.m, scan)
  await d.edit({ type: 'lift', page: 0, dpi: r.dpi, words: r.words })
  const e = d.editPage(0)
  expect(e.scanned).toBe(false)
  const all = e.blocks.filter((x) => x.kind === 'text').map(textOf).join(' ')
  for (const w of ['Müşterimiz', 'Şubat', 'teşekkür', '1.250,75']) expect(all).toContain(w)
  const size = e.blocks.find((x) => x.kind === 'text')!.lines[0].runs[0].style.size
  // Görüntü sayfası 595 yerine 793 nokta genişliğinde kurulur.
  expect(Math.abs(size - 12 * (d.info().pages[0].width / 595))).toBeLessThanOrEqual(1)
  // Yazılar silinince altta eski harf kalmamalı; çizgi ve şekil durmalı.
  for (const w of d.editPage(0).blocks.filter((x) => x.kind === 'text').reverse()) await change(d, w, { do: 'delete' })
  const g = d.render(0, 1)
  const dark = (x0: number, y0: number, x1: number, y1: number): number => { let n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (g.data[(y * g.width + x) * 4] < 140) n++; return n }
  const k = g.width / 595
  expect(dark(Math.round(60 * k), Math.round(125 * k), Math.round(540 * k), Math.round(190 * k))).toBe(0)
  expect(dark(Math.round(60 * k), Math.round(199 * k), Math.round(540 * k), Math.round(205 * k))).toBeGreaterThan(300)
  expect(dark(Math.round(345 * k), Math.round(520 * k), Math.round(455 * k), Math.round(565 * k))).toBeGreaterThan(2000)
}, 60_000)

/** Mac'in yazdığı gibi bir belge: harfler 33'ten başlayan numaralarla yazılır, noktalı "i"nin adı belirtilmez. */
async function macSample(lines: string[], first = ''): Promise<Uint8Array> {
  const { doc } = await newDocument(false)
  const letters = [...new Set(['ı', ...'abcd(', ...lines.join('')])].filter((c) => c !== ' ')
  letters.splice(letters.indexOf('i'), 1)
  if (first) { letters.splice(letters.indexOf(first), 1); letters.unshift(first) } // 33 = "!"
  letters.splice(7, 0, 'i') // 33 + 7 = "("
  const full = FONTS.regular()
  const small = subset(Buffer.from(full), letters.map((c) => c.codePointAt(0)!))
  const find = glyphs(Buffer.from(full))
  const head = tables(small)!.get('cmap')!
  const map = Buffer.alloc(head.size)
  ;[0, 1, 1, 0, 0, 12, 6, 10 + letters.length * 2, 0, 33, letters.length, ...letters.map((c) => find(c.codePointAt(0)!))].forEach((v, i) => map.writeUInt16BE(v, i * 2))
  map.copy(small, head.at)
  small.write('true', 0, 'latin1')
  const t = tables(small)!
  const em = small.readUInt16BE(t.get('head')!.at + 18)
  const width = (c: string): number => Math.round((small.readUInt16BE(t.get('hmtx')!.at + find(c.codePointAt(0)!) * 4) * 1000) / em)
  const ctx = doc.context
  const hex = (n: number, l: number): string => n.toString(16).padStart(l, '0')
  const named = letters.map((c, i) => [c, 33 + i] as const).filter(([c]) => c !== 'i' && c !== first)
  const uni = ctx.register(ctx.flateStream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange ${named.length} beginbfchar ${named.map(([c, n]) => `<${hex(n, 2)}> <${hex(c.codePointAt(0)!, 4)}>`).join(' ')} endbfchar endcmap end end`))
  const file = ctx.register(ctx.flateStream(small, { Length1: small.length }))
  const about = ctx.register(ctx.obj({ Type: 'FontDescriptor', FontName: 'AAAAAB+Arimo', Flags: 4, FontBBox: [-500, -300, 1500, 1000], ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 700, StemV: 80, FontFile2: file }))
  const font = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'AAAAAB+Arimo', FontDescriptor: about, ToUnicode: uni, FirstChar: 33, LastChar: 32 + letters.length, Widths: letters.map(width) }))
  const page = doc.addPage([595, 842])
  let ops = ''
  lines.forEach((l, i) => { let x = 70; for (const w of l.split(' ')) { ops += `BT /M1 12 Tf ${x.toFixed(2)} ${700 - i * 15} Td <${[...w].map((c) => hex(33 + letters.indexOf(c), 2)).join('')}> Tj ET\n`; x += [...w].reduce((n, c) => n + width(c), 0) * 0.012 + 3.12 } })
  page.node.set(PDFName.of('Resources'), ctx.obj({ Font: { M1: font } }))
  page.node.set(PDFName.of('Contents'), ctx.register(PDFRawStream.of(ctx.obj({}), new TextEncoder().encode(ops))))
  return doc.save()
}
const MAC = ['deneylerin (ilk) bitiş enerjileri birbirine yakın', 'ikinci dizi için']
test('Mac belgesinde adı yazılmamış i harfi her yerde doğru okunur, gerçek parantez bozulmaz', async () => {
  const d = PdfDocument.open(env.m, await macSample(MAC))
  expect(d.editPage(0).blocks.map(textOf).join(' ')).toBe(MAC.join(' '))
  expect(d.text(0).map((r) => r.text).join(' ').replace(/ +/g, ' ').trim()).toBe(MAC.join(' '))
  expect(d.pageText(0)).toContain('enerjileri')
  expect(d.search('birbirine')).toHaveLength(1)
  expect(d.search('(ilk)')).toHaveLength(1)
})
test('Mac belgesinde düzenlenen satır, i harfini belgenin kendi çizimiyle yazar', async () => {
  const d = PdfDocument.open(env.m, await macSample(MAC))
  const b = find(d, 'deneylerin')
  await change(d, b, rewrite(b, 'yakın', 'iyi dizi'))
  const again = PdfDocument.open(env.m, d.save(false))
  const now = find(again, 'deneylerin')
  expect(textOf(now)).toContain('birbirine iyi dizi')
  expect(now.fonts).toEqual(['Arimo'])
  const [a, c] = [d, again].map((x) => x.render(0, 2).data)
  expect(Buffer.compare(Buffer.from(a), Buffer.from(c))).toBe(0)
})

test('adı bilinmeyen rakam belgenin kendi çizimiyle gösterilir ve öyle yazılır', async () => {
  const lines = ['ölçüm 7 numara dizi', '', '', 'ikinci satır']
  const d = PdfDocument.open(env.m, await macSample(lines, '7'))
  const e = d.editPage(0)
  const b = find(d, 'numara')
  expect(textOf(b)).toContain('ölçüm \ue021 numara dizi')
  expect(e.glyphs?.map((g) => g.family)).toEqual([b.lines[0].runs[0].style.drawn])
  await change(d, b, rewrite(b, 'dizi', 'satır'))
  const again = PdfDocument.open(env.m, d.save(false))
  expect(textOf(find(again, 'numara'))).toContain('ölçüm \ue021 numara satır')
  // Aynı belge baştan bu yazıyla kurulsaydı sayfa birebir böyle görünürdü.
  const want = PdfDocument.open(env.m, await macSample([lines[0].replace('dizi', 'satır'), ...lines.slice(1)], '7')).render(0, 1).data
  const got = again.render(0, 1).data
  let off = 0
  for (let i = 0; i < want.length; i += 4) if (Math.abs(want[i] - got[i]) > 120) off++
  expect(off).toBeLessThan(60)
})
test('uzayan madde alttakileri aşağı iter, tablo çerçevesi birlikte iner', async () => {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  ;['Sıcaklık: 25', 'Kütle: 1,5 kg', 'Yükseklik: 0,5 m'].forEach((t, i) => { p.drawText('•', { x: 88, y: 700 - i * 24, size: 12, font }); p.drawText(t, { x: 106, y: 700 - i * 24, size: 12, font }) })
  p.drawText('m', { x: 300, y: 640, size: 12, font }); p.drawText('2', { x: 300 + font.widthOfTextAtSize('m', 12), y: 645, size: 8, font })
  p.drawRectangle({ x: 88, y: 560, width: 300, height: 40, borderColor: rgb(0, 0, 0), borderWidth: 1 })
  p.drawText('Hücre', { x: 95, y: 575, size: 12, font })
  p.drawText('Sayfa 1', { x: 280, y: 20, size: 9, font })
  const d = PdfDocument.open(env.m, await doc.save())
  expect(textOf(find(d, 'm2'))).toBe('m2')
  const old = Object.fromEntries(['Kütle', 'Yükseklik', 'm2', 'Hücre', 'Sayfa'].map((t) => [t, find(d, t).rect.y]))
  const b = find(d, 'Sıcaklık')
  await change(d, b, rewrite(b, '25', 'deney boyunca oda sıcaklığında tutulan örneklerin yüzeyinden ölçülen ortalama değer yirmi beş derecedir ve bütün örneklerde aynıdır'))
  const again = PdfDocument.open(env.m, d.save(false))
  const now = find(again, 'Sıcaklık')
  expect(now.lines).toHaveLength(2)
  // İkinci satır işaretin değil, yazının altından başlar; sağ boşluğa taşmaz.
  expect(now.lines[1].rect.x).toBeCloseTo(106, 0)
  expect(now.rect.x + now.rect.w).toBeLessThan(595 - 80)
  const by = find(again, 'Kütle').rect.y - old['Kütle']
  expect(by).toBeGreaterThan(12)
  for (const t of ['Yükseklik', 'm2', 'Hücre']) expect(find(again, t).rect.y - old[t]).toBeCloseTo(by, 0)
  expect(find(again, 'Sayfa').rect.y).toBeCloseTo(old.Sayfa, 1)
})
test('sayfaya sığmayan uzama önce sorulur', async () => {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 200])
  for (let i = 0; i < 9; i++) p.drawText(`${i} numaralı satır`, { x: 70 + (i % 2) * 40, y: 170 - i * 17, size: 12, font })
  const d = PdfDocument.open(env.m, await doc.save())
  const b = find(d, '0 numaralı')
  const c = rewrite(b, '0 numaralı', 'uzun sözcükler '.repeat(40).trim())
  expect(() => change(d, b, c)).toThrow(/sığmıyor/)
})

const box = (x: number, y: number, w: number, h: number, kind: Thing['kind'] = 'text'): Thing => ({ rect: { x, y, w, h }, kind })
const PAGE = { w: 600, h: 800 }
test('yan sütun yerinde kalır, yalnızca kutunun altındakiler iner', () => {
  const r = pushDown([box(50, 130, 200, 12), box(320, 100, 200, 60), box(320, 170, 200, 12)], PAGE, { x: 50, y: 100, w: 200, h: 14 }, 50, 250, 111, 30, 15)
  expect(r.moves).toEqual([{ index: 0, down: 30 }])
})
test('tablo hücresi uzayınca satırın çizgileri ve altındaki satır birlikte iner', () => {
  const r = pushDown([
    box(200, 100, 60, 14), box(49, 95, 1, 24, 'path'), box(150, 95, 1, 24, 'path'), box(300, 95, 1, 24, 'path'),
    box(49, 118, 101, 1, 'path'), box(150, 118, 151, 1, 'path'), box(55, 124, 60, 14), box(200, 124, 60, 14)
  ], PAGE, { x: 55, y: 100, w: 60, h: 14 }, 55, 140, 111, 15, 15)
  expect(r.moves.map((m) => m.index).sort()).toEqual([4, 5, 6, 7])
  expect(r.grows.map((g) => g.index)).toEqual([1, 2, 3])
})
