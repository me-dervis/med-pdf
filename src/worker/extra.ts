/** Sayfa düzeni, topluca temizleme, onarma ve belge raporu. */
import { degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, type PDFEmbeddedPage, type PDFPage } from '@cantoo/pdf-lib'
import type { PdfDocument } from '../engine/pdf-document'
import type { Report } from '../shared/tools'
import { annotations, fontInfo, plainName, scanPage } from './content-scan'
import type { OutFile } from './export'
import { eachDict, finish, load, sanitize, using, type Env } from './jobs'
import { layout, png, textOf } from './layout'

const N = PDFName.of
const A4 = [595.28, 841.89] as const
const PAPER: Record<string, readonly [number, number]> = { a3: [841.89, 1190.55], a4: A4, a5: [419.53, 595.28], letter: [612, 792], legal: [612, 1008] }
const dict = (d: PDFDict | undefined, k: string): PDFDict | undefined => { const v = d?.lookup(N(k)); return v instanceof PDFDict ? v : undefined }
const text = (o: unknown): string => o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : ''
const turnOf = (p: PDFPage): number => ((p.getRotation().angle % 360) + 360) % 360
const seen = (p: PDFPage): { w: number; h: number } => { const b = p.getCropBox(); return turnOf(p) % 180 ? { w: b.height, h: b.width } : { w: b.width, h: b.height } }

/** Desen ve renk geçişleri sayfanın ölçeğini izlemez; dizeyleri ayrıca büyütülür. Kaynaklar başka sayfayla paylaşılıyor olabileceği için kopyalanır. */
function scalePatterns(p: PDFPage, s: number): void {
  const c = p.doc.context
  const res = p.node.Resources()
  const list = dict(res, 'Pattern')
  if (!res || !list) return
  const next = c.obj({}) as PDFDict
  for (const [k, v] of list.entries()) {
    const o = c.lookup(v)
    const d = o instanceof PDFRawStream ? o.dict.clone(c) : o instanceof PDFDict ? o.clone(c) : null
    if (!d) { next.set(k, v); continue }
    const m = d.lookup(N('Matrix'))
    d.set(N('Matrix'), c.obj((m instanceof PDFArray ? m.asArray().map((x) => (c.lookup(x) as PDFNumber).asNumber()) : [1, 0, 0, 1, 0, 0]).map((x) => x * s)))
    next.set(k, c.register(o instanceof PDFRawStream ? PDFRawStream.of(d, o.contents) : d))
  }
  const own = res.clone(c)
  own.set(N('Pattern'), next)
  p.node.set(N('Resources'), own)
}

/** Sayfaları seçilen kâğıda sığdırır. İçerik kesilmez; kırpılıp gizlenmiş yerler yeni boşlukta ortaya çıkmaz. */
export async function resize({ m }: Env, bytes: Uint8Array, pages: number[], paper: string, margin: number): Promise<Uint8Array> {
  const doc = await load(m, bytes)
  const c = doc.context
  for (const i of pages) {
    const p = doc.getPage(i)
    const b = p.getCropBox()
    const v = seen(p)
    let [tw, th] = PAPER[paper] ?? A4
    if (v.w > v.h) [tw, th] = [th, tw]
    const s = Math.min((tw - 2 * margin) / v.w, (th - 2 * margin) / v.h)
    if (!(s > 0)) throw new Error('Kenar boşluğu kâğıda sığmıyor.')
    const [uw, uh] = turnOf(p) % 180 ? [th, tw] : [tw, th]
    p.node.normalize()
    if (p.node.Contents()) p.node.wrapContentStreams(c.register(c.stream(`q ${b.x} ${b.y} ${b.width} ${b.height} re W n\n`)), c.register(c.stream('\nQ')))
    scalePatterns(p, s)
    p.scaleContent(s, s)
    p.scaleAnnotations(s, s)
    const [x, y] = [b.x * s - (uw - b.width * s) / 2, b.y * s - (uh - b.height * s) / 2]
    for (const k of ['CropBox', 'TrimBox', 'BleedBox', 'ArtBox']) p.node.delete(N(k))
    p.node.set(N('MediaBox'), c.obj([x, y, x + uw, y + uh]))
    p.node.set(N('CropBox'), c.obj([x, y, x + uw, y + uh]))
  }
  return finish(m, doc)
}

const flat = (env: Env, bytes: Uint8Array): Promise<Uint8Array> => using(env.m, bytes, '', async (d) => { await d.edit({ type: 'flatten', pages: Array.from({ length: d.pageCount }, (_, i) => i) }); return d.save(false) })
interface Leaf { page: PDFPage; art: PDFEmbeddedPage | null; w: number; h: number }
/** Başka belgenin sayfaları, görünen hâlleriyle çizilmeye hazır. İçeriksiz sayfanın `art` değeri boştur. */
async function leaves(to: PDFDocument, from: PDFDocument): Promise<Leaf[]> {
  const out: Leaf[] = []
  for (const page of from.getPages()) {
    const b = page.getCropBox()
    out.push({ page, art: page.node.Contents() ? await to.embedPage(page, { left: b.x, bottom: b.y, right: b.x + b.width, top: b.y + b.height }) : null, ...seen(page) })
  }
  return out
}
/** (x, y) görünen sayfanın sol alt köşesidir. */
function place(on: PDFPage, l: Leaf, x: number, y: number, s: number): void {
  if (!l.art) return
  const r = turnOf(l.page)
  const [w, h] = [l.art.width * s, l.art.height * s]
  const at = r === 90 ? { x, y: y + w } : r === 180 ? { x: x + w, y: y + h } : r === 270 ? { x: x + h, y } : { x, y }
  on.drawPage(l.art, { ...at, xScale: s, yScale: s, rotate: degrees(-r) })
}
const fit = (on: PDFPage, l: Leaf, x: number, y: number, w: number, h: number): void => { const s = Math.min(w / l.w, h / l.h); place(on, l, x + (w - l.w * s) / 2, y + (h - l.h * s) / 2, s) }

export async function onePage(env: Env, bytes: Uint8Array, gap: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const list = await leaves(doc, await load(env.m, await flat(env, bytes)))
  const w = Math.max(...list.map((l) => l.w))
  const h = list.reduce((n, l) => n + l.h, 0) + gap * (list.length - 1)
  // PDF okuyucuların sayfa boyu sınırı 14400 puntodur.
  const s = Math.min(1, 14_400 / Math.max(w, h))
  if (s < 0.15) throw new Error('Belge tek sayfaya sığmayacak kadar uzun. Önce belgeyi böl.')
  const page = doc.addPage([w * s, h * s])
  let y = h
  for (const l of list) { y -= l.h; place(page, l, ((w - l.w) / 2) * s, y * s, s); y -= gap }
  return finish(env.m, doc)
}

/** Arkalı önlü basılıp ortadan katlanınca sırayla okunan düzen. */
export async function booklet(env: Env, bytes: Uint8Array, paper: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const list = await leaves(doc, await load(env.m, await flat(env, bytes)))
  const [h, w] = PAPER[paper] ?? A4
  const n = Math.ceil(list.length / 4) * 4
  for (let i = 0; i < n / 2; i++) {
    const pair = i % 2 ? [i, n - 1 - i] : [n - 1 - i, i]
    const page = doc.addPage([w, h])
    pair.forEach((k, side) => { if (list[k]) fit(page, list[k], side * (w / 2) + 14, 14, w / 2 - 28, h - 28) })
  }
  return finish(env.m, doc)
}

/** Başka bir belgenin sayfalarını, hedef sayfaların boyunda katmanlara yerleştirir. */
export async function layerFrom(env: Env, bytes: Uint8Array, sizes: { width: number; height: number }[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const list = await leaves(doc, await load(env.m, await flat(env, bytes)))
  sizes.forEach((s, i) => fit(doc.addPage([s.width, s.height]), list[Math.min(i, list.length - 1)], 0, 0, s.width, s.height))
  return doc.save({ useObjectStreams: false })
}

type Wash = [blend: string, r: number, g: number, b: number]
export const LOOKS: Record<string, Wash[]> = {
  gray: [['Color', 0.5, 0.5, 0.5]], invert: [['Difference', 1, 1, 1]], paper: [['Multiply', 0.97, 0.93, 0.83]],
  night: [['Color', 0.5, 0.5, 0.5], ['Difference', 1, 1, 1], ['Screen', 0.11, 0.15, 0.14], ['Multiply', 0.91, 0.91, 0.87]],
  contrast: [['Color', 0.5, 0.5, 0.5], ['Difference', 1, 1, 1], ['Multiply', 1, 0.92, 0.25]]
}
/** Renkleri, sayfanın üstüne konan karışım katmanlarıyla değiştirir; yazı yazı olarak kalır. */
export async function wash(_: Env, sizes: { width: number; height: number }[], look: string): Promise<{ over: Uint8Array; under: Uint8Array }> {
  const make = async (list: Wash[]): Promise<Uint8Array> => {
    const doc = await PDFDocument.create()
    const c = doc.context
    // pdf-lib "Color" karışımını tanımadığı için katman doğrudan yazılır.
    const ExtGState = Object.fromEntries(list.map(([BM], i) => [`G${i}`, { Type: 'ExtGState', BM }]))
    for (const s of sizes) {
      const p = doc.addPage([s.width, s.height])
      p.node.set(N('Resources'), c.obj({ ExtGState }))
      p.node.set(N('Contents'), c.register(c.stream(list.map(([, r, g, b], i) => `/G${i} gs ${r} ${g} ${b} rg 0 0 ${s.width} ${s.height} re f`).join('\n'))))
    }
    return doc.save({ useObjectStreams: false })
  }
  return { over: await make(LOOKS[look] ?? LOOKS.gray), under: await make([['Normal', 1, 1, 1]]) }
}

/** Yazısı, notu ve form alanı olmayan, üzerinde toz lekesinden büyük iz bulunmayan sayfalar. Silik imza ve soluk kutu da iz sayılır. */
export const blankPages = (env: Env, bytes: Uint8Array, password: string, strict: boolean): Promise<number[]> => using(env.m, bytes, password, (d) => Array.from({ length: d.pageCount }, (_, i) => i).filter((i) => {
  if (i % 10 === 0) env.progress(`${i + 1}. sayfa`, (100 * i) / d.pageCount)
  return !d.text(i).some((t) => t.text.trim()) && !d.withPage(i, (p) => d.m.FPDFPage_GetAnnotCount(p)) && !marked(d, i, strict)
}))
function marked(d: PdfDocument, i: number, strict: boolean): boolean {
  const b = d.render(i, 0.6, true)
  const light = new Uint8Array(b.width * b.height)
  const count = new Uint32Array(256)
  for (let k = 0; k < light.length; k++) { const v = Math.round(b.data[k * 4] * 0.3 + b.data[k * 4 + 1] * 0.59 + b.data[k * 4 + 2] * 0.11); light[k] = v; count[v]++ }
  const ground = count.indexOf(Math.max(...count))
  const on = light.map((v) => Number(Math.abs(v - ground) > (strict ? 6 : 24)))
  let n = 0
  for (const v of on) n += v
  if (strict || n / light.length > 0.0015) return n > 0
  // Bitişik noktaların kapladığı en uzun kenar; toz lekesi birkaç noktayı geçmez.
  const w = b.width
  const stack: number[] = []
  for (let k = 0; k < on.length; k++) {
    if (!on[k]) continue
    let [l, t, r, u] = [w, b.height, 0, 0]
    on[k] = 0; stack.push(k)
    while (stack.length) {
      const q = stack.pop()!
      const [x, y] = [q % w, Math.floor(q / w)]
      l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); u = Math.max(u, y)
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const [a, z] = [x + dx, y + dy]
        if (a >= 0 && a < w && z >= 0 && z < b.height && on[z * w + a]) { on[z * w + a] = 0; stack.push(z * w + a) }
      }
    }
    if (Math.max(r - l, u - t) >= 7) return true
  }
  return false
}

export async function dropSignatures({ m }: Env, bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await load(m, bytes)
  const form = dict(doc.catalog, 'AcroForm')
  const gone = new Set<PDFDict>()
  const isSig = (d: PDFDict): boolean => { for (let x: PDFDict | undefined = d, n = 0; x && n < 20; x = dict(x, 'Parent'), n++) if (x.has(N('FT'))) return plainName(x.lookup(N('FT'))) === 'Sig'; return false }
  eachDict(doc, (d) => { if ((d.has(N('T')) || plainName(d.lookup(N('Subtype'))) === 'Widget') && isSig(d)) gone.add(d) })
  const clean = (a: PDFArray | undefined): void => { for (let i = (a?.size() ?? 0) - 1; i >= 0; i--) { const v = a!.lookup(i); if (v instanceof PDFDict && gone.has(v)) a!.remove(i) } }
  for (const p of doc.getPages()) clean(p.node.Annots())
  const fields = form?.lookup(N('Fields'))
  if (fields instanceof PDFArray) clean(fields)
  eachDict(doc, (d) => { const k = d.lookup(N('Kids')); if (k instanceof PDFArray && !gone.has(d)) clean(k) })
  for (const d of gone) for (const k of d.keys()) d.delete(k)
  form?.delete(N('SigFlags'))
  for (const k of ['Perms', 'DSS']) doc.catalog.delete(N(k))
  return finish(m, doc)
}

/** Resimlerin baytları da dosyadan çıkar; yerleri boş kalır. */
export async function dropImages({ m }: Env, bytes: Uint8Array): Promise<{ bytes: Uint8Array; count: number }> {
  const doc = await load(m, bytes)
  const c = doc.context
  let count = 0
  for (const p of doc.getPages()) p.node.delete(N('Thumb'))
  const masks = new Set<unknown>()
  eachDict(doc, (d) => { for (const k of ['SMask', 'Mask']) { const r = d.get(N(k)); if (r instanceof PDFRef) masks.add(r) } })
  for (const [ref, o] of c.enumerateIndirectObjects()) if (o instanceof PDFRawStream && plainName(o.dict.lookup(N('Subtype'))) === 'Image') { if (!masks.has(ref)) count++; c.assign(ref, c.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 0, 0] })) }
  return { bytes: count ? await finish(m, doc) : bytes, count }
}
export const dropNotes = (env: Env, bytes: Uint8Array): Promise<Uint8Array> => sanitize(env, bytes, { meta: false, scripts: false, files: false, notes: true, links: false, forms: false })

export async function unlockForm({ m }: Env, bytes: Uint8Array): Promise<{ bytes: Uint8Array; count: number }> {
  const doc = await load(m, bytes)
  let count = 0
  const drop = (d: PDFDict, k: string, bits: number): boolean => { const v = d.lookup(N(k)); if (!(v instanceof PDFNumber) || !(v.asNumber() & bits)) return false; d.set(N(k), PDFNumber.of(v.asNumber() & ~bits)); return true }
  eachDict(doc, (d) => {
    const widget = plainName(d.lookup(N('Subtype'))) === 'Widget'
    if (!widget && !d.has(N('FT'))) return
    const a = drop(d, 'Ff', 1)
    const b = widget && drop(d, 'F', 64 | 128 | 512)
    if (a || b) count++
  })
  return { bytes: count ? await finish(m, doc) : bytes, count }
}

/** Bozuk dosyayı yeniden kurar. Kurtarılamayan sayfalar sayılmaz, uydurulmaz. */
export async function repair({ m }: Env, bytes: Uint8Array): Promise<{ bytes: Uint8Array; pages: number; way: string }> {
  const start = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).indexOf('%PDF-')
  const body = start > 0 ? bytes.subarray(start) : bytes
  const read = (b: Uint8Array): Promise<{ bytes: Uint8Array; pages: number }> => using(m, b, '', (d) => { for (let i = 0; i < d.pageCount; i++) d.withPage(i, () => undefined); return { bytes: d.save(false), pages: d.pageCount } })
  try { return { ...await read(body), way: start > 0 ? 'Dosyanın başındaki yabancı veri atıldı ve iç dizini yeniden yazıldı.' : 'İç dizini yeniden yazıldı.' } }
  catch (e) {
    if ((e as { code?: string }).code === 'PASSWORD') throw new Error('Dosya parolalı. Önce parolasını kaldır.')
    const doc = await PDFDocument.load(body, { updateMetadata: false, throwOnInvalidObject: false }).catch(() => null)
    if (!doc || !doc.getPageCount()) throw new Error('Dosya onarılamadı. Dosyanın eski bir kopyası varsa onu dene.')
    return { ...await read(await doc.save({ useObjectStreams: false })), way: 'Okunamayan parçalar atıldı, kalanlardan yeni dosya kuruldu.' }
  }
}

/** Belgenin ilk sayfasındaki en iri yazı; ad önerisi olur. */
export const headline = (env: Env, bytes: Uint8Array, password: string): Promise<string> => using(env.m, bytes, password, (d) => {
  const paras = layout(d, 0, false).blocks.flatMap((b) => b.kind === 'para' && /[\p{L}\d]{3}/u.test(textOf(b)) ? [{ t: textOf(b).replace(/\s+/g, ' ').trim(), size: Math.max(...b.lines.map((l) => l.size)) }] : [])
  const top = Math.max(0, ...paras.map((p) => p.size))
  const all = paras.find((p) => p.size > top - 0.5)?.t ?? ''
  return all.length > 80 ? all.slice(0, 80).replace(/\s+\S*$/, '') : all
})

/** Aynı taramadaki ayrı fotoğrafları bulur. Zemin, sayfanın kenarındaki en yaygın renktir. */
export const splitPhotos = (env: Env, bytes: Uint8Array, password: string, pages: number[], base: string): Promise<OutFile[]> => using(env.m, bytes, password, (d) => {
  const out: OutFile[] = []
  for (const [k, i] of pages.entries()) {
    env.progress(`${i + 1}. sayfa`, (100 * k) / pages.length)
    const b = d.render(i, 200 / 72, true)
    for (const r of photoRects(b)) {
      const px = new Uint8Array(r.w * r.h * 4)
      for (let y = 0; y < r.h; y++) px.set(b.data.subarray(((r.y + y) * b.width + r.x) * 4, ((r.y + y) * b.width + r.x + r.w) * 4), y * r.w * 4)
      out.push({ name: `${base}-foto-${out.length + 1}.png`, bytes: png(r.w, r.h, px) })
    }
  }
  return out
})
export function photoRects(b: { width: number; height: number; data: Uint8Array }): { x: number; y: number; w: number; h: number }[] {
  const S = 8
  const [gw, gh] = [Math.floor(b.width / S), Math.floor(b.height / S)]
  const at = (x: number, y: number): number => (y * b.width + x) * 4
  const edge = new Map<number, number>()
  const key = (o: number): number => (b.data[o] >> 4) * 256 + (b.data[o + 1] >> 4) * 16 + (b.data[o + 2] >> 4)
  const vote = (x: number, y: number): void => { const c = key(at(x, y)); edge.set(c, (edge.get(c) ?? 0) + 1) }
  for (let x = 0; x < b.width; x += 3) { vote(x, 2); vote(x, b.height - 3) }
  for (let y = 0; y < b.height; y += 3) { vote(2, y); vote(b.width - 3, y) }
  const g = [...edge].sort((p, q) => q[1] - p[1])[0][0]
  const ground = [(g >> 8) * 17, ((g >> 4) & 15) * 17, (g & 15) * 17]
  const on = new Uint8Array(gw * gh)
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    let n = 0
    for (let j = 0; j < S; j += 2) for (let i = 0; i < S; i += 2) { const o = at(x * S + i, y * S + j); if (Math.abs(b.data[o] - ground[0]) + Math.abs(b.data[o + 1] - ground[1]) + Math.abs(b.data[o + 2] - ground[2]) > 90) n++ }
    on[y * gw + x] = n >= 4 ? 1 : 0
  }
  const out: { x: number; y: number; w: number; h: number }[] = []
  for (let s = 0; s < on.length; s++) {
    if (on[s] !== 1) continue
    let [l, r, t, u, n] = [gw, 0, gh, 0, 0]
    const todo = [s]
    on[s] = 2
    while (todo.length) {
      const q = todo.pop()!
      const [x, y] = [q % gw, Math.floor(q / gw)]
      n++; l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); u = Math.max(u, y)
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) { const [a, c] = [x + dx, y + dy]; if (a >= 0 && c >= 0 && a < gw && c < gh && on[c * gw + a] === 1) { on[c * gw + a] = 2; todo.push(c * gw + a) } }
    }
    const [w, h] = [r - l + 1, u - t + 1]
    // Küçük lekeler ve seyrek yazı satırları fotoğraf sayılmaz.
    if (w * S > 150 && h * S > 150 && n > w * h * 0.45) out.push({ x: l * S, y: t * S, w: Math.min(b.width - l * S, w * S), h: Math.min(b.height - t * S, h * S) })
  }
  return out.sort((a, c) => a.y - c.y || a.x - c.x)
}

const mm = (n: number): string => (n / 72 * 25.4).toLocaleString('tr-TR', { maximumFractionDigits: 0 })
export async function fullInfo(env: Env, bytes: Uint8Array): Promise<Report> {
  const look = await using(env.m, bytes, '', (d) => ({ info: d.info(), props: d.properties() }))
  const doc = await load(env.m, bytes)
  const pages = doc.getPages()
  const lines: Report['lines'] = []
  const add = (k: string, v: string | number | undefined, page?: number): void => { if (v !== undefined && v !== '') lines.push({ text: `${k}: ${v}`, ...(page !== undefined && { page }) }) }
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(1024, bytes.length)).toString('latin1')
  add('PDF sürümü', plainName(doc.catalog.lookup(N('Version'))) || /%PDF-(\d\.\d)/.exec(head)?.[1])
  add('Dosya boyutu', `${Math.max(1, Math.round(bytes.length / 1024)).toLocaleString('tr-TR')} KB`)
  add('Sayfa sayısı', pages.length)
  const sizes = new Map<string, number[]>()
  look.info.pages.forEach((p, i) => { const k = `${mm(p.width)} × ${mm(p.height)} mm`; sizes.set(k, [...sizes.get(k) ?? [], i]) })
  for (const [k, p] of sizes) add('Sayfa ölçüsü', `${k} (${p.length} sayfa)`, p[0])
  const names: Record<string, string> = { title: 'Başlık', author: 'Yazar', subject: 'Konu', keywords: 'Anahtar sözcükler', creator: 'Hazırlayan program', producer: 'PDF üreten program', created: 'Oluşturma', modified: 'Değiştirme' }
  for (const [k, v] of Object.entries(look.props)) if (names[k] && v) add(names[k], typeof v === 'number' ? new Date(v).toLocaleString('tr-TR', { dateStyle: 'long', timeStyle: 'short' }) : String(v))
  add('Dil', text(doc.catalog.lookup(N('Lang'))))
  const fonts = new Map<string, boolean>()
  let images = 0
  const colors = new Set<string>()
  const spots = new Set<string>()
  const seenImages = new Set<unknown>()
  pages.forEach((p, i) => {
    if (i % 20 === 0) env.progress(`${i + 1}. sayfa`, (100 * i) / pages.length)
    const u = scanPage(doc, p)
    for (const f of u.fonts) { const { name, embedded } = fontInfo(f); fonts.set(name, embedded) }
    for (const x of u.images) if (!seenImages.has(x)) { seenImages.add(x); images++ }
    for (const c of u.colors) colors.add(c)
    for (const s of u.spots) spots.add(s)
  })
  for (const [name, embedded] of fonts) add('Yazı tipi', `${name}, ${embedded ? 'gömülü' : 'gömülü değil'}`)
  add('Resim', images)
  add('Renkler', [...colors].map((c) => ({ rgb: 'RGB', cmyk: 'CMYK', gray: 'gri', icc: 'profilli', 'icc-cmyk': 'profilli CMYK' })[c]).filter(Boolean).join(', '))
  add('Özel renkler', [...spots].join(', '))
  const kinds = new Map<string, number>()
  for (const p of pages) for (const a of annotations(p)) { const k = plainName(a.lookup(N('Subtype'))); const n = k === 'Link' ? 'Bağlantı' : k === 'Widget' ? 'Form alanı' : k === 'Popup' ? '' : 'Not ve işaret'; if (n) kinds.set(n, (kinds.get(n) ?? 0) + 1) }
  for (const [k, n] of kinds) add(k, n)
  add('İmza', look.info.signatures)
  add('Ekli dosya', look.info.attachments.length)
  const count = (l: typeof look.info.outline): number => l.reduce((n, o) => n + 1 + count(o.children), 0)
  add('Yer imi', count(look.info.outline))
  let js = false
  eachDict(doc, (d) => { if (plainName(d.lookup(N('S'))) === 'JavaScript') js = true })
  add('JavaScript', js ? 'var' : 'yok')
  add('Katmanlar', dict(doc.catalog, 'OCProperties') ? 'var' : 'yok')
  add('Erişilebilirlik etiketleri', dict(doc.catalog, 'StructTreeRoot') ? 'var' : 'yok')
  add('XFA formu', dict(doc.catalog, 'AcroForm')?.has(N('XFA')) ? 'var' : 'yok')
  const xmp = doc.catalog.lookup(N('Metadata'))
  const part = xmp instanceof PDFStream ? /pdfaid:part(?:>|=")\s*(\d)/.exec(Buffer.from(xmp.getContents()).toString('utf8'))?.[1] : undefined
  add('PDF/A tanımı', part ? `PDF/A-${part}` : 'yok')
  return { title: 'Belgenin bütün bilgileri', lines, text: lines.map((l) => l.text).join('\n') }
}
