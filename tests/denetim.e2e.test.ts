import { readFile, writeFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { PDFDocument } from '@cantoo/pdf-lib'
import { makePdf } from './fixtures'
import { answers, app, button, dir, drawn, file, launch, openDoc, page, tool, values } from './harness'

type Api = { medpdf: { openPaths(p: string[]): Promise<{ doc: { id: string } }[]>; edit(id: string, e: unknown): Promise<unknown>; save(id: string, as: boolean): Promise<unknown> } }
type Test = { medpdfTest: { docs: Map<string, { engine: { call: unknown } }>; preparePrint(d: unknown): Promise<unknown> } }
const edit = (id: string, e: unknown): Promise<unknown> => page.evaluate(([i, x]) => (window as never as Api).medpdf.edit(i as string, x), [id, e] as const)
const save = (id: string): Promise<unknown> => page.evaluate((i) => (window as never as Api).medpdf.save(i, false), id)
const open = (): Promise<number> => app.evaluate(() => (globalThis as never as Test).medpdfTest.docs.size)

test('aynı dosya iki sekmede açılmaz; dışarıda değişen dosyanın üzerine sorulmadan yazılmaz', async () => {
  const src = await file('Belge.pdf', await makePdf({ pages: ['Bir', 'Iki'] }))
  await launch()
  const ids = await page.evaluate(async (p) => (await (window as never as Api).medpdf.openPaths(p)).map((r) => r.doc.id), [src, src, ...(process.platform === 'linux' ? [] : [src.toUpperCase()])])
  expect(new Set(ids).size).toBe(1)
  await edit(ids[0], { type: 'delete', pages: [1] })
  const other = await makePdf({ pages: ['Baskasinin surumu'] })
  await writeFile(src, other)
  await answers({ box: 2 })
  expect(await save(ids[0])).toBeNull()
  expect(Buffer.compare(await readFile(src), Buffer.from(other))).toBe(0)
  await answers({ box: 1 })
  expect(await save(ids[0])).toMatchObject({ dirty: false })
  expect((await PDFDocument.load(await readFile(src))).getPageCount()).toBe(1)
  await edit(ids[0], { type: 'rotate', pages: [0], by: 90 })
  await answers({ box: 2 }) // kendi kaydımız dış değişiklik sayılmaz
  expect(await save(ids[0])).toMatchObject({ dirty: false })
})

test('kapanışta birinde vazgeçilirse hiçbir belge kapanmaz', async () => {
  const [a, b] = [await file('a.pdf', await makePdf({ pages: ['A', 'A2'] })), await file('b.pdf', await makePdf({ pages: ['B', 'B2'] }))]
  await launch()
  for (const p of [a, b]) await edit(await openDoc(p), { type: 'delete', pages: [1] })
  await app.evaluate(({ dialog, BrowserWindow }) => {
    let n = 0
    dialog.showMessageBox = (async () => { (globalThis as never as { asked: number }).asked = ++n; return { response: n === 1 ? 1 : 2 } }) as never
    BrowserWindow.getAllWindows()[0].close(); BrowserWindow.getAllWindows()[0].close()
  })
  await expect.poll(() => app.evaluate(() => (globalThis as never as { asked: number }).asked)).toBe(2)
  await new Promise((r) => setTimeout(r, 300))
  expect(await app.evaluate(() => (globalThis as never as { asked: number }).asked)).toBe(2)
  expect(await open()).toBe(2)
})

test('silinen sayfa dışarı verilen kopyada kalmaz; çizilemeyen sayfa boş yazdırılmaz', async () => {
  const original = await makePdf({ pages: ['Gizli', 'Acik'], compress: false })
  await launch()
  const id = await openDoc(await file('a.pdf', original))
  await edit(id, { type: 'delete', pages: [0] })
  const out = `${dir}/adli.pdf`
  await answers({ save: out })
  await tool('autoName', id, values('autoName'))
  const bytes = await readFile(out)
  expect(bytes.length).toBeGreaterThan(200)
  expect(bytes.subarray(0, original.length).equals(Buffer.from(original))).toBe(false)
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1)
  const failed = await app.evaluate(async (_, i) => {
    const { docs, preparePrint } = (globalThis as never as Test).medpdfTest
    const d = docs.get(i)!
    d.engine.call = () => Promise.reject(new Error('çizilemedi'))
    return preparePrint(d).then(() => '', (e: Error) => e.message)
  }, id)
  expect(failed).toMatch(/yazdırma durduruldu/)
})

test('klavyeyle: sayfada yer seçilir, pencere kapanınca odak döner, sayfa yer değiştirir', async () => {
  await launch(await file('a.pdf', await makePdf({ pages: ['Bir', 'Iki', 'Uc'] })))
  await drawn(0)
  await button('Araçlar', true).first().click()
  await page.keyboard.press('Escape')
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent?.trim() || document.activeElement?.getAttribute('aria-label'))).toMatch(/Araçlar/)
  await button('Araçlar', true).first().click()
  await page.locator('.modal .tool-card').filter({ hasText: 'Kalıcı karart' }).first().click()
  await page.locator('.placement:focus').waitFor()
  for (const k of ['ArrowLeft', 'ArrowUp', 'Shift+ArrowRight']) await page.keyboard.press(k)
  await page.locator('.placement i').waitFor()
  await page.keyboard.press('Enter')
  await button('Kalıcı olarak karart').click()
  await page.getByText(/karartıldı/).first().waitFor()
  await button(/^1\. sayfayı arkaya al/).click()
  await expect.poll(() => page.locator('[data-page="1"]').first().isVisible()).toBe(true)
  await button(/öne al/).waitFor()
})

test('belgenin sonunda uzaklaştırınca aynı sayfada kalınır', async () => {
  await launch(await file('uzun.pdf', await makePdf({ pages: Array.from({ length: 60 }, (_, i) => `Sayfa ${i + 1}`) })))
  await drawn(0)
  await page.locator('[aria-label="Belge sayfaları"]').first().focus()
  await page.keyboard.press('End')
  await drawn(59)
  const seen = (): Promise<number> => page.evaluate(() => { const m = innerHeight / 2; return Number([...document.querySelectorAll<HTMLElement>('[data-page]')].map((e) => ({ n: e.dataset.page, r: e.getBoundingClientRect() })).sort((a, b) => Math.abs((a.r.top + a.r.bottom) / 2 - m) - Math.abs((b.r.top + b.r.bottom) / 2 - m))[0].n) })
  for (let i = 0; i < 3; i++) { await button('Uzaklaştır').click(); await page.waitForTimeout(150); expect(await seen()).toBeGreaterThan(55) }
})
