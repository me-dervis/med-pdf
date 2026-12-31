import { readFileSync } from 'node:fs'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { TOOLS } from '../src/shared/tools'
import { buildCms } from '../src/signer/cms'
import { openP12 } from '../src/signer/p12'
import { signPdf } from '../src/signer/pdf-sign'
import { makePdf, PNG } from './fixtures'
import { answers, asked, button, dir, drawn, file, launch, openDoc, page, shots, tool, values } from './harness'

test('yeni araçlar gerçek süreçlerle çalışır', async () => {
  await launch()
  await answers({})
  const bytes = await makePdf({ pages: ['Bir', '', 'Uc'] })
  const src = await file('a.pdf', bytes)
  let n = 0
  const go = async (id: string, v = {}) => tool(id, TOOLS.find((t) => t.id === id)!.free ? null : await openDoc(await file(`kopya${++n}.pdf`, bytes)), values(id, v))
  expect(await go('resize', { paper: 'a3' })).toMatchObject({ message: 'Sayfa boyutu değişti' })
  expect(await go('dropBlank')).toMatchObject({ message: '1 boş sayfa silindi' })
  expect((await go('onePage'))!.open).toHaveLength(1)
  expect((await go('booklet'))!.open).toHaveLength(1)
  expect(await go('overlayPdf', { files: [src] })).toMatchObject({ message: 'Belge üst üste kondu' })
  expect(await go('dropNotes')).toMatchObject({ message: 'Notlar silindi' })
  expect(await go('dropSignatures')).toMatchObject({ message: 'Bu belgede imza yok' })
  expect(await go('dropImages')).toMatchObject({ message: 'Bu belgede resim yok' })
  expect(await go('unlockForm')).toMatchObject({ message: 'Kilitli form alanı yok' })
  expect(await go('fullInfo')).toMatchObject({ report: { title: 'Belgenin bütün bilgileri' } })
  expect(await go('splitPhotos')).toMatchObject({ message: 'Ayrı duran fotoğraf bulunamadı' })
  const out = join(dir, 'parca')
  await mkdir(out)
  await answers({ open: out, save: join(dir, 'adli.pdf') })
  expect(await go('split', { by: 'blank' })).toMatchObject({ message: '2 dosyaya bölündü' })
  expect(await readdir(out)).toHaveLength(2)
  expect(await go('autoName')).toMatchObject({ message: 'adli.pdf kaydedildi' })
  await tool('autoName', await openDoc(await file('cizgi.pdf', await makePdf({ pages: ['===== Karar metni, ====='] }))))
  expect(asked.findLast((q) => q.kind === 'save')!.args.defaultPath).toBe('Karar metni.pdf')
  const broken = await file('bozuk.pdf', Buffer.concat([Buffer.from('cop'.repeat(900)), await makePdf({ pages: ['Kurtul'] })]))
  expect(await go('repair', { files: [broken, await file('yazi.pdf', Buffer.from('degil'))] })).toMatchObject({ report: { title: '1 / 2 dosya onarıldı' } })
  const md = await file('not.md', Buffer.from('# Başlık\n\nBir **kalın** söz\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<script>document.body.innerHTML="KOTU"</script>'))
  const r = await go('fromFile', { files: [md] })
  const id = (r!.open![0] as { doc: { id: string } }).doc.id
  const text = await page.evaluate(async (d) => (await (window as never as { medpdf: { text(id: string, p: number): Promise<{ text: string }[]> } }).medpdf.text(d, 0)).map((t) => t.text).join('').replace(/\s+/g, ''), id)
  expect(text).toContain('Başlık'); expect(text).toContain('kalın'); expect(text).not.toMatch(/KOTU|\*\*|\|/)
  await answers({ save: join(dir, 'c.csv') })
  await go('export', { format: 'csv' })
  expect(await readFile(join(dir, 'c.csv'), 'utf8')).toContain('Bir')
}, 60_000)

test('renk değişikliği ekranda görünür ve geri alınır', async () => {
  await launch(await file('renk.pdf', await makePdf({ pages: ['Gece okunacak yazi'] })))
  await drawn(0)
  await button('Araçlar', true).click()
  await page.getByLabel('Araç ara').fill('Renkleri değiştir')
  await page.locator('.tool-card').filter({ has: page.getByText('Renkleri değiştir', { exact: true }) }).click()
  await page.locator('.tool-form').getByLabel('Görünüm').selectOption('night')
  await button('Uygula', true).click()
  await page.getByText('Renkler değişti').waitFor()
  const corner = (): Promise<number> => page.evaluate(() => { const c = document.querySelector('.page canvas') as HTMLCanvasElement; return c.getContext('2d')!.getImageData(5, 5, 1, 1).data[0] })
  await expect.poll(corner, { timeout: 5000 }).toBeLessThan(60)
  await page.screenshot({ path: `${shots}/renk.png` })
  await button('Geri al').first().click()
  await expect.poll(corner, { timeout: 5000 }).toBe(255)
}, 60_000)

test('uzun ve imzalı belgeye altbilgi eklenir, kaldırılır; imzalanan baytlar yerinde kalır', async () => {
  const k = openP12(readFileSync('tests/sahte-sertifika/rsa.p12'), 'sahte')
  const plain = await makePdf({ pages: Array.from({ length: 60 }, (_, i) => `Metin ${i + 1}`) })
  const pdf = await signPdf(plain, { page: 0, rect: { x: 40, y: 60, w: 200, h: 70 }, image: PNG, name: 'Ayşe Işık', reason: '' }, 12288, (d) => buildCms(d, k, ''))
  const f = await file('uzun-imzali.pdf', pdf)
  await launch()
  const id = await openDoc(f)
  type Api = { text(id: string, p: number): Promise<{ text: string }[]>; signatures(id: string, m: string): Promise<{ state: string; later: string }[]>; save(id: string): Promise<unknown> }
  const read = () => page.evaluate(async (d) => {
    const api = (window as never as { medpdf: Api }).medpdf
    return { texts: await Promise.all([0, 33, 59].map(async (p) => (await api.text(d, p)).map((t) => t.text).join('|'))), signs: (await api.signatures(d, 'offline')).map((s) => [s.state, s.later]) }
  }, id)
  const first = await read()
  expect(first.signs).toEqual([['ok', 'none']])
  await tool('headfoot', id, values('headfoot', { text: 'ALT {sayfa}/{toplam} ş' }))
  const put = await read()
  expect(put.texts).toEqual(first.texts.map((t, i) => expect.stringMatching(new RegExp(`${t.replace(/[|()[\].*+?^$\\]/g, '\\$&')}.*ALT ${[1, 34, 60][i]}/60 ş`))))
  // Sayfaya sonradan eklenen yazı, imza denetiminde görünür.
  expect(put.signs).toEqual([['ok', 'other']])
  await tool('removeDecor', id, values('removeDecor', { what: 'headfoot' }))
  expect((await read()).texts).toEqual(first.texts)
  await page.evaluate((d) => (window as never as { medpdf: Api }).medpdf.save(d), id)
  const saved = await readFile(f)
  expect(saved.length).toBeGreaterThan(pdf.length)
  expect(saved.subarray(0, pdf.length).equals(Buffer.from(pdf))).toBe(true)
}, 60_000)
