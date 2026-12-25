/** Sayfa içeriğini komut komut okur: hangi yazı tipi, renk ve saydamlık gerçekten kullanılıyor. */
import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFStream, type PDFDocument, type PDFPage } from '@cantoo/pdf-lib'

const N = PDFName.of
export const plainName = (o: unknown): string => o instanceof PDFName ? o.decodeText() : ''
export function decoded(s: PDFStream): Uint8Array {
  if (!(s instanceof PDFRawStream)) return s.getContents()
  try { return decodePDFRawStream(s).decode() } catch { return new Uint8Array() }
}
/** Sıkıştırma öncesi uygulanan fark kodlamasını geri alır; desteklenmeyen biçimde null. */
export function unpredict(b: Uint8Array, p: PDFDict): Uint8Array | null {
  const n = (k: string, or: number): number => { const v = p.lookup(PDFName.of(k)); return v instanceof PDFNumber ? v.asNumber() : or }
  const kind = n('Predictor', 1)
  if (kind < 2) return b
  const [colors, bits] = [n('Colors', 1), n('BitsPerComponent', 8)]
  const size = Math.max(1, Math.ceil(colors * bits / 8))
  const row = Math.ceil(n('Columns', 1) * colors * bits / 8)
  if (kind === 2) {
    if (bits !== 8) return null
    const out = b.slice()
    for (let i = 0; i < out.length; i++) if (i % row >= colors) out[i] += out[i - colors]
    return out
  }
  const rows = Math.ceil(b.length / (row + 1))
  const out = new Uint8Array(rows * row)
  for (let y = 0; y < rows; y++) for (let x = 0; x < row; x++) {
    const at = y * row + x
    const [a, u, c] = [x >= size ? out[at - size] : 0, y ? out[at - row] : 0, y && x >= size ? out[at - row - size] : 0]
    const f = b[y * (row + 1)]
    const e = a + u - c
    const [pa, pb, pc] = [Math.abs(e - a), Math.abs(e - u), Math.abs(e - c)]
    out[at] = (b[y * (row + 1) + 1 + x] ?? 0) + (f === 1 ? a : f === 2 ? u : f === 3 ? (a + u) >> 1 : f === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? u : c) : 0)
  }
  return out
}
type Token = { op: string } | { name: string } | { num: number } | { other: true }
const SPACE = new Set([0, 9, 10, 12, 13, 32])
const DELIM = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)))
/** Dizgelerin içi atlanır; içlerindeki harfler komut sanılmaz. */
export function* tokens(b: Uint8Array): Generator<Token> {
  let i = 0
  const word = (): string => { const s = i; while (i < b.length && !SPACE.has(b[i]) && !DELIM.has(b[i])) i++; return Buffer.from(b.buffer, b.byteOffset + s, i - s).toString('latin1') }
  while (i < b.length) {
    const c = b[i]
    if (SPACE.has(c)) { i++; continue }
    if (c === 0x25) { while (i < b.length && b[i] !== 10 && b[i] !== 13) i++; continue }
    if (c === 0x28) { let deep = 0; do { if (b[i] === 0x5c) i++; else if (b[i] === 0x28) deep++; else if (b[i] === 0x29) deep--; i++ } while (deep && i < b.length); yield { other: true }; continue }
    if (c === 0x3c && b[i + 1] !== 0x3c) { while (i < b.length && b[i] !== 0x3e) i++; i++; yield { other: true }; continue }
    if (c === 0x2f) { i++; yield { name: word().replace(/#([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))) }; continue }
    if (DELIM.has(c)) { i++; yield { other: true }; continue }
    const w = word()
    if (/^[-+.\d]/.test(w) && Number.isFinite(Number(w))) { yield { num: Number(w) }; continue }
    yield { op: w }
    if (w === 'ID') {
      // Satır içi resmin baytları komut değildir; boşlukla çevrili EI'ye kadar atlanır.
      i++
      while (i < b.length && !(SPACE.has(b[i]) && b[i + 1] === 0x45 && b[i + 2] === 0x49 && (i + 3 >= b.length || SPACE.has(b[i + 3])))) i++
    }
  }
}

export interface Usage { fonts: Set<PDFDict>; colors: Set<string>; spots: Set<string>; transparent: boolean; images: PDFDict[]; ps: boolean }
/** Renk uzayının baskıdaki karşılığı; özel renkler adıyla ayrıca toplanır. */
function color(o: unknown, res: PDFDict | undefined, u: Usage, deep = 0): void {
  if (deep > 6) return
  if (o instanceof PDFName) {
    const n = o.decodeText()
    const known = ({ DeviceRGB: 'rgb', RGB: 'rgb', DeviceCMYK: 'cmyk', CMYK: 'cmyk', DeviceGray: 'gray', G: 'gray', CalRGB: 'icc', CalGray: 'icc', Pattern: '' } as Record<string, string>)[n]
    if (known !== undefined) { if (known) u.colors.add(known); return }
    const next = res?.lookupMaybe(N('ColorSpace'), PDFDict)?.lookup(o)
    if (next && next !== o) color(next, res, u, deep + 1)
  } else if (o instanceof PDFArray && o.size()) {
    const kind = plainName(o.lookup(0))
    if (kind === 'ICCBased') { const s = o.lookup(1); const n = s instanceof PDFStream ? s.dict.lookupMaybe(N('N'), PDFNumber)?.asNumber() : 0; u.colors.add(n === 4 ? 'icc-cmyk' : 'icc') }
    else if (kind === 'Separation') { const n = plainName(o.lookup(1)); if (n !== 'None' && n !== 'All') u.spots.add(n); color(o.lookup(2), res, u, deep + 1) }
    else if (kind === 'DeviceN') { const l = o.lookup(1); if (l instanceof PDFArray) l.asArray().forEach((x) => { const n = plainName(x); if (n && !['None', 'Cyan', 'Magenta', 'Yellow', 'Black'].includes(n)) u.spots.add(n) }); color(o.lookup(2), res, u, deep + 1) }
    else if (kind === 'Indexed' || kind === 'I' || kind === 'Pattern') color(o.lookup(1), res, u, deep + 1)
    else if (['Lab', 'CalRGB', 'CalGray'].includes(kind)) u.colors.add('icc')
    else color(o.lookup(0), res, u, deep + 1)
  }
}
export function scanPage(doc: PDFDocument, page: PDFPage): Usage {
  const u: Usage = { fonts: new Set(), colors: new Set(), spots: new Set(), transparent: false, images: [], ps: false }
  const seen = new Set<unknown>()
  const sub = (d: PDFDict | undefined, k: string, name: string): unknown => { const m = d?.lookup(N(k)); return m instanceof PDFDict ? m.lookup(N(name)) : undefined }
  const run = (bytes: Uint8Array, res: PDFDict | undefined): void => {
    let last: string[] = []
    for (const t of tokens(bytes)) {
      if ('name' in t) { last.push(t.name); continue }
      if (!('op' in t)) continue
      const name = last.at(-1) ?? ''
      switch (t.op) {
        case 'Tf': { const f = sub(res, 'Font', name); if (f instanceof PDFDict) { u.fonts.add(f); type3(f, res) } break }
        case 'rg': case 'RG': u.colors.add('rgb'); break
        case 'k': case 'K': u.colors.add('cmyk'); break
        case 'g': case 'G': u.colors.add('gray'); break
        case 'cs': case 'CS': color(N(name), res, u); break
        case 'scn': case 'SCN': if (name) { const p = sub(res, 'Pattern', name); if (p instanceof PDFStream) form(p, res); else if (p instanceof PDFDict) shade(p.lookup(N('Shading')), res) } break
        case 'sh': shade(sub(res, 'Shading', name), res); break
        case 'gs': { const g = sub(res, 'ExtGState', name); if (g instanceof PDFDict) state(g, res); break }
        case 'Do': { const x = sub(res, 'XObject', name); if (x instanceof PDFStream) object(x, res); break }
        // Satır içi resim: renk uzayı CS anahtarından sonra gelir.
        case 'ID': { const at = last.findIndex((n) => n === 'CS' || n === 'ColorSpace'); if (at >= 0 && last[at + 1]) color(N(last[at + 1]), res, u); break }
      }
      last = []
    }
  }
  const shade = (s: unknown, res: PDFDict | undefined): void => { const d = s instanceof PDFStream ? s.dict : s; if (d instanceof PDFDict) color(d.lookup(N('ColorSpace')), res, u) }
  const state = (g: PDFDict, res: PDFDict | undefined): void => {
    const alpha = (k: string): number => g.lookupMaybe(N(k), PDFNumber)?.asNumber() ?? 1
    const blend = g.lookup(N('BM'))
    const mask = g.lookup(N('SMask'))
    if (alpha('ca') < 1 || alpha('CA') < 1 || mask instanceof PDFDict || (blend && !['Normal', 'Compatible'].includes(plainName(blend instanceof PDFArray ? blend.lookup(0) : blend)))) u.transparent = true
    if (mask instanceof PDFDict) { const f = mask.lookup(N('G')); if (f instanceof PDFStream) form(f, res) }
    const font = g.lookup(N('Font')); const f = font instanceof PDFArray ? font.lookup(0) : null
    if (f instanceof PDFDict) u.fonts.add(f)
  }
  const form = (s: PDFStream, res: PDFDict | undefined): void => {
    if (seen.has(s)) return
    seen.add(s)
    run(decoded(s), s.dict.lookupMaybe(N('Resources'), PDFDict) ?? res)
  }
  const object = (s: PDFStream, res: PDFDict | undefined): void => {
    const kind = plainName(s.dict.lookup(N('Subtype')))
    if (kind === 'PS') { u.ps = true; return }
    if (kind === 'Form') { const g = s.dict.lookup(N('Group')); if (g instanceof PDFDict && plainName(g.lookup(N('S'))) === 'Transparency') color(g.lookup(N('CS')) ?? N('Pattern'), res, u); return form(s, res) }
    if (kind !== 'Image' || seen.has(s)) return
    seen.add(s)
    u.images.push(s.dict)
    if (s.dict.lookup(N('SMask')) instanceof PDFStream) u.transparent = true
    if (String(s.dict.lookup(N('ImageMask'))) !== 'true') color(s.dict.lookup(N('ColorSpace')), res, u)
  }
  const type3 = (f: PDFDict, res: PDFDict | undefined): void => {
    if (plainName(f.lookup(N('Subtype'))) !== 'Type3' || seen.has(f)) return
    seen.add(f)
    const procs = f.lookupMaybe(N('CharProcs'), PDFDict)
    for (const [, r] of procs?.entries() ?? []) { const s = doc.context.lookup(r); if (s instanceof PDFStream) run(decoded(s), f.lookupMaybe(N('Resources'), PDFDict) ?? res) }
  }
  const res = page.node.Resources()
  const c = page.node.lookup(N('Contents'))
  const parts = c instanceof PDFArray ? c.asArray().map((r) => doc.context.lookup(r)) : [c]
  run(Buffer.concat(parts.flatMap((s) => s instanceof PDFStream ? [decoded(s), Buffer.from('\n')] : [])), res)
  for (const a of annotations(page)) {
    const n = a.lookup(N('AP')); const look = n instanceof PDFDict ? n.lookup(N('N')) : null
    if (look instanceof PDFStream) form(look, res)
    else if (look instanceof PDFDict) for (const [, r] of look.entries()) { const s = doc.context.lookup(r); if (s instanceof PDFStream) form(s, res) }
  }
  return u
}
export const annotations = (page: PDFPage): PDFDict[] => (page.node.Annots()?.asArray() ?? []).map((r) => page.doc.context.lookup(r)).filter((x) => x instanceof PDFDict)

/** Yazı tipinin adı ve dosyada bulunup bulunmadığı. */
export function fontInfo(f: PDFDict): { name: string; embedded: boolean } {
  const name = plainName(f.lookup(N('BaseFont'))).replace(/^[A-Z]{6}\+/, '') || 'adsız'
  if (plainName(f.lookup(N('Subtype'))) === 'Type3') return { name, embedded: true }
  const kids = f.lookup(N('DescendantFonts'))
  const real = kids instanceof PDFArray ? kids.lookup(0) : f
  const d = real instanceof PDFDict ? real.lookup(N('FontDescriptor')) : null
  return { name, embedded: d instanceof PDFDict && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => d.lookup(N(k)) instanceof PDFStream) }
}
