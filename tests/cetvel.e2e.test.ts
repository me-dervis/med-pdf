import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { button, file, launch, page, shots } from './harness'

test('PDF Düzenle açıkken üst şeritten cetvel, ızgara ve kılavuz', async () => {
  await launch(await file('a.pdf', await makePdf()))
  await page.waitForSelector('[data-page="0"] canvas')
  const ruler = page.locator('.split .tool, .split button').first()
  const arrow = button('Cetvel, ızgara ve kılavuz seçenekleri')
  const item = (role: 'menuitem' | 'menuitemcheckbox', name: string) => page.locator('.split-menu').getByRole(role, { name })
  expect(await arrow.count()).toBe(0)
  await button('PDF Düzenle').click()
  await arrow.waitFor()
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${shots}/cetvel-1.png` })

  await ruler.click()
  await page.waitForSelector('.ruler')
  await arrow.click()
  await page.waitForTimeout(150)
  await page.screenshot({ path: `${shots}/cetvel-2.png` })
  expect(await item('menuitemcheckbox', 'Cetvel').getAttribute('aria-checked')).toBe('true')
  // Menü pencereden taşmaz.
  const m = (await page.locator('.split-menu').boundingBox())!
  const w = await page.evaluate(() => [innerWidth, innerHeight])
  expect(m.x).toBeGreaterThanOrEqual(0); expect(m.x + m.width).toBeLessThanOrEqual(w[0]); expect(m.y + m.height).toBeLessThanOrEqual(w[1])
  await item('menuitem', 'Dikey kılavuz ekle').click()
  await page.waitForSelector('.guide')
  await arrow.click(); await item('menuitem', 'Yatay kılavuz ekle').click()
  await expect.poll(() => page.locator('.guide').count()).toBe(2)

  // Düzenleme açıkken de kılavuz tutulup sürüklenir.
  const g = page.locator('.guide').first()
  const a = (await g.boundingBox())!
  const [x, y] = [a.x + a.width / 2, a.y + 40]
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 60, y, { steps: 5 }); await page.mouse.up()
  await expect.poll(async () => Math.abs((await g.boundingBox())!.x - a.x - 60)).toBeLessThan(2)
  // Cetvelden yeni kılavuz çekilir.
  const r = (await page.locator('.ruler').first().boundingBox())!
  const p = (await page.locator('[data-page="0"]').last().boundingBox())!
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2); await page.mouse.down(); await page.mouse.move(p.x + p.width / 2, p.y + 120, { steps: 6 }); await page.mouse.up()
  await expect.poll(() => page.locator('.guide').count()).toBe(3)
  await page.screenshot({ path: `${shots}/cetvel-3.png` })

  await arrow.click(); await item('menuitemcheckbox', 'Kılavuzları göster').click()
  await expect.poll(() => page.locator('.guide').count()).toBe(0)
  await arrow.click(); await item('menuitemcheckbox', 'Kılavuzları göster').click()
  await expect.poll(() => page.locator('.guide').count()).toBe(3)
  await arrow.click(); await page.keyboard.press('Escape')
  expect(await page.locator('.split-menu').count()).toBe(0)
  await arrow.click(); await item('menuitem', 'Kılavuzları sil').click()
  await expect.poll(() => page.locator('.guide').count()).toBe(0)
  await ruler.click()
  await expect.poll(() => page.locator('.ruler').count()).toBe(0)
  await button('PDF Düzenle').first().click()
  await expect.poll(() => arrow.count()).toBe(0)
}, 60000)
