import { copyFile, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { PDFDocument } from '@cantoo/pdf-lib'
import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { app, dir, drawn, file, launch, page, shots } from './harness'

test('bozuk dosya anlaşılır hata verir; yazdırma sayfa boyutlarını korur', async () => {
  const mixed = await PDFDocument.load(await makePdf({ pages: ['A', 'B'] }))
  mixed.addPage([842, 595]).drawText('Yatay', { x: 50, y: 500 })
  await launch(await file('bozuk.pdf', new TextEncoder().encode('merhaba')), await file('karma.pdf', await mixed.save()))
  await page.getByText(/bozuk\.pdf açılamadı/).waitFor()
  await drawn(0)
  const b64 = await app.evaluate(async () => {
    const t = (globalThis as unknown as { medpdfTest: { docs: Map<string, unknown>; preparePrint(d: unknown): Promise<Electron.BrowserWindow> } }).medpdfTest
    const w = await t.preparePrint([...t.docs.values()][0])
    const pdf = await w.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true })
    w.destroy()
    return pdf.toString('base64')
  })
  const out = await PDFDocument.load(Buffer.from(b64, 'base64'))
  expect(out.getPages().map((p) => [Math.round(p.getWidth() / 5), Math.round(p.getHeight() / 5)])).toEqual([[119, 168], [119, 168], [168, 119]])
  expect(b64.length).toBeGreaterThan(20000) // sayfa görüntüleri gerçekten yüklendi
})

test.runIf(process.platform === 'win32' && !process.env.MEDPDF_APP && !process.env.MEDPDF_EXE)('Windows yardımcısı bütün sayfaları kâğıda yerleştirir', async () => {
  createRequire(import.meta.url)('../native/derle.cjs')()
  const mixed = await PDFDocument.load(await makePdf({ pages: ['A', 'B'] }))
  mixed.addPage([842, 595]).drawText('Yatay', { x: 50, y: 500 })
  await launch(await file('karma ğş.pdf', await mixed.save()))
  await drawn(0)
  const target = join(dir, 'cikti.pdf')
  expect(await app.evaluate(async (_, target) => {
    const t = (globalThis as unknown as { medpdfTest: { docs: Map<string, unknown>; printWithPreview(d: unknown, w: undefined, file: string): Promise<boolean> } }).medpdfTest
    return t.printWithPreview([...t.docs.values()][0], undefined, target)
  }, target)).toBe(true)
  await expect.poll(async () => (await readFile(target)).subarray(-1024).includes('%%EOF'), { timeout: 15_000 }).toBe(true)
  const out = await PDFDocument.load(await readFile(target))
  expect(out.getPageCount()).toBe(3)
  await copyFile(target, `${shots}/yazdirma-cikti.pdf`)
})
