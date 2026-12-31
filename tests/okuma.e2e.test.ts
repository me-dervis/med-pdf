import { PDFDocument } from '@cantoo/pdf-lib'
import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { button, drawn, file, launch, openDoc, page, shots } from './harness'

const pick = async (name: string): Promise<void> => {
  await button('Araçlar', true).click()
  await page.getByLabel('Araç ara').fill(name)
  // Adı birebir tutan kart: açıklamasında aynı söz geçen başka bir araç çalışmasın.
  await page.locator('.tool-card').filter({ has: page.getByText(name, { exact: true }) }).click()
}
const shot = (n: string) => page.screenshot({ path: `${shots}/${n}.png` })

test('düz metin, büyüteç, alana yakınlaşma, döndürme, iki görünüm, kaydırma, belge renkleri', async () => {
  await launch(await file('a.pdf', await makePdf({ pages: Array.from({ length: 8 }, (_, i) => `Sayfa metni ${i + 1}`) })))
  await drawn(0)
  await pick('Düz metin görünümü')
  await page.locator('.reflow-text').getByText('Sayfa metni 1').waitFor()
  await page.locator('.reflow').getByRole('button', { name: 'Sonraki sayfa' }).click()
  await page.locator('.reflow-text').getByText('Sayfa metni 2').waitFor()
  await shot('duz-metin')
  await button('Sayfa görünümüne dön').click()
  await expect.poll(() => page.getByLabel('Sayfa numarası').inputValue()).toBe('2')

  await pick('Büyüteç')
  const p = (await page.locator('[data-page="1"]').boundingBox())!
  const dark = (): Promise<number> => page.locator('.lens').evaluate((c: HTMLCanvasElement) => { const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 90) n++; return n }, undefined, { timeout: 500 }).catch(() => 0)
  // Büyüteç fareyi izler; yoğun bilgisayarda ilk hareket o hazır olmadan geçebilir.
  let step = 0
  await expect.poll(async () => { await page.mouse.move(p.x + 200 + (step++ % 2), p.y + 130); await page.waitForTimeout(200); return dark() }, { timeout: 8000 }).toBeGreaterThan(200)
  await shot('buyutec')
  await page.keyboard.press('Escape')
  await page.locator('.lens').waitFor({ state: 'detached' })

  await pick('Alana yakınlaş')
  const q = (await page.locator('[data-page="1"]').boundingBox())!
  // Sayfanın ekrandaki boyu pencereye göre değişir; alan yazının başından seçilir.
  const w = (await page.locator('[data-page="1"] .text span').first().boundingBox())!
  await page.mouse.move(w.x - 10, w.y - 10); await page.mouse.down(); await page.mouse.move(w.x + q.width * 0.3, w.y + 70, { steps: 4 }); await page.mouse.up()
  await expect.poll(async () => Number((await page.locator('.zoom').textContent())!.replace(/\D/g, ''))).toBeGreaterThan(200)
  await page.waitForTimeout(500)
  await shot('alana-yakin')
  const run = (await page.locator('[data-page="1"] .text span').first().boundingBox())!
  const v = (await page.locator('.viewer').boundingBox())!
  expect(run.x).toBeGreaterThan(v.x - 5); expect(run.y).toBeGreaterThan(v.y); expect(run.y + run.height).toBeLessThan(v.y + v.height)
  await button('Genişliğe sığdır').click()

  await pick('Görünümü döndür')
  await page.waitForTimeout(500)
  const r = (await page.locator('[data-page="1"]').boundingBox())!
  expect(r.width).toBeGreaterThan(r.height)
  expect(r.x).toBeGreaterThan(v.x)
  await shot('donuk')
  for (let i = 0; i < 3; i++) await pick('Görünümü döndür')
  await expect.poll(async () => { const b = (await page.locator('[data-page]').first().boundingBox())!; return b.height > b.width }).toBe(true)
  await pick('Yan yana iki görünüm')
  await expect.poll(() => page.locator('.viewer').count()).toBe(2)
  await page.waitForTimeout(500)
  await shot('iki-gorunum')
  for (const v of await page.locator('.viewer').all()) expect(await v.evaluate((e) => e.scrollHeight > e.clientHeight * 2)).toBe(true)
  await button('İkinci görünümü kapat').click()

  const top = () => page.locator('.viewer').evaluate((e) => e.scrollTop)
  const before = await top()
  await pick('Kendiliğinden kaydır')
  await shot('kaydirma')
  await expect.poll(top).toBeGreaterThan(before + 15)
  await button('Durdur').click()
  const stopped = await top()
  await page.waitForTimeout(250)
  expect(Math.abs(await top() - stopped)).toBeLessThan(2)

  await button('Menü').click()
  await page.getByRole('menuitem', { name: 'Tercihler' }).click()
  await page.getByLabel('Belge renkleri').selectOption('contrast')
  await button('Kaydet', true).last().click()
  await page.locator('.papered').waitFor()
  await page.waitForTimeout(400)
  await shot('belge-renkleri')
}, 60_000)

test('sesli okuma paragrafları sırayla okur ve sayfada gösterir', async () => {
  await launch(await file('a.pdf', await makePdf({ pages: ['Birinci cumle', 'Ikinci cumle'] })))
  await drawn(0)
  // Gerçek ses çalınmaz; konuşulan metin toplanır.
  await page.evaluate(() => {
    const w = window as never as { said: string[] }
    w.said = []
    // Ses motoru test tarayıcısında olmayabilir ya da gerçekten konuşabilir.
    Object.defineProperty(window, 'speechSynthesis', { value: Object.assign(new EventTarget(), { cancel() {} }) })
    speechSynthesis.getVoices = () => [{ voiceURI: 'tr', name: 'Microsoft Deneme', lang: 'tr-TR', default: true, localService: true }] as SpeechSynthesisVoice[]
    window.SpeechSynthesisUtterance = class { onend?: () => void; constructor(public text: string) {} } as never
    speechSynthesis.speak = (u) => { w.said.push(u.text); setTimeout(() => (u as never as { onend(): void }).onend(), 400) }
  })
  await pick('Sesli oku')
  await page.locator('.spoken').first().waitFor()
  expect(await page.locator('.viewer').count()).toBe(1)
  await shot('sesli-okuma')
  await page.getByText('Belgenin sonu').waitFor()
  expect(await page.evaluate(() => (window as never as { said: string[] }).said)).toEqual(['Birinci cumle', 'Ikinci cumle'])
  await button('Sesli okumayı kapat').click()
  await page.locator('.speech').waitFor({ state: 'detached' })
})

test('harfleri tek tek yazılmış belgede sözcükler bütün kalır, ayrı sütunlar birleşmez', async () => {
  const pdf = await PDFDocument.create()
  const p = pdf.addPage([400, 200]), font = await pdf.embedFont('Helvetica')
  // Tarayıcıların bastığı gibi: her harf ayrı, araları bir üst tam sayıya yuvarlanmış.
  const put = (s: string, x: number, y: number): void => { for (const c of s) { p.drawText(c, { x, y, size: 16, font }); x += Math.ceil(font.widthOfTextAtSize(c, 16)) } }
  put('Merhaba guzel dunya', 20, 150); put('Ikinci satir', 20, 126); put('sutun', 300, 150)
  await launch()
  const id = await openDoc(await file('harf-harf.pdf', Buffer.from(await pdf.save())))
  const said = await page.evaluate((d) => (window as never as { medpdf: { text(d: string, n: number): Promise<{ text: string }[]> } }).medpdf.text(d, 0), id)
  expect(said.map((r) => r.text.trim())).toEqual(['Merhaba guzel dunya', 'Ikinci satir', 'sutun'])
})
