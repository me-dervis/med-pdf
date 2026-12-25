import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cmyk, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, rgb, StandardFonts } from '@cantoo/pdf-lib'
import { beforeAll, expect, test } from 'vitest'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { applyProof } from '../src/shared/proof'
import { scanPage, tokens } from '../src/worker/content-scan'
import { addDest, dests, media, scripts, xfa } from '../src/worker/hidden-content'
import { srgb } from '../src/worker/icc'
import { sanitize, type Env } from '../src/worker/jobs'
import { check, preflight, toPdfA } from '../src/worker/standards'

let env: Env
beforeAll(async () => { env = { m: await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), progress: () => undefined } })
const N = PDFName.of
const bad = (l: { state?: string; text: string }[]): string[] => l.filter((x) => x.state === 'bad').map((x) => x.text)
const textOf = (b: Uint8Array, page = 0): string => { const d = PdfDocument.open(env.m, b); const t = d.text(page).map((x) => x.text).join(' ').replace(/\s+/g, ' '); d.close(); return t }

/** Gömülmemiş yazı, CMYK renk, betik ve başlık içeren belge. */
async function messy(): Promise<Uint8Array> {
  const p = await PDFDocument.create()
  p.setTitle('Deneme & <başlık>'); p.setAuthor('Ayşe')
  const f = await p.embedFont(StandardFonts.Helvetica)
  p.addPage([400, 500]).drawText('Gomulu degil', { x: 40, y: 400, size: 20, font: f })
  p.addPage([400, 500]).drawRectangle({ x: 50, y: 50, width: 100, height: 100, color: cmyk(1, 0, 0, 0) })
  p.addPage([400, 500]).drawRectangle({ x: 50, y: 50, width: 100, height: 100, color: rgb(1, 0, 0) })
  p.addJavaScript('acilis', 'app.alert("x")')
  return p.save()
}

test('içerik okuyucu: dizge ve satır içi resim komut sanılmaz; renk ve yazı tipi bulunur', async () => {
  const ops = [...tokens(Buffer.from('(rg \\) (k) cs) Tj BI /CS /G ID \x01k rg\x02 EI 0 0 1 rg <6b> % k\n/A#20B gs', 'latin1'))].flatMap((t) => 'op' in t ? [t.op] : 'name' in t ? [`/${t.name}`] : [])
  expect(ops).toEqual(['Tj', 'BI', '/CS', '/G', 'ID', 'EI', 'rg', '/A B', 'gs'])
  const d = await PDFDocument.load(await messy())
  const u = d.getPages().map((p) => scanPage(d, p))
  expect(u[0].fonts.size).toBe(1)
  expect([...u[1].colors]).toEqual(['cmyk'])
  expect([...u[2].colors]).toEqual(['rgb'])
})

test('ön denetim sorunları sayfasıyla bulur', async () => {
  const b = await messy()
  const a = await preflight(env, b, 'a')
  expect(bad(a.lines).join('\n')).toMatch(/“Helvetica” yazı tipi gömülü değil \(sayfa 1\)/)
  expect(bad(a.lines).join('\n')).toMatch(/JavaScript var/)
  expect(bad(a.lines).join('\n')).toMatch(/Profilsiz CMYK renk var \(sayfa 2\)/)
  const x = await preflight(env, b, 'x')
  expect(bad(x.lines).join('\n')).toMatch(/OutputIntent\) yok/)
  expect(bad(x.lines).join('\n')).toMatch(/3 mm taşma payı yok/)
  const ua = await preflight(env, b, 'ua')
  expect(bad(ua.lines).join('\n')).toMatch(/etiketli değil/)
  expect(ua.lines.find((l) => l.text === 'Belge başlığı var')?.state).toBe('ok')
  for (const p of ['e', 'print'] as const) expect((await preflight(env, b, p)).lines.length).toBeGreaterThan(3)
})

test('PDF/A: çevrilen belge denetimden geçer, yazısı aranır, bilgileri kalır', async () => {
  const r = await toPdfA(env, await messy(), 2)
  expect(bad(r.lines)).toEqual([])
  expect(r.pictures).toEqual([0, 1])
  const found = PdfDocument.open(env.m, r.bytes!); expect(found.search('Gomulu degil').length).toBe(1); found.close()
  const d = await PDFDocument.load(r.bytes!, { updateMetadata: false })
  expect(d.getTitle()).toBe('Deneme & <başlık>')
  const meta = Buffer.from((d.catalog.lookup(N('Metadata')) as PDFRawStream).getContents()).toString('utf8')
  expect(meta).toContain('<pdfaid:part>2</pdfaid:part>')
  expect(meta).toContain('Deneme &amp; &lt;başlık&gt;')
  expect(d.context.trailerInfo.ID).toBeTruthy()
  expect(d.context.trailerInfo.Encrypt).toBeUndefined()
}, 30_000)

test('PDF/A-2 eki geri çevirir, PDF/A-3 eki korur', async () => {
  const p = await PDFDocument.create()
  p.addPage([300, 300])
  await p.attach(Buffer.from('veri'), 'ek.txt')
  const b = await p.save()
  await expect(toPdfA(env, b, 2)).rejects.toThrow('PDF/A-3')
  const r = await toPdfA(env, b, 3)
  expect(bad(r.lines)).toEqual([])
  const d = PdfDocument.open(env.m, r.bytes!)
  expect(d.info().attachments.map((x) => x.name)).toEqual(['ek.txt'])
  d.close()
  const l = await PDFDocument.load(r.bytes!)
  expect((l.catalog.lookup(N('AF')) as PDFArray).size()).toBe(1)
}, 30_000)

test('ICC profilinin boyu ve tablosu tutarlı', () => {
  const b = Buffer.from(srgb())
  expect(b.readUInt32BE(0)).toBe(b.length)
  expect(b.toString('latin1', 36, 40)).toBe('acsp')
  for (let i = 0; i < b.readUInt32BE(128); i++) { const at = b.readUInt32BE(136 + i * 12); expect(at % 4).toBe(0); expect(at + b.readUInt32BE(140 + i * 12)).toBeLessThanOrEqual(b.length) }
})

test('ses WAV olur, video dosyası olduğu gibi çıkar', async () => {
  const p = await PDFDocument.create()
  const page = p.addPage([300, 300])
  const c = p.context
  const sound = c.register(c.stream(Buffer.from([0x12, 0x34, 0x56, 0x78]), { R: 22050, C: 1, B: 16, E: 'Signed' }))
  const video = Buffer.from('sahte video baytlari')
  const spec = c.register(c.obj({ Type: 'Filespec', F: PDFString.of('film.mp4'), EF: { F: c.register(c.stream(video, {})) } }))
  page.node.set(N('Annots'), c.obj([
    c.register(c.obj({ Type: 'Annot', Subtype: 'Sound', Rect: [0, 0, 20, 20], Sound: sound })),
    c.register(c.obj({ Type: 'Annot', Subtype: 'Screen', Rect: [30, 0, 90, 60], A: { S: 'Rendition', R: { S: 'MR', C: { S: 'MCD', D: spec } } } }))]))
  const b = await p.save()
  expect((await media(env, b)).map((m) => [m.page, m.name, m.type, m.data])).toEqual([[0, 'ses-1.wav', 'audio/wav', undefined], [0, 'film.mp4', 'video/mp4', undefined]])
  const wav = Buffer.from((await media(env, b, 0))[0].data!)
  expect([wav.toString('latin1', 0, 4), wav.readUInt32LE(24), [...wav.subarray(44)]]).toEqual(['RIFF', 22050, [0x34, 0x12, 0x78, 0x56]])
  expect(Buffer.from((await media(env, b, 1))[1].data!)).toEqual(video)
})

test('JavaScript listelenir ve silinir', async () => {
  const b = await messy()
  const r = await scripts(env, b)
  expect(r.title).toBe('1 JavaScript parçası')
  expect(r.text).toContain('app.alert("x")')
  const clean = await sanitize(env, b, { meta: false, scripts: true, files: false, notes: false, links: false, forms: false })
  expect((await scripts(env, clean)).title).toBe('JavaScript yok')
  expect(textOf(clean)).toMatch(/Gomulu/)
})

test('XFA verisi ve bütünü çıkarılır; olmayınca boş döner', async () => {
  const p = await PDFDocument.create()
  p.addPage()
  const c = p.context
  const s = (t: string) => c.register(c.flateStream(Buffer.from(t, 'utf8')))
  p.catalog.set(N('AcroForm'), c.obj({ Fields: [], XFA: [PDFString.of('template'), s('<template/>'), PDFString.of('datasets'), s('<xfa:datasets>İl</xfa:datasets>')] }))
  const b = await p.save()
  expect(Buffer.from((await xfa(env, b, false))!).toString()).toBe('<xfa:datasets>İl</xfa:datasets>')
  expect(Buffer.from((await xfa(env, b, true))!).toString()).toBe('<template/><xfa:datasets>İl</xfa:datasets>')
  expect(await xfa(env, await messy(), true)).toBeNull()
})

test('adlandırılmış hedef eklenir, eskiler kalır, aynı ad geri çevrilir', async () => {
  const p = await PDFDocument.create()
  const pages = [p.addPage([300, 400]), p.addPage([300, 400])]
  p.catalog.set(N('Dests'), p.context.obj({ eski: [pages[0].ref, 'Fit'] }))
  const one = await addDest(env, await p.save(), 'Bölüm 2', 1, 100)
  expect((await dests(env, one)).lines).toEqual([{ text: 'eski', page: 0 }, { text: 'Bölüm 2', page: 1 }])
  await expect(addDest(env, one, 'Bölüm 2', 0, 0)).rejects.toThrow('zaten var')
  const d = await PDFDocument.load(one)
  const names = ((d.catalog.lookup(N('Names')) as PDFDict).lookup(N('Dests')) as PDFDict).lookup(N('Names')) as PDFArray
  const i = names.asArray().findIndex((x) => x instanceof PDFHexString && x.decodeText() === 'Bölüm 2')
  expect(String((names.lookup(i + 1) as PDFArray).get(3))).toBe('300')
})

test('baskı önizleme: gri, kalıp kapatma ve hepsi açıkken aynı renk', () => {
  const px = (): Uint8ClampedArray => new Uint8ClampedArray([200, 100, 50, 255, 0, 0, 0, 255])
  const all = px(); applyProof(all, { gray: false, plates: [true, true, true, true] }); expect([...all]).toEqual([...px()])
  const gray = px(); applyProof(gray, { gray: true, plates: [true, true, true, true] }); expect([gray[0] === gray[1] && gray[1] === gray[2], gray[4]]).toEqual([true, 0])
  const noK = px(); applyProof(noK, { gray: false, plates: [true, true, true, false] }); expect([...noK.subarray(4, 7)]).toEqual([255, 255, 255])
  const none = px(); applyProof(none, { gray: false, plates: [false, false, false, false] }); expect([...none.subarray(0, 3)]).toEqual([255, 255, 255])
})
test('denetim: boş belge çökmez', async () => { const p = await PDFDocument.create(); p.addPage(); for (const x of ['a', 'x', 'e', 'ua', 'print'] as const) expect(check(p, x).length).toBeGreaterThan(0) })
