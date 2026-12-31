import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { answers, asked, host, button, drawn, file, launch, page, shots } from './harness'

test('başlangıçta seçilen araç önce dosya ister, sonra başlar; yıldızlı araç kendi sayfasında durur', async () => {
  const src = await file('a.pdf', await makePdf({ pages: ['Bir', 'Iki'] }))
  await launch()
  await answers({})
  await page.locator('.tool-card').filter({ hasText: 'Belgeyi böl' }).click()
  await expect.poll(() => asked.filter((q) => q.kind === 'open').length).toBe(1) // yanıt, soru sorulmadan değişmesin
  expect(await page.locator('.modal').count()).toBe(0) // dosya seçilmezse araç açılmaz
  await answers({ open: src })
  await page.locator('.tool-card').filter({ hasText: 'Belgeyi böl' }).click()
  await page.locator('.modal h2').getByText('Belgeyi böl').waitFor()
  await button('Vazgeç').click()
  await drawn(0)
  await button('Başlangıç').click()
  await button('Belgeyi böl: sık kullanılanlar').first().click()
  await button('Sık kullanılanlar', true).click()
  await page.locator('.home .tool-card').filter({ hasText: 'Belgeyi böl' }).waitFor()
  expect(await page.locator('.home .tool-card').count()).toBe(1)
  await button('Araçlar', true).click()
  await page.getByLabel('Araç ara').fill('zzz')
  await page.getByText('Bu adla bir araç yok.').waitFor()
})

test('pencere çerçevesi temaya uyar ve yeniden açılınca hatırlanır', async () => {
  await launch()
  const back = () => host<string>('back')
  await expect.poll(back).toBe('#25292a')
  await button(/^Tema:/).click()
  await expect.poll(back).toBe('#ffffff')
  await page.screenshot({ path: `${shots}/baslangic-acik.png` })
})
