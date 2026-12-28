import { cp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { BRIDGE, answers, asked, button, dir, drawn, file, host, launch, openDoc, page } from './harness'

test('sürüklenen dosyalar yoluyla açılır; kısayollar ve pencere düğmeleri çalışır', async () => {
  await launch()
  const f = await file('Bırakılan ğş.pdf', await makePdf())
  if (BRIDGE) await openDoc(f).then(() => page.reload())
  else {
  const cdp = await page.context().newCDPSession(page)
  const data = { items: [], files: [f.replaceAll('/', '\\')], dragOperationsMask: 1 }
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', { type, x: 640, y: 500, data })
  }
  await drawn(0)
  expect(await page.locator('.tab-name').first().getAttribute('title')).toBe(f)
  // Kısayollar
  await answers({ open: await file('ikinci.pdf', await makePdf({ pages: ['Iki'] })) })
  await page.keyboard.press('Control+o')
  await expect.poll(() => page.locator('.tab').count()).toBe(2)
  await page.keyboard.press('Control+w')
  await expect.poll(() => page.locator('.tab').count()).toBe(1)
  await page.keyboard.press('Control+f')
  await page.getByLabel('Belgede ara', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  // Kaydedilmemiş belge varken, bir pencere açıkken de kapatma düğmesi sorar.
  await button('1. sayfayı sil').click()
  await expect.poll(() => page.locator('.thumbs li').count()).toBe(2)
  await page.keyboard.press('Control+k')
  await page.locator('dialog[open]').waitFor()
  await answers({ box: 2 })
  if (process.platform === 'darwin') await host('close') // Mac'te düğmeler işletim sisteminindir
  else {
    const b = (await page.locator('.caption button').last().boundingBox())!
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
  }
  await expect.poll(() => asked.filter((q) => q.kind === 'box').length).toBe(1)
  expect(await page.locator('dialog[open]').count()).toBe(1)
  expect((await host<unknown[]>('docs')).length).toBe(1)
})

test('eski sürümün arayüz seçimleri bir kez taşınır', async () => {
  const from = join(dir, 'user/Local Storage/leveldb')
  await mkdir(from, { recursive: true })
  await cp('tests/ornek/eski-depo', from, { recursive: true })
  await launch()
  const get = (k: string) => page.evaluate((k) => localStorage.getItem(k), k)
  expect(JSON.parse((await get('imza-gorunumleri'))!)[0].name).toBe('Şefik ĞÜ')
  expect(await get('okuma-hizi')).toBe('1.5')
  await page.evaluate(() => localStorage.setItem('okuma-hizi', '2'))
  await page.reload()
  expect(await get('okuma-hizi')).toBe('2')
  await rm(from, { recursive: true })
})

// Mac'te kısayolu sistem menüsü karşılar.
test.skipIf(process.platform === 'darwin')('arayüz hazır olmadan basılan kısayol kaybolmaz', async () => {
  await launch()
  await answers({ open: await file('erken.pdf', await makePdf({ pages: ['Bir'] })) })
  await page.addInitScript(() => document.addEventListener('readystatechange', () => { if (document.readyState === 'interactive') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', ctrlKey: true })) }))
  await page.reload()
  await expect.poll(() => page.locator('.tab').count()).toBe(1)
  expect(asked.filter((q) => q.kind === 'open').length).toBe(1)
})
