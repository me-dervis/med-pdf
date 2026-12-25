import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { beforeAll, expect, test } from 'vitest'
import { newDocument } from '../src/engine/appearance'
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
