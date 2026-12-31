import { readFile } from 'node:fs/promises'
import { PDFDocument, PDFName, type PDFDict } from '@cantoo/pdf-lib'
import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { host, button, dir, drawn, file, killApp, launch, page, shots } from './harness'

const menu = async (...names: string[]): Promise<void> => {
  await button('Menü', true).click()
  for (const n of names) await page.locator('.menu').last().locator('button').filter({ hasText: n }).first().click()
}
const box = (i: number) => page.locator(`[data-page="${i}"]`).boundingBox()
const now = () => page.getByLabel('Sayfa numarası').inputValue()
const ten = (): Promise<Uint8Array> => makePdf({ pages: Array.from({ length: 10 }, (_, i) => `Sayfa no ${i + 1}`) })

test('menü, düzenler, önceki görünüm, okuma modu ve tam ekran', async () => {
  await launch(await file('on.pdf', await ten()))
  await drawn(0)
  await button('Menü', true).click()
  await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(150)
  await page.getByText('Sayfa düzeni').hover()
  await page.locator('.menu .menu').waitFor()
  await page.screenshot({ path: `${shots}/menu.png` })
  await page.keyboard.press('Escape')
  await page.locator('.menu').waitFor({ state: 'detached' })

  await menu('Sayfa düzeni', 'İki sayfa')
  await expect.poll(async () => (await box(1))!.y - (await box(0))!.y).toBe(0)
  const [a, b] = [(await box(0))!, (await box(1))!]
  expect(b.x - (a.x + a.width)).toBeCloseTo(6, 0)
  await menu('Sayfa düzeni', 'Kapaklı')
  await expect.poll(async () => (await box(1))!.y > (await box(0))!.y).toBe(true)
  expect((await box(2))!.y).toBe((await box(1))!.y)
  await menu('Yakınlık', 'Sayfaya sığdır')
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${shots}/kapakli.png` })
  expect((await box(0))!.height).toBeLessThan((await page.locator('.viewer').boundingBox())!.height)

  await page.getByLabel('Sayfa numarası').fill('7')
  await page.keyboard.press('Enter')
  await expect.poll(now).toBe('7')
  await menu('Sayfa düzeni', 'Tek sayfa')
  await expect.poll(now).toBe('7') // düzen değişince sayfa kaybolmaz
  await page.keyboard.press('Alt+ArrowLeft')
  await expect.poll(now).toBe('1')
  await page.keyboard.press('Alt+ArrowRight')
  await expect.poll(now).toBe('7')

  await menu('Okuma modu')
  await page.locator('.toolbar').waitFor({ state: 'detached' })
  expect(await page.locator('.quickbar, .sidebar').count()).toBe(0)
  await page.keyboard.press('Escape')
  await page.locator('.toolbar').waitFor()

  await expect.poll(now).toBe('7')
  await page.keyboard.press('F11')
  await page.locator('.titlebar').waitFor({ state: 'detached' })
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${shots}/tam-ekran.png` })
  const [p, v] = [(await box(7))!, (await page.locator('.viewer').boundingBox())!]
  expect(Math.abs(p.y + p.height / 2 - v.y - v.height / 2)).toBeLessThan(2)
  await page.locator('.present-cover').click()
  await page.locator('.present-cover').click({ button: 'right' })
  await page.keyboard.press('PageUp')
  await page.keyboard.press('Escape')
  await expect.poll(now).toBe('7')
})

test('yinele, belge özellikleri, not yazarı, son dosyalar ve son oturum', async () => {
  const f = await file('rapor.pdf', await ten())
  await launch(f)
  await drawn(0)
  await button('1. sayfayı sil').click()
  await expect.poll(() => page.locator('.thumbs li').count()).toBe(9)
  await button('Geri al').click()
  await expect.poll(() => page.locator('.thumbs li').count()).toBe(10)
  await page.keyboard.press('Control+y')
  await expect.poll(() => page.locator('.thumbs li').count()).toBe(9)
  await page.keyboard.press('Control+z')
  await expect.poll(() => page.locator('.thumbs li').count()).toBe(10)
  await button('1. sayfayı sağa döndür').click()
  await expect.poll(() => button('Yinele', true).isDisabled()).toBe(true) // yeni değişiklik yinelemeyi bitirir

  await menu('Belge özellikleri')
  await page.getByText('210 x 297 mm').or(page.getByText('297 x 210 mm')).waitFor()
  await page.getByText('Deneme belgesi').waitFor()
  await page.screenshot({ path: `${shots}/ozellikler.png` })
  await button('Kapat', true).click()

  await menu('Tercihler')
  await page.getByLabel('Notlarda görünen ad').fill('Ayşe Işık')
  await page.getByLabel('Son oturumu aç').check()
  await page.getByLabel('Belge açılırken yakınlık').selectOption('page')
  await page.screenshot({ path: `${shots}/tercihler.png` })
  await page.locator('.preferences').getByRole('button', { name: 'Kaydet' }).click()
  await page.locator('.preferences').waitFor({ state: 'detached' })
  await button('Yapışkan not').click()
  await page.locator('[data-page="0"] .surface').click({ position: { x: 200, y: 200 } })
  await page.getByLabel('Not yazısı').fill('Bak')
  await button('Ekle', true).click()
  await page.getByLabel('Not yazısı').waitFor({ state: 'detached' })
  await page.getByLabel('Sayfa numarası').fill('6')
  await page.keyboard.press('Enter')
  await button('Kaydet', true).click()
  await page.getByText('Kaydedildi', { exact: true }).waitFor()
  const note = (await PDFDocument.load(await readFile(f))).getPage(0).node.Annots()!.lookup(0) as PDFDict
  expect((note.lookup(PDFName.of('T')) as never as { decodeText(): string }).decodeText()).toBe('Ayşe Işık')
  // Sayfa ve oturum, işler durulunca diske yazılır.
  await expect.poll(async () => { const j = JSON.parse(await readFile(`${dir}/user/tercihler.json`, 'utf8')); return [j.recent[0]?.page, j.session.length] }, { timeout: 8000 }).toEqual([5, 1])

  await killApp()
  await launch()
  await expect.poll(() => page.locator('.tab').count()).toBe(1)
  await expect.poll(now).toBe('6')
  // Yavaş bilgisayarda tarayıcı boyutu geç bildirir; sayfa onu beklemez, bu arada kaldığı yer de silinmez.
  await page.addInitScript(() => { const R = window.ResizeObserver; window.ResizeObserver = class extends R { override observe(e: Element): void { setTimeout(() => super.observe(e), 4000) } } })
  await page.reload()
  await page.locator('.tab').waitFor()
  await expect.poll(now).toBe('6')
  await page.waitForTimeout(1800)
  expect(JSON.parse(await readFile(`${dir}/user/tercihler.json`, 'utf8')).recent[0].page).toBe(5)
  await button('Başlangıç').click()
  await page.locator('.recent button').filter({ hasText: 'rapor.pdf' }).waitFor()
  await page.waitForTimeout(200)
  await page.screenshot({ path: `${shots}/baslangic.png` })
  await page.locator('.recent button').first().click()
  await drawn(5)
  await host('size', 720, 480)
  await button('Menü', true).click()
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${shots}/kucuk-menu.png` })
  const last = (await page.locator('.menu button').last().boundingBox())!
  expect(last.y + last.height).toBeLessThanOrEqual(await page.evaluate(() => innerHeight)) // en küçük pencerede de Çık görünür
  await page.keyboard.press('Escape')
  await menu('Son dosyalar', 'Listeyi temizle')
  await button('Menü', true).click()
  await expect.poll(() => page.locator('.menu button').filter({ hasText: 'Son dosyalar' }).isDisabled()).toBe(true)
})

test('güncelleme penceresi, kendiliğinden güncelleme kapalıyken bunu söyler', async () => {
  await launch()
  await button('Güncelleme', true).click()
  await page.getByText('Güncelleme kaynağı tanımlı değil').waitFor() // açılış durumu okundu
  await host('send', 'update:state', { phase: 'current' })
  await page.getByText('Yeni sürüm çıkınca kendiliğinden indirilir.').waitFor()
  await button('Kapat', true).last().click()

  await menu('Tercihler')
  await page.getByLabel('Güncellemeleri kendiliğinden indir').uncheck()
  await button('Kaydet', true).click()
  await page.locator('.preferences').waitFor({ state: 'detached' })
  await button('Güncelleme', true).click()
  await page.getByText('Kendiliğinden güncelleme kapalı').waitFor()
  expect(await page.getByText('kendiliğinden indirilir').count()).toBe(0)
  await page.screenshot({ path: `${shots}/guncelleme-kapali.png` })
})

test('güncelleme hazır olunca tek düğmeyle kurulur, sürerken yapılacak iş kalmaz', async () => {
  await launch()
  await button('Güncelleme').waitFor()
  await expect.poll(async () => { await host('send', 'update:state', { phase: 'ready', version: '9.9.9', notes: 'Deneme notu' }); return button('9.9.9 hazır').count() }).toBe(1)
  await button('9.9.9 hazır').click()
  await button('Şimdi güncelle').waitFor()
  expect(await page.getByText('sürükle').count()).toBe(0)
  await page.screenshot({ path: `${shots}/guncelleme-hazir.png` })
  await host('send', 'update:state', { phase: 'installing', version: '9.9.9', notes: '' })
  await page.getByText('Bir şey yapman gerekmiyor').waitFor()
  expect(await button('Şimdi güncelle').count()).toBe(0)
})

test('güncelleme alınamazsa ya da paketle kuruluysa indirme sayfası açılabilir; kapalıyken "Çıkarken kur" denmez', async () => {
  await launch()
  await button('Güncelleme', true).click()
  await page.getByText('Güncelleme kaynağı tanımlı değil').waitFor()
  await host('send', 'update:state', { phase: 'error', message: 'Güncelleme başlatılamadı.' })
  await button('İndirme sayfasını aç').waitFor()
  await host('send', 'update:state', { phase: 'available', version: '9.9.9', notes: 'Not' })
  await page.getByText('kendini yenileyemez').waitFor()
  await button('İndirme sayfasını aç').click()
  await host('send', 'update:state', { phase: 'ready', version: '9.9.9', notes: '' })
  await button('Çıkarken kur').click()
  await menu('Tercihler')
  await page.getByLabel('Güncellemeleri kendiliğinden indir').uncheck()
  await button('Kaydet', true).click()
  await page.locator('.preferences').waitFor({ state: 'detached' })
  await button('9.9.9 hazır').click()
  await button('Sonra', true).waitFor()
  expect(await button('Çıkarken kur').count()).toBe(0)
})

test('Mac’te uygulama yerinde yenilenemiyorsa ne yapılacağı adım adım yazar', async () => {
  await launch()
  await button('Güncelleme').waitFor()
  // Uygulamanın açılıştaki kendi bildirimi araya girebilir.
  await expect.poll(async () => { await host('send', 'update:state', { phase: 'ready', version: '9.9.9', notes: 'Deneme notu', manual: true }); return button('9.9.9 hazır').count() }).toBe(1)
  await button('9.9.9 hazır').click()
  await page.getByText('MED-PDF simgesini Uygulamalar klasörüne sürükle.').waitFor()
  await button('Kapat ve kur').waitFor()
  await page.screenshot({ path: `${shots}/mac-guncelleme.png` })
  await button('Sonra').click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
})

test('sekmeler sığmayınca kayar; etkin sekme görünür, pencere düğmelerine binmez; Bul kutusu dar pencerede açıkta kalır', async () => {
  const list: string[] = []
  for (let i = 1; i <= 16; i++) list.push(await file(`uzun adlı belge ${i}.pdf`, await makePdf({ pages: ['Bir'] })))
  await launch(...list)
  await expect.poll(() => page.locator('.tab').count()).toBe(16)
  /** Etkin sekmenin iki düğmesi de tıklanabilir mi; başlıktaki hiçbir düğme pencere düğmelerine ve birbirine biniyor mu. */
  const look = () => page.evaluate(() => {
    const r = (e: Element) => e.getBoundingClientRect()
    const nav = r(document.querySelector('.tabs')!), box = document.querySelector('.caption'), caption = box ? r(box) : { left: innerWidth }, theme = r(document.querySelector('.theme-button')!), update = r(document.querySelector('.theme-button + .update-button')!)
    const free = [...document.querySelectorAll('.tab.on button')].every((b) => { const q = r(b); return b.contains(document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2)) })
    return { free, order: nav.right <= theme.left && theme.right <= update.left && update.right <= caption.left, wide: document.documentElement.scrollWidth <= innerWidth }
  })
  const good = { free: true, order: true, wide: true }
  for (const [w, h] of [[1280, 860], [720, 480]]) {
    await host('size', w, h)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(w)
    for (const i of [0, 8, 15]) {
      await page.locator('.tab-name').nth(i).focus()
      await page.keyboard.press('Enter')
      await expect.poll(look).toEqual(good)
    }
    await drawn(0)
    for (const theme of ['dark', 'light']) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
      await page.waitForTimeout(300)
      await page.screenshot({ path: `${shots}/sekmeler-${w}-${theme}.png` })
    }
  }
  // Tekerlek şeridi kaydırır.
  const nav = (await page.locator('.tabs').boundingBox())!
  await page.mouse.move(nav.x + nav.width / 2, nav.y + nav.height / 2)
  await page.mouse.wheel(0, -5000)
  await expect.poll(() => page.locator('.tabs').evaluate((e) => e.scrollLeft)).toBe(0)
  // Son sekme kendi düğmesiyle kapanır.
  await page.locator('.tab-name').last().focus()
  await page.locator('.tab-close').last().click()
  await expect.poll(() => page.locator('.tab').count()).toBe(15)
  await expect.poll(look).toEqual(good)

  await page.keyboard.press('Control+f')
  await page.getByLabel('Belgede ara', { exact: true }).fill('Bir')
  await page.keyboard.press('Enter')
  await page.locator('.find output').getByText('1 / 1').waitFor()
  for (const open of [false, true]) {
    if (open) await button('Arama seçenekleri').click()
    const [bar, find, center] = await Promise.all(['.quickbar', '.find', '.center'].map((s) => page.locator(s).boundingBox()))
    expect(find!.x).toBeGreaterThanOrEqual(bar!.x + bar!.width)
    expect(find!.x + find!.width).toBeLessThanOrEqual(center!.x + center!.width)
    await page.screenshot({ path: `${shots}/bul-720-${open ? 'secenek' : 'kutu'}.png` })
  }
}, 90_000)
