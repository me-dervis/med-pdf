import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { beforeAll, expect, test } from 'vitest'
import { PDFName, PDFRawStream, type PDFFont, type PDFPage } from '@cantoo/pdf-lib'
import { newDocument } from '../src/engine/appearance'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { modelOf, outLines, plainText } from '../src/shared/edit-model'
import type { BlockChange, EditBlock, Rect } from '../src/shared/types'

let m: Awaited<ReturnType<typeof loadPdfium>>
beforeAll(async () => { m = await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))) })

const textOf = (b: EditBlock): string => plainText(modelOf(b))
const texts = (d: PdfDocument): string[] => d.editPage(0).blocks.filter((b) => b.kind === 'text').map(textOf)
const find = (d: PdfDocument, t: string): EditBlock => { const b = d.editPage(0).blocks.find((x) => textOf(x) === t); if (!b) throw new Error(`kutu yok: ${t} / ${texts(d).join(' | ')}`); return b }
const change = (d: PdfDocument, b: EditBlock, c: BlockChange): unknown => d.edit({ type: 'block', page: 0, block: b.index, guard: b.guard, change: c })
const reopen = (d: PdfDocument): PdfDocument => PdfDocument.open(m, d.save(false))
function rewrite(b: EditBlock, to: string): BlockChange {
  const model = modelOf(b)
  model.paras[0].chars = [...to].map((c) => ({ c, s: model.paras[0].chars[0].s }))
  return { do: 'text', lines: outLines(b, model), align: b.align, spread: 1 }
}
/** Verilen alanların dışında değişen nokta sayısı. */
function changed(a: PdfDocument, b: PdfDocument, ...skip: Rect[]): number {
  const [x, y] = [a.render(0, 2), b.render(0, 2)]
  let n = 0
  for (let i = 0; i < x.data.length; i += 4) {
    if (Math.abs(x.data[i] - y.data[i]) < 60) continue
    const [px, py] = [((i / 4) % x.width) / 2, Math.floor(i / 4 / x.width) / 2]
    if (!skip.some((r) => px >= r.x - 2 && px <= r.x + r.w + 2 && py >= r.y - 2 && py <= r.y + r.h + 2)) n++
  }
  return n
}

const XS = [109, 154, 219, 302]
/** Word'ün yazdığı gibi: her hücrenin kenarı ayrı, ince, dolu bir dikdörtgendir; köşeler de ayrı karelerdir. */
function wordRules(p: PDFPage, xs: number[], ys: number[]): void {
  const T = 0.48
  for (const y of ys) xs.forEach((x, i) => { p.drawRectangle({ x, y, width: T, height: T }); if (xs[i + 1]) p.drawRectangle({ x: x + T, y, width: xs[i + 1] - x - T, height: T }) })
  for (const x of xs) ys.forEach((y, i) => { if (ys[i + 1]) p.drawRectangle({ x, y: ys[i + 1] + T, width: T, height: y - ys[i + 1] - T }) })
}
/** Alt ve üst simgeli yazı: "_2" alt, "^3" üst simge. */
function scripted(p: PDFPage, font: PDFFont, t: string, x: number, y: number, size = 10): void {
  for (const part of t.split(/([_^]\d)/).filter(Boolean)) {
    const rise = part[0] === '_' ? -1.5 : part[0] === '^' ? 3.5 : 0
    const [text, s] = rise ? [part.slice(1), size * 0.65] : [part, size]
    p.drawText(text, { x, y: y + rise, size: s, font })
    x += font.widthOfTextAtSize(text, s)
  }
}
const CAPTION = 'Çizelge 6. Ürünlerin ölçülen ağırlıkları, başlık tablodan geniştir'
const ROWS = [['Ürün', 'Fe_2O_3 (% ağ.)', 'Yoğunluk (g/cm^3)'], ['K', '0', '4,126'], ['K-10Fe', '10', '4,507'], ['K-20Fe', '20', '5,284']]
const PROSE = ['Sonuçlar aşağıdaki çizelgede verilmiştir ve sonraki', 'bölümde ayrıntılı olarak değerlendirilmektedir.']
const PLAIN = ROWS.flat().map((t) => t.replace(/[_^]/g, ''))
async function word(align: 'left' | 'mixed' = 'left'): Promise<PdfDocument> {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  PROSE.forEach((t, i) => p.drawText(t, { x: 114, y: 640 - i * 18, size: 12, font }))
  p.drawText(CAPTION, { x: 114, y: 555, size: 11, font })
  wordRules(p, XS, [549, 535, 521, 507, 493])
  ROWS.forEach((r, i) => r.forEach((t, j) => {
    const w = font.widthOfTextAtSize(t.replace(/[_^]\d/g, ''), 10) + (t.match(/[_^]/g)?.length ?? 0) * font.widthOfTextAtSize('2', 6.5)
    const room = XS[j + 1] - XS[j]
    scripted(p, font, t, align === 'left' || !j ? XS[j] + 5 : j === 1 ? XS[j] + (room - w) / 2 : XS[j + 1] - 3 - w, 538.5 - i * 14)
  }))
  PROSE.forEach((t, i) => p.drawText(t, { x: 114, y: 470 - i * 18, size: 12, font }))
  return PdfDocument.open(m, await doc.save())
}
for (const align of ['left', 'mixed'] as const) test(`çizgili tabloda başlık ve her hücre ayrı kutudur (${align})`, async () => {
  expect(texts(await word(align)).sort()).toEqual([PROSE.join(' '), CAPTION, ...PLAIN, PROSE.join(' ')].sort())
})
test('hücre değiştirilir, taşınır, büyütülür, silinir; öteki hücreler ve çizgiler aynı kalır', async () => {
  for (const [name, c] of Object.entries({
    yazı: (b: EditBlock) => rewrite(b, 'K-15'), taşı: (): BlockChange => ({ do: 'move', dx: 3, dy: 1 }), sil: (): BlockChange => ({ do: 'delete' }),
    büyüt: (b: EditBlock): BlockChange => ({ do: 'fit', rect: { ...b.rect, w: b.rect.w * 1.1, h: b.rect.h * 1.1 } })
  })) {
    const [old, d] = [await word(), await word()]
    const b = find(d, 'K-10Fe')
    const undo = d.save(false)
    await change(d, b, c(b))
    const now = reopen(d)
    expect(texts(now).sort(), name).toEqual([PROSE.join(' '), CAPTION, ...PLAIN.flatMap((t) => t !== 'K-10Fe' ? [t] : name === 'sil' ? [] : [name === 'yazı' ? 'K-15' : t]), PROSE.join(' ')].sort())
    expect(changed(old, now, { ...b.rect, w: b.rect.w * 1.1 + 3, h: b.rect.h * 1.1 + 1 }), name).toBe(0)
    expect(changed(old, PdfDocument.open(m, undo)), name).toBe(0)
  }
})

/** İçeriği elle yazılan sayfa. `T(x, y, parçalar)`: tek yazı nesnesi; sayılar harf arası kaymadır. */
async function raw(make: (T: (x: number, y: number, parts: (string | number)[], size?: number) => string, font: PDFFont) => string): Promise<PdfDocument> {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  const hex = (t: string): string => font.encodeText(t).toString()
  const ops = make((x, y, parts, size = 10) => `BT /F1 ${size} Tf ${size < 0 ? '-1 0 0 -1' : '1 0 0 1'} ${x} ${y} Tm [${parts.map((t) => typeof t === 'number' ? t : hex(t)).join(' ')}] TJ ET\n`, font)
  p.node.setFontDictionary(PDFName.of('F1'), font.ref)
  p.node.set(PDFName.of('Contents'), doc.context.register(PDFRawStream.of(doc.context.obj({}), new TextEncoder().encode(ops))))
  return PdfDocument.open(m, await doc.save())
}
/** Hücreleri tek yazı nesnesinde: aradaki boşluk, yazının içindeki kaymadır. */
const across = (font: PDFFont, cells: string[], xs: number[], size: number): (string | number)[] => cells.flatMap((c, i) => i ? [-((xs[i] - xs[i - 1] - font.widthOfTextAtSize(cells[i - 1], size)) / size) * 1000, c] : [c])
test('tek yazı nesnesi birkaç hücreye yayılsa da hücreler ayrı ayrı düzenlenir', async () => {
  const xs = [70, 130, 190, 260]
  const cells = [['Örnek adı', 'Kütle (g)', 'Sonuç'], ['Birinci', '12,5', 'uygun'], ['İkinci', '13,25', 'uygun']]
  const make = (): Promise<PdfDocument> => raw((T, font) => {
    let s = '0.5 w '
    // Bütün tablo tek yolda çizilir.
    for (let i = 0; i < 4; i++) s += `${xs[0]} ${700 - i * 16} m ${xs[3]} ${700 - i * 16} l `
    for (const x of xs) s += `${x} 700 m ${x} 652 l `
    s += 'S\n'
    cells.forEach((r, i) => { s += T(xs[0] + 4, 688 - i * 16, across(font, r, xs, 10)) })
    return s
  })
  const [old, d] = [await make(), await make()]
  expect(texts(d).sort()).toEqual(cells.flat().sort())
  const b = find(d, '12,5')
  await change(d, b, rewrite(b, '99'))
  const now = reopen(d)
  expect(texts(now).sort()).toEqual(cells.flat().map((t) => t === '12,5' ? '99' : t).sort())
  expect(changed(old, now, b.rect)).toBe(0)
  await change(d, find(d, 'Birinci'), { do: 'delete' })
  await change(d, find(d, 'İkinci'), { do: 'move', dx: 0, dy: 2 })
  expect(texts(reopen(d)).sort()).toEqual([...cells[0], '99', 'uygun', 'İkinci', '13,25', 'uygun'].sort())
})
test('uzayan yazı, altındaki tek nesnelik satırın yalnızca altına düşen hücresini iter', async () => {
  const cells = ['Birinci', 'Yanında', 'Uzakta']
  const d = await raw((T, font) => T(70, 700, ['Kısa']) + T(300, 700, ['yan yazı']) + T(70, 672, across(font, cells, [70, 200, 330], 10)))
  const y = Object.fromEntries(cells.map((t) => [t, find(d, t).rect.y]))
  const b = find(d, 'Kısa')
  await change(d, b, { ...rewrite(b, 'Uzun bir yazı kendi dar kutusunda birkaç satıra iner'), width: 60 } as BlockChange)
  const now = reopen(d)
  expect(texts(now)).toEqual(expect.arrayContaining(cells))
  expect(find(now, 'Birinci').rect.y).toBeGreaterThan(y['Birinci'] + 10)
  expect(find(now, 'Uzakta').rect.y).toBeCloseTo(y['Uzakta'], 1)
})
test('çizgisiz satırda büyük boşlukla ayrılan yazılar ayrı kutudur', async () => {
  const d = await raw((T) => T(70, 700, ['Mühendis, Örnek Kurumu', -9000, '2020 - 2024']))
  expect(texts(d)).toEqual(['Mühendis, Örnek Kurumu', '2020 - 2024'])
  await change(d, find(d, '2020 - 2024'), { do: 'delete' })
  expect(texts(reopen(d))).toEqual(['Mühendis, Örnek Kurumu'])
})
test('eksi yazı boyuyla ters çevrilerek yazılmış belge de düzenlenir', async () => {
  const make = (): Promise<PdfDocument> => raw((T) => T(70, 700, ['Adres bilgisi'], -10) + T(70, 660, ['Kimlik belgesi'], -10))
  // Eksi boy ve eksi ölçek birbirini götürür; yazı düz görünür.
  const [old, d] = [await make(), await make()]
  expect(texts(d)).toEqual(['Adres bilgisi', 'Kimlik belgesi'])
  expect(d.editPage(0).blocks[0].lines[0].runs[0].style.size).toBeCloseTo(10, 1)
  const b = find(d, 'Adres bilgisi')
  await change(d, b, rewrite(b, 'Adres'))
  expect(texts(reopen(d))).toEqual(['Adres', 'Kimlik belgesi'])
  expect(changed(old, reopen(d), b.rect)).toBe(0)
})
test('altı ya da üstü çizili yazı ve çerçeveli sözcük paragrafı bölmez', async () => {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  const lines = ['Bu paragrafın içinde altı çizili yazı, üstü çizili yazı ve', 'çerçeve içine alınmış KOD sözcüğü bulunur; hepsi birlikte', 'tek bir paragraftır ve tek kutuda kalmalıdır.']
  lines.forEach((t, i) => {
    let x = 70
    for (const w of t.split(' ')) {
      const n = font.widthOfTextAtSize(w, 12)
      p.drawText(w, { x, y: 700 - i * 16, size: 12, font })
      if (w === 'KOD') p.drawRectangle({ x: x - 1.5, y: 697 - i * 16, width: n + 3, height: 13, borderWidth: 0.5 })
      x += n + 3.6
    }
    // Bütün satırların altı, ilkinin üstü de çizili.
    p.drawRectangle({ x: 70, y: 698 - i * 16, width: x - 73.6, height: 0.6 })
    if (!i) p.drawRectangle({ x: 70, y: 704, width: x - 73.6, height: 0.6 })
  })
  expect(texts(await PdfDocument.open(m, await doc.save()))).toEqual([lines.join(' ')])
})
test('boşluk tuşuyla hizalanmış satır bütün kalır', async () => {
  const lines = [`Sürüm:${' '.repeat(12)}3.2`, `Sahibi:${' '.repeat(16)}Örnek Birim`]
  expect(texts(await raw((T) => lines.map((t, i) => T(70, 700 - i * 14, [t])).join('')))).toHaveLength(1)
})
test('yazının arkasındaki süs ızgarası sözcükleri bölmez', async () => {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  for (let i = 0; i < 9; i++) { p.drawLine({ start: { x: 60 + i * 37, y: 640 }, end: { x: 60 + i * 37, y: 760 }, thickness: 0.5 }); p.drawLine({ start: { x: 60, y: 640 + i * 15 }, end: { x: 356, y: 640 + i * 15 }, thickness: 0.5 }) }
  let x = 70
  for (const c of ['Gü', 'ven', 'lik ', 'ta', 'ra', 'ma', 'sı']) { p.drawText(c, { x, y: 700, size: 30, font }); x += font.widthOfTextAtSize(c, 30) }
  p.drawText('Güvenlik taraması sonucu', { x: 70, y: 650, size: 22, font })
  expect(texts(PdfDocument.open(m, await doc.save()))).toEqual(['Güvenlik taraması', 'Güvenlik taraması sonucu'])
})
test('çizgili tabloda birkaç satırlık sayı hücresi bölünmez', async () => {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  wordRules(p, [70, 150, 230], [712, 680, 648])
  ;[['Beta ve', 'gama'], ['Alfa', 'nötron']].forEach((r, i) => r.forEach((t, j) => p.drawText(t, { x: 75, y: 700 - i * 32 - j * 12, size: 10, font })))
  ;[['1,25', '3,75'], ['12', '15']].forEach((r, i) => r.forEach((t, j) => p.drawText(t, { x: 155, y: 700 - i * 32 - j * 12, size: 10, font })))
  expect(texts(PdfDocument.open(m, await doc.save())).map((t) => t.replace('\n', ' ')).sort()).toEqual(['Beta ve gama', 'Alfa nötron', '1,25 3,75', '12 15'].sort())
})
test('"1-" ile numaralanmış maddenin alt satırları maddeyle aynı kutudadır', async () => {
  const d = await raw((T) => T(70, 700, ['1-']) + T(84, 700, ['Birinci maddenin uzun yazısı burada başlar ve']) + T(84, 688, ['alt satırda sürer.']))
  expect(texts(d)).toHaveLength(1)
})
test('çizgisiz tabloda sık satırlar birleşmez, iki sütunlu düz yazı bölünmez', async () => {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  const rows = [['Kalem ucu', '12 adet', '45,50 TL'], ['Silgi', '3 adet', '7,25 TL'], ['Büyük boy defter', '20 adet', '180,00 TL']]
  rows.forEach((r, i) => r.forEach((t, j) => p.drawText(t, { x: [70, 220, 320][j], y: 700 - i * 14, size: 10, font })))
  const cols = [['Birinci sütunda düz yazı akar ve', 'satır sonunda alta geçerek sürer', '2024 yılında tamamlanmıştır.'], ['Öteki sütun da aynı hizada başlar', 've aynı satır aralığıyla devam eder', 've sonunda biter.']]
  cols.forEach((c, j) => c.forEach((t, i) => p.drawText(t, { x: 70 + j * 230, y: 500 - i * 14, size: 11, font })))
  expect(texts(PdfDocument.open(m, await doc.save())).sort()).toEqual([...rows.flat(), ...cols.map((c) => c.join(' '))].sort())
})
