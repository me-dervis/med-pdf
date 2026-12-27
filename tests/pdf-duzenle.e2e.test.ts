import { expect, test } from 'vitest'
import { newDocument } from '../src/engine/appearance'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { modelOf, plainText } from '../src/shared/edit-model'
import { imagesToPdf } from '../src/worker/jobs'
import { png } from '../src/worker/layout'
import { PNG } from './fixtures'
import { answers, button, drawn, file, launch, page, shots } from './harness'

const engine = async (): Promise<Awaited<ReturnType<typeof loadPdfium>>> => loadPdfium(await readFile(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm')))
async function letter(): Promise<Uint8Array> {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  p.drawText('Kira Sözleşmesi', { x: 70, y: 760, size: 22, font })
  ;['Kiracı her ayın beşinci gününe kadar kira bedelini öder.', 'Ödeme gecikirse sözleşmedeki hükümler uygulanır ve', 'taraflar yazılı olarak bilgilendirilir.'].forEach((t, i) => p.drawText(t, { x: 70, y: 700 - i * 15, size: 12, font }))
  p.drawImage(await doc.embedPng(PNG), { x: 70, y: 480, width: 200, height: 70 })
  return doc.save()
}
const texts = async (path: string): Promise<string[]> => { const d = PdfDocument.open(await engine(), await readFile(path)); return d.editPage(0).blocks.filter((b) => b.kind === 'text').map((b) => plainText(modelOf(b))) }
const ready = (): Promise<void> => page.locator('[data-page="0"] .edit-layer[data-ready="true"]').waitFor()
const save = async (): Promise<void> => { await button('Kaydet', true).first().click(); await page.getByText('Kaydedildi', { exact: true }).waitFor() }

test('PDF Düzenle: yazıyı yerinde değiştirir, biçimler, geri alır, metin ekler, resmi taşır', async () => {
  const f = await file('kira.pdf', await letter())
  await launch(f)
  await drawn(0)
  await answers({})
  await button('PDF Düzenle').click()
  await ready()
  await page.screenshot({ path: `${shots}/duzenle-koyu.png` })
  const box = page.locator('.edit-box.text').filter({ visible: true })
  expect(await box.count()).toBe(2)
  await box.nth(1).click()
  const pad = page.getByRole('textbox', { name: 'Yazıyı düzenle' })
  await pad.waitFor()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Bu cümle sonradan eklendi: ğüşıöç.')
  await page.screenshot({ path: `${shots}/duzenle-yaziyor.png` })
  await page.keyboard.press('Escape')
  await pad.waitFor({ state: 'detached' })
  await ready()
  // Başlığı kalın yap.
  await page.locator('.edit-box.text').first().click()
  await pad.waitFor()
  await page.keyboard.press('Control+a')
  await button('Kalın (Ctrl+B)').click()
  await page.getByLabel('Yazı boyutu', { exact: true }).fill('26')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await pad.waitFor({ state: 'detached' })
  await ready()
  // Boş yere metin ekle.
  await page.getByRole('button', { name: 'Metin', exact: true }).click()
  const sheet = (await page.locator('[data-page="0"]').boundingBox())!
  await page.mouse.click(sheet.x + sheet.width * 0.5, sheet.y + sheet.height * 0.24)
  await pad.waitFor()
  await page.keyboard.type('Yeni eklenen not')
  await page.keyboard.press('Escape')
  await pad.waitFor({ state: 'detached' })
  await ready()
  // Resmi oklarla taşı.
  await page.locator('.edit-box.image').click()
  await page.getByRole('group', { name: /Oklarla taşı/ }).waitFor()
  await page.screenshot({ path: `${shots}/duzenle-resim.png` })
  await page.keyboard.press('Shift+ArrowRight')
  await ready()
  await save()
  expect((await texts(f)).sort()).toEqual(['Kira Sözleşmesi', 'Kiracı her ayın beşinci gününe kadar kira bedelini öder. Ödeme gecikirse sözleşmedeki hükümler uygulanır ve taraflar yazılı olarak bilgilendirilir. Bu cümle sonradan eklendi: ğüşıöç.', 'Yeni eklenen not'].sort())
  const d = PdfDocument.open(await engine(), await readFile(f))
  const blocks = d.editPage(0).blocks
  expect(blocks.find((b) => b.kind === 'image')!.rect.x).toBeCloseTo(80, 0)
  const head = blocks.find((b) => b.kind === 'text' && plainText(modelOf(b)) === 'Kira Sözleşmesi')!.lines[0].runs[0].style
  expect(head.bold).toBe(true)
  expect(head.size).toBeCloseTo(26, 0)
  // Hepsi tek tek geri alınır.
  for (let i = 0; i < 4; i++) { await button('Geri al').first().click(); await ready(); await page.waitForTimeout(150) }
  await save()
  expect((await texts(f)).join(' ')).not.toContain('sonradan')
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await page.waitForTimeout(400)
  await page.locator('.edit-box.text').first().click()
  await pad.waitFor()
  await page.screenshot({ path: `${shots}/duzenle-acik.png` })
  await button('Bitti', true).click()
  await page.locator('.edit-layer').first().waitFor({ state: 'detached' })
}, 60_000)

test('tablo hücresi tek başına düzenlenir, geri alınır; öteki hücreler değişmez', async () => {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  const cells = [['Ürün', 'Oran', 'Yoğunluk'], ['K-10', '10', '4,507'], ['K-20', '20', '5,284']]
  p.drawText('Çizelge 1. Tablodan daha geniş olan bir başlık satırı', { x: 74, y: 705, size: 11, font })
  // Word gibi: her hücre kenarı ayrı, ince bir dolu dikdörtgen.
  for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) p.drawRectangle({ x: 70 + j * 48, y: 700 - i * 15, width: 48, height: 0.5 })
  for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) p.drawRectangle({ x: 70 + j * 48, y: 685 - i * 15, width: 0.5, height: 15 })
  cells.forEach((r, i) => r.forEach((t, j) => p.drawText(t, { x: 74 + j * 48, y: 689 - i * 15, size: 9, font })))
  const f = await file('tablo.pdf', await doc.save())
  const before = (await texts(f)).sort()
  await launch(f)
  await drawn(0)
  await answers({})
  await button('PDF Düzenle').click()
  await ready()
  expect(await page.locator('.edit-box.text').count()).toBe(10)
  const d = PdfDocument.open(await engine(), await readFile(f))
  const at = d.editPage(0).blocks.findIndex((b) => plainText(modelOf(b)) === 'K-10')
  await page.locator('.edit-box.text').nth(at).click()
  const pad = page.getByRole('textbox', { name: 'Yazıyı düzenle' })
  await pad.waitFor()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('K-15')
  await page.keyboard.press('Control+a')
  await page.getByLabel('Yazı boyutu', { exact: true }).fill('7')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await pad.waitFor({ state: 'detached' })
  await ready()
  await page.screenshot({ path: `${shots}/duzenle-tablo.png` })
  await save()
  expect((await texts(f)).sort()).toEqual(before.map((t) => t === 'K-10' ? 'K-15' : t).sort())
  await button('Geri al').first().click()
  await ready()
  await page.waitForTimeout(150)
  await save()
  expect((await texts(f)).sort()).toEqual(before)
}, 60_000)

test('araçlar listesi yanda durur, aranır ve aracı açar', async () => {
  const f = await file('kira.pdf', await letter())
  await launch(f)
  await drawn(0)
  await page.getByRole('tab', { name: 'Araçlar' }).click()
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${shots}/yan-araclar.png` })
  await page.getByRole('searchbox', { name: 'Araç ara' }).fill('filigran')
  await page.locator('.tool-side .tool-rows button').first().click()
  await page.getByRole('dialog').waitFor()
}, 60_000)

test('taranmış belge tek düğmeyle düzenlenebilir olur', async () => {
  const m = await engine()
  const s = PdfDocument.open(m, await letter())
  const b = s.render(0, 200 / 72)
  const f = await file('tarama.pdf', await imagesToPdf({ m, progress: () => undefined }, [png(b.width, b.height, b.data)], 'fit'))
  await launch(f)
  await drawn(0)
  await answers({})
  await button('PDF Düzenle').click()
  await button('Bu sayfayı çevir').click()
  await page.locator('.edit-box.text').first().waitFor({ timeout: 40_000 })
  await ready()
  await page.screenshot({ path: `${shots}/duzenle-tarama.png` })
  await save()
  expect((await texts(f)).join(' ')).toContain('Ödeme gecikirse sözleşmedeki hükümler')
}, 80_000)
