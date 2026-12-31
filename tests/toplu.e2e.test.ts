import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { answers, button, dir, drawn, file, launch, openDoc, page, shots, tool, values } from './harness'

const start = async (name: string): Promise<void> => {
  await page.getByRole('button', { name: /^(Araçlar|Birleştir, dönüştür)$/ }).click()
  await page.getByLabel('Araç ara').fill(name)
  await page.locator('.tool-card').filter({ has: page.getByText(name, { exact: true }) }).click()
}
test('toplu işlem: adımlar eklenir, saklanır, bozuk dosya ötekileri durdurmaz, özgünler değişmez', async () => {
  const out = join(dir, 'cikti')
  await mkdir(out)
  const bytes = await makePdf({ pages: ['Bir', 'Iki'] })
  const list = [await file('a.pdf', bytes), await file('b.pdf', await makePdf({ pages: ['Uc'] })), await file('bozuk.pdf', Buffer.from('pdf degil'))]
  await launch()
  await start('Toplu işlem')
  const add = page.getByLabel('Adım ekle')
  await add.selectOption('watermark')
  await add.selectOption('bates')
  await page.locator('.batch-step').nth(0).getByLabel('Yazı', { exact: true }).fill('TASLAK')
  for (const f of list) { await answers({ open: f }); await button('Dosya ekle').click(); await page.getByText(f.split(/[\\/]/).pop()!, { exact: true }).waitFor() }
  await page.getByLabel('Saklanacak ad').fill('Taslak yap')
  await button('Sakla', true).click()
  await page.locator('.recipes').getByRole('button', { name: 'Taslak yap', exact: true }).waitFor()
  await page.screenshot({ path: `${shots}/toplu.png` })
  await answers({ open: out })
  await button('Klasör seç ve çalıştır').click()
  await page.getByText('2 / 3 dosya tamamlandı').waitFor({ timeout: 30_000 })
  await page.screenshot({ path: `${shots}/toplu-sonuc.png` })
  expect((await readdir(out)).sort()).toEqual(['a.pdf', 'b.pdf'])
  expect(Buffer.compare(await readFile(list[0]), Buffer.from(bytes))).toBe(0)
  await page.locator('.report').getByRole('button', { name: 'Kapat' }).click()
  const id = await openDoc(join(out, 'a.pdf'))
  const text = await page.evaluate(async (d) => (await (window as never as { medpdf: { text(id: string, p: number): Promise<{ text: string }[]> } }).medpdf.text(d, 1)).map((t) => t.text).join(' '), id)
  expect(text).toMatch(/Iki/)
  expect(text).toMatch(/0*2\b/)
  // Aynı klasöre ikinci kez: üstüne yazılmaz.
  await tool('batch', null, { files: [list[1]], password: '', steps: JSON.stringify([{ tool: 'flatten', values: {} }, { tool: 'watermark', values: values('watermark', { text: 'X' }) }]) })
  expect((await readdir(out)).sort()).toEqual(['a.pdf', 'b (2).pdf', 'b.pdf'])
  // Yapacak işi olmayan adım atlanır; ötekiler yapılır.
  const r = await tool('batch', null, { files: [list[1]], password: '', steps: JSON.stringify([{ tool: 'removeDecor', values: {} }, { tool: 'watermark', values: values('watermark', { text: 'X' }) }]) })
  expect(r).toMatchObject({ report: { title: '1 / 1 dosya tamamlandı' } })
  expect(JSON.stringify(r)).toContain('adımı atlandı')
  expect((await readdir(out)).sort()).toEqual(['a.pdf', 'b (2).pdf', 'b (3).pdf', 'b.pdf'])
}, 60_000)

test('karşılaştırma sonucu listelenir, işaretli kopya açılır; sık kullanılan araç çubukta durur', async () => {
  const old = await file('eski.pdf', await makePdf({ pages: ['Bedel 5000 lira', 'Son'] }))
  await launch(await file('yeni.pdf', await makePdf({ pages: ['Bedel 7500 lira', 'Son'] })))
  await drawn(0)
  await start('Belgeleri karşılaştır')
  await answers({ open: old })
  await button('Dosya seç').click()
  await page.getByText('eski.pdf', { exact: true }).waitFor()
  await button('Karşılaştır', true).click()
  await page.locator('.report').getByText('“5000” yerine “7500”').waitFor()
  await page.screenshot({ path: `${shots}/karsilastirma.png` })
  await page.locator('.report button').filter({ hasText: '5000' }).click()
  await page.locator('.tab.on').getByText('yeni - farklar.pdf').waitFor()
  await drawn(0)
  await button('Araçlar', true).click()
  await page.getByLabel('Filigran: sık kullanılanlar').click()
  await page.keyboard.press('Escape')
  await page.locator('.tool-row').getByRole('button', { name: 'Filigran' }).waitFor()
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${shots}/farklar.png` })
  await page.locator('.tool-row').getByRole('button', { name: 'Filigran' }).click()
  await page.locator('.tool-form').getByRole('heading', { name: 'Filigran' }).waitFor()
  expect(await page.locator('.tool-form').count()).toBe(1)
}, 60_000)
