import { readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from 'vitest'
import { makePdf, PNG } from './fixtures'
import { answers, app, dir, file, launch, openDoc, page, tool, values } from './harness'

test('dışa aktarma, dosyadan ve web sayfasından PDF', async () => {
  await launch()
  const id = await openDoc(await file('b.pdf', await makePdf()))
  await answers({ save: `${dir}/b.docx` })
  expect((await tool('export', id, values('export')))!.message).toBe('b.docx kaydedildi')
  expect((await readFile(`${dir}/b.docx`)).subarray(0, 2).toString()).toBe('PK')
  await app.evaluate(({ dialog }, d) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [d] })) as never }, dir)
  for (const n of [3, 3]) expect((await tool('exportImages', id, values('exportImages', { dpi: 72 })))!.message).toBe(`${n} dosya kaydedildi`)
  expect((await readdir(dir)).filter((f) => f.endsWith('.png')).sort()).toEqual(['b-1 (2).png', 'b-1.png', 'b-2 (2).png', 'b-2.png', 'b-3 (2).png', 'b-3.png'])

  let hits = 0
  const s = createServer((q, r) => { hits++; r.writeHead(200, { 'content-type': q.url === '/r.png' ? 'image/png' : 'text/html; charset=utf-8' }).end(q.url === '/r.png' ? PNG : '<h1>Merhaba dünya</h1><img src="/r.png"><p id=p></p><script>p.textContent = typeof window.medpdf + " " + typeof require</script>') }).listen(0, '127.0.0.1')
  await new Promise((r) => s.once('listening', r))
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/`
  const text = (d: string) => page.evaluate((x) => (window as never as { medpdf: { text(d: string, n: number): Promise<{ text: string }[]> } }).medpdf.text(x, 0), d).then((l) => l.map((x) => x.text).join(' '))
  const opened = (r: Awaited<ReturnType<typeof tool>>) => (r!.open![0] as { doc: { id: string; name: string; info: { pages: unknown[] } } }).doc
  const web = opened(await tool('fromWeb', null, values('fromWeb', { url })))
  expect(web.name).toBe('127.0.0.1.pdf')
  expect(await text(web.id)).toMatch(/Merhaba dünya.*undefined undefined/)
  expect(opened(await tool('fromWeb', null, values('fromWeb', { url, whole: true }))).info.pages).toHaveLength(1)
  // Yerel web sayfası internete çıkamaz.
  hits = 0
  const local = await file('y.html', Buffer.from(`<h2>Yerel</h2><img src="${url}r.png"><script>document.body.textContent = 'betik'</script>`))
  const txt = await file('n.txt', Buffer.from('ilk satır\nçığ', 'utf8'))
  const both = (await tool('fromFile', null, values('fromFile', { files: [local, txt] })))!.open as { doc: { id: string } }[]
  expect(await text(both[0].doc.id)).toMatch(/Yerel/)
  expect(await text(both[1].doc.id)).toMatch(/ilk satır\s+çığ/)
  expect(hits).toBe(0)
  await expect(tool('fromWeb', null, values('fromWeb', { url: 'file:///C:/Windows/win.ini' }))).rejects.toThrow(/http/)
  s.close()
  await expect(tool('fromWeb', null, values('fromWeb', { url }))).rejects.toThrow(/açılamadı/)
})

test('OCR gerçek süreçlerle çalışır; tarayıcı yoksa bunu söyler', async () => {
  await launch()
  const words = await openDoc(await file('m.pdf', await makePdf({ pages: ['Merhaba guzel dunya', 'Ikinci sayfa burada'] })))
  expect((await tool('ocr', words, values('ocr')))!.message).toMatch(/zaten var/)
  await tool('cleanScan', words, values('cleanScan'))
  const text = () => page.evaluate((x) => (window as never as { medpdf: { text(d: string, n: number): Promise<{ text: string }[]> } }).medpdf.text(x, 1), words).then((l) => l.map((x) => x.text).join(' '))
  expect(await text()).toBe('')
  expect((await tool('ocr', words, values('ocr')))!.message).toMatch(/sözcük tanındı/)
  expect(await text()).toMatch(/kinci.*sayfa.*burada/)
  // İkinci kez uygulanınca yazılar çiftlenmez.
  await tool('ocr', words, values('ocr', { skip: false }))
  expect((await text()).match(/burada/g)).toHaveLength(1)
}, 60_000)
