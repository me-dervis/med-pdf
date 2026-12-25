import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PDFDocument } from '@cantoo/pdf-lib'
import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { app, button, dir, drawn, file, killApp, launch, page, shots } from './harness'

test('motor süreci ölünce arayüz ve değişiklikler durur', async () => {
  await launch(await file('a.pdf', await makePdf()))
  await drawn(0)
  await button('1. sayfayı sil').click()
  await expect.poll(() => page.locator('.thumbs li').count()).toBe(2)
  const pid = await app.evaluate(() => [...(globalThis as unknown as { medpdfTest: { docs: Map<string, { engine: { pid: number } }> } }).medpdfTest.docs.values()][0].engine.pid)
  process.kill(pid)
  await page.waitForTimeout(300)
  await button('Yakınlaştır').click()
  await expect.poll(() => page.locator('[data-page="0"] .text').innerText(), { timeout: 5000 }).toContain('Ikinci')
  await button('Bul').click()
  await page.getByLabel('Belgede ara', { exact: true }).fill('ucuncu')
  await page.keyboard.press('Enter')
  await page.locator('.hit.now').waitFor()
})

test('uygulama zorla kapatılınca değişiklikler kurtarılır', async () => {
  const f = await file('taslak.pdf', await makePdf())
  await launch(f)
  await drawn(0)
  await button('1. sayfayı sil').click()
  await expect.poll(() => page.locator('.thumbs li').count()).toBe(2)
  await killApp()
  await launch()
  await button('Kurtar').waitFor()
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${shots}/kurtarma.png` })
  await button('Kurtar').click()
  await expect.poll(() => page.locator('.thumbs li').count()).toBe(2)
  expect((await PDFDocument.load(await readFile(f))).getPageCount()).toBe(3) // özgün dosyaya dokunulmadı
  await button('Kaydet', true).click()
  await expect.poll(async () => (await PDFDocument.load(await readFile(f))).getPageCount()).toBe(2)
  expect(await readdir(join(dir, 'user', 'kurtarma'))).toEqual([])
})
