import { readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as secure } from 'node:https'
import { inflateRawSync } from 'node:zlib'
import type { AddressInfo } from 'node:net'
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib'
import { expect, test } from 'vitest'
import { makePdf, PNG, scanPdf } from './fixtures'
import { answers, dir, file, launch, openDoc, page, shots, tool, values } from './harness'

test('dışa aktarma, dosyadan ve web sayfasından PDF', async () => {
  await launch()
  const id = await openDoc(await file('b.pdf', await makePdf()))
  await answers({ save: `${dir}/b.docx` })
  expect((await tool('export', id, values('export')))!.message).toBe('b.docx kaydedildi')
  expect((await readFile(`${dir}/b.docx`)).subarray(0, 2).toString()).toBe('PK')
  await answers({ open: dir })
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

test('web sayfası: sunucunun sayfası basılır, tarayıcının hata sayfası basılmaz, PDF adresi olduğu gibi açılır', async () => {
  await launch()
  const pdf = await makePdf({ pages: ['Bir', 'Iki'] }), seen: string[] = []
  const s = createServer((q, r) => {
    const html = (code: number, body: string, h = {}): void => { r.writeHead(code, { 'content-type': 'text/html; charset=utf-8', ...h }).end(body) }
    if (q.headers.authorization || q.headers.cookie) seen.push(q.url!)
    if (q.url === '/dongu') r.writeHead(302, { location: '/dongu' }).end()
    else if (q.url === '/404') html(404, '<h1>Aradığın yok</h1>')
    else if (q.url === '/401') html(401, '<h1>Giriş gerek</h1>', { 'www-authenticate': 'Basic realm="x"' })
    else if (q.url === '/pdf') r.writeHead(200, { 'content-type': 'application/pdf', 'set-cookie': 'a=1' }).end(pdf)
    else if (q.url === '/ek') r.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="a.pdf"' }).end(pdf)
    else if (q.url === '/zip') r.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="a.zip"' }).end('PK')
    else if (q.url === '/kisa') html(200, '<!doctype html><h1>Kısa</h1><p>son satır')
    else if (q.url === '/orta') html(200, `<!doctype html>${'<p>Satır</p>'.repeat(120)}<p>son satır`)
    else r.writeHead(q.url === '/204' ? 204 : 404).end()
  }).listen(0, '127.0.0.1')
  const key = await readFile('tests/sahte-sertifika/tsa.key'), cert = await readFile('tests/sahte-sertifika/tsa.pem')
  const t = secure({ key, cert }, (_, r) => r.end('gizli')).listen(0, '127.0.0.1')
  await Promise.all([s, t].map((x) => x.listening || new Promise((r) => x.once('listening', r))))
  const port = (x: { address(): unknown }): number => (x.address() as AddressInfo).port
  const go = async (path: string, over = {}) => ((await tool('fromWeb', null, values('fromWeb', { url: path.includes(':') ? path : `http://127.0.0.1:${port(s)}${path}`, ...over })))!.open![0] as { doc: { id: string; info: { pages: { width: number; height: number }[] } } }).doc
  const text = (d: string, n = 0) => page.evaluate(([x, n]) => (window as never as { medpdf: { text(d: string, n: number): Promise<{ text: string }[]> } }).medpdf.text(x as string, n as number), [d, n]).then((l) => l.map((x) => x.text).join(' '))
  expect(await text((await go('/404')).id)).toMatch(/Aradığın yok/)
  const login = await go('/401'), said = await text(login.id)
  if (!/Giriş gerek/.test(said)) { // nedenini görmek için belge saklanır
    await answers({ save: `${process.cwd()}/${shots}/giris.pdf` })
    await page.evaluate((d) => (window as never as { medpdf: { save(d: string, as: boolean): Promise<unknown> } }).medpdf.save(d, true), login.id)
  }
  expect(said).toMatch(/Giriş gerek/)
  for (const p of ['/pdf', '/ek', `http://ad:parola@127.0.0.1:${port(s)}/pdf`]) { const d = await go(p); expect(d.info.pages).toHaveLength(2); expect(await text(d.id, 1)).toMatch(/Iki/) }
  expect(seen.filter((u) => u === '/pdf')).toEqual([])
  // Kalanlar birbirinden bağımsızdır; biri kalsa da ötekilerin sonucu görülür.
  for (const [p, why] of [['/dongu', /yönlendiriyor/], ['/bos', /böyle bir sayfa yok \(404\)/], ['/204', /boş yanıt/], ['/zip', /indirilen bir dosya/], [`https://127.0.0.1:${port(t)}/`, /sertifikası geçersiz/], ['http://yok.invalid/', /adres bulunamadı/]] as const) await expect.soft(go(p), p).rejects.toThrow(why)
  // Tek uzun sayfanın boyu içeriği kadardır.
  const short = await go('/kisa', { whole: true }), mid = await go('/orta', { whole: true })
  expect.soft(short.info.pages.map((x) => x.height < 200)).toEqual([true])
  expect.soft(mid.info.pages).toHaveLength(1)
  expect.soft(await text(mid.id)).toMatch(/son satır/)
  s.close(); t.close()
}, 60_000)

/** Kurulu Excel ile; yavaş olduğu için yalnızca OFIS=1 ile çalışır. */
test.runIf(process.env.OFIS)('CSV: Türkçe harfler, sütunlar ve uzun sayılar korunur', async () => {
  await launch()
  const t = 'Şehir;Kod;Açıklama\r\nIğdır;00123;"a;b ""ğ"" c"\r\nÇanakkale;12345678901234567890;1,50\r\n'
  const old = Buffer.from([...t].map((c) => 'ĞİŞğış'.includes(c) ? [0xd0, 0xdd, 0xde, 0xf0, 0xfd, 0xfe]['ĞİŞğış'.indexOf(c)] : c.charCodeAt(0)))
  const files = [await file('a.csv', Buffer.from(t)), await file('b.csv', Buffer.from(`\ufeff${t.replaceAll(';', '\t')}`)), await file('c.csv', old)]
  const l = (await tool('fromFile', null, values('fromFile', { files })))!.open as { doc: { id: string } }[]
  for (const [i, o] of l.entries()) {
    const w = await page.evaluate((x) => (window as never as { medpdf: { text(d: string, n: number): Promise<{ text: string; x: number }[]> } }).medpdf.text(x, 0), o.doc.id)
    const all = w.map((x) => x.text).join(' ')
    for (const s of ['Şehir', 'Iğdır', 'Çanakkale', '00123', '12345678901234567890', '1,50', 'Açıklama', '"ğ"']) expect(all, `${i} ${s}`).toContain(s)
    expect(all).not.toMatch(/Iğdır[;\t]/)
  }
}, 170_000)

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

type Doc = { id: string; info: { pages: { width: number; height: number }[] } }
const docs = (r: Awaited<ReturnType<typeof tool>>): Doc[] => (r!.open as { doc: Doc }[]).map((x) => x.doc)
/** Zip içindeki, adı `ends` ile biten dosyalar. */
const inside = (z: Buffer, ends: string): Buffer[] => {
  const out: Buffer[] = []
  for (let p = z.indexOf('PK\x01\x02', 0, 'latin1'); p >= 0 && z.readUInt32LE(p) === 0x02014b50;) {
    const [size, name] = [z.readUInt32LE(p + 20), z.readUInt16LE(p + 28)], at = z.readUInt32LE(p + 42)
    if (z.toString('utf8', p + 46, p + 46 + name).endsWith(ends)) { const from = at + 30 + z.readUInt16LE(at + 26) + z.readUInt16LE(at + 28), d = z.subarray(from, from + size); out.push(z.readUInt16LE(p + 10) ? inflateRawSync(d) : d) }
    p += 46 + name + z.readUInt16LE(p + 30) + z.readUInt16LE(p + 32)
  }
  return out
}
/** Resmin `at` oranlarındaki renkleri ve koyu nokta sayısı. */
const seen = (b: Buffer, at: [number, number][] = []) => page.evaluate(async ([s, at]) => {
  const m = new Image(); m.src = s as string; await m.decode()
  const c = Object.assign(document.createElement('canvas'), { width: m.width, height: m.height }), g = c.getContext('2d')!
  g.drawImage(m, 0, 0)
  const d = g.getImageData(0, 0, m.width, m.height).data
  let dark = 0
  for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 300) dark++
  return { dark, colors: (at as [number, number][]).map(([x, y]) => { const i = (Math.floor(y * m.height) * m.width + Math.floor(x * m.width)) * 4; return d[i] > 128 ? 'kırmızı' : d[i + 2] > 128 ? 'mavi' : 'siyah' }) }
}, [`data:image/${b[0] === 0xff ? 'jpeg' : 'png'};base64,${b.toString('base64')}`, at] as const)
/** Solu kırmızı, sağı mavi JPEG; `noise` varsa fotoğraf gibi karışık. */
const jpeg = async (w: number, h: number, noise = false): Promise<Buffer> => Buffer.from((await page.evaluate(([w, h, noise]) => {
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h }), g = c.getContext('2d')!
  const d = g.createImageData(w as number, h as number)
  for (let i = 0, r = 7; i < d.data.length; i += 4) { r = (r * 48271) % 2147483647; const left = (i / 4) % (w as number) < (w as number) / 2; d.data.set(noise ? [r % 256, (r >> 8) % 256, (r >> 16) % 256, 255] : left ? [255, 0, 0, 255] : [0, 0, 255, 255], i) }
  g.putImageData(d, 0, 0)
  return c.toDataURL('image/jpeg', 0.9)
}, [w, h, noise] as const)).split(',')[1], 'base64')

test('düz yazı: uygulamanın yazı tipinde olmayan harfler ? olmaz, dışa aktarınca da bozulmaz', async () => {
  await launch()
  const line = 'çığ 😀 𝐸 漢字 & <b>\nשלום سلام'
  const [d] = docs(await tool('fromFile', null, values('fromFile', { files: [await file('harf.txt', Buffer.from(`${line}\nson satır`))] })))
  await answers({ save: `${dir}/harf-cikti.txt` })
  await tool('export', d.id, values('export', { format: 'txt' }))
  const t = (await readFile(`${dir}/harf-cikti.txt`, 'utf8')).normalize('NFKC')
  // Mac ve Linux emojiyi PDF'e yazı olarak değil, resim olarak koyar.
  for (const w of ['çığ', ...(process.platform === 'win32' ? ['😀'] : []), '漢字', '& <b>', ...'שלוםسلام', 'son satır']) expect(t).toContain(w)
  expect(t).not.toMatch(/[?\ufffd]/)
  await answers({ save: `${dir}/harf-cikti.rtf` })
  await tool('export', d.id, values('export', { format: 'rtf' }))
  expect(await readFile(`${dir}/harf-cikti.rtf`, 'latin1')).toContain(process.platform === 'win32' ? '\\u-10179?\\u-8704?' : '\\u-10187?\\u-9160?')
}, 60_000)

test('resimler: çok sayfalı TIFF, yan çekilmiş fotoğraf ve HEIC', async () => {
  await launch()
  // Her sayfası 4x3 noktalık gri görüntü olan TIFF.
  const parts = [Buffer.from('II*\0', 'latin1')]
  for (let i = 0, at = 4; i < 3; i++) {
    const tags = [[256, 4], [257, 3], [258, 8], [259, 1], [262, 1], [273, at + 4], [277, 1], [278, 3], [279, 12]]
    const b = Buffer.alloc(4 + 12 + 2 + tags.length * 12)
    b.writeUInt32LE(at + 16, 0); b.fill(60 * i, 4, 16); b.writeUInt16LE(tags.length, 16)
    tags.forEach(([t, v], k) => { b.writeUInt16LE(t, 18 + k * 12); b.writeUInt16LE(4, 20 + k * 12); b.writeUInt32LE(1, 22 + k * 12); b.writeUInt32LE(v, 26 + k * 12) })
    parts.push(b); at += b.length
  }
  const tif = await file('cok.tif', Buffer.concat([...parts, Buffer.alloc(4)]))
  expect(docs(await tool('imagesToPdf', null, values('imagesToPdf', { files: [tif] })))[0].info.pages).toHaveLength(3)
  expect(docs(await tool('merge', null, values('merge', { files: [tif, tif] })))[0].info.pages).toHaveLength(6)
  // Yönü 6 olan fotoğraf saat yönünde çevrilip gösterilir: solu üste gelir. JPEG'in kendisi değişmez.
  const j = await jpeg(400, 200)
  const exif = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000', 'hex')
  const photo = Buffer.concat([j.subarray(0, 2), exif, j.subarray(2)])
  const [d] = docs(await tool('imagesToPdf', null, values('imagesToPdf', { files: [await file('yan.jpg', photo)], size: 'fit' })))
  expect(d.info.pages[0].height).toBeCloseTo(d.info.pages[0].width * 2, 0)
  await answers({ open: dir, save: `${dir}/yan.pdf` })
  await tool('exportImages', d.id, values('exportImages', { dpi: 72 }))
  const png = (await readdir(dir)).find((f) => f.startsWith('resimler-') && f.endsWith('.png'))!
  expect((await seen(await readFile(`${dir}/${png}`), [[0.5, 0.25], [0.5, 0.75]])).colors).toEqual(['kırmızı', 'mavi'])
  await tool('extractImages', d.id, values('extractImages'))
  const raw = (await readdir(dir)).find((f) => f.startsWith('resimler-') && f.endsWith('.jpg'))!
  expect(photo.equals(await readFile(`${dir}/${raw}`))).toBe(true)
  await expect(tool('imagesToPdf', null, values('imagesToPdf', { files: [await file('a.heic', Buffer.from('\0\0\0\x18ftypheic\0\0\0\0mif1heic', 'latin1'))] }))).rejects.toThrow(/HEIC.*JPEG/)
}, 90_000)

test('sunuda form içindeki yazı arka planda kalmaz; taranmış sayfa Word’e JPEG olarak gider', async () => {
  await launch()
  const src = await PDFDocument.create()
  src.addPage([300, 300]).drawText('Form yazisi burada', { x: 20, y: 150, size: 28, font: await src.embedFont(StandardFonts.HelveticaBold) })
  const pdf = await PDFDocument.create()
  const [form] = await pdf.embedPdf(await src.save())
  pdf.addPage([300, 300]).drawPage(form)
  const id = await openDoc(await file('form.pdf', await pdf.save()))
  await answers({ save: `${dir}/form.pptx` })
  await tool('export', id, values('export', { format: 'pptx' }))
  const z = await readFile(`${dir}/form.pptx`)
  expect(inside(z, 'slides/s1.xml').join('')).toContain('Form yazisi burada')
  expect((await seen(inside(z, 'b1.jpg')[0])).dark).toBe(0)
  const photo = await jpeg(620, 877, true)
  const scan = await openDoc(await file('tarama.pdf', scanPdf(1, () => photo, { w: 620, h: 877 })))
  await answers({ save: `${dir}/tarama.docx` })
  await tool('export', scan, values('export', { format: 'docx' }))
  const w = await readFile(`${dir}/tarama.docx`)
  expect([inside(w, '.jpg').length, inside(w, '.png').length]).toEqual([1, 0])
}, 60_000)
