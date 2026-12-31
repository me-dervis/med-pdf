import { expect, test } from 'vitest'
import { layered, makePdf } from './fixtures'
import { button, drawn, file, launch, openDoc, page, shots } from './harness'

const start = async (name: string): Promise<void> => {
  await button('Araçlar', true).click()
  await page.getByLabel('Araç ara').fill(name)
  await page.locator('.tool-card').filter({ has: page.getByText(name, { exact: true }) }).click()
}
const spot = async (x: number, y: number) => { const b = (await page.locator('[data-page="0"]').boundingBox())!; const k = b.width / 595; return [b.x + x * k, b.y + y * k] as const }

test('ölçülür, ölçek bilinen uzunluktan ayarlanır, belgeye not olur', async () => {
  const a = await file('plan.pdf', await makePdf({ pages: ['Plan'] }))
  await launch(a)
  await drawn(0)
  const id = await openDoc(a)
  await start('Ölç')
  const bar = page.locator('.measure-bar')
  await bar.waitFor()
  await page.mouse.click(...await spot(100, 200))
  await page.keyboard.down('Shift')
  await page.mouse.move(...await spot(300, 204))
  await page.mouse.click(...await spot(300, 204))
  await page.keyboard.up('Shift')
  await bar.locator('output').getByText(/^70,\d+ mm$/).waitFor()
  await bar.locator('select').selectOption('m')
  await bar.getByLabel('Gerçeği').fill('10')
  await button('Ölçeği ayarla').click()
  await expect.poll(() => bar.locator('output').innerText()).toBe('10 m')
  await bar.getByRole('button', { name: 'Alan' }).click()
  for (const [x, y] of [[100, 200], [300, 200], [300, 260], [100, 260]]) await page.mouse.click(...await spot(x, y))
  await page.keyboard.press('Enter')
  await expect.poll(async () => { const m = /^([\d,]+) m², çevre ([\d,]+) m$/.exec(await bar.locator('output').innerText()); return m ? m.slice(1).map((v) => Math.round(Number(v.replace(',', '.')))) : null }).toEqual([30, 26])
  await page.screenshot({ path: `${shots}/olcme.png` })
  await button('Not olarak ekle').click()
  await expect.poll(() => page.evaluate(async (d) => (await (window as never as { medpdf: { marks(id: string, p: number): Promise<{ notes: { kind: string; text: string }[] }> } }).medpdf.marks(d, 0)).notes.map((n) => `${n.kind}: ${n.text}`), id)).toEqual(['shape: 10 m', 'text: 10 m', expect.stringMatching(/^shape: (30|29,9)/), expect.stringMatching(/^text: (30|29,9)/)])
  await page.keyboard.press('Escape')
  await bar.waitFor({ state: 'detached' })
  await page.waitForTimeout(600)
  await page.screenshot({ path: `${shots}/olcme-not.png` })
}, 60_000)

test('cetvel, ızgara, kılavuz ve imleç yeri; katman gizlenir', async () => {
  await launch(await file('kat.pdf', await layered()))
  await page.locator('[data-page="0"] canvas').waitFor()
  await start('Cetvel, ızgara ve kılavuz')
  await page.getByLabel('Izgara', { exact: true }).check()
  await button('Bu sayfaya ekle').click()
  await page.locator('.guide.x').waitFor()
  const r = (await page.locator('.ruler').first().boundingBox())!
  const p = (await page.locator('[data-page="0"]').boundingBox())!
  await page.mouse.move(p.x + 200, r.y + 8); await page.mouse.down(); await page.mouse.move(p.x + 200, p.y + 100); await page.mouse.move(p.x + 200, p.y + 120); await page.mouse.up()
  await page.locator('.guide.y').waitFor()
  await page.mouse.move(p.x + 60, p.y + 60)
  await page.locator('.cursor-place').getByText(/^Sayfa 1: sağa [\d,]+ mm, aşağı [\d,]+ mm$/).waitFor()
  await page.screenshot({ path: `${shots}/cetvel.png` })
  await start('Katmanlar')
  const box = page.getByLabel('Duvarlar')
  await expect.poll(() => box.isChecked()).toBe(true)
  await page.screenshot({ path: `${shots}/katmanlar.png` })
  const inked = () => page.evaluate(() => { const c = document.querySelector<HTMLCanvasElement>('[data-page="0"] canvas')!; const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 80) n++; return n })
  await expect.poll(inked).toBeGreaterThan(50)
  await box.click()
  await expect.poll(inked).toBe(0)
  await page.keyboard.press('Control+z')
  await expect.poll(inked).toBeGreaterThan(50)
  await expect.poll(() => box.isChecked()).toBe(true)
  // Yavaş bilgisayar: önceki değişikliğin katman listesi, yeni tıklamadan sonra gelirse kutuyu geri çevirmemeli.
  await page.evaluate(() => {
    const own = window.fetch.bind(window), late: Record<string, number> = { 'tool:run': 600, 'doc:drawing': 350 }
    window.fetch = async (u, o) => { const r = await own(u, o), ms = late[new Headers(o?.headers).get('kanal') ?? '']; if (ms) await new Promise((d) => setTimeout(d, ms)); return r }
  })
  for (const on of [false, true, false, true]) { await box.click(); await (on ? expect.poll(inked).toBeGreaterThan(50) : expect.poll(inked).toBe(0)) }
}, 60_000)
