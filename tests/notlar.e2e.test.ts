import { readFile } from 'node:fs/promises'
import { PDFDocument, PDFName } from '@cantoo/pdf-lib'
import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { answers, host, button, drawn, file, launch, page, shots } from './harness'

const kinds = async (f: string): Promise<string[]> => {
  const p = (await PDFDocument.load(await readFile(f))).getPage(0)
  return Array.from({ length: p.node.Annots()?.size() ?? 0 }, (_, i) => String((p.node.Annots()!.lookup(i) as never as { get(k: PDFName): unknown }).get(PDFName.of('Subtype'))))
}
const notes = () => page.locator('[data-page="0"] .note')
const at = async (x: number, y: number): Promise<[number, number]> => { const b = (await page.locator('[data-page="0"]').boundingBox())!; return [b.x + x * b.width, b.y + y * b.height] }

test('notlar: vurgu, çizim, yapışkan not, metin, damga; düzenle, taşı, sil, geri al, kaydet', async () => {
  const f = await file('not.pdf', await makePdf())
  await launch(f)
  await drawn(0)
  await button('Vurgula').click()
  await page.locator('[data-page="0"] .text i').last().dblclick()
  await expect.poll(() => notes().count(), { timeout: 5000 }).toBe(0) // araç açıkken notlar tıklanmaz
  await button('Serbest çizim').click()
  await page.locator('.flyout').waitFor()
  // İki çizgi bir saniye içinde art arda çizilirse tek not olur; yerler önceden bulunur ki yavaş makinede ara açılmasın.
  const lines = await Promise.all([0.2, 0.22].map((y) => Promise.all([at(0.3, y), at(0.5, y + 0.03)])))
  for (const [a, b] of lines) { await page.mouse.move(...a); await page.mouse.down(); await page.mouse.move(...b, { steps: 2 }); await page.mouse.up() }
  await button('Yapışkan not').click()
  await page.mouse.click(...await at(0.7, 0.2))
  await page.getByLabel('Not yazısı').fill('Şu ölçüyü İğdır’a sor')
  await button('Ekle', true).click()
  await page.getByLabel('Not yazısı').waitFor({ state: 'detached' })
  await button('Metin yaz').click()
  await page.keyboard.press('Escape') // açılan liste dar pencerede tıklanacak yeri örter
  await page.mouse.click(...await at(0.2, 0.3))
  await page.getByLabel('Metin', { exact: true }).fill('Ağrı İŞ ğüşıöç ĞÜŞİÖÇ ₺')
  await button('Serbest çizim', true).click()
  await page.locator('.flyout').getByText('Damga').click()
  await page.getByLabel('Metin', { exact: true }).waitFor({ state: 'detached' })
  await page.getByLabel('Damga yazısı').selectOption('GİZLİ')
  await page.mouse.click(...await at(0.5, 0.42))
  await page.waitForTimeout(700)
  const word = (await page.locator('[data-page="0"] .text i').last().boundingBox())!
  await page.screenshot({ path: `${shots}/not-araclari.png` })
  await page.keyboard.press('Escape')
  await expect.poll(() => notes().count()).toBe(5)
  const mark = (await page.locator('.note[aria-label^="Vurgu"]').boundingBox())!
  expect(Math.abs(mark.x + 3 - word.x)).toBeLessThan(3) // vurgu, çift tıklanan kelimeyi tam kaplar
  expect(Math.abs(mark.width - 6 - word.width)).toBeLessThan(4)

  await page.getByRole('tab', { name: 'Notlar' }).click()
  await page.locator('.note-list button').filter({ hasText: 'Şu ölçüyü' }).click()
  await page.getByLabel('Not yazısı').fill('Değişti')
  await page.screenshot({ path: `${shots}/not-karti.png` })
  await button('Kaydet', true).last().click()
  await page.locator('.note-list').getByText('Değişti').waitFor()

  const stamp = page.locator('.note[aria-label^="Damga"]')
  const from = (await stamp.boundingBox())!
  await page.mouse.move(from.x + 20, from.y + 20); await page.mouse.down(); await page.mouse.move(from.x + 20, from.y + 90, { steps: 4 }); await page.mouse.up()
  await expect.poll(async () => Math.round((await stamp.boundingBox())!.y - from.y)).toBe(70)
  await page.waitForTimeout(500)

  // Vurgu, yazı seçimini engellemeden tıklanabilir.
  await page.locator('[data-page="0"] .text i').last().click()
  await page.getByRole('form', { name: 'Not' }).getByText('Vurgu', { exact: true }).waitFor()
  await button('Sil', true).click()
  await expect.poll(() => notes().count()).toBe(4)
  await button('Geri al').click()
  await expect.poll(() => notes().count()).toBe(5)
  await button('Kaydet', true).click()
  await page.getByText('Kaydedildi', { exact: true }).waitFor()
  expect((await kinds(f)).sort()).toEqual(['/FreeText', '/Highlight', '/Ink', '/Stamp', '/Text'])
})

test('form: art arda doldurulur, kaydetmeden önce son alan da belgeye geçer', async () => {
  const p = await PDFDocument.create()
  const one = p.addPage([595, 842])
  const g = p.getForm()
  one.drawText('Basvuru formu', { x: 60, y: 760, size: 20 })
  const add = (n: string, y: number): void => g.createTextField(n).addToPage(one, { x: 60, y, width: 260, height: 24 })
  add('ad', 700); add('soyad', 660)
  g.createCheckBox('onay').addToPage(one, { x: 60, y: 620, width: 18, height: 18 })
  const r = g.createRadioGroup('odeme'); r.addOptionToPage('nakit', one, { x: 60, y: 580, width: 18, height: 18 }); r.addOptionToPage('kart', one, { x: 100, y: 580, width: 18, height: 18 })
  const c = g.createDropdown('il'); c.addOptions(['Ankara', 'Bursa']); c.addToPage(one, { x: 60, y: 540, width: 160, height: 24 })
  const f = await file('form.pdf', await p.save({ useObjectStreams: false }))
  await launch(f)
  await drawn(0)
  const box = (n: string) => page.locator('.marks').getByLabel(n, { exact: true })
  await box('ad').click()
  await page.keyboard.type('Çağrı')
  await page.keyboard.press('Tab')
  await page.keyboard.type('Işık')
  await box('onay').click()
  await box('odeme').nth(1).click()
  await box('il').selectOption('Bursa')
  await expect.poll(() => box('onay').isChecked()).toBe(true)
  await expect.poll(() => box('il').inputValue()).toBe('Bursa')
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${shots}/form.png` })
  await box('soyad').fill('Işıklı')
  await button('Kaydet', true).click() // alandan çıkmadan
  await page.getByText('Kaydedildi', { exact: true }).waitFor()
  let saved = (await PDFDocument.load(await readFile(f))).getForm()
  expect(saved.getTextField('ad').getText()).toBe('Çağrı')
  expect(saved.getTextField('soyad').getText()).toBe('Işıklı')
  expect(saved.getCheckBox('onay').isChecked()).toBe(true)
  expect(saved.getRadioGroup('odeme').getSelected()).toBe('kart')
  expect(saved.getDropdown('il').getSelected()).toEqual(['Bursa'])
  // Pencere kapatılırken yazılmakta olan değer de sorulur ve kaydedilir.
  await answers({ box: 0 })
  await page.waitForTimeout(400)
  await box('ad').fill('Son değer')
  await host('close')
  await expect.poll(async () => (await PDFDocument.load(await readFile(f))).getForm().getTextField('ad').getText(), { timeout: 8000 }).toBe('Son değer')
})

test('araç çubuğu: şekiller, el aracı, taşıma, gizleme', async () => {
  await launch(await file('sekil.pdf', await makePdf()))
  await drawn(0)
  const bar = page.locator('.quickbar')
  await button('Serbest çizim', true).click()
  await page.screenshot({ path: `${shots}/arac-cubugu.png` })
  for (const [name, y] of [['Çizgi', 0.2], ['Ok', 0.25], ['Dikdörtgen', 0.3], ['Oval', 0.38]] as const) {
    if (!await page.locator('.flyout').count()) await bar.getByRole('button', { expanded: false }).nth(3).click()
    await page.locator('.flyout').getByText(name, { exact: true }).click()
    await page.mouse.move(...await at(0.3, y)); await page.mouse.down(); await page.mouse.move(...await at(0.5, y + 0.05), { steps: 4 }); await page.mouse.up()
  }
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${shots}/sekiller.png` })
  await page.keyboard.press('Escape')
  await expect.poll(() => notes().count()).toBe(4)

  await button('Seç', true).click()
  await page.locator('.flyout').getByText('Sayfayı kaydır').click()
  const top = () => page.locator('.viewer').evaluate((e) => e.scrollTop)
  const before = await top()
  await page.mouse.move(700, 600); await page.mouse.down(); await page.mouse.move(700, 400, { steps: 4 }); await page.mouse.up()
  await expect.poll(async () => await top() - before).toBe(200)

  const from = (await bar.boundingBox())!, far = Math.min(800, Math.floor(await page.evaluate(() => innerWidth) - from.x - from.width - 60))
  await page.mouse.move(from.x + 20, from.y + 8); await page.mouse.down(); await page.mouse.move(from.x + 20 + far, from.y + 128, { steps: 4 }); await page.mouse.up()
  await expect.poll(async () => { const to = (await bar.boundingBox())!; return [Math.round(to.x - from.x), Math.round(to.y - from.y)] }).toEqual([far, 120])
  const to = (await bar.boundingBox())!
  await button('Diğer', true).click()
  const fly = (await page.locator('.flyout').boundingBox())!
  expect(fly.x + fly.width).toBeLessThan(to.x)
  await page.locator('.flyout').getByText('Çubuğu gizle').click()
  await bar.waitFor({ state: 'detached' })
  await button('Araç çubuğunu göster').click()
  expect(Math.round((await bar.boundingBox())!.x)).toBe(Math.round(to.x))
})

test('araç çubuğu: form işaretleri, açıklama, çok noktalı şekiller, metin düzeltme, dosya, silgi, raptiye', async () => {
  const f = await file('araclar.pdf', await makePdf())
  await launch(f)
  await drawn(0)
  const fly = page.locator('.flyout')
  /** Grubun düğmesi, içindeki son kullanılan aracın adını taşır; sırası ise değişmez. */
  const pick = async (group: number, name: string): Promise<void> => {
    const b = page.locator('.quickbar > .slot > .tool').nth(group)
    await b.click()
    if (!await fly.count()) await b.click()
    await fly.getByText(name, { exact: true }).click()
  }
  const drag = async (a: [number, number], b: [number, number]): Promise<void> => {
    await page.mouse.move(...await at(...a)); await page.mouse.down(); await page.mouse.move(...await at(...b), { steps: 5 }); await page.mouse.up()
  }
  const click = async (x: number, y: number): Promise<void> => page.mouse.click(...await at(x, y))
  const settled = (): Promise<void> => page.waitForTimeout(350)

  await pick(4, 'Çarpı işareti'); await click(0.2, 0.25)
  await pick(4, 'Onay işareti'); await click(0.25, 0.25)
  await pick(4, 'Nokta'); await click(0.3, 0.25)
  await pick(4, 'Daire içine al'); await drag([0.12, 0.125], [0.36, 0.175])
  await pick(4, 'Üstüne çizgi çek'); await drag([0.35, 0.25], [0.5, 0.25])

  await pick(3, 'Metin açıklaması'); await drag([0.4, 0.17], [0.6, 0.22])
  await page.getByLabel('Metin', { exact: true }).fill('Bu ölçü İğdır’da değişti')
  await page.getByLabel('Metin', { exact: true }).press('Control+Enter')
  await page.getByLabel('Metin', { exact: true }).waitFor({ state: 'detached' })
  await pick(3, 'Bulut'); await drag([0.2, 0.32], [0.42, 0.42])
  await pick(3, 'Çokgen')
  for (const p of [[0.5, 0.33], [0.6, 0.33], [0.55, 0.42], [0.5, 0.33]] as const) await click(p[0], p[1])
  await pick(3, 'Bağlı çizgiler')
  for (const p of [[0.65, 0.42], [0.7, 0.33], [0.75, 0.42]] as const) await click(p[0], p[1])
  await page.keyboard.press('Enter')

  await pick(1, 'Metin yorumu'); await click(0.62, 0.12)
  await page.getByLabel('Metin', { exact: true }).fill('Kontrol edildi')
  await pick(1, 'Seçili metni değiştir')
  await page.locator('[data-page="0"] .text i').last().dblclick()
  await page.getByLabel('Not yazısı').fill('İkinci')
  await page.screenshot({ path: `${shots}/metin-degistir.png` })
  await button('Ekle', true).click()
  await page.getByLabel('Not yazısı').waitFor({ state: 'detached' })
  await pick(1, 'Araya metin ekle')
  const word = (await page.locator('[data-page="0"] .text i').first().boundingBox())!
  await page.mouse.click(word.x + word.width * 0.4, word.y + word.height / 2)
  await page.getByLabel('Not yazısı').fill('en')
  await button('Ekle', true).click()
  await page.getByLabel('Not yazısı').waitFor({ state: 'detached' })
  await pick(1, 'Dosya iliştir')
  await answers({ open: f }); await click(0.85, 0.3)
  await settled()

  await pick(3, 'Serbest çizim')
  await button('Renk', true).click(); await fly.getByText('Yeşil').click()
  await button('Çizgi kalınlığı', true).click()
  await page.screenshot({ path: `${shots}/kalinlik.png` })
  await fly.getByText('Kalın').click()
  await drag([0.2, 0.5], [0.7, 0.5])
  await button('Silgi').click()
  await drag([0.45, 0.47], [0.45, 0.53])
  await settled()
  await page.screenshot({ path: `${shots}/araclar.png` })
  // Silinen çizgi, sayfa yeniden çizilince ekrandan kalkar.
  const green = () => page.locator('[data-page="0"] canvas').evaluate((c: HTMLCanvasElement) => [0.3, 0.45, 0.6].map((x) => { const [r, g, b] = c.getContext('2d')!.getImageData(Math.round(c.width * x), Math.round(c.height * 0.5), 1, 1).data; return g > r + 40 && g > b + 20 }))
  await expect.poll(green).toEqual([true, false, true])
  await page.keyboard.press('Escape')
  await expect.poll(() => notes().count()).toBe(15)

  // Raptiye kapalıyken araç bir kez kullanılır.
  await pick(4, 'Onay işareti')
  await button('Aracı açık tut').click()
  await click(0.8, 0.5)
  await expect.poll(() => notes().count()).toBe(16)

  // İliştirilen dosya karttan açılır.
  await page.mouse.click(...await at(0.85, 0.3))
  await page.locator('.note-card').getByText('Aç', { exact: true }).click()
  await expect.poll(() => page.locator('.tab').count()).toBe(2)
  await page.locator('.tab').first().click()
  await drawn(0)
  await button('Kaydet', true).click()
  await page.getByText('Kaydedildi', { exact: true }).waitFor()
  const count = (await kinds(f)).reduce<Record<string, number>>((m, k) => ({ ...m, [k]: (m[k] ?? 0) + 1 }), {})
  expect(count).toEqual({ '/Stamp': 5, '/Line': 1, '/FreeText': 2, '/Polygon': 2, '/PolyLine': 1, '/Caret': 2, '/StrikeOut': 1, '/FileAttachment': 1, '/Ink': 1 })
})
