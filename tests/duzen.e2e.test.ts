import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { button, drawn, file, launch, openDoc, page, shots, tool, values } from './harness'

const pick = async (name: string): Promise<void> => {
  await button('Araçlar', true).click()
  await page.getByLabel('Araç ara').fill(name)
  await page.locator('.tool-card').filter({ has: page.getByText(name, { exact: true }) }).click()
}
const text = (id: string) => page.evaluate(async (d) => (await (window as never as { medpdf: { text(id: string, p: number): Promise<{ text: string }[]> } }).medpdf.text(d, 0)).map((t) => t.text).join(' '), id)

test('satıra tıklanır, yazısı düzeltilir; form alanı çizilir ve hesap yazarken yenilenir', async () => {
  const a = await file('teklif.pdf', await makePdf({ pages: ['Teklif 2025'] }))
  await launch(a)
  await drawn(0)
  const id = await openDoc(a)
  const at = async (x: number, y: number) => { const b = (await page.locator('[data-page="0"]').boundingBox())!; const k = b.width / 595; return [b.x + x * k, b.y + y * k] as const }
  await pick('Yazıyı değiştir')
  await page.locator('.placement').first().waitFor()
  await page.mouse.click(...await at(300, 300))
  await page.getByText('Burada değiştirilebilen yazı yok').waitFor()
  await pick('Yazıyı değiştir')
  await page.locator('.placement').first().waitFor()
  await page.mouse.click(...await at(100, 95))
  const box = page.getByLabel('Satırın yeni hâli')
  await expect.poll(() => box.inputValue()).toBe('Teklif 2025')
  await page.screenshot({ path: `${shots}/yazi-penceresi.png` })
  await box.fill('Teklif 2026 – İğne')
  await button('Değiştir', true).click()
  await expect.poll(() => text(id)).toContain('Teklif 2026 – İğne')

  await pick('Form alanı ekle')
  await page.locator('.placement').first().waitFor()
  await page.mouse.move(...await at(80, 140)); await page.mouse.down(); await page.mouse.move(...await at(220, 165)); await page.mouse.up()
  await page.getByLabel('Alan adı').fill('fiyat')
  await page.screenshot({ path: `${shots}/alan-penceresi.png` })
  await button('Ekle', true).click()
  await page.locator('.field, input.form-field, [data-page="0"] input').first().waitFor()
  await tool('addField', id, values('addField', { kind: 'text', name: 'kdvli', calc: 'PRD', of: 'fiyat, fiyat' }), { x: 80, y: 180, w: 140, h: 25 })
  await page.reload()
  await drawn(0)
  const input = page.locator('[data-page="0"] input').first()
  await input.click()
  await page.keyboard.type('12,5')
  await page.keyboard.press('Tab')
  await expect.poll(() => page.evaluate(async (d) => (await (window as never as { medpdf: { marks(id: string, p: number): Promise<{ fields: { name: string; value: string }[] }> } }).medpdf.marks(d, 0)).fields.map((f) => f.value), id)).toEqual(['12,5', '156.25'])
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${shots}/hesap.png` })
  expect((await tool('barcode', id, values('barcode', { from: 'form' }), { x: 300, y: 300, w: 120, h: 120 }))!.message).toBe('Barkod eklendi')
  expect((await tool('removeField', id, {}, { x: 100, y: 190, w: 0.1, h: 0.1 }))!.message).toContain('kdvli')
  expect((await tool('moveObject', id, values('moveObject', { dx: 10 }), { x: 100, y: 95, w: 0.1, h: 0.1 }))!.message).toBe('Nesne değiştirildi')
  expect((await tool('removeObject', id, values('removeObject', { only: 'any' }), { x: 130, y: 95, w: 0.1, h: 0.1 }))!.message).toBe('Silindi')
  expect(await text(id)).not.toContain('Teklif')
}, 60_000)

test('form hafızası yalnızca açıkken önerir, kapatınca siler', async () => {
  await launch(await file('f.pdf', await makePdf({ pages: ['Form'] })))
  await drawn(0)
  const stored = () => page.evaluate(() => localStorage.getItem('form-hafizasi'))
  expect(await stored()).toBeNull()
  const set = async (on: boolean): Promise<void> => {
    await button('Menü').click()
    await page.getByRole('menuitem', { name: 'Tercihler' }).click()
    await page.getByLabel('Form alanlarında önceki yazdıklarımı öner').setChecked(on)
    await page.locator('.preferences').getByRole('button', { name: 'Kaydet' }).click()
    await page.locator('.preferences').waitFor({ state: 'detached' })
  }
  await set(true)
  await expect.poll(stored).toBe('{}')
  await set(false)
  await expect.poll(stored).toBeNull()
}, 60_000)
