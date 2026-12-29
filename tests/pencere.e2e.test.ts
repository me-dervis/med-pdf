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

// Mac'te kısayolu sistem menüsü karşılar; komut pencereye oradan gelir.
test('arayüz hazır olmadan basılan kısayol kaybolmaz', async () => {
  await launch()
  await answers({ open: await file('erken.pdf', await makePdf({ pages: ['Bir'] })) })
  await page.addInitScript(() => document.addEventListener('readystatechange', () => {
    if (document.readyState !== 'interactive') return
    if (/Mac/.test(navigator.platform)) (window as never as { __medpdfOlay(k: string, v: string): void }).__medpdfOlay('command', 'open')
    else window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', ctrlKey: true }))
  }))
  await page.reload()
  await expect.poll(() => page.locator('.tab').count()).toBe(1)
  expect(asked.filter((q) => q.kind === 'open').length).toBe(1)
})

test('küçük resim sürüklenince sayfa yer değiştirir; listenin dışına bırakılırsa değişmez', async () => {
  const f = await file('sira.pdf', await makePdf({ pages: ['Bir', 'Iki', 'Uc'] }))
  await launch(f)
  await drawn(0)
  const id = await openDoc(f)
  const first = (): Promise<string> => page.evaluate(async (d) => (await (window as never as { medpdf: { text(id: string, p: number): Promise<{ text: string }[]> } }).medpdf.text(d, 0)).map((t) => t.text).join(' '), id)
  const drag = async (to: { x: number; y: number }): Promise<void> => {
    const a = (await page.locator('.thumbs li').first().boundingBox())!
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 6 })
  }
  await drag({ x: 700, y: 400 })
  await page.mouse.up()
  await page.waitForTimeout(300)
  expect(await first()).toContain('Bir')
  const b = (await page.locator('.thumbs li').nth(1).boundingBox())!
  await drag({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
  await expect.poll(() => page.locator('.thumbs li').nth(1).getAttribute('class')).toBe('drop')
  await page.mouse.up()
  await expect.poll(first).toContain('Iki')
  // Sürükleme bitince tıklama yine sayfaya götürür.
  await button('Sayfa 3', true).click()
  await expect.poll(() => button('Sayfa 3', true).getAttribute('aria-current')).toBe('true')
})
test('yazı alanındayken geri alma yazıyı geri alır, belgeyi değil', async () => {
  await launch(await file('geri.pdf', await makePdf()))
  await drawn(0)
  await button('1. sayfayı sil').click()
  await expect.poll(() => page.locator('.thumbs li').count()).toBe(2)
  await page.keyboard.press('Control+f')
  const box = page.getByLabel('Belgede ara', { exact: true })
  await box.click()
  await page.keyboard.type('sayfa')
  await page.keyboard.press('Control+z')
  await expect.poll(() => box.inputValue()).not.toBe('sayfa')
  expect(await page.locator('.thumbs li').count()).toBe(2)
})
test.runIf(process.platform === 'darwin')('Mac’te Dock’tan çıkış kaydedilmemiş belgeyi sorar; Enter tehlikeli düğmeye basmaz', async () => {
  await launch(await file('cikis.pdf', await makePdf()))
  await drawn(0)
  expect(await host('tuslar', ['Devam et', 'Vazgeç'], 1)).toEqual(['', '\u001b'])
  expect(await host('tuslar', ['Kaydet', 'Kaydetme', 'Vazgeç'], 0)).toEqual(['\r', '', '\u001b'])
  await button('1. sayfayı sil').click()
  await expect.poll(() => page.locator('.thumbs li').count()).toBe(2)
  await answers({ box: 2 })
  await host('bitir')
  await expect.poll(() => asked.filter((q) => q.kind === 'box').length).toBe(1)
  await expect.poll(async () => (await host<unknown[]>('docs')).length).toBe(1)
  await answers({ box: 1 })
  await host('bitir').catch(() => {})
  await expect.poll(() => host('docs').then(() => 'açık', () => 'kapandı'), { timeout: 10_000 }).toBe('kapandı')
})
