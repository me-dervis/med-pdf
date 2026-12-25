/** Canlı öncesi incelemede bulunan hatalar bir daha dönmesin. */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { PDFDocument, PDFName, PDFString, rgb, StandardFonts, type PDFDict } from '@cantoo/pdf-lib'
import { beforeAll, expect, test } from 'vitest'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { FIND } from '../src/shared/match'
import { compare } from '../src/worker/compare'
import { unpredict } from '../src/worker/content-scan'
import { blankPages, resize } from '../src/worker/extra'
import { load, loosen, merge, split, textToPdf, type Env } from '../src/worker/jobs'
import { toPdfA } from '../src/worker/standards'
import { PNG } from './fixtures'

const N = PDFName.of
let env: Env
beforeAll(async () => { env = { m: await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), progress: () => undefined } })
const using = <T>(b: Uint8Array, fn: (d: PdfDocument) => T): T => { const d = PdfDocument.open(env.m, b); try { return fn(d) } finally { d.close() } }
const pixel = (b: Uint8Array, page: number, x: number, y: number): number[] => using(b, (d) => { const r = d.render(page, 1); const o = (y * r.width + x) * 4; return [...r.data.subarray(o, o + 3)] })
const dark = (b: Uint8Array, page = 0): number => using(b, (d) => { const r = d.render(page, 1); let n = 0; for (let i = 0; i < r.data.length; i += 4) if (r.data[i] < 100) n++; return n })

/** Kutusu üst alana bağlı form. */
async function form(): Promise<Uint8Array> {
  const p = await PDFDocument.create()
  const c = p.context
  const g = p.addPage([300, 300]); p.addPage([300, 300])
  const ap = c.register(c.stream('0 g 0 0 100 50 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 50] }))
  const [w, f] = [c.nextRef(), c.nextRef()]
  c.assign(w, c.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [50, 200, 150, 250], F: 4, AP: { N: ap }, Parent: f }))
  c.assign(f, c.obj({ FT: 'Tx', T: PDFString.of('ad'), V: PDFString.of('Ayse'), Kids: [w] }))
  g.node.set(N('Annots'), c.obj([w]))
  p.catalog.set(N('AcroForm'), c.obj({ Fields: [f] }))
  return p.save({ updateFieldAppearances: false })
}

test('dolu form alanı bölünen ve birleştirilen dosyada görünür kalır', async () => {
  const b = await form()
  const before = dark(b)
  expect(before).toBeGreaterThan(3000)
  expect(dark((await split(env, b, '', [[0]]))[0])).toBe(before)
  expect(dark(await merge(env, [{ name: 'a.pdf', bytes: b }, { name: 'b.pdf', bytes: b }], false), 2)).toBe(before)
  const plain = await textToPdf(env, 'form yok')
  expect(await loosen(env, plain)).toBe(plain)
})

test('yalnız imza, soluk kutu ya da not taşıyan sayfa boş sayılmaz; toz lekeli sayfa sayılır', async () => {
  const p = await PDFDocument.create()
  p.addPage([595, 842]).drawSvgPath('M 0 0 C 20 -40 30 40 45 0 S 70 -40 80 0 S 100 30 130 -10 L 150 5', { x: 350, y: 200, borderColor: rgb(0, 0, 0.6), borderWidth: 1.5 })
  p.addPage([595, 842]).drawRectangle({ x: 50, y: 300, width: 400, height: 300, color: rgb(0.85, 0.85, 0.85) })
  p.addPage([595, 842]).node.set(N('Annots'), p.context.obj([p.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [50, 50, 70, 70], Contents: PDFString.of('not') })]))
  p.addPage([595, 842])
  const dusty = p.addPage([595, 842])
  for (const [x, y] of [[90, 90], [300, 500], [480, 700]]) dusty.drawRectangle({ x, y, width: 3, height: 3, color: rgb(0.2, 0.2, 0.2) })
  const b = await p.save()
  expect(await blankPages(env, b, '', false)).toEqual([3, 4])
  expect(await blankPages(env, b, '', true)).toEqual([3])
})

test('karartma araması Türkçe büyük-küçük harfi ayırmaz ve sonuç sayısında durmaz', async () => {
  const b = await textToPdf(env, `Yılmaz\nYILMAZ\nIşık IŞIK ışık\n${'kod kod kod kod kod kod\n'.repeat(420)}`)
  const n = (q: string): number => using(b, (d) => d.search(q, { ...FIND, accents: true }, 1_000_000).length)
  expect([n('Yılmaz'), n('Işık'), n('kod')]).toEqual([2, 3, 2520])
})

test('PDF/A: görünümü yazılmamış form değeri kaybolmaz, gizli not ortaya çıkmaz', async () => {
  const p = await PDFDocument.create()
  const c = p.context
  const g = p.addPage([300, 300])
  const ap = c.register(c.stream('1 0 0 rg 0 0 100 50 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 50] }))
  const w = c.register(c.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of('ad'), V: PDFString.of('Ayse Yilmaz'), Rect: [20, 20, 220, 50], F: 4, DA: PDFString.of('/Helv 14 Tf 0 g') }))
  g.node.set(N('Annots'), c.obj([c.register(c.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [50, 200, 150, 250], F: 2, AP: { N: ap } })), w]))
  p.catalog.set(N('AcroForm'), c.obj({ Fields: [w], NeedAppearances: true, DA: PDFString.of('/Helv 14 Tf 0 g'), DR: { Font: { Helv: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' } } } }))
  const b = await p.save({ updateFieldAppearances: false })
  const r = await toPdfA(env, b, 2)
  expect(r.bytes).not.toBeNull()
  expect(dark(b)).toBeGreaterThan(80)
  expect(dark(r.bytes!)).toBeGreaterThan(80)
  expect(pixel(r.bytes!, 0, 100, 75)).toEqual([255, 255, 255])
  expect(r.dropped).toContain('Gizli not ve alanlar')
})

test('fark kodlaması geri alınır', () => {
  const d = (o: object) => (env as never as { x: never }, PDFDocument.create().then((p) => p.context.obj(o as never) as unknown as PDFDict))
  return Promise.all([d({ Predictor: 2, Colors: 1, Columns: 3 }), d({ Predictor: 15, Colors: 1, Columns: 3 }), d({ Predictor: 2, BitsPerComponent: 4 })]).then(([tiff, png, odd]) => {
    expect([...unpredict(Uint8Array.of(120, 0, 5, 10, 1, 1), tiff)!]).toEqual([120, 120, 125, 10, 11, 12])
    expect([...unpredict(Uint8Array.of(1, 120, 0, 5, 2, 1, 1, 1), png)!]).toEqual([120, 120, 125, 121, 121, 126])
    expect(unpredict(Uint8Array.of(1), odd)).toBeNull()
  })
})

test('karşılaştırma: çıkarılan taranmış sayfa ve bakılmayan görüntüler söylenir', async () => {
  const make = async (word: string, scan: boolean): Promise<{ bytes: Uint8Array; password: string; name: string }> => {
    const p = await PDFDocument.create()
    const f = await p.embedFont(StandardFonts.Helvetica)
    p.addPage([300, 400]).drawText(`Ayni metin ${word}`, { x: 20, y: 300, size: 14, font: f })
    if (scan) p.addPage([300, 400]).drawImage(await p.embedPng(PNG), { x: 20, y: 20, width: 200, height: 300 })
    return { bytes: await p.save(), password: '', name: word }
  }
  const text = async (a: Parameters<typeof make>, b: Parameters<typeof make>): Promise<string> => { const { report } = await compare(env, await make(...a), await make(...b), true, false); return `${report.title}\n${report.lines.map((l) => l.text).join('\n')}` }
  expect(await text(['bir', true], ['bir', false])).toMatch(/1 fark[^]*yazısız 2\. sayfası yeni belgede yok/)
  expect(await text(['bir', false], ['iki', false])).toMatch(/gözle bak: 1/)
  expect(await text(['bir', true], ['bir', true])).toMatch(/Fark bulunamadı/)
})

test('boyutlandırılan sayfada renk geçişi de büyür', async () => {
  const p = await PDFDocument.create()
  const c = p.context
  const g = p.addPage([297.64, 420.945])
  const Shading = c.obj({ ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [0, 0, 297, 0], Function: { FunctionType: 2, Domain: [0, 1], C0: [1, 0, 0], C1: [0, 0, 1], N: 1 }, Extend: [false, false] })
  g.node.set(N('Resources'), c.obj({ Pattern: { P1: { PatternType: 2, Shading } } }))
  g.node.set(N('Contents'), c.register(c.stream('/Pattern cs /P1 scn 0 0 297 420 re f')))
  const b = await p.save()
  const o = await resize(env, b, [0], 'a4', 0)
  for (const x of [20, 150, 280]) pixel(o, 0, x * 2, 400).forEach((v, i) => expect(Math.abs(v - pixel(b, 0, x, 200)[i])).toBeLessThan(8))
})

test('korumalı belge için anlaşılır ileti verilir', async () => {
  const p = await PDFDocument.create(); p.addPage(); p.encrypt({ ownerPassword: 'sahip', userPassword: '' })
  await expect(load(env.m, await p.save())).rejects.toThrow(/Parolayı kaldır/)
})
