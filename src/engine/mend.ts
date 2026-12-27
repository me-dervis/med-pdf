/**
 * Mac'te kaydedilen Türkçe PDF'lerde noktalı "i"nin hangi harf olduğu yazmaz; harf başka bir işaret (çoğu zaman "(") diye okunur.
 * Sayfada görünen şekil doğru olduğu için harf, gömülü yazı tipindeki çizimine bakılarak tanınır.
 */
import { FONTS } from './appearance'
import type { PdfDocument } from './pdf-document'
import { createHash } from 'node:crypto'
import { glyphs as finder, subset, tables } from './subset'

/** `code`: harfin belgedeki numarası; `width` ve `box` yazı boyuna oranla. */
export interface Dotted { code: number; width: number; box: [number, number, number, number] }
type Box = Dotted['box']

/** Şeklin çizgi kümelerinin sınırları. Ölçeklenmiş birleşik şekiller okunmaz. */
function contours(b: Buffer, glyf: number, spot: (g: number) => [number, number], g: number, deep = 0, most = 4): Box[] | null {
  const [from, to] = spot(g)
  if (to - from < 10 || deep > 4) return null
  let p = glyf + from
  const n = b.readInt16BE(p)
  p += 10
  if (n < 0) {
    const out: Box[] = []
    for (let more = true; more;) {
      const [flags, part] = [b.readUInt16BE(p), b.readUInt16BE(p + 2)]
      p += 4
      if (flags & 0xc8 || !(flags & 2)) return null
      const [dx, dy] = flags & 1 ? [b.readInt16BE(p), b.readInt16BE(p + 2)] : [b.readInt8(p), b.readInt8(p + 1)]
      p += flags & 1 ? 4 : 2
      const own = contours(b, glyf, spot, part, deep + 1, most)
      if (!own) return null
      out.push(...own.map((x): Box => [x[0] + dx, x[1] + dy, x[2] + dx, x[3] + dy]))
      more = !!(flags & 0x20)
    }
    return out
  }
  if (!n || n > most) return null
  const ends = Array.from({ length: n }, (_, i) => b.readUInt16BE(p + i * 2))
  p += n * 2
  p += 2 + b.readUInt16BE(p)
  const count = ends[n - 1] + 1
  const flags: number[] = []
  while (flags.length < count) { const f = b[p++]; flags.push(f); if (f & 8) for (let r = b[p++]; r > 0; r--) flags.push(f) }
  const axis = (short: number, same: number): number[] => {
    let v = 0
    return flags.slice(0, count).map((f) => { if (f & short) v += f & same ? b[p++] : -b[p++]; else if (!(f & same)) { v += b.readInt16BE(p); p += 2 } return v })
  }
  const [x, y] = [axis(2, 16), axis(4, 32)]
  return ends.map((e, i): Box => { const s = i ? ends[i - 1] + 1 : 0; const [a, c] = [x.slice(s, e + 1), y.slice(s, e + 1)]; return [Math.min(...a), Math.min(...c), Math.max(...a), Math.max(...c)] })
}
/** Taban çizgisinde duran bir gövde ve üstünde ayrı, yuvarlak ya da kare bir nokta. */
function isDottedI(c: Box[], em: number): boolean {
  if (c.length !== 2) return false
  const [stem, dot] = c[0][1] < c[1][1] ? c : [c[1], c[0]]
  const [w, h] = [dot[2] - dot[0], dot[3] - dot[1]]
  const middle = (b: Box): number => (b[0] + b[2]) / 2
  return Math.abs(stem[1]) < 0.03 * em && stem[3] > 0.35 * em && stem[3] < 0.62 * em && dot[1] > stem[3] && dot[3] < 0.9 * em
    && h > 0.05 * em && h < 0.2 * em && w / h > 0.75 && w / h < 1.4 && Math.abs(middle(stem) - middle(dot)) < 0.12 * em && stem[2] - stem[0] < 0.45 * em
}
/** Tanıdık bir yazı tipinde harfin çizimi: kaç çizgi kümesi var, ne kadar yer kaplıyor. */
type Shape = { n: number; box: Box } | null
let usual: ((c: number) => Shape) | undefined
function known(c: number): Shape {
  usual ??= ((): ((c: number) => Shape) => {
    const b = Buffer.from(FONTS.regular())
    const t = tables(b)!
    const [head, loca, glyf] = ['head', 'loca', 'glyf'].map((k) => t.get(k)!.at)
    const em = b.readUInt16BE(head + 18)
    const long = b.readInt16BE(head + 50) === 1
    const at = (g: number): number => long ? b.readUInt32BE(loca + g * 4) : b.readUInt16BE(loca + g * 2) * 2
    const find = finder(b)
    return (x) => { const list = contours(b, glyf, (g) => [at(g), at(g + 1)], find(x), 0, 40); return list && { n: list.length, box: around(list, em) } }
  })()
  return usual(c)
}
const around = (c: Box[], em: number): Box => [Math.min(...c.map((x) => x[0])) / em, Math.min(...c.map((x) => x[1])) / em, Math.max(...c.map((x) => x[2])) / em, Math.max(...c.map((x) => x[3])) / em]
/** Mac'in gömdüğü tipte harf numarasını şekle bağlayan küçük tablo (biçim 0 ya da 6). */
function codes(b: Buffer, at: number): [number, number][] {
  for (let i = 0; i < b.readUInt16BE(at + 2); i++) {
    const p = at + 4 + i * 8
    if (b.readUInt16BE(p) !== 1) continue
    const t = at + b.readUInt32BE(p + 4)
    const f = b.readUInt16BE(t)
    if (f === 0) return Array.from({ length: 256 }, (_, c) => [c, b[t + 6 + c]])
    if (f === 6) { const first = b.readUInt16BE(t + 6); return Array.from({ length: b.readUInt16BE(t + 8) }, (_, k) => [first + k, b.readUInt16BE(t + 10 + k * 2)]) }
  }
  return []
}
/** Adı yazılmamış öteki harfler (formüllerdeki küçük rakamlar): hangi harf olduğu bilinmez, belgenin kendi çizimiyle gösterilir. */
export interface Drawn { /** Adı yazılmamış numaralar; ötekiler yalnızca numarasıyla yazılabilir. */ unnamed: Set<number>; widths: Map<number, number>; boxes: Map<number, Box>; family: string; data: Uint8Array }
/** Metin kutusunda bu harfler, numaraları bu değere eklenmiş özel işaretlerdir. */
export const DRAWN = 0xe000
export function readDrawn(d: PdfDocument, font: number, b: Buffer, dot: Dotted | null): Drawn | null {
  try {
    const t = tables(b)
    if (!t) return null
    const list = codes(b, t.get('cmap')!.at)
    // Yalnızca Mac'in 33'ten başlayıp aralıksız numara verdiği tipler; ötekilerde numara harfin kendisidir.
    if (!list.length || list[0][0] !== 33 || list.some(([, g]) => !g) || b.readUInt16BE(t.get('cmap')!.at + 2) !== 1) return null
    const [head, hhea, hmtx, loca, glyf] = ['head', 'hhea', 'hmtx', 'loca', 'glyf'].map((k) => t.get(k)!.at)
    const em = b.readUInt16BE(head + 18)
    const long = b.readInt16BE(head + 50) === 1
    const at = (g: number): number => long ? b.readUInt32BE(loca + g * 4) : b.readUInt16BE(loca + g * 2) * 2
    const last = b.readUInt16BE(hhea + 34) - 1
    const { m } = d
    const widths = new Map<number, number>()
    const boxes = new Map<number, Box>()
    const unnamed = new Set<number>()
    const glyphs = new Map<number, number>()
    for (const [code, g] of list) {
      if (code > 255 || code === dot?.code || at(g + 1) - at(g) < 10) continue
      const want = contours(b, glyf, (q) => [at(q), at(q + 1)], g, 0, 40)
      if (!want) continue
      const box = around(want, em)
      boxes.set(code, box)
      widths.set(code, b.readUInt16BE(hmtx + Math.min(g, last) * 4) / em)
      glyphs.set(DRAWN + code, g)
      // Motor çizimi yazı boyuna oranla verir. Adı yazılmış bir harfte PDFium o adı taşıyan numaranın çizimini verir; aynı çizim geliyorsa bu numaranın adı yoktur.
      const path = m.FPDFFont_GetGlyphPath(font, code, 1000)
      const n = path ? m.FPDFGlyphPath_CountGlyphSegments(path) : 0
      if (n <= 0) continue
      const pts = d.withMem(8, (p) => Array.from({ length: n }, (_, i) => { const s = m.FPDFGlyphPath_GetGlyphPathSegment(path, i); return m.FPDFPathSegment_GetPoint(s, p, p + 4) ? [d.view().getFloat32(p, true) * em, d.view().getFloat32(p + 4, true) * em] : [0, 0] }))
      const side = (k: number, of: (...v: number[]) => number, from: Box[] | number[][]): number => of(...from.map((x) => x[k]))
      const near = (a: number, c: number): boolean => Math.abs(a - c) < 0.006 * em
      if (!near(side(0, Math.min, pts), side(0, Math.min, want)) || !near(side(1, Math.min, pts), side(1, Math.min, want)) || !near(side(0, Math.max, pts), side(2, Math.max, want)) || !near(side(1, Math.max, pts), side(3, Math.max, want))) continue
      // Numarası rastlantıyla kendi harfine denk gelen harf ("N" gibi) olağan bir harftir.
      const like = /[A-Za-z]/.test(String.fromCharCode(code)) ? known(code) : null
      if (like && like.n === want.length && Math.abs(like.box[1] - box[1]) < 0.06 && Math.abs(like.box[3] - box[3]) < 0.1 && Math.abs(like.box[2] - like.box[0] - box[2] + box[0]) < 0.2) continue
      unnamed.add(code)
    }
    if (!glyphs.size) return null
    const data = subset(b, [...glyphs.keys()], glyphs)
    return { unnamed, widths, boxes, family: `belge-${createHash('sha1').update(data).digest('hex').slice(0, 16)}`, data: new Uint8Array(data) }
  } catch { return null }
}
export function readDotted(b: Buffer): Dotted | null {
  try {
    const t = tables(b)
    // Word'ün ve öteki programların tam gömdüğü tiplerde harflerin adı zaten bellidir; onlarda "i" kendi numarasındadır.
    if (!t) return null
    const [head, hhea, hmtx, loca, glyf] = ['head', 'hhea', 'hmtx', 'loca', 'glyf'].map((k) => t.get(k)!.at)
    const em = b.readUInt16BE(head + 18)
    const long = b.readInt16BE(head + 50) === 1
    const count = b.readUInt16BE(t.get('maxp')!.at + 4)
    const spot = (g: number): [number, number] => g >= count ? [0, 0] : long ? [b.readUInt32BE(loca + g * 4), b.readUInt32BE(loca + g * 4 + 4)] : [b.readUInt16BE(loca + g * 2) * 2, b.readUInt16BE(loca + g * 2 + 2) * 2]
    for (const [code, g] of codes(b, t.get('cmap')!.at)) {
      if (!g || code <= 32 || code > 255 || code === 0x69) continue
      const c = contours(b, glyf, spot, g)
      if (!c || !isDottedI(c, em)) continue
      const last = b.readUInt16BE(hhea + 34) - 1
      return { code, width: b.readUInt16BE(hmtx + Math.min(g, last) * 4) / em, box: around(c, em) }
    }
  } catch { /* bozuk yazı tipi: harfler olduğu gibi okunur */ }
  return null
}

/** Harfin sayfada kapladığı yer, verilen çizimin kaplayacağı yere uyuyor mu? `p`: en az 32 bayt. */
function fits(d: PdfDocument, tp: number, i: number, p: number, box: Box, slack: number): boolean {
  const { m } = d
  const f64 = (o: number): number => d.view().getFloat64(p + o, true)
  const f32 = (o: number): number => d.view().getFloat32(p + o, true)
  if (!m.FPDFText_GetCharOrigin(tp, i, p, p + 8)) return false
  const [x, y] = [f64(0), f64(8)]
  if (!m.FPDFText_GetMatrix(tp, i, p)) return false
  const [a, b, e, f] = [f32(0), f32(4), f32(8), f32(12)]
  const size = m.FPDFText_GetFontSize(tp, i)
  if (!m.FPDFText_GetCharBox(tp, i, p, p + 8, p + 16, p + 24)) return false
  const seen = [f64(0), f64(16), f64(8), f64(24)]
  const [x0, y0, x1, y1] = box
  const at = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([u, v]) => [x + (a * u + e * v) * size, y + (b * u + f * v) * size])
  const want = [Math.min(...at.map((q) => q[0])), Math.min(...at.map((q) => q[1])), Math.max(...at.map((q) => q[0])), Math.max(...at.map((q) => q[1]))]
  return want.every((v, k) => Math.abs(v - seen[k]) < slack * size * Math.max(Math.hypot(a, b), Math.hypot(e, f)) + 0.02)
}
/** Harfin satırda ilerlettiği yol; yerleri birbirine benzeyen harfleri (𝐻 ile 𝐾) ayırır. */
function advances(d: PdfDocument, tp: number, i: number, p: number, width: number): boolean {
  const f32 = (o: number): number => d.view().getFloat32(p + o, true)
  if (!d.m.FPDFText_GetMatrix(tp, i, p)) return false
  const [a, b, e, f] = [f32(0), f32(4), f32(8), f32(12)]
  if (Math.abs(b) > 0.01 * Math.abs(a) || Math.abs(e) > 0.4 * Math.abs(f)) return true
  const size = d.m.FPDFText_GetFontSize(tp, i) * Math.abs(a)
  return !!d.m.FPDFText_GetLooseCharBox(tp, i, p) && Math.abs((f32(8) - f32(0)) / size - width) < 0.004
}
/** PDFium'un yeniden yazamadığı matematik harflerinin (𝐸, 𝑚) belgedeki numaraları, nesne nesne ve sırasıyla. */
export function mathCodes(d: PdfDocument, tp: number): Map<number, (number | null)[]> {
  const out = new Map<number, (number | null)[]>()
  d.withMem(32, (p) => {
    for (let i = 0, n = d.m.FPDFText_CountChars(tp); i < n; i++) {
      const c = d.m.FPDFText_GetUnicode(tp, i)
      if (c < 0x10000 && (c < 0xd800 || c > 0xdbff)) continue
      const o = d.m.FPDFText_GetTextObject(tp, i)
      if (!o) continue
      const own = d.drawn(d.m.FPDFTextObj_GetFont(o))
      const hit = own ? [...own.boxes].filter(([code, box]) => fits(d, tp, i, p, box, 0.012) && advances(d, tp, i, p, Math.max(own.widths.get(code)!, box[2]) - Math.min(0, box[0]))).map(([code]) => code) : []
      const l = out.get(o) ?? []
      l.push(hit.length === 1 ? hit[0] : null)
      out.set(o, l)
    }
  })
  return out
}
/** Yanlış okunan harflerin sıra numaraları. */
export function mended(d: PdfDocument, tp: number): Set<number> {
  const { m } = d
  const out = new Set<number>()
  let [last, now]: [number, Dotted | null] = [0, null]
  d.withMem(32, (p) => {
    for (let i = 0, n = m.FPDFText_CountChars(tp); i < n; i++) {
      const c = m.FPDFText_GetUnicode(tp, i)
      if (c <= 32 || c > 255) continue
      const o = m.FPDFText_GetTextObject(tp, i)
      if (!o) continue
      if (o !== last) { last = o; now = d.dotted(m.FPDFTextObj_GetFont(o)) }
      if (now?.code !== c) continue
      // Aynı işaret belgede gerçekten de geçebilir; harfin kapladığı yer "i"ninkine uyuyorsa "i"dir.
      if (fits(d, tp, i, p, now.box, 0.05)) out.add(i)
    }
  })
  return out
}

/** Okunan yazıdaki yanlış işaretleri düzeltir. `list`: yazının harfleri, sırasıyla. */
export function mend(text: string, list: { code: number; fix: boolean }[]): string {
  if (!list.some((l) => l.fix)) return text
  let k = 0
  return [...text].map((c) => {
    if (!c.trim()) return c
    // PDFium metne harf ekleyip çıkarabilir; sıra birkaç harf içinde yeniden bulunur.
    for (let j = k; j < Math.min(k + 4, list.length); j++) if (list[j].code === c.codePointAt(0)) { k = j + 1; return list[j].fix ? 'i' : c }
    return c
  }).join('')
}
/** Bir yazı nesnesinin metni; `fixed` nesnede düzeltilen harf olup olmadığını söyler. */
export function objectTexts(d: PdfDocument, tp: number): (obj: number) => { text: string; fixed: boolean } {
  const fix = mended(d, tp)
  const lists = new Map<number, { code: number; fix: boolean }[]>()
  if (fix.size) for (let i = 0, n = d.m.FPDFText_CountChars(tp); i < n; i++) {
    const o = d.m.FPDFText_GetTextObject(tp, i)
    const code = d.m.FPDFText_GetUnicode(tp, i)
    if (o && code > 32) { const l = lists.get(o) ?? []; l.push({ code, fix: fix.has(i) }); lists.set(o, l) }
  }
  return (obj) => {
    const text = d.readUtf16((b, n) => d.m.FPDFTextObj_GetText(obj, tp, b, n))
    const list = lists.get(obj)
    return list?.some((l) => l.fix) ? { text: mend(text, list), fixed: true } : { text, fixed: false }
  }
}
