import { copyFile, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { PDFDocument } from '@cantoo/pdf-lib'
import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { BRIDGE, dir, drawn, file, host, launch, page, pages, shots } from './harness'

test('bozuk dosya anlaşılır hata verir; yazdırma sayfa boyutlarını korur', async () => {
  const mixed = await PDFDocument.load(await makePdf({ pages: ['A', 'B'] }))
  mixed.addPage([842, 595]).drawText('Yatay', { x: 50, y: 500 })
  await launch(await file('bozuk.pdf', new TextEncoder().encode('merhaba')), await file('karma.pdf', await mixed.save()))
  await page.getByText(/bozuk\.pdf açılamadı/).waitFor()
  await drawn(0)
  if (process.platform !== 'win32') return // gizli pencere yalnızca Windows yardımcısı açılamazsa kullanılır
  await host('preparePrint', null)
  if (BRIDGE) return // hazır sayfalar uygulamanın kendi penceresindedir; hepsi yüklenmeden preparePrint dönmez
  const hidden = pages().find((p) => p.url().includes('medpdf-print'))!
  const b64 = ((await (await hidden.context().newCDPSession(hidden)).send('Page.printToPDF', { preferCSSPageSize: true, printBackground: true })) as { data: string }).data
  const out = await PDFDocument.load(Buffer.from(b64, 'base64'))
  expect(out.getPages().map((p) => [Math.round(p.getWidth() / 5), Math.round(p.getHeight() / 5)])).toEqual([[119, 168], [119, 168], [168, 119]])
  expect(b64.length).toBeGreaterThan(20000) // sayfa görüntüleri gerçekten yüklendi
})

test('bütün sayfalar kâğıda yerleşir', async () => {
  if (process.platform === 'win32') createRequire(import.meta.url)('../native/derle.cjs')()
  const mixed = await PDFDocument.load(await makePdf({ pages: ['A', 'B'] }))
  mixed.addPage([842, 595]).drawText('Yatay', { x: 50, y: 500 })
  await launch(await file('karma ğş.pdf', await mixed.save()))
  await drawn(0)
  const target = join(dir, 'cikti.pdf')
  expect(await host('print', null, target)).toBe(true)
  await expect.poll(async () => (await readFile(target).catch(() => Buffer.alloc(0))).subarray(-1024).includes('%%EOF'), { timeout: 30_000 }).toBe(true)
  const out = await PDFDocument.load(await readFile(target))
  expect(out.getPageCount()).toBe(3)
  // Yatay sayfa yatay kalır (Mac kâğıdı döndürür, sayfayı değil).
  if (process.platform === 'linux') expect(out.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())])).toEqual([[595, 842], [595, 842], [842, 595]])
  expect((await readFile(target)).length).toBeGreaterThan(5000)
  await copyFile(target, `${shots}/yazdirma-cikti.pdf`)
})
