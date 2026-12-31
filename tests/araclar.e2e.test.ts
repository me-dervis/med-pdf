import { readdir, readFile } from 'node:fs/promises'
import { degrees, PDFDocument, PDFHexString, PDFName, type PDFRef, StandardFonts } from '@cantoo/pdf-lib'
import { expect, test } from 'vitest'
import type { Values } from '../src/shared/tools'
import { makePdf, PNG } from './fixtures'
import { answers, button, dir, drawn, file, launch, openDoc, page, shots, tool, values } from './harness'

const ok = async (r: ReturnType<typeof tool>) => { const x = await r; expect(x).not.toBeNull(); return x! }

test('araç penceresi: arama, sayfada alan çizme, form, sık kullanılan, bağlantı, yer imi', async () => {
  await launch(await file('a.pdf', await makePdf()))
  await drawn(0)
  await button('Araçlar', true).click()
  await page.waitForTimeout(200)
  await page.screenshot({ path: `${shots}/araclar.png` })
  await page.getByLabel('Araç ara').fill('BAGLANTI EK')
  await button('Bağlantı ekle: sık kullanılanlar').click()
  await page.getByText('Sık kullanılanlar', { exact: true }).waitFor()
  await page.locator('.tool-card').first().click()
  await page.getByText('Tıklanacak alanı çiz').waitFor()
  const b = (await page.locator('[data-page="0"]').boundingBox())!
  await page.mouse.move(b.x + 100, b.y + 100); await page.mouse.down(); await page.mouse.move(b.x + 300, b.y + 160, { steps: 4 }); await page.mouse.up()
  await page.getByLabel('Hedef').selectOption('page')
  await page.getByLabel('Sayfa', { exact: true }).fill('3')
  await page.screenshot({ path: `${shots}/arac-formu.png` })
  await button('Ekle', true).click()
  await page.locator('.page-link').click()
  await expect.poll(() => page.getByLabel('Sayfa numarası').inputValue()).toBe('3')
  await page.getByRole('tab', { name: 'Yer imleri' }).click()
  await button('Bulunduğun yere yer imi ekle').click()
  await page.getByLabel('Yer imi adı').fill('Üçüncü')
  await button('Ekle', true).click()
  await page.locator('.outline').getByText('Üçüncü').hover()
  await page.screenshot({ path: `${shots}/yer-imi.png` })
  await button('Üçüncü: yer imini sil').click()
  await page.getByText('Bu belgede yer imi yok').waitFor()
  await button('Araçlar', true).click()
  await page.getByLabel('Araç ara').fill('böl')
  await page.locator('.tool-card').filter({ hasText: 'Belgeyi böl' }).click()
  await page.getByLabel('Her dosyada kaç sayfa').fill('0')
  await button('Klasör seç ve böl').click()
  await page.getByRole('alert').getByText('arasında olmalı').waitFor()
})

test('sayfa, içerik, koruma ve dosya araçları gerçek süreçlerle çalışır', async () => {
  await launch()
  const pdf = await file('b.pdf', await makePdf({ pages: ['bir GIZLI', 'iki', 'uc https://ornek.example'] }))
  const png = await file('r.png', PNG)
  const id = await openDoc(pdf)
  const count = async (r: ReturnType<typeof tool>) => (await ok(r)).state!.info.pages.length
  expect(await count(tool('blank', id, values('blank', { count: 2 })))).toBe(5)
  const cut = await ok(tool('extract', id, values('extract', { pages: '2-3', remove: true })))
  expect(cut.state!.info.pages).toHaveLength(3)
  expect(cut.open![0]).toMatchObject({ status: 'ok', doc: { name: 'b-ayrilan.pdf', dirty: true, info: { pages: [{}, {}] } } })
  await ok(tool('cropRect', id, values('cropRect', { which: 'all' }), { x: 20, y: 20, w: 500, h: 700 }))
  expect((await ok(tool('cropMargins', id, values('cropMargins', { reset: true })))).state!.info.pages[0].width).toBe(595)
  for (const [t, v] of [['headfoot', { text: '{sayfa}/{toplam} {dosya} ş' }], ['bates', { prefix: 'A-' }], ['watermark', {}], ['watermark', { kind: 'image', files: [png], under: true }], ['background', {}], ['background', { kind: 'image', files: [png] }]] as [string, Values][]) await ok(tool(t, id, values(t, v)))
  const text = (p: number) => page.evaluate(([d, n]) => (window as never as { medpdf: { text(d: string, n: number): Promise<{ text: string }[]> } }).medpdf.text(d, n), [id, p] as const).then((l) => l.map((x) => x.text).join(' '))
  expect(await text(1)).toMatch(/2\/3 b ş/); expect(await text(1)).toContain('A-000002'); expect(await text(1)).toContain('TASLAK')
  await ok(tool('removeDecor', id, values('removeDecor', { what: 'bates' })))
  expect(await text(1)).not.toContain('A-000002')
  await ok(tool('image', id, values('image', { files: [png] }), { x: 50, y: 300, w: 200, h: 100 }))
  await ok(tool('link', id, values('link', { uri: 'medpdf.example/ş' }), { x: 50, y: 300, w: 200, h: 100 }))
  expect((await ok(tool('autoLinks', id))).message).toBe('1 bağlantı eklendi')
  await ok(tool('unlink', id, values('unlink')))
  expect((await ok(tool('redactText', id, values('redactText', { words: 'gizli\nyokböyle' })))).message).toBe('1 yer karartıldı')
  expect(await text(0)).not.toContain('GIZLI')
  await ok(tool('meta', id, values('meta', { Title: 'Başlık' })))
  await ok(tool('sanitize', id, values('sanitize')))
  await ok(tool('flatten', id, values('flatten')))
  await ok(tool('shrink', id, values('shrink')))
  expect((await ok(tool('nup', id, values('nup')))).open![0]).toMatchObject({ status: 'ok' })
  const m = await ok(tool('merge', null, values('merge', { files: [pdf, png] })))
  expect(m.open![0]).toMatchObject({ doc: { info: { pages: { length: 4 }, outline: [{ title: 'b' }, { title: 'r' }] } } })
  expect((await ok(tool('imagesToPdf', null, values('imagesToPdf', { files: [png] })))).open).toHaveLength(1)

  await answers({ open: dir })
  expect((await ok(tool('split', id, values('split', { count: 2 })))).message).toBe('2 dosyaya bölündü')
  expect((await readdir(dir)).filter((f) => /^b-\d\.pdf$/.test(f))).toHaveLength(2)

  const p = await ok(tool('protect', id, values('protect', { user: 'aç', owner: 'yetki' })))
  expect(p.state!.info.encrypted).toBe(true)
  await answers({ save: `${dir}/kilitli.pdf` })
  await page.evaluate((d) => (window as never as { medpdf: { save(d: string, as: boolean): Promise<unknown> } }).medpdf.save(d, true), id)
  const saved = (await readFile(`${dir}/kilitli.pdf`)).toString('latin1')
  expect(saved).toContain('/Encrypt'); expect(saved).not.toContain('BaşlIk')
  await expect(tool('unprotect', id, values('unprotect'))).rejects.toThrow(/yetki vermiyor/)
  expect((await ok(tool('unprotect', id, values('unprotect', { owner: 'yetki' })))).state!.info.encrypted).toBe(false)
  await expect(tool('image', id, values('image'))).rejects.toThrow()
  await expect(tool('cropRect', id, values('cropRect'))).rejects.toThrow(/alan çizmen/)
})

type Api = { text(d: string, n: number): Promise<{ text: string }[]>; links(d: string, n: number): Promise<{ uri?: string }[]>; render(d: string, n: number, s: number): Promise<{ width: number; height: number; data: ArrayLike<number> }>; save(d: string, as: boolean): Promise<unknown>; edit(d: string, e: unknown): Promise<unknown>; marks(d: string, n: number): Promise<{ notes: unknown[]; fields: unknown[] }> }
const api = <K extends keyof Api>(k: K, ...a: Parameters<Api[K]>) => page.evaluate(([k, a]) => (window as never as { medpdf: Record<string, (...a: unknown[]) => unknown> }).medpdf[k as string](...a as unknown[]), [k, a] as const) as Promise<Awaited<ReturnType<Api[K]>>>
const words = async (id: string, n = 0) => (await api('text', id, n)).map((x) => x.text).join(' ')
/** Kırmızıya ve sarıya çalan nokta sayısı. */
const inks = (id: string, n = 0) => page.evaluate(async ([id, n]) => {
  const { data } = await (window as never as { medpdf: Api }).medpdf.render(id, n, 1)
  let red = 0, yellow = 0
  for (let i = 0; i < data.length; i += 4) if (data[i] > 180 && data[i + 2] < 160) { if (data[i + 1] > 180) yellow++; else if (data[i + 1] < 160) red++ }
  return { red, yellow }
}, [id, n] as const)
const saved = async (id: string) => { const p = `${dir}/kayit-${Math.random()}.pdf`; await answers({ save: p, open: dir }); await api('save', id, true); return readFile(p) }

/** Form değeri, bağlantı, iç içe yer imi ve XMP taşıyan dört sayfa; 4. sayfada harf harf dizilmiş adres. */
async function rich(rotate = 0): Promise<Uint8Array> {
  const d = await PDFDocument.create()
  d.setTitle('ESKIBASLIK'); d.setAuthor('ESKIYAZAR')
  const f = await d.embedFont(StandardFonts.Helvetica), c = d.context
  const pages = ['Bir', 'Iki', 'Uc', 'Dort'].map((t) => { const p = d.addPage([595, 842]); p.drawText(t, { x: 72, y: 740, size: 24, font: f }); p.setRotation(degrees(rotate)); return p })
  pages[0].drawText('www.var.example', { x: 72, y: 502, size: 12, font: f })
  const field = d.getForm().createTextField('ad')
  field.setText('Doldurulmus'); field.addToPage(pages[0], { x: 72, y: 600, width: 200, height: 30, font: f })
  pages[0].node.lookup(PDFName.of('Annots')) && pages[0].node.addAnnot(c.register(c.obj({ Type: 'Annot', Subtype: 'Link', Rect: [60, 495, 220, 520], Border: [0, 0, 0], A: { S: 'URI', URI: PDFHexString.of(Buffer.from('https://var.example/').toString('hex')) } })))
  for (const [y, t] of [[400, 'https://ornek.example/uzun-yol_1'], [380, 'www.ikinci.example']] as const) { let x = 72; for (const ch of t) { pages[3].drawText(ch, { x, y, size: 12, font: f }); x += f.widthOfTextAtSize(ch, 12) } }
  const node = (t: string, p: number, extra = {}) => c.obj({ Title: PDFHexString.fromText(t), Dest: [pages[p].ref, 'XYZ', null, 700 - p, null], ...extra })
  const [root, b1, k1, k2, b2] = Array.from({ length: 5 }, () => c.nextRef()) as PDFRef[]
  c.assign(root, c.obj({ Type: 'Outlines', First: b1, Last: b2, Count: 2 }))
  c.assign(b1, node('Bölüm 1', 0, { Parent: root, Next: b2, First: k1, Last: k2, Count: 2 }))
  c.assign(k1, node('1.1', 1, { Parent: b1, Next: k2 })); c.assign(k2, node('1.2', 2, { Parent: b1, Prev: k1 }))
  c.assign(b2, node('Bölüm 2', 3, { Parent: root, Prev: b1 }))
  d.catalog.set(PDFName.of('Outlines'), root)
  d.catalog.set(PDFName.of('Metadata'), c.register(c.stream('<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>2</pdfaid:part><dc:title><rdf:Alt><rdf:li xml:lang="x-default">ESKIBASLIK</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>ESKIYAZAR</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>', { Type: 'Metadata', Subtype: 'XML' })))
  return d.save({ useObjectStreams: rotate > 0 })
}
const note = { type: 'notes', notes: [{ kind: 'highlight', page: 0, rects: [{ x: 60, y: 300, w: 300, h: 40 }], color: [255, 230, 0] }] }

test('bölme üstüne yazmaz; yer imleri ayırma, bölme ve birleştirmede sayfasını izler', async () => {
  await launch()
  const src = await file('z.pdf', await rich()), other = await file('y.pdf', await rich())
  const id = await openDoc(src)
  const cut = await ok(tool('extract', id, values('extract', { pages: '2,4' })))
  expect(cut.open![0]).toMatchObject({ doc: { info: { outline: [{ title: '1.1', page: 0, children: [] }, { title: 'Bölüm 2', page: 1 }] } } })
  const kept = await PDFDocument.load(await saved((cut.open![0] as { doc: { id: string } }).doc.id))
  expect(kept.context.enumerateIndirectObjects().map(([, o]) => String(o)).filter((o) => /\/XYZ null 69[79] null/.test(o))).toHaveLength(2)

  const tree = (at: number) => [{ title: 'Bölüm 1', page: at, children: [{ title: '1.1', page: at + 1 }, { title: '1.2', page: at + 2 }] }, { title: 'Bölüm 2', page: at + 3 }]
  const joined = async (marks: boolean) => (await ok(tool('merge', null, values('merge', { files: [src, other], marks })))).open![0]
  expect(await joined(true)).toMatchObject({ doc: { info: { outline: [{ title: 'z', page: 0, children: tree(0) }, { title: 'y', page: 4, children: tree(4) }] } } })
  expect(await joined(false)).toMatchObject({ doc: { info: { outline: [...tree(0), ...tree(4)] } } })

  await answers({ open: dir })
  await file('z-1.pdf', Buffer.from('ONEMLI'))
  await ok(tool('split', id, values('split', { count: 2 })))
  expect(await readFile(`${dir}/z-1.pdf`, 'latin1')).toBe('ONEMLI')
  expect((await readdir(dir)).filter((n) => n.startsWith('z-')).sort()).toEqual(['z-1 (2).pdf', 'z-1.pdf', 'z-2.pdf'])
  const info = await page.evaluate(async (p) => (await (window as never as { medpdf: { openPaths(p: string[]): Promise<{ doc: { info: unknown } }[]> } }).medpdf.openPaths([p]))[0].doc.info, `${dir}/z-2.pdf`)
  expect(info).toMatchObject({ outline: [{ title: '1.2', page: 0 }, { title: 'Bölüm 2', page: 1 }] })
}, 60_000)

test('yaprak düzeni form ve notu, düzleştirme bağlantıyı korur; bilgiler XMP ile birlikte değişir', async () => {
  await launch()
  for (const rotate of [0, 90]) {
    const id = await openDoc(await file(`f${rotate}.pdf`, await rich(rotate)))
    await api('edit', id, note)
    const sheet = ((await ok(tool('nup', id, values('nup')))).open![0] as { doc: { id: string } }).doc.id
    expect(await words(sheet)).toContain('Doldurulmus')
    expect((await inks(sheet)).yellow).toBeGreaterThan(500)
    const before = await inks(id)
    await ok(tool('flatten', id, values('flatten')))
    expect(await inks(id)).toEqual(before)
    expect(await api('links', id, 0)).toMatchObject([{ uri: 'https://var.example/' }])
    expect(await api('marks', id, 0)).toMatchObject({ notes: [], fields: [] })

    // PDFium dönük sayfada ilk adresi tanımıyor; tanınan adresler tek parça olmalı.
    const found = rotate ? ['http://www.ikinci.example'] : ['https://ornek.example/uzun-yol_1', 'http://www.ikinci.example']
    expect((await ok(tool('autoLinks', id))).message).toBe(`${found.length} bağlantı eklendi`)
    expect((await api('links', id, 3)).map((l) => l.uri)).toEqual(found)
    expect((await ok(tool('autoLinks', id))).message).toContain('bulunamadı')

    await ok(tool('meta', id, values('meta', { Title: 'Yeni & ığ', Author: 'Biri' })))
    const pdf = await PDFDocument.load(await saved(id))
    const all = pdf.context.enumerateIndirectObjects().map(([, o]) => { const b = (o as { getContents?(): Uint8Array }).getContents?.(); return b ? Buffer.from(b).toString() : String(o) }).join('\n')
    expect([pdf.getTitle(), pdf.getAuthor()]).toEqual(['Yeni & ığ', 'Biri'])
    expect(all).toContain('Yeni &amp; ığ'); expect(all).toContain('<pdfaid:part>2</pdfaid:part>'); expect(all).not.toMatch(/ESKI/)
  }
  // Parolalı belgede eski üst veri çıkarılır, belge parolasıyla açılmayı sürdürür.
  const id = await openDoc(await file('p.pdf', await rich()))
  await ok(tool('protect', id, values('protect', { user: '', owner: 'yetki' })))
  expect((await ok(tool('meta', id, values('meta', { Title: 'Kilitli' })))).state!.info).toMatchObject({ title: 'Kilitli', encrypted: true })
  expect((await ok(tool('unprotect', id, values('unprotect', { owner: 'yetki' })))).state!.info.encrypted).toBe(false)
  expect((await saved(id)).toString('latin1')).not.toMatch(/ESKI|xmpmeta/)
}, 90_000)

test('alta konan filigran arka planın üstünde, yazının altındadır; tek sayfa küçülünce söylenir', async () => {
  await launch()
  const id = await openDoc(await file('a.pdf', await makePdf({ pages: ['Yazi'] })))
  await ok(tool('background', id, values('background', { color: '#ffff00' })))
  await ok(tool('watermark', id, values('watermark', { under: true, opacity: 100, color: '#ff0000' })))
  const both = await inks(id)
  expect(both.red).toBeGreaterThan(1000); expect(both.yellow).toBeGreaterThan(100_000)
  expect(await words(id)).toMatch(/TASLAK[\s\S]*Yazi/)
  const one = async (n: number) => (await ok(tool('onePage', await openDoc(await file(`u${n}.pdf`, await makePdf({ pages: Array(n).fill('u') }))), values('onePage')))).message
  expect(await one(3)).toBeUndefined()
  expect(await one(40)).toContain('%42 boyutuna küçültüldü')
}, 60_000)
