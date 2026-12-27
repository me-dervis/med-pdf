import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PDFDocument } from '@cantoo/pdf-lib'
import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { answers, app, button, dir, drawn, file, launch, page, shots } from './harness'

test('ekli PDF yeni sekmede açılır, tehlikeli ek açılmaz, ek kaydedilir', async () => {
  const outer = await PDFDocument.load(await makePdf({ pages: ['Kapak'] }))
  await outer.attach(await makePdf({ pages: ['Ekteki belge'] }), 'sozlesme.pdf')
  await outer.attach(new TextEncoder().encode('MZ'), 'kur.exe')
  await launch(await file('paket.pdf', await outer.save()))
  await answers({ save: join(dir, 'cikti.exe'), box: 0 })
  await app.evaluate(({ shell }) => { shell.openPath = async (p) => { (globalThis as { opened?: string }).opened = p; return '' } })
  await button('kur.exe ekini aç').click()
  await page.waitForTimeout(300)
  expect(await app.evaluate(() => (globalThis as { opened?: string }).opened)).toBeUndefined()
  await button('kur.exe ekini kaydet').click()
  await page.getByText('kur.exe kaydedildi').waitFor()
  expect(await readFile(join(dir, 'cikti.exe'), 'utf8')).toBe('MZ')
  await button('sozlesme.pdf ekini aç').click()
  // Ek yeni bir süreçte açılır; bilgisayar meşgulken bir saniye yetmeyebilir.
  await expect.poll(() => page.locator('.tab').count(), { timeout: 8000 }).toBe(2)
  await expect.poll(() => page.locator('[data-page="0"] .text').innerText()).toContain('Ekteki belge')
})

test('parola sorulur, yanlışta uyarılır, doğruda açılır', async () => {
  await launch(await file('gizli.pdf', await makePdf({ password: 'dogru' })))
  await page.getByLabel('PDF parolası').fill('yanlis')
  await button('Belgeyi aç').click()
  await page.getByText('Parola yanlış').waitFor()
  await page.screenshot({ path: `${shots}/parola.png` })
  await page.getByLabel('PDF parolası').fill('dogru')
  await button('Belgeyi aç').click()
  await drawn(0)
})
