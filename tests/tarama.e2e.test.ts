import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { rgb } from '@cantoo/pdf-lib'
import { expect, test } from 'vitest'
import { newDocument } from '../src/engine/appearance'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { imagesToPdf } from '../src/worker/jobs'
import { png } from '../src/worker/layout'
import { answers, button, drawn, file, launch, openDoc, page, tool, values } from './harness'

const engine = async (): Promise<Awaited<ReturnType<typeof loadPdfium>>> => loadPdfium(await readFile(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm')))
const NAMES = ['Ankara', 'Bursa', 'Çorum', 'Düzce', 'Edirne', 'Giresun', 'Hatay', 'Isparta', 'İzmir', 'Kayseri', 'Muğla', 'Niğde']
/** Her sayfasında bir il adı geçen, renkli başlıklı taranmış belge. */
async function book(count: number, lines: number): Promise<Uint8Array> {
  const { doc, font } = await newDocument(false)
  for (let i = 0; i < count; i++) {
    const p = doc.addPage([420, 595])
    p.drawRectangle({ x: 0, y: 545, width: 420, height: 50, color: rgb(0.1, 0.25, 0.5) })
    p.drawText(`${NAMES[i % 12]} şubesi`, { x: 40, y: 562, size: 18, font, color: rgb(1, 1, 1) })
    for (let k = 0; k < lines; k++) p.drawText('Satış raporu her ayın sonunda müdürlüğe gönderilir.', { x: 40, y: 500 - k * 18, size: 11, font })
  }
  const m = await engine()
  const d = PdfDocument.open(m, await doc.save())
  const images = Array.from({ length: count }, (_, i) => { const b = d.render(i, 150 / 72); return png(b.width, b.height, b.data) })
  d.close()
  return imagesToPdf({ m, progress: () => undefined }, images, 'fit')
}
const texts = async (path: string): Promise<string[]> => { const d = PdfDocument.open(await engine(), await readFile(path)); try { return Array.from({ length: d.pageCount }, (_, i) => d.text(i).map((t) => t.text).join(' ').replace(/\s+/g, ' ')) } finally { d.close() } }

test('bütün sayfalar tek düğmeyle çevrilir; her sayfanın yazısı kendi sayfasına yazılır ve tek adımda geri alınır', async () => {
  const f = await file('kitap.pdf', await book(12, 3))
  await launch(f)
  await drawn(0)
  await answers({})
  await button('PDF Düzenle').click()
  await button('Bütün sayfaları çevir').first().click()
  await page.getByText(/\d+ \/ 12 sayfa/).first().waitFor()
  await page.locator('.edit-box.text').first().waitFor({ timeout: 60_000 })
  await button('Kaydet', true).first().click()
  await page.getByText('Kaydedildi', { exact: true }).waitFor()
  const all = await texts(f)
  expect(all.map((t, i) => t.includes(NAMES[i]) && t.split('gönderilir').length === 4)).toEqual(NAMES.map(() => true))
  await page.keyboard.press('Control+z')
  await page.locator('.edit-box.text').first().waitFor({ state: 'detached' })
}, 120_000)

test('Durdur: bitmiş sayfalar kalır, ötekiler olduğu gibi durur, belge çalışmayı sürdürür', async () => {
  const f = await file('uzun.pdf', await book(24, 20))
  await launch()
  const id = await openDoc(f)
  await page.evaluate(() => { const api = (window as never as { medpdf: { onProgress(fn: (p: { text: string }) => void): void; cancelTool(): void } }).medpdf; let sent = false; api.onProgress((p) => { if (!sent && /okunuyor: [2-9] /.test(p.text)) { sent = true; api.cancelTool() } }) })
  const r = await tool('scanEdit', id, values('scanEdit'))
  const [, n] = /^Durduruldu\. (\d+) sayfa/.exec(r!.message!)!
  expect(Number(n)).toBeGreaterThan(1); expect(Number(n)).toBeLessThan(24)
  expect(r!.state).toMatchObject({ canUndo: true, revision: 1 })
  // Kalan sayfalar sonra çevrilebilir.
  expect((await tool('scanEdit', id, values('scanEdit')))!.message).toMatch(new RegExp(`^${24 - Number(n)} sayfa düzenlenebilir`))
}, 120_000)
