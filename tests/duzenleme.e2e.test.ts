import { readdir, readFile } from 'node:fs/promises'
import { PDFDocument } from '@cantoo/pdf-lib'
import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { button, dir, drawn, file, launch, page, shots } from './harness'

test('açılış, çizim, arama, metin seçimi ve sayfa işlemleri', async () => {
  const f = await file('rapor.pdf', await makePdf({ attachments: { 'liste.txt': 'x' }, pageAttachment: true }))
  await launch(f)
  await drawn(0)
  await page.locator('.slip').nth(1).waitFor()
  expect(await page.locator('.slip').count()).toBe(2)
  await expect.poll(() => page.locator('[data-page="0"] .text').innerText()).toContain('Birinci sayfa')
  await button('Bul').click()
  await page.getByLabel('Belgede ara', { exact: true }).fill('ucuncu')
  await page.keyboard.press('Enter')
  await page.locator('.hit.now').waitFor()
  await drawn(2)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${shots}/belge.png` })
  await button('Aramayı kapat').click()

  await button('Sayfa 1', true).click()
  await button('1. sayfayı sağa döndür').click()
  await button('Kaydet', true).and(page.locator(':enabled')).waitFor()
  await button('Sayfa 3', true).click()
  await button('3. sayfayı sil').click()
  await expect.poll(() => page.locator('.thumbs li').count()).toBe(2)
  await button('Kaydet', true).click()
  await page.getByText('Kaydedildi', { exact: true }).waitFor()
  let saved = await PDFDocument.load(await readFile(f))
  expect(saved.getPageCount()).toBe(2)
  expect(saved.getPage(0).getRotation().angle).toBe(90)
  await button('Geri al').click()
  await expect.poll(() => page.locator('.thumbs li').count()).toBe(3)
  await page.keyboard.press('Control+z')
  await button('Kaydet', true).click() // beklemeden: hiçbir istek kaybolmamalı
  await expect.poll(async () => (await PDFDocument.load(await readFile(f))).getPageCount(), { timeout: 5000 }).toBe(3)
  saved = await PDFDocument.load(await readFile(f))
  expect(saved.getPage(0).getRotation().angle).toBe(0)
  expect((await readdir(dir)).filter((n) => n.endsWith('.tmp'))).toEqual([])
})
