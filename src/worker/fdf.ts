/** Notları ve form verisini belgenin dışına (FDF, XFDF, CSV, JSON) yazar ve geri okur. Biçimler: ISO 32000-1 12.7.7, ISO 19444-1. */
import { PDFArray, PDFContext, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFObjectCopier, PDFParser, PDFRef, PDFString, PDFWriter, type PDFObject } from '@cantoo/pdf-lib'
import { finish, load, using, type Env } from './jobs'

const n = (s: string): PDFName => PDFName.of(s)
const TAGS: Record<string, string> = { Text: 'text', Highlight: 'highlight', Underline: 'underline', Squiggly: 'squiggly', StrikeOut: 'strikeout', Ink: 'ink', Line: 'line', Square: 'square', Circle: 'circle', Polygon: 'polygon', PolyLine: 'polyline', FreeText: 'freetext', Stamp: 'stamp', Caret: 'caret' }
const TYPES = Object.fromEntries(Object.entries(TAGS).map(([a, b]) => [b, a]))
const FLAGS = ['invisible', 'hidden', 'print', 'nozoom', 'norotate', 'noview', 'readonly', 'locked', 'togglenoview', 'lockedcontents']

// --- PDF nesneleri

const typeOf = (d: PDFDict): string => String(d.lookup(n('Subtype')) ?? '').slice(1)
const str = (d: PDFDict, k: string): string => { const v = d.lookup(n(k)); return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : v instanceof PDFName ? v.decodeText() : '' }
const nums = (d: PDFDict, k: string): number[] => { const v = d.lookup(n(k)); return v instanceof PDFArray ? v.asArray().map((_, i) => v.lookup(i)).filter((x) => x instanceof PDFNumber).map((x) => x.asNumber()) : [] }
const one = (d: PDFDict, k: string): number | null => { const v = d.lookup(n(k)); return v instanceof PDFNumber ? v.asNumber() : null }
const short = (x: number): string => String(Math.round(x * 1000) / 1000)

interface Found { page: number; dict: PDFDict; ref: PDFRef }
function annots(doc: PDFDocument): Found[] {
  const out: Found[] = []
  doc.getPages().forEach((p, page) => {
    const list = p.node.Annots()
    for (let i = 0; i < (list?.size() ?? 0); i++) {
      const dict = list!.lookup(i)
      if (!(dict instanceof PDFDict) || !TAGS[typeOf(dict)]) continue
      let ref = list!.get(i)
      if (!(ref instanceof PDFRef)) { ref = doc.context.register(dict); list!.set(i, ref) }
      out.push({ page, dict, ref: ref as PDFRef })
    }
  })
  return out
}

export async function exportNotes({ m }: Env, bytes: Uint8Array, format: 'fdf' | 'xfdf', name: string): Promise<{ bytes: Uint8Array; count: number }> {
  const doc = await load(m, bytes)
  const list = annots(doc)
  if (!list.length) throw new Error('Bu belgede dışa aktarılacak not yok.')
  // Yanıtların bağlandığı notun adı olmalı.
  for (const [i, a] of list.entries()) if (!str(a.dict, 'NM')) a.dict.set(n('NM'), PDFHexString.fromText(`medpdf-not-${i + 1}`))
  return { bytes: format === 'fdf' ? await fdf(doc, list, name) : Buffer.from(xfdf(list, name)), count: list.length }
}
async function fdf(doc: PDFDocument, list: Found[], name: string): Promise<Uint8Array> {
  const out = PDFContext.create()
  for (const { dict } of list) for (const k of ['P', 'Popup', 'A', 'AA', 'StructParent', 'OC']) dict.delete(n(k))
  const known = new Set(list.map((a) => a.ref))
  for (const { dict } of list) { const to = dict.get(n('IRT')); if (to && !known.has(to as PDFRef)) dict.delete(n('IRT')) }
  const copy = PDFObjectCopier.for(doc.context, out)
  const refs = list.map(({ dict, ref, page }) => { dict.set(n('Page'), PDFNumber.of(page)); return copy.copy(ref) })
  return seal(out, out.obj({ F: PDFHexString.fromText(name), Annots: refs }))
}
async function seal(ctx: PDFContext, body: PDFObject): Promise<Uint8Array> {
  const root = ctx.obj({})
  root.set(n('FDF'), body)
  ctx.trailerInfo.Root = ctx.register(root)
  const b = Buffer.from(await PDFWriter.forContext(ctx, Infinity).serializeToBuffer())
  b.write('%FDF-1.2', 0, 'latin1')
  return b
}
async function parseFdf(data: Uint8Array): Promise<{ ctx: PDFContext; fdf: PDFDict }> {
  const b = Buffer.from(data)
  const at = b.subarray(0, 1024).indexOf('%FDF-')
  if (at < 0) throw new Error('Bu dosya bir FDF dosyası değil.')
  b.write('%PDF-', at, 'latin1')
  const ctx = await PDFParser.forBytesWithOptions(b, Infinity).parseDocument()
  const root = ctx.lookupMaybe(ctx.trailerInfo.Root, PDFDict)
  const body = root?.lookupMaybe(n('FDF'), PDFDict)
  if (!body) throw new Error('Bu FDF dosyası okunamadı.')
  return { ctx, fdf: body }
}

// --- XML

export interface Xml { tag: string; attrs: Record<string, string>; kids: Xml[]; text: string }
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const unescape = (s: string): string => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
  if (e[0] !== '#') return ENTITIES[e] ?? all
  const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))
  return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : ''
})
/** Yalnızca öge, öznitelik ve yazı okur. Dış varlık (DTD) hiç çözülmez. */
export function parseXml(s: string): Xml {
  const root: Xml = { tag: '', attrs: {}, kids: [], text: '' }
  const stack = [root]
  const token = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g
  for (const t of s.matchAll(token)) {
    const top = stack.at(-1)!
    if (t[1] !== undefined) top.text += t[1]
    else if (t[2]) { if (stack.length > 1) stack.pop() }
    else if (t[3]) {
      const attrs: Record<string, string> = {}
      for (const a of (t[4] ?? '').matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1].toLowerCase()] = unescape(a[2] ?? a[3])
      const node: Xml = { tag: t[3].replace(/^.*:/, '').toLowerCase(), attrs, kids: [], text: '' }
      top.kids.push(node)
      if (!t[5]) { if (stack.length > 200) throw new Error('Dosya okunamadı.'); stack.push(node) }
    } else if (t[6]) top.text += unescape(t[6])
  }
  return root
}
const child = (x: Xml | undefined, tag: string): Xml | undefined => x?.kids.find((k) => k.tag === tag)
const flat = (x: Xml): string => x.text + x.kids.map((k) => flat(k) + (k.tag === 'p' ? '\n' : '')).join('')
const esc = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r\n?|\n/g, '&#10;')
const wrap = (inner: string, name: string): string => `<?xml version="1.0" encoding="UTF-8"?>\n<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">\n${inner}<f href="${esc(name)}"/>\n</xfdf>\n`

// --- XFDF

const hex = (c: number[]): string => `#${(c.length === 1 ? [c[0], c[0], c[0]] : c.length === 4 ? [0, 1, 2].map((i) => (1 - c[i]) * (1 - c[3])) : c).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')}`
const pairs = (v: number[]): string => Array.from({ length: Math.floor(v.length / 2) }, (_, i) => `${short(v[i * 2])},${short(v[i * 2 + 1])}`).join(';')

function xfdf(list: Found[], name: string): string {
  const byRef = new Map(list.map((a) => [a.ref, a]))
  const rows = list.map(({ dict: d, page }) => {
    const type = typeOf(d)
    const attrs: [string, string | null | undefined][] = [['page', String(page)], ['rect', nums(d, 'Rect').map(short).join(',')], ['name', str(d, 'NM')], ['title', str(d, 'T')], ['subject', str(d, 'Subj')], ['date', str(d, 'M')], ['creationdate', str(d, 'CreationDate')],
      ['flags', FLAGS.filter((_, i) => (one(d, 'F') ?? 0) & 1 << i).join(',')], ['icon', str(d, 'Name')], ['IT', str(d, 'IT')]]
    const c = nums(d, 'C')
    if (c.length) attrs.push(['color', hex(c)])
    const ic = nums(d, 'IC')
    if (ic.length) attrs.push(['interior-color', hex(ic)])
    const ca = one(d, 'CA')
    if (ca !== null) attrs.push(['opacity', short(ca)])
    const bs = d.lookupMaybe(n('BS'), PDFDict)
    if (bs && one(bs, 'W') !== null) attrs.push(['width', short(one(bs, 'W')!)])
    const be = d.lookupMaybe(n('BE'), PDFDict)
    if (be && str(be, 'S') === 'C') attrs.push(['style', 'cloudy'], ['intensity', short(one(be, 'I') ?? 1)])
    const to = d.get(n('IRT'))
    if (to instanceof PDFRef && byRef.has(to)) attrs.push(['inreplyto', str(byRef.get(to)!.dict, 'NM')], ['replyType', str(d, 'RT') === 'Group' ? 'group' : 'reply'])
    if (nums(d, 'QuadPoints').length) attrs.push(['coords', nums(d, 'QuadPoints').map(short).join(',')])
    if (nums(d, 'RD').length) attrs.push(['fringe', nums(d, 'RD').map(short).join(',')])
    if (nums(d, 'CL').length) attrs.push(['callout', nums(d, 'CL').map(short).join(',')])
    const l = nums(d, 'L')
    if (type === 'Line' && l.length === 4) attrs.push(['start', `${short(l[0])},${short(l[1])}`], ['end', `${short(l[2])},${short(l[3])}`])
    const ends = d.lookup(n('LE'))
    if (ends instanceof PDFArray && ends.size() === 2) attrs.push(['head', String(ends.lookup(0)).slice(1)], ['tail', String(ends.lookup(1)).slice(1)])
    let inner = str(d, 'Contents') ? `<contents>${esc(str(d, 'Contents'))}</contents>` : ''
    if (type === 'FreeText' && str(d, 'DA')) inner += `<defaultappearance>${esc(str(d, 'DA'))}</defaultappearance>`
    if (nums(d, 'Vertices').length) inner += `<vertices>${pairs(nums(d, 'Vertices'))}</vertices>`
    const ink = d.lookup(n('InkList'))
    if (ink instanceof PDFArray) inner += `<inklist>${ink.asArray().map((_, i) => ink.lookup(i)).filter((g) => g instanceof PDFArray).map((g) => `<gesture>${pairs(g.asArray().map((_, k) => (g.lookup(k) as PDFNumber).asNumber()))}</gesture>`).join('')}</inklist>`
    return `<${TAGS[type]}${attrs.filter(([, v]) => v).map(([k, v]) => ` ${k}="${esc(v!)}"`).join('')}>${inner}</${TAGS[type]}>`
  })
  return wrap(`<annots>\n${rows.join('\n')}\n</annots>\n`, name)
}
const list = (s: string | undefined): number[] => (s ?? '').split(/[,;\s]+/).filter(Boolean).map(Number).filter(Number.isFinite)
const rgb = (s: string | undefined): number[] | null => { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(s ?? ''); return m && [1, 2, 3].map((i) => Math.round(parseInt(m[i], 16) / 255 * 10000) / 10000) }

/** Notun adını, sayfasını ve nesnesini verir. Yanıtın kime bağlandığı ada bakılarak sonra bulunur. */
interface Read { page: number; name: string; dict: PDFDict; to: string }
function fromXfdf(text: string, ctx: PDFContext): Read[] {
  const root = child(parseXml(text), 'xfdf')
  if (!root) throw new Error('Bu dosya bir XFDF dosyası değil.')
  return (child(root, 'annots')?.kids ?? []).flatMap((x): Read[] => {
    const type = TYPES[x.tag]
    const rect = list(x.attrs.rect)
    if (!type || rect.length !== 4) return []
    const d = ctx.obj({ Type: 'Annot', Subtype: type, Rect: rect })
    const put = (k: string, v: string | undefined): void => { if (v) d.set(n(k), PDFHexString.fromText(v)) }
    const name = (k: string, v: string | undefined): void => { if (v && /^[\w.#-]+$/.test(v)) d.set(n(k), n(v)) }
    const many = (k: string, v: number[] | null): void => { if (v?.length) d.set(n(k), ctx.obj(v)) }
    put('NM', x.attrs.name); put('T', x.attrs.title); put('Subj', x.attrs.subject); put('M', x.attrs.date); put('CreationDate', x.attrs.creationdate)
    name('Name', x.attrs.icon); name('IT', x.attrs.it)
    const flags = (x.attrs.flags ?? 'print').split(',').reduce((f, k) => f | (FLAGS.includes(k) ? 1 << FLAGS.indexOf(k) : 0), 0)
    d.set(n('F'), PDFNumber.of(flags))
    many('C', rgb(x.attrs.color)); many('IC', rgb(x.attrs['interior-color'])); many('QuadPoints', list(x.attrs.coords)); many('RD', list(x.attrs.fringe)); many('CL', list(x.attrs.callout))
    many('L', type === 'Line' ? [...list(x.attrs.start), ...list(x.attrs.end)] : null)
    if (x.attrs.head || x.attrs.tail) d.set(n('LE'), ctx.obj([x.attrs.head ?? 'None', x.attrs.tail ?? 'None'].map((v) => n(v.replace(/\W/g, '')))))
    const opacity = Number(x.attrs.opacity ?? NaN)
    if (opacity >= 0 && opacity <= 1) d.set(n('CA'), PDFNumber.of(opacity))
    const width = Number(x.attrs.width ?? NaN)
    if (width >= 0 && width < 100) d.set(n('BS'), ctx.obj({ W: width, S: 'S' }))
    if (x.attrs.style === 'cloudy') d.set(n('BE'), ctx.obj({ S: 'C', I: Number(x.attrs.intensity) || 1 }))
    many('Vertices', list(child(x, 'vertices')?.text))
    const ink = child(x, 'inklist')?.kids.map((g) => list(g.text)).filter((g) => g.length >= 4)
    if (ink?.length) d.set(n('InkList'), ctx.obj(ink))
    put('Contents', child(x, 'contents')?.text ?? (child(x, 'contents-richtext') ? flat(child(x, 'contents-richtext')!).trim() : ''))
    if (type === 'FreeText') d.set(n('DA'), PDFString.of((child(x, 'defaultappearance')?.text ?? '0 0 0 rg /Helv 12 Tf').replace(/[()\\]/g, '')))
    if (x.attrs.replytype === 'group') d.set(n('RT'), n('Group'))
    return [{ page: Number(x.attrs.page), name: x.attrs.name ?? '', dict: d, to: x.attrs.inreplyto ?? '' }]
  })
}
async function fromFdf(data: Uint8Array, doc: PDFDocument): Promise<Read[]> {
  const { ctx, fdf } = await parseFdf(data)
  const all = fdf.lookupMaybe(n('Annots'), PDFArray)
  const read: { page: number; dict: PDFDict; name: string; to: string }[] = []
  for (let i = 0; i < (all?.size() ?? 0); i++) {
    const d = all!.lookup(i)
    if (!(d instanceof PDFDict) || !TAGS[typeOf(d)]) continue
    const to = d.lookupMaybe(n('IRT'), PDFDict)
    // Dosyadaki eylemler alınmaz; not yalnızca nottur.
    read.push({ page: one(d, 'Page') ?? 0, name: str(d, 'NM'), dict: d, to: to ? str(to, 'NM') : '' })
  }
  for (const { dict } of read) for (const k of ['A', 'AA', 'P', 'Popup', 'IRT', 'Page', 'StructParent', 'OC']) dict.delete(n(k))
  const copy = PDFObjectCopier.for(ctx, doc.context)
  return read.map((r) => ({ ...r, dict: copy.copy(r.dict) }))
}

export async function importNotes({ m }: Env, bytes: Uint8Array, data: Uint8Array): Promise<{ bytes: Uint8Array; added: number; skipped: number }> {
  const doc = await load(m, bytes)
  const read = isFdf(data) ? await fromFdf(data, doc) : fromXfdf(text(data), doc.context)
  const pages = doc.getPages()
  const names = new Map(annots(doc).map((a) => [str(a.dict, 'NM'), a.ref]))
  const had = new Set(names.keys())
  let added = 0
  const fresh = read.filter((r) => Number.isInteger(r.page) && r.page >= 0 && r.page < pages.length && !(r.name && had.has(r.name)))
  for (const r of fresh) {
    const p = pages[r.page].node
    r.dict.set(n('P'), pages[r.page].ref)
    const ref = doc.context.register(r.dict)
    if (r.name) names.set(r.name, ref)
    if (!p.Annots()) p.set(n('Annots'), doc.context.obj([]))
    p.Annots()!.push(ref)
    added++
  }
  for (const r of fresh) if (r.to && names.has(r.to)) r.dict.set(n('IRT'), names.get(r.to)!)
  if (!added) throw new Error(read.length ? 'Dosyadaki notlar bu belgede zaten var ya da sayfaları bu belgede yok.' : 'Bu dosyada not yok.')
  const out = await using(m, await finish(m, doc), '', async (d) => { await d.edit({ type: 'dress' }); return d.save(false) })
  return { bytes: out, added, skipped: read.length - added }
}

// --- form verisi

export interface FieldValue { name: string; value: string | string[] }
const isFdf = (b: Uint8Array): boolean => Buffer.from(b.subarray(0, 1024)).includes('%FDF-')
function text(b: Uint8Array): string {
  const t = b[0] === 0xff && b[1] === 0xfe ? new TextDecoder('utf-16le').decode(b) : new TextDecoder().decode(b)
  return t.replace(/^\ufeff/, '')
}
const valueOf = (d: PDFDict, key = 'V'): string | string[] | null => {
  const v = d.lookup(n(key))
  if (v instanceof PDFArray) return v.asArray().map((_, i) => v.lookup(i)).map((x) => x instanceof PDFString || x instanceof PDFHexString ? x.decodeText() : '')
  return v instanceof PDFString || v instanceof PDFHexString || v instanceof PDFName ? v.decodeText() : null
}
/** Form ağacını gezer; adlar üst alanların adıyla birleşir. */
function walk(kids: PDFArray | undefined, before: string, type: string, depth: number, out: FieldValue[]): void {
  for (let i = 0; i < (kids?.size() ?? 0) && depth < 30; i++) {
    const f = kids!.lookup(i)
    if (!(f instanceof PDFDict)) continue
    const own = str(f, 'T')
    const name = [before, own].filter(Boolean).join('.')
    const ft = str(f, 'FT') || type
    const inner = f.lookup(n('Kids'))
    if (own && (ft === '' || ['Tx', 'Btn', 'Ch'].includes(ft)) && (f.get(n('V')) || (inner instanceof PDFArray ? !(inner.lookup(0) instanceof PDFDict && (inner.lookup(0) as PDFDict).get(n('T'))) : true)))
      if (!(ft === 'Btn' && (one(f, 'Ff') ?? 0) & 1 << 16)) out.push({ name, value: valueOf(f) ?? (ft === 'Btn' ? 'Off' : '') })
    if (inner instanceof PDFArray) walk(inner, name, ft, depth + 1, out)
  }
}
export async function formValues({ m }: Env, bytes: Uint8Array): Promise<FieldValue[]> {
  const doc = await load(m, bytes)
  const out: FieldValue[] = []
  walk(doc.catalog.lookupMaybe(n('AcroForm'), PDFDict)?.lookupMaybe(n('Fields'), PDFArray), '', '', 0, out)
  return out
}
const cell = (s: string): string => /[;"\n\r]/.test(s) || /^[=+\-@\t]/.test(s) ? `"${(/^[=+\-@\t]/.test(s) && !/^[+-]?[\d.,]+$/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s
export async function exportForm(env: Env, bytes: Uint8Array, format: string, name: string): Promise<{ bytes: Uint8Array; count: number }> {
  const list = await formValues(env, bytes)
  if (!list.length) throw new Error('Bu belgede form alanı yok.')
  const one = (v: string | string[]): string => Array.isArray(v) ? v.join('\n') : v
  let out: Uint8Array
  if (format === 'json') out = Buffer.from(JSON.stringify(Object.fromEntries(list.map((f) => [f.name, f.value])), null, 2))
  else if (format === 'csv') out = Buffer.from(`\ufeff${list.map((f) => cell(f.name)).join(';')}\r\n${list.map((f) => cell(one(f.value))).join(';')}\r\n`)
  else if (format === 'xfdf') out = Buffer.from(wrap(`<fields>\n${list.map((f) => `<field name="${esc(f.name)}">${[f.value].flat().map((v) => `<value>${esc(v)}</value>`).join('')}</field>`).join('\n')}\n</fields>\n`, name))
  else {
    const ctx = PDFContext.create()
    out = await seal(ctx, ctx.obj({ F: PDFHexString.fromText(name), Fields: list.map((f) => ctx.obj({ T: PDFHexString.fromText(f.name), V: Array.isArray(f.value) ? f.value.map((v) => PDFHexString.fromText(v)) : PDFHexString.fromText(f.value) })) }))
  }
  return { bytes: out, count: list.length }
}
export function parseCsv(s: string): string[][] {
  const head = s.split(/\r?\n/, 1)[0]
  const sep = [';', '\t', ','].reduce((a, b) => head.split(b).length > head.split(a).length ? b : a)
  const rows: string[][] = [[]]
  const token = new RegExp(`("(?:[^"]|"")*"|[^${sep}\\r\\n]*)(${sep}|\\r?\\n|$)`, 'g')
  for (const [all, v, end] of s.matchAll(token)) {
    if (!all) break
    rows.at(-1)!.push(v[0] === '"' ? v.slice(1, -1).replace(/""/g, '"') : v)
    if (end !== sep) { if (!end) break; rows.push([]) }
  }
  return rows.filter((r) => r.some(Boolean))
}
/** Form verisi dosyasındaki ad ve değerler. CSV'de ilk satır adlar, `row` okunacak satırdır. */
export async function readForm(_: Env, data: Uint8Array, ext: string, row = 1): Promise<FieldValue[]> {
  if (isFdf(data)) {
    const out: FieldValue[] = []
    walk((await parseFdf(data)).fdf.lookupMaybe(n('Fields'), PDFArray), '', '', 0, out)
    return out
  }
  const s = text(data)
  if (ext === 'json') {
    const o = JSON.parse(s) as unknown
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('JSON dosyasında alan adı ve değer çiftleri bekleniyor.')
    return Object.entries(o).map(([name, v]) => ({ name, value: Array.isArray(v) ? v.map(String) : v === null ? '' : String(v) }))
  }
  if (ext === 'csv' || ext === 'txt') {
    const rows = parseCsv(s)
    if (!rows[row]) throw new Error('Dosyada bu satır yok.')
    return rows[0].map((name, i) => ({ name, value: (rows[row][i] ?? '').replace(/^'(?=[=+\-@\t])/, '') }))
  }
  const root = child(parseXml(s), 'xfdf')
  if (!root) throw new Error('Bu dosya form verisi olarak okunamadı.')
  const out: FieldValue[] = []
  const go = (x: Xml, before: string): void => {
    for (const f of x.kids) if (f.tag === 'field') {
      const name = [before, f.attrs.name].filter(Boolean).join('.')
      const v = f.kids.filter((k) => k.tag === 'value').map((k) => k.text)
      if (v.length) out.push({ name, value: v.length > 1 ? v : v[0] })
      go(f, name)
    }
  }
  const fields = child(root, 'fields')
  if (fields) go(fields, '')
  return out
}
