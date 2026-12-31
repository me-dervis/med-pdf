import { expect, test } from 'vitest'
import { newDocument } from '../src/engine/appearance'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { beginText, endText, popGraphicsState, pushGraphicsState, setFontAndSize, setLineWidth, setTextMatrix, showText } from '@cantoo/pdf-lib'
import { modelOf, outLines, plainText } from '../src/shared/edit-model'
import type { EditBlock, EditPage, Rect } from '../src/shared/types'
import { imagesToPdf } from '../src/worker/jobs'
import { png } from '../src/worker/layout'
import { PNG } from './fixtures'
import { answers, asked, BRIDGE, button, drawn, file, host, launch, openDoc, page, shots, tool, values } from './harness'

const engine = async (): Promise<Awaited<ReturnType<typeof loadPdfium>>> => loadPdfium(await readFile(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm')))
async function letter(): Promise<Uint8Array> {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  p.drawText('Kira Sözleşmesi', { x: 70, y: 760, size: 22, font })
  ;['Kiracı her ayın beşinci gününe kadar kira bedelini öder.', 'Ödeme gecikirse sözleşmedeki hükümler uygulanır ve', 'taraflar yazılı olarak bilgilendirilir.'].forEach((t, i) => p.drawText(t, { x: 70, y: 700 - i * 15, size: 12, font }))
  p.drawImage(await doc.embedPng(PNG), { x: 70, y: 480, width: 200, height: 70 })
  return doc.save()
}
const texts = async (path: string): Promise<string[]> => { const d = PdfDocument.open(await engine(), await readFile(path)); return d.editPage(0).blocks.filter((b) => b.kind === 'text').map((b) => plainText(modelOf(b))) }
const ready = (): Promise<void> => page.locator('[data-page="0"] .edit-layer[data-ready="true"]').waitFor()
const save = async (): Promise<void> => { await button('Kaydet', true).first().click(); await page.getByText('Kaydedildi', { exact: true }).waitFor() }

test('PDF Düzenle: yazıyı yerinde değiştirir, biçimler, geri alır, metin ekler, resmi taşır', async () => {
  const f = await file('kira.pdf', await letter())
  await launch(f)
  await drawn(0)
  await answers({})
  await button('PDF Düzenle').click()
  await ready()
  await page.screenshot({ path: `${shots}/duzenle-koyu.png` })
  const box = page.locator('.edit-box.text').filter({ visible: true })
  expect(await box.count()).toBe(2)
  await box.nth(1).click()
  const pad = page.getByRole('textbox', { name: 'Yazıyı düzenle' })
  await pad.waitFor()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Bu cümle sonradan eklendi: ğüşıöç.')
  await page.screenshot({ path: `${shots}/duzenle-yaziyor.png` })
  await page.keyboard.press('Escape')
  await pad.waitFor({ state: 'detached' })
  await ready()
  // Başlığı kalın yap.
  await page.locator('.edit-box.text').first().click()
  await pad.waitFor()
  await page.keyboard.press('Control+a')
  await button('Kalın (Ctrl+B)').click()
  await page.getByLabel('Yazı boyutu', { exact: true }).fill('26')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await pad.waitFor({ state: 'detached' })
  await ready()
  // Boş yere metin ekle.
  await page.getByRole('button', { name: 'Metin', exact: true }).click()
  const sheet = (await page.locator('[data-page="0"]').boundingBox())!
  await page.mouse.click(sheet.x + sheet.width * 0.5, sheet.y + sheet.height * 0.24)
  await pad.waitFor()
  await page.keyboard.type('Yeni eklenen not')
  await page.keyboard.press('Escape')
  // Yeni kutu seçili gelir; ikinci Esc seçimi bırakır.
  await page.locator('.edit-frame').waitFor()
  await page.keyboard.press('Escape')
  await pad.waitFor({ state: 'detached' })
  await ready()
  // Resmi oklarla taşı.
  await page.locator('.edit-box.image').click()
  await page.getByRole('group', { name: /Oklarla taşı/ }).waitFor()
  await page.screenshot({ path: `${shots}/duzenle-resim.png` })
  await page.keyboard.press('Shift+ArrowRight')
  await ready()
  await save()
  expect((await texts(f)).sort()).toEqual(['Kira Sözleşmesi', 'Kiracı her ayın beşinci gününe kadar kira bedelini öder. Ödeme gecikirse sözleşmedeki hükümler uygulanır ve taraflar yazılı olarak bilgilendirilir. Bu cümle sonradan eklendi: ğüşıöç.', 'Yeni eklenen not'].sort())
  const d = PdfDocument.open(await engine(), await readFile(f))
  const blocks = d.editPage(0).blocks
  expect(blocks.find((b) => b.kind === 'image')!.rect.x).toBeCloseTo(80, 0)
  const head = blocks.find((b) => b.kind === 'text' && plainText(modelOf(b)) === 'Kira Sözleşmesi')!.lines[0].runs[0].style
  expect(head.bold).toBe(true)
  expect(head.size).toBeCloseTo(26, 0)
  // Hepsi tek tek geri alınır.
  for (let i = 0; i < 4; i++) { await button('Geri al').first().click(); await ready(); await page.waitForTimeout(150) }
  await save()
  await expect.poll(async () => (await texts(f)).join(' ')).not.toContain('sonradan') // önceki kaydın bildirimi hâlâ ekranda olabilir
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await page.waitForTimeout(400)
  await page.locator('.edit-box.text').first().click()
  await pad.waitFor()
  await page.screenshot({ path: `${shots}/duzenle-acik.png` })
  await button('Bitti', true).click()
  await page.locator('.edit-layer').first().waitFor({ state: 'detached' })
}, 60_000)

test('yeni yazı büyük kutunun altında kalmaz: seçili gelir, sonra da tıklanıp silinebilir', async () => {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  p.drawImage(await doc.embedPng(PNG), { x: 70, y: 400, width: 420, height: 350 })
  p.drawText('Resmin altındaki yazı', { x: 70, y: 300, size: 12, font })
  await launch(await file('ust.pdf', await doc.save()))
  await drawn(0)
  await answers({})
  await button('PDF Düzenle').click()
  await ready()
  const pad = page.getByRole('textbox', { name: 'Yazıyı düzenle' })
  const fresh = page.getByRole('button', { name: 'Metin: Üstteki yazı' })
  const sheet = (await page.locator('[data-page="0"]').boundingBox())!
  const add = async (): Promise<void> => {
    await page.getByRole('button', { name: 'Metin', exact: true }).click()
    await page.mouse.click(sheet.x + sheet.width * 0.4, sheet.y + sheet.height * 0.25)
    await pad.waitFor()
    await page.keyboard.type('Üstteki yazı')
  }
  await add()
  await page.keyboard.press('Escape')
  await page.locator('.edit-frame').waitFor()
  await expect.poll(() => pad.textContent()).toBe('Üstteki yazı')
  await ready()
  await page.screenshot({ path: `${shots}/yeni-yazi-secili.png` })
  await page.keyboard.press('Escape')
  await fresh.click()
  await button('Kutuyu sil').click()
  await fresh.waitFor({ state: 'detached' })
  await expect.poll(() => page.locator('.edit-box').count()).toBe(2)
  await ready()
  // Boş yere tıklanarak bitirilince seçim geri gelmez ama kutu yine üstte durur.
  await add()
  await page.mouse.click(sheet.x + sheet.width * 0.5, sheet.y + sheet.height * 0.9)
  await fresh.waitFor()
  await ready()
  // Yazma alanı, yazı sayfaya gelince hemen ardından kapanır.
  await expect.poll(() => pad.count()).toBe(0)
  await fresh.click()
  await pad.waitFor()
}, 60_000)

test('tablo hücresi tek başına düzenlenir, geri alınır; öteki hücreler değişmez', async () => {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  const cells = [['Ürün', 'Oran', 'Yoğunluk'], ['K-10', '10', '4,507'], ['K-20', '20', '5,284']]
  p.drawText('Çizelge 1. Tablodan daha geniş olan bir başlık satırı', { x: 74, y: 705, size: 11, font })
  // Word gibi: her hücre kenarı ayrı, ince bir dolu dikdörtgen.
  for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) p.drawRectangle({ x: 70 + j * 48, y: 700 - i * 15, width: 48, height: 0.5 })
  for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) p.drawRectangle({ x: 70 + j * 48, y: 685 - i * 15, width: 0.5, height: 15 })
  cells.forEach((r, i) => r.forEach((t, j) => p.drawText(t, { x: 74 + j * 48, y: 689 - i * 15, size: 9, font })))
  const f = await file('tablo.pdf', await doc.save())
  const before = (await texts(f)).sort()
  await launch(f)
  await drawn(0)
  await answers({})
  await button('PDF Düzenle').click()
  await ready()
  expect(await page.locator('.edit-box.text').count()).toBe(10)
  const d = PdfDocument.open(await engine(), await readFile(f))
  const at = d.editPage(0).blocks.findIndex((b) => plainText(modelOf(b)) === 'K-10')
  await page.locator('.edit-box.text').nth(at).click()
  const pad = page.getByRole('textbox', { name: 'Yazıyı düzenle' })
  await pad.waitFor()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('K-15')
  await page.keyboard.press('Control+a')
  await page.getByLabel('Yazı boyutu', { exact: true }).fill('7')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await pad.waitFor({ state: 'detached' })
  await ready()
  await page.screenshot({ path: `${shots}/duzenle-tablo.png` })
  await save()
  expect((await texts(f)).sort()).toEqual(before.map((t) => t === 'K-10' ? 'K-15' : t).sort())
  await button('Geri al').first().click()
  await ready()
  await page.waitForTimeout(150)
  await save()
  await expect.poll(async () => (await texts(f)).sort()).toEqual(before)
}, 60_000)

test('araçlar listesi yanda durur, aranır ve aracı açar', async () => {
  const f = await file('kira.pdf', await letter())
  await launch(f)
  await drawn(0)
  await page.getByRole('tab', { name: 'Araçlar' }).click()
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${shots}/yan-araclar.png` })
  await page.getByRole('searchbox', { name: 'Araç ara' }).fill('filigran')
  await page.locator('.tool-side .tool-rows button').first().click()
  await page.getByRole('dialog').waitFor()
}, 60_000)

test('taranmış belge tek düğmeyle düzenlenebilir olur', async () => {
  const m = await engine()
  const s = PdfDocument.open(m, await letter())
  const b = s.render(0, 200 / 72)
  const f = await file('tarama.pdf', await imagesToPdf({ m, progress: () => undefined }, [png(b.width, b.height, b.data)], 'fit'))
  await launch(f)
  await drawn(0)
  await answers({})
  await button('PDF Düzenle').click()
  await button('Bu sayfayı çevir').click()
  await page.locator('.edit-box.text').first().waitFor({ timeout: 40_000 })
  await ready()
  await page.screenshot({ path: `${shots}/duzenle-tarama.png` })
  await save()
  expect((await texts(f)).join(' ')).toContain('Ödeme gecikirse sözleşmedeki hükümler')
}, 80_000)

const api = <T = unknown>(k: string, ...a: unknown[]): Promise<T> => page.evaluate(([k, a]) => (window as never as { medpdf: Record<string, (...a: unknown[]) => unknown> }).medpdf[k as string](...a as unknown[]), [k, a] as const) as Promise<T>
const words = async (id: string): Promise<string> => (await api<{ text: string }[]>('text', id, 0)).map((x) => x.text).join(' ')
const blocks = async (id: string): Promise<EditBlock[]> => (await api<EditPage>('editPage', id, 0)).blocks
/** Verilen alandaki koyu nokta sayısı. */
const dark = (id: string, r: Rect): Promise<number> => page.evaluate(async ([id, r]) => {
  const b = await (window as never as { medpdf: { render(d: string, n: number, s: number): Promise<{ width: number; data: ArrayLike<number> }> } }).medpdf.render(id, 0, 1)
  let n = 0
  for (let y = Math.floor(r.y); y < r.y + r.h; y++) for (let x = Math.floor(r.x); x < r.x + r.w; x++) if (b.data[(y * b.width + x) * 4] < 140) n++
  return n
}, [id, r] as const)

test('sayfayı kaplayan grupta yalnızca tıklanan nesne silinir ve taşınır; kutu da taşınır', async () => {
  const { doc: inner, font } = await newDocument(false)
  const q = inner.addPage([595, 842])
  ;['Birinci', 'Ikinci', 'Ucuncu'].forEach((t, i) => q.drawText(t, { x: 70, y: 700 - 100 * i, size: 20, font }))
  const { doc } = await newDocument(false)
  const [whole] = await doc.embedPdf(await inner.save())
  doc.addPage([595, 842]).drawPage(whole)
  await launch()
  const id = await openDoc(await file('grup.pdf', await doc.save()))
  const at = (y: number): Rect => ({ x: 60, y, w: 120, h: 30 })
  await tool('removeObject', id, values('removeObject', { only: 'any' }), { x: 90, y: 137, w: 0, h: 0 })
  expect([await dark(id, at(120)), await words(id)]).toEqual([0, expect.stringMatching(/Ikinci.*Ucuncu/)])
  await tool('moveObject', id, values('moveObject', { dx: 70 }), { x: 90, y: 237, w: 0, h: 0 })
  expect(await dark(id, at(220))).toBe(0)
  expect(await dark(id, { ...at(220), x: 260 })).toBeGreaterThan(50)
  expect(await dark(id, at(320))).toBeGreaterThan(50)
  const b = (await blocks(id)).find((b) => plainText(modelOf(b)) === 'Ucuncu')!
  await api('edit', id, { type: 'block', page: 0, block: b.index, guard: b.guard, change: { do: 'move', dx: 0, dy: 100 } })
  expect([await dark(id, at(320)), (await words(id)).split(/\s+/).filter(Boolean).sort()]).toEqual([0, ['Ikinci', 'Ucuncu']])
  expect(await dark(id, at(420))).toBeGreaterThan(50)
}, 60_000)

test('iki kez çizilmiş kalın yazının iki kopyası birlikte değişir; eksi boylu yazı düz kalır', async () => {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  for (const d of [0, 0.4]) p.drawText('Toplam bedel', { x: 70 + d, y: 700, size: 20, font })
  p.pushOperators(pushGraphicsState(), beginText(), setFontAndSize(p.node.newFontDictionary('F', font.ref), -12), setTextMatrix(-1, 0, 0, -1, 70, 500), showText(font.encodeText('Eksi boylu')), endText(), popGraphicsState())
  await launch()
  const id = await openDoc(await file('kalin.pdf', await doc.save()))
  const b = (await blocks(id)).find((b) => plainText(modelOf(b)).includes('Toplam'))!
  const m = modelOf(b), s = m.paras[0].chars[0].s
  m.paras[0].chars = [...'Yeni'].map((c) => ({ c, s }))
  await api('edit', id, { type: 'block', page: 0, block: b.index, guard: b.guard, change: { do: 'text', lines: outLines(b, m), align: b.align, spread: 1 } })
  expect(await words(id)).not.toMatch(/Toplam|bedel/)
  expect(await dark(id, { x: 125, y: 120, w: 120, h: 30 })).toBe(0)
  const l = (await blocks(id)).find((b) => plainText(modelOf(b)).includes('Eksi'))!
  const [x, y] = [l.rect.x + l.rect.w / 2, l.rect.y + l.rect.h / 2]
  await tool('editText', id, values('editText', { text: 'Düz yazı' }), { x, y, w: 0, h: 0 })
  const now = (await blocks(id)).find((b) => plainText(modelOf(b)).includes('Düz'))!
  expect([now.angle, Math.round(now.rect.x)]).toEqual([0, 70])
}, 60_000)

test('“Durdur” değişiklik belgeye işlenirken de çalışır; belge değişmez ve düzenlenmeye devam eder', async () => {
  const { doc, font } = await newDocument(false)
  // Fazladan `Q` taşıyan sayfa dosyaya doğrudan yazılamaz; PDFium'a kalan bu iş, durdurmaya yetecek kadar sürer.
  for (let i = 0; i < 1200; i++) { const p = doc.addPage([595, 842]); p.drawText(`Sayfa ${i + 1}`, { x: 70, y: 700, size: 20, font }); p.pushOperators(setLineWidth(2), popGraphicsState()) }
  await launch()
  const id = await openDoc(await file('uzun.pdf', await doc.save()))
  await words(id)
  const run = tool('headfoot', id, values('headfoot', { text: 'ALTBILGI' })).then(() => 'bitti', (e: Error) => e.message)
  await page.waitForTimeout(700)
  await api('cancelTool')
  expect(await run).toContain('İşlem durduruldu')
  expect((await words(id)).trim()).toBe('Sayfa 1')
  await tool('headfoot', id, values('headfoot', { text: 'ALTBILGI', pages: '1' }))
  expect(await words(id)).toMatch(/ALTBILGI/)
}, 60_000)

test('sayfaya sığmayan yazı uygulamanın kendi penceresinde sorulur; vazgeçince yazı kaybolmaz', async () => {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 200])
  for (let i = 0; i < 9; i++) p.drawText(`${i} numaralı satır`, { x: 70 + (i % 2) * 40, y: 170 - i * 17, size: 12, font })
  await launch(await file('dar.pdf', await doc.save()))
  await drawn(0)
  await button('PDF Düzenle').click()
  await ready()
  await page.locator('.edit-box.text').filter({ visible: true }).first().click()
  const pad = page.getByRole('textbox', { name: 'Yazıyı düzenle' })
  await pad.waitFor()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' uzun sözcükler'.repeat(40))
  await page.keyboard.press('Escape')
  const ask = page.getByRole('alertdialog', { name: 'Yazı bu sayfaya sığmıyor' })
  await ask.waitFor()
  await page.screenshot({ path: `${shots}/onay-sigmiyor.png` })
  // İlk odak güvenli düğmededir: Enter değişikliği onaylamaz.
  await page.keyboard.press('Enter')
  await ask.waitFor({ state: 'detached' })
  expect(await pad.textContent()).toContain('uzun sözcükler')
  await page.keyboard.type(' devam')
  expect(await pad.textContent()).toContain('devam')
  // Boş yere tıklamak, düzenlemeden çıkmak ve belgeyi kapatmak da soruyu bekler; “Yazıya dön” yazıyı korur.
  for (const go of [() => page.locator('[data-page="0"]').click({ position: { x: 5, y: 5 } }), () => button('PDF Düzenle').first().click(), () => page.keyboard.press('Control+w')]) {
    await go()
    await ask.getByRole('button', { name: 'Yazıya dön' }).click()
    await ask.waitFor({ state: 'detached' })
    expect(await pad.textContent()).toContain('devam')
  }
  await page.keyboard.press('Escape')
  await ask.getByRole('button', { name: 'Yine de değiştir' }).click()
  await pad.waitFor({ state: 'detached' })
  await ready()
  await button('Geri al').first().waitFor()
})

test('pencere kapanırken yarım yazı belgeye geçer ve kaydedilir', async () => {
  const f = await file('kapanis.pdf', await letter())
  await launch(f)
  await drawn(0)
  await button('PDF Düzenle').click()
  await ready()
  await page.locator('.edit-box.text').filter({ visible: true }).nth(1).click()
  await page.getByRole('textbox', { name: 'Yazıyı düzenle' }).waitFor()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Kapanırken yazıldı.')
  await answers({ box: 0 })
  await host('close').catch(() => {})
  await expect.poll(async () => (await texts(f).catch(() => [])).join(' ')).toContain('Kapanırken yazıldı.')
  expect(asked.filter((q) => q.kind === 'box').length).toBe(1)
})

test('pencere kapanırken sığmayan yazı sorulur: “Yazıya dön” kapanışı durdurur, takılan arayüz durduramaz', async () => {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 200])
  for (let i = 0; i < 9; i++) p.drawText(`${i} numaralı satır`, { x: 70 + (i % 2) * 40, y: 170 - i * 17, size: 12, font })
  await launch(await file('dar.pdf', await doc.save()))
  await drawn(0)
  await button('PDF Düzenle').click()
  await ready()
  await page.locator('.edit-box.text').filter({ visible: true }).first().click()
  const pad = page.getByRole('textbox', { name: 'Yazıyı düzenle' })
  await pad.waitFor()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' uzun sözcükler'.repeat(40))
  const ask = page.getByRole('alertdialog', { name: 'Yazı bu sayfaya sığmıyor' })
  const boxes = (): number => asked.filter((q) => q.kind === 'box').length
  await host('close')
  await ask.waitFor()
  // Kullanıcı düşünürken pencere kendiliğinden kapanmaz; ikinci kapatma isteği ikinci soru açmaz.
  await host('close')
  await page.waitForTimeout(4500)
  await ask.getByRole('button', { name: 'Yazıya dön' }).click()
  await ask.waitFor({ state: 'detached' })
  await page.waitForTimeout(700)
  expect(await ask.count()).toBe(0)
  expect(await pad.textContent()).toContain('uzun sözcükler')
  expect(boxes()).toBe(0)
  // Yazı kabul edilirse alışılmış kaydetme sorusu gelir; ondan vazgeçilince belge açık kalır.
  await answers({ box: 2 })
  await host('close')
  await ask.getByRole('button', { name: 'Yine de değiştir' }).click()
  await expect.poll(boxes).toBe(1)
  const [{ pid }] = await host<{ pid: number }[]>('docs')
  if (BRIDGE) return
  // Soru sorulurken arayüz takılırsa pencere yine kapanır.
  await ready()
  await page.locator('.edit-box.text').filter({ visible: true }).first().click()
  await pad.waitFor()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' daha da uzun sözcükler'.repeat(20))
  await answers({ box: 1 })
  await host('close')
  await ask.waitFor()
  await page.evaluate(() => { setTimeout(() => { for (;;); }) })
  await expect.poll(() => { try { process.kill(pid, 0); return true } catch { return false } }).toBe(false)
})

test('belgeye eklenemeyen yazı pencereyi kilitlemez: yazıya dönülür ya da atılıp kapanır', async () => {
  await launch(await file('kira.pdf', await letter()))
  await drawn(0)
  await button('PDF Düzenle').click()
  await ready()
  await page.locator('.edit-box.text').filter({ visible: true }).nth(1).click()
  const pad = page.getByRole('textbox', { name: 'Yazıyı düzenle' })
  await pad.waitFor()
  await page.keyboard.press('Control+End')
  // Hiçbir yazı tipimizde olmayan harf: motor yazıyı geri çevirir.
  await page.keyboard.insertText(' \u{13000}')
  const ask = page.getByRole('alertdialog', { name: 'Yazdığın yazı belgeye eklenemedi' })
  for (const leave of [() => host('close'), () => page.keyboard.press('Control+w')]) {
    await leave()
    await ask.getByRole('button', { name: 'Yazıya dön' }).click()
    await ask.waitFor({ state: 'detached' })
    expect(await pad.textContent()).toContain('\u{13000}')
  }
  await page.keyboard.press('Control+w')
  await ask.getByRole('button', { name: 'Yazıyı atıp kapat' }).click()
  await expect.poll(async () => (await host<unknown[]>('docs')).length).toBe(0)
})

test('kapanış sorusu beklerken açılan belge sekmelerde kalır', async () => {
  const narrow = async (): Promise<Uint8Array> => {
    const { doc, font } = await newDocument(false)
    const p = doc.addPage([595, 200])
    for (let i = 0; i < 9; i++) p.drawText(`${i} numaralı satır`, { x: 70 + (i % 2) * 40, y: 170 - i * 17, size: 12, font })
    return doc.save()
  }
  const second = await file('sonradan.pdf', await letter())
  await launch(await file('dar.pdf', await narrow()))
  await drawn(0)
  await button('PDF Düzenle').click()
  await ready()
  await page.locator('.edit-box.text').filter({ visible: true }).first().click()
  await page.getByRole('textbox', { name: 'Yazıyı düzenle' }).waitFor()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' uzun sözcükler'.repeat(40))
  await page.keyboard.press('Control+w')
  const ask = page.getByRole('alertdialog', { name: 'Yazı bu sayfaya sığmıyor' })
  await ask.waitFor()
  await host('send', 'open-paths', [second])
  await page.getByText('sonradan.pdf').first().waitFor()
  await answers({ box: 1 })
  await ask.getByRole('button', { name: 'Yine de değiştir' }).click()
  await expect.poll(async () => (await host<unknown[]>('docs')).length).toBe(1)
  await page.waitForTimeout(500)
  expect(await page.getByText('sonradan.pdf').count()).toBeGreaterThan(0)
  expect(await page.getByText('dar.pdf').count()).toBe(0)
  await drawn(0)
})

test('yazarken sayfa uzağa kaydırılınca yarım yazı kaybolmaz', async () => {
  const { doc, font } = await newDocument(false)
  for (let i = 0; i < 20; i++) doc.addPage([595, 842]).drawText(`Sayfa ${i + 1} metni`, { x: 70, y: 760, size: 14, font })
  const f = await file('uzun.pdf', await doc.save())
  await launch(f)
  await drawn(0)
  await button('PDF Düzenle').click()
  await ready()
  await page.locator('[data-page="0"] .edit-box.text').first().click()
  const pad = page.getByRole('textbox', { name: 'Yazıyı düzenle' })
  await pad.waitFor()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' uzaktayken yazıldı')
  await page.locator('.viewer').first().evaluate((el) => { el.scrollTop = el.scrollHeight })
  await drawn(19)
  expect(await page.locator('[data-page="8"]').count()).toBe(0)
  expect(await pad.textContent()).toContain('uzaktayken yazıldı')
  await page.locator('.viewer').first().evaluate((el) => { el.scrollTop = 0 })
  await pad.press('Escape')
  await pad.waitFor({ state: 'detached' })
  await ready()
  await save()
  expect((await texts(f)).join(' ')).toContain('uzaktayken yazıldı')
})
