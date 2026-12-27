/** Word için sayfa düzeni: yazı tipi, girinti, satır aralığı, çizgili tablo, içindekiler satırı ve şekiller. */
import jpeg from 'jpeg-js'
import type { PdfDocument } from '../engine/pdf-document'
import { mended } from '../engine/mend'
import type { Rect } from '../shared/types'
import { nearest } from '../engine/families'
import { png } from './layout'

export interface Run { text: string; font: string; size: number; bold: boolean; italic: boolean; color: string; under?: boolean; rise?: 1 | -1 }
export interface Pic extends Rect { data: Uint8Array; type: 'png' | 'jpg'; /** Satır içinde duran denklem. */ sum?: boolean }
/** Satırın aralıkla ayrılmış parçası: yazı ya da şekil. */
export interface Seg { x: number; right: number; runs: Run[]; pic?: Pic; /** İlk sözcüğün genişliği. */ lead: number }
export interface Row { x: number; right: number; top: number; bottom: number; base: number; size: number; segs: Seg[] }
export interface Text { kind: 'text'; rows: Row[]; runs: Run[]; align: 'left' | 'center' | 'right' | 'both'; left: number; first: number; right: number; pitch: number; before: number; after: number
  /** Noktalarla sayfa numarasına giden satır. */ leader?: Run[]
  /** Aralıklı parçaların başladığı yerler. */ tabs?: number[]
  segs?: Seg[]; level: number; page: number; joined?: boolean; start?: boolean; tie?: boolean; fill?: string }
export interface Cell { row: number; col: number; rows: number; cols: number; text: Item[]; /** Yazının hücre kenarlarından uzaklığı. */ inset?: [number, number]; sides: [boolean, boolean, boolean, boolean]; fill?: string; valign: 'top' | 'center' | 'bottom' }
export interface Grid { kind: 'grid'; x: number; widths: number[]; heights: number[]; cells: Cell[]; pad: number; before: number; after: number; page: number; start?: boolean; color?: string; /** Yan yana bölümler: yüksekliği yazı belirler. */ loose?: boolean; /** Çizgisiz tablo. */ open?: boolean }
export type Item = Text | Grid
export interface Sheet { width: number; height: number; top: number; left: number; right: number; low: number; items: Item[]; head: Row[]; foot: Row[]; /** Yazının arkasında duran sayfa zemini. */ back: Pic[]; /** Bütün yazısı önceki sayfadaki paragrafa katıldı. */ merged?: boolean }

interface Ch { c: string; x: number; r: number; top: number; bottom: number; base: number; size: number; font: string; bold: boolean; italic: boolean; color: string; space: boolean; math: boolean; order: number; soft: boolean }
interface Bar { a: number; b: number; at: number; color?: string }
interface Area extends Rect { color: string; /** Sayfanın arkasına resim olarak konur; yazıya ayrıca zemin verilmez. */ behind?: boolean }

/** PostScript adından ("ABCDEF+TimesNewRomanPS-BoldMT") bilgisayardaki yazı tipi adı. */
export function family(name: string, flags = 0): string {
  const raw = name.replace(/^[A-Z]{6}\+/, '')
  if (/^(cmmi|cmsy|cmex|msam|msbm)\d*/i.test(raw) || /cambria\s*math/i.test(raw)) return 'Cambria Math'
  if (/^(cm|sf|lm)[a-z]{1,5}\d+/i.test(raw)) return /tt/i.test(raw.slice(2, 5)) ? 'Courier New' : 'Times New Roman'
  const base = raw.split(/[-,]/)[0].replace(/(PSMT|PS|MT)$/, '').replace(/(Bold|Italic|Oblique|Regular)+$/, '')
  const known: Record<string, string> = { TimesNewRoman: 'Times New Roman', Times: 'Times New Roman', NimbusRomNo9L: 'Times New Roman', Helvetica: 'Arial', ArialMT: 'Arial', NimbusSanL: 'Arial', CourierNew: 'Courier New', Courier: 'Courier New' }
  if (known[base]) return known[base]
  if (!base || /^(F|T|TT|C\d_|Type3)?\d*$/.test(base)) return flags & 1 ? 'Courier New' : flags & 2 ? 'Times New Roman' : 'Arial'
  const own = base.replace(/_/g, ' ').replace(/([a-zçğıöşü])([A-Z])/g, '$1 $2')
  // Word'ün tanımadığı yazı tipi yerine rastgele biri gelir ve harfler dağılır; yakını yazılır.
  if (/^(Arial( Narrow| Black)?|Calibri( Light)?|Cambria|Candara|Consolas|Constantia|Corbel|Courier New|Garamond|Georgia|Tahoma|Verdana|Segoe UI|Trebuchet MS|Century( Gothic| Schoolbook)?|Book Antiqua|Bookman Old Style|Palatino Linotype|Comic Sans MS|Franklin Gothic.*|Symbol|Wingdings.*|Aptos.*|Impact|Sylfaen)$/i.test(own)) return own
  const like = nearest(raw, flags)
  return /^(Courier New|Calibri|Verdana|Tahoma|Segoe UI|Trebuchet MS|Georgia|Times New Roman)$/.test(like) ? like : 'Arial'
}
const isMath = (font: string, code: number): boolean => /math|symbol|cmmi|cmsy|cmex/i.test(font) || (code >= 0x1d400 && code <= 0x1d7ff)

const SIGNS: Record<number, string> = { 0xf0b7: '•', 0xf0a7: '▪', 0xf0d8: '►', 0xf0fc: '✓', 0xf06f: '○', 0xf0a8: '□', 0xf0e0: '→' }
function letters(d: PdfDocument, page: number, tp: number): { list: Ch[]; turned: Rect[]; slant: number } {
  const { m } = d
  const list: Ch[] = []
  const turned: Rect[] = []
  let slant = 0
  const fix = mended(d, tp)
  const fonts = new Map<string, { font: string; bold: boolean; italic: boolean }>()
  d.withMem(280, (p) => {
    let gap = false
    for (let i = 0, n = m.FPDFText_CountChars(tp); i < n; i++) {
      const code = fix.has(i) ? 0x69 : m.FPDFText_GetUnicode(tp, i)
      if (code === 2) { const l = list.at(-1); if (l) list.push({ ...l, c: '-', x: l.r, r: l.r + l.size * 0.33, space: false, soft: true, order: i }); continue }
      if (code <= 32 || code === 0xa0) { gap = true; continue }
      if (code >= 0xdc00 && code <= 0xdfff) continue
      if (!m.FPDFText_GetLooseCharBox(tp, i, p)) continue
      const f = (o: number): number => d.view().getFloat32(p + o, true)
      const box = d.toSeen(page, f(0), f(4), f(8), f(12))
      if (!m.FPDFText_GetCharOrigin(tp, i, p, p + 8)) continue
      const [ox, oy] = [d.view().getFloat64(p, true), d.view().getFloat64(p + 8, true)]
      const o = d.toSeen(page, ox, oy, ox, oy)
      const mt = m.FPDFText_GetMatrix(tp, i, p) ? [f(0), f(4), f(8), f(12)] : [1, 0, 0, 1]
      const size = Math.round(Math.abs(m.FPDFText_GetFontSize(tp, i)) * Math.hypot(mt[2], mt[3]) * 2) / 2
      if (!(size > 0.5 && size < 2000)) continue
      // Yazının yönü sayfada görüldüğü gibi ölçülür; çapraz yazı filigrandır ve metne karışmaz.
      const way = d.toSeen(page, ox, oy, ox + mt[0] * 40 / (Math.hypot(mt[0], mt[1]) || 1), oy + mt[1] * 40 / (Math.hypot(mt[0], mt[1]) || 1))
      if (way.h > way.w * 0.12) { if (way.w < way.h * 0.12) turned.push(box); else slant++; continue }
      const k = m.FPDFText_GetFontInfo(tp, i, p, 200, p + 204)
      const flags = d.view().getInt32(p + 204, true)
      const name = k > 1 ? new TextDecoder().decode(d.bytes(p, Math.min(k, 200) - 1)) : ''
      let st = fonts.get(name)
      if (!st) { st = { font: family(name, Math.max(0, flags)), bold: /bold|black|heavy|semibold|demi/i.test(name), italic: /italic|oblique/i.test(name) || (flags > 0 && !!(flags & 64)) }; fonts.set(name, st) }
      m.FPDFText_GetFillColor(tp, i, p, p + 4, p + 8, p + 12)
      const color = [0, 4, 8].map((q) => (d.view().getUint32(p + q, true) & 255).toString(16).padStart(2, '0')).join('')
      // Bazı sürümler Unicode'un üst düzleminde iki yarım kod verir.
      const low = code >= 0xd800 && code <= 0xdbff ? m.FPDFText_GetUnicode(tp, i + 1) : 0
      const full = low ? 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00) : code
      // Symbol ve Wingdings işaretleri başka yazı tipinde kutu görünür.
      const sign = SIGNS[full]
      list.push({ c: sign ?? String.fromCodePoint(full), x: box.x, r: box.x + box.w, top: box.y, bottom: box.y + box.h, base: o.y, size, ...st, ...((sign || /^(symbol|wingdings|webdings|zapf ?dingbats)/i.test(st.font)) && { font: 'Arial' }), bold: st.bold || m.FPDFText_GetFontWeight(tp, i) >= 600, color, space: gap, math: isMath(name, full), order: i, soft: false })
      gap = false
    }
  })
  return { list, turned, slant }
}

interface Ink { across: Bar[]; down: Bar[]; fills: Area[]; dots: Area[]; art: Rect[]; pictures: (Rect & { px: number })[] }
/** Çizgiler, dolgular, serbest çizimler ve resimler. Form içindekiler de gezilir. */
function ink(d: PdfDocument, page: number): Ink {
  const { m } = d
  const out: Ink = { across: [], down: [], fills: [], dots: [], art: [], pictures: [] }
  type M = number[]
  const mul = (a: M, b: M): M => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]]
  d.withMem(48, (p) => {
    const f = (o: number): number => d.view().getFloat32(p + o, true)
    const walk = (count: number, get: (i: number) => number, at: M, depth: number): void => {
      for (let i = 0; i < count; i++) {
        const o = get(i)
        const type = m.FPDFPageObj_GetType(o)
        if (type === 5) {
          if (depth < 5 && m.FPDFPageObj_GetMatrix(o, p)) { const own = [0, 4, 8, 12, 16, 20].map(f); walk(m.FPDFFormObj_CountObjects(o), (k) => m.FPDFFormObj_GetObject(o, k), mul(own, at), depth + 1) }
          continue
        }
        if (type === 1 || !m.FPDFPageObj_GetBounds(o, p, p + 4, p + 8, p + 12)) continue
        const [l, b, r, t] = [f(0), f(4), f(8), f(12)]
        const c = [[l, b], [r, b], [l, t], [r, t]].map(([x, y]) => [x * at[0] + y * at[2] + at[4], x * at[1] + y * at[3] + at[5]])
        const box = d.toSeen(page, Math.min(...c.map((q) => q[0])), Math.max(...c.map((q) => q[1])), Math.max(...c.map((q) => q[0])), Math.min(...c.map((q) => q[1])))
        if (type === 3) { const px = m.FPDFImageObj_GetImagePixelSize(o, p, p + 4) ? d.view().getUint32(p, true) : 0; if (box.w > 4 && box.h > 4) out.pictures.push({ ...box, px }); continue }
        if (type !== 2) { if (box.w > 8 && box.h > 8) out.art.push(box); continue }
        const drawn = m.FPDFPath_GetDrawMode(o, p, p + 4) ? [d.view().getInt32(p, true) !== 0, d.view().getInt32(p + 4, true) !== 0] : [true, false]
        if (!drawn[0] && !drawn[1]) continue
        if (drawn[0] && m.FPDFPageObj_GetFillColor(o, p, p + 4, p + 8, p + 12) && d.view().getUint32(p + 12, true) === 0) continue
        const paintOf = drawn[1] && !drawn[0] ? m.FPDFPageObj_GetStrokeColor : m.FPDFPageObj_GetFillColor
        const color = paintOf(o, p, p + 4, p + 8, p + 12) ? [0, 4, 8].map((q) => (d.view().getUint32(p + q, true) & 255).toString(16).padStart(2, '0')).join('') : '000000'
        if (Math.min(box.w, box.h) > 1.5 && Math.max(box.w, box.h) < 7 && Math.abs(box.w - box.h) < 1) out.dots.push({ ...box, color })
        if (box.w <= 2.2 && box.h <= 2.2) { out.across.push({ a: box.x, b: box.x + box.w, at: box.y + box.h / 2, color }); out.down.push({ a: box.y, b: box.y + box.h, at: box.x + box.w / 2, color }); continue }
        if (box.h <= 2.2) { out.across.push({ a: box.x, b: box.x + box.w, at: box.y + box.h / 2, color }); continue }
        if (box.w <= 2.2) { out.down.push({ a: box.y, b: box.y + box.h, at: box.x + box.w / 2, color }); continue }
        // Yalnızca yatay ve dikey kenarlardan oluşan yol, çizgi ya da kutudur.
        const n = m.FPDFPath_CountSegments(o)
        const pts: { x: number; y: number; kind: number }[] = []
        for (let s = 0; s < Math.min(n, 400); s++) { const q = m.FPDFPath_GetPathSegment(o, s); if (m.FPDFPathSegment_GetPoint(q, p, p + 4)) pts.push({ x: f(0), y: f(4), kind: m.FPDFPathSegment_GetType(q) }) }
        const plain = n <= 400 && pts.every((q, k) => q.kind === 2 || (q.kind === 0 && (!k || pts[k - 1].kind === 2 || Math.abs(q.x - pts[k - 1].x) < 0.01 || Math.abs(q.y - pts[k - 1].y) < 0.01)))
        if (!plain) { out.art.push(box); continue }
        if (drawn[0]) {
          if (n <= 6) { if (color !== 'ffffff') out.fills.push({ ...box, color }) } else out.art.push(box)
        }
        const edge = drawn[1] && m.FPDFPageObj_GetStrokeColor(o, p, p + 4, p + 8, p + 12) ? [0, 4, 8].map((q) => (d.view().getUint32(p + q, true) & 255).toString(16).padStart(2, '0')).join('') : '000000'
        if (drawn[1] && n <= 6 && pts.length >= 4) { out.across.push({ a: box.x, b: box.x + box.w, at: box.y, color: edge }, { a: box.x, b: box.x + box.w, at: box.y + box.h, color: edge }); out.down.push({ a: box.y, b: box.y + box.h, at: box.x, color: edge }, { a: box.y, b: box.y + box.h, at: box.x + box.w, color: edge }) }
        else if (drawn[1]) out.art.push(box)
      }
    }
    walk(m.FPDFPage_CountObjects(page), (i) => m.FPDFPage_GetObject(page, i), [1, 0, 0, 1, 0, 0], 0)
  })
  return out
}
/** Uç uca gelen parçalar tek çizgi olur. */
function fuse(list: Bar[]): Bar[] {
  const out: Bar[] = []
  for (const l of [...list].sort((a, b) => a.at - b.at || a.a - b.a)) {
    const o = out.find((q) => Math.abs(q.at - l.at) < 1.2 && l.a <= q.b + 2 && l.b >= q.a - 2)
    if (o) { o.a = Math.min(o.a, l.a); o.b = Math.max(o.b, l.b) } else out.push({ ...l })
  }
  // Sıra yüzünden ayrı kalmış parçalar için ikinci geçiş.
  return out.length < list.length && out.length > 1 ? fuse(out) : out
}
const overlap = (a: number, b: number, c: number, d: number): number => Math.min(b, d) - Math.max(a, c)
const holds = (r: Rect, x: number, y: number, by = 0): boolean => x >= r.x - by && x <= r.x + r.w + by && y >= r.y - by && y <= r.y + r.h + by
const join = (a: Rect, b: Rect): Rect => { const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y } }
const touch = (a: Rect, b: Rect, by: number): boolean => overlap(a.x, a.x + a.w, b.x, b.x + b.w) > -by && overlap(a.y, a.y + a.h, b.y, b.y + b.h) > -by
/** Birbirine değen dikdörtgenler tek bölge olur. */
function cluster(list: Rect[], by: number): Rect[] {
  let out = list.slice()
  for (let again = true; again;) {
    again = false
    const next: Rect[] = []
    for (const r of out) { const i = next.findIndex((q) => touch(q, r, by)); if (i < 0) next.push(r); else { next[i] = join(next[i], r); again = true } }
    out = next
  }
  return out
}

/** Aynı taban çizgisindeki harfler. Üst ve alt simgeler komşu satırlarına katılır. */
function toRows(chars: Ch[], bars: Bar[]): Row[] {
  const rows: { base: number; size: number; list: Ch[] }[] = []
  for (const c of [...chars].sort((a, b) => a.base - b.base)) {
    const r = rows.findLast((q) => Math.abs(q.base - c.base) < 0.16 * Math.max(q.size, c.size) && Math.min(q.size, c.size) > 0.55 * Math.max(q.size, c.size))
    if (r) { r.list.push(c); if (c.size > r.size) { r.size = c.size; r.base = c.base } } else rows.push({ base: c.base, size: c.size, list: [c] })
  }
  const lift = new Map<Ch, 1 | -1>()
  for (const r of [...rows].sort((a, b) => a.size - b.size)) {
    const host = rows.filter((q) => q !== r && q.size > r.size * 1.2 && r.base > q.base - q.size * 0.75 && r.base < q.base + q.size * 0.4 && r.list.every((c) => q.list.some((h) => c.x < h.r + q.size && c.r > h.x - q.size)))
      .sort((a, b) => Math.abs(a.base - r.base) - Math.abs(b.base - r.base))[0]
    if (!host) continue
    for (const c of r.list) lift.set(c, r.base < host.base ? 1 : -1)
    host.list.push(...r.list); rows.splice(rows.indexOf(r), 1)
  }
  return rows.map(({ base, size, list }) => {
    list.sort((a, b) => a.x - b.x || a.order - b.order)
    const segs: Seg[] = []
    const whole = new Set<Seg>()
    let last: Ch | undefined
    for (const c of list) {
      const gap = last ? c.x - last.r : 0
      let s = segs.at(-1)
      const item = segs.length === 1 && gap > size * 0.6 && BULLET.test(said(s!.runs).trim())
      if (!s || item || gap > Math.max(size * 1.6, 9)) segs.push(s = { x: c.x, right: c.r, runs: [], lead: 0 })
      const under = bars.some((b) => b.at > base && b.at < base + size * 0.28 && b.a < c.x + 1.5 && b.b > c.r - 1.5)
      const rise = lift.get(c)
      const st: Run = { text: c.c, font: c.font, size: rise ? size : c.size, bold: c.bold, italic: c.italic, color: c.color, ...(under && { under }), ...(rise && { rise }) }
      const space = s.runs.length > 0 && (gap > size * 0.24 || (c.space && gap > -size * 0.35))
      const r = s.runs.at(-1)
      if (r && like(r, st)) r.text += (space ? ' ' : '') + c.c
      else { if (r && space) r.text += ' '; s.runs.push(st) }
      if (space) whole.add(s)
      if (!whole.has(s)) s.lead = c.r - s.x
      s.right = Math.max(s.right, c.r)
      last = c
    }
    return { x: segs[0].x, right: Math.max(...segs.map((s) => s.right)), base, size, segs, top: Math.min(...list.map((c) => c.top)), bottom: Math.max(...list.map((c) => c.bottom)) }
  }).sort((a, b) => a.base - b.base || a.x - b.x)
}
const like = (a: Run, b: Run): boolean => a.font === b.font && Math.abs(a.size - b.size) < 0.6 && a.bold === b.bold && a.italic === b.italic && a.color === b.color && !!a.under === !!b.under && a.rise === b.rise
export const said = (runs: Run[]): string => runs.map((r) => r.text).join('')
const rowText = (r: Row): string => r.segs.map((s) => said(s.runs)).join(' ')
const BULLET = /^([•▪●◦‣·*–—\u2212\uf0b7\uf0a7\uf0d8o-]|\(?\d{1,3}[.)]|\(?[a-zçğıöşü][.)]|\[\d{1,3}\])$/i
const MARK = /^([•▪●◦‣\uf0b7\uf0a7\uf0d8]|\[\d{1,3}\]|\(?\d{1,3}[.)](?=\s)|\(?[a-zçğıöşü]\)(?=\s))/i
const DOTS = /\s*(?:\.\s?){4,}\s*(\S{1,8})?$/

/** Sözcüğün satır sonunda tireyle bölünüp bölünmediğini belgenin kendisi söyler: aynı sözcük başka yerde tireliyse tire kalır. */
function glue(to: Run[], next: Run[], kept: Set<string>): void {
  const a = to.at(-1)!
  const b = next[0]
  const tail = /(\p{L}+)-$/u.exec(a.text)
  const lead = /^\p{Ll}+/u.exec(b.text)
  // Adreslerde ve art arda tireli sözcüklerde tire yazının kendisidir.
  const own = /[/:.@]\S*-$/.test(a.text) || /^\p{Ll}+-\p{L}/u.test(b.text)
  if (tail && lead && !own && tail[1].length > 1 && !kept.has(`${tail[1]}-${lead[0]}`.toLocaleLowerCase('tr'))) a.text = a.text.slice(0, -1)
  else if (!/[-–/]$/.test(a.text) && !/\s$/.test(a.text)) a.text += ' '
  next.forEach((r) => { const l = to.at(-1)!; if (like(l, r)) l.text += r.text; else to.push({ ...r }) })
}
/** Satırları paragraflara böler. `l` ve `r`, yazının durduğu bölgenin kenarlarıdır. */
function toTexts(rows: Row[], l: number, r: number, page: number, kept: Set<string>, usual: number): Text[] {
  const out: Text[] = []
  const wide = r - l
  for (const row of rows) {
    const line: Row = { ...row, segs: row.segs.map((s) => ({ ...s, runs: s.runs.map((x) => ({ ...x })) })) }
    // Madde işareti, ardındaki yazıyla aynı satırdır.
    if (line.segs.length > 1 && !line.segs[0].pic && BULLET.test(said(line.segs[0].runs).trim())) { const [a, b, ...rest] = line.segs; if (!b.pic) { a.runs.at(-1)!.text += '\t'; line.segs = [{ x: a.x, right: b.right, runs: [...a.runs, ...b.runs], lead: a.lead }, ...rest]; (line as Row & { hang?: number }).hang = b.x } }
    // Noktalı satırda numara ayrı parça kalmış olabilir.
    const whole = rowText(line)
    const dots = DOTS.exec(whole)
    const p = out.at(-1)
    const prev = p?.rows.at(-1)
    const [pic, many] = [line.segs.some((s) => s.pic), line.segs.length > 1]
    const start = { kind: 'text' as const, rows: [line], runs: line.segs.flatMap((s, i) => i ? [{ ...s.runs[0], text: ' ' }, ...s.runs] : s.runs), align: 'left' as const, left: line.x - l, first: 0, right: 0, pitch: 0, before: 0, after: 0, level: 0, page }
    if (dots && !pic) {
      const flat = start.runs
      let cut = whole.length - dots.index
      const tail: Run[] = []
      const page1 = dots[1] ?? ''
      while (cut > 0 && flat.length) { const x = flat.at(-1)!; const n = Math.min(cut, x.text.length); if (!tail.length) tail.push({ ...x, text: page1 }); x.text = x.text.slice(0, x.text.length - n); cut -= n; if (!x.text) flat.pop() }
      const more = p && prev && !p.leader && !p.segs && line.base - prev.base < line.size * 2.2 && (!flat.length || /^[\p{Ll}(]/u.test(said(flat))) && p.rows.length < 4
      if (more) { if (flat.length) glue(p.runs, flat, kept); p.rows.push(line); p.leader = tail; continue }
      if (flat.length) { out.push({ ...start, leader: tail }); continue }
    }
    if (pic || many) { out.push({ ...start, segs: line.segs }); continue }
    if (p && prev && !p.segs && !p.leader) {
      const step = line.base - prev.base
      const word = said(line.segs[0].runs).trim().split(/\s/)[0]
      // İlk sözcük önceki satıra sığardı: satır bilerek bitirilmiş.
      const far = prev.x - l > wide * 0.35 && Math.abs(prev.right - line.right) < 2 && r - line.right < 3
      const fits = far || prev.right + line.segs[0].lead + line.size * 0.22 < r - 1.5
      const pitch = p.pitch || step
      // Sağ kenarı düz olmayan yazıda küçük harfle süren satır aynı paragraftır.
      const flows = p.rows.length > 1 && Math.abs(line.x - prev.x) < 1 && Math.abs(step - pitch) < 0.6 && prev.right - prev.x > wide * 0.5 && /^\p{Ll}/u.test(word)
      const heavy = (x: Row): boolean => x.segs.every((s) => s.runs.every((q) => q.bold || !q.text.trim()))
      const centered = Math.abs((line.x + line.right) / 2 - (l + r) / 2) < 4 && line.x - l > 8 && Math.abs((prev.x + prev.right) / 2 - (l + r) / 2) < 4
      const inner = p.rows.length > 1 ? p.rows[1].x : (prev as Row & { hang?: number }).hang ?? line.x
      const indented = Math.abs(line.x - inner) > 4 && !centered && !(p.rows.length === 1 && Math.abs(line.x - prev.x) < 4)
      const jump = p.rows.length === 1 && Math.abs(line.x - prev.x) > 80 && !centered
      const ruler = /^[-=_*.\s]{6,}$/.test(rowText(line)) || /^[-=_*.\s]{6,}$/.test(rowText(prev))
      if (!ruler && step > 0 && step < Math.max(line.size, prev.size) * 2.4 && step < pitch * 1.2 + 0.5 && Math.abs(line.size - prev.size) < 1 && (!fits || flows) && !indented && !jump && (heavy(line) === heavy(prev) || (/^\p{Ll}/u.test(word) && Math.abs(line.x - inner) < 1)) && !(MARK.test(word + ' ') && line.x <= p.rows[0].x + 2 && (line.x < inner - 2 || MARK.test(said(p.runs))))) {
        glue(p.runs, line.segs[0].runs, kept)
        p.rows.push(line); p.pitch = p.pitch || step
        continue
      }
    }
    out.push(start)
  }
  for (const p of out) {
    const [a, ...rest] = p.rows
    const hang = (a as Row & { hang?: number }).hang
    const [x, right] = [Math.min(...p.rows.map((q) => q.x)), Math.max(...p.rows.map((q) => q.right))]
    const body = rest.length ? Math.min(...rest.map((q) => q.x)) : hang ?? a.x
    p.left = Math.max(0, body - l); p.first = a.x - body
    if (hang !== undefined && Math.abs(hang - body) > 1) p.tabs = [hang - l]
    if (p.leader) { p.left = Math.max(0, x - l); p.first = 0; if (p.rows.length > 1) p.right = Math.max(0, r - Math.max(...p.rows.slice(0, -1).map((q) => q.right)) - 2); continue }
    if (p.segs) {
      const spread = p.segs.length > 1
      p.left = Math.max(0, a.x - l); p.first = 0
      if (!spread && Math.abs((a.x + a.right) / 2 - (l + r) / 2) < 6) { p.align = 'center'; p.left = 0 }
      else p.tabs = p.segs.slice(1).map((s) => s.x - l)
      if (p.segs.some((s) => s.pic)) p.right = -14
      continue
    }
    const mid = p.rows.every((q) => Math.abs((q.x + q.right) / 2 - (l + r) / 2) < 4)
    const even = rest.length > 0 && p.rows.slice(0, -1).every((q) => Math.abs(q.right - p.rows[0].right) < 1.5)
    if (mid && Math.max(a.x, p.rows.at(-1)!.x) - l > 6 && !(even && rest.length > 1 && Math.abs(p.rows[1].x - l) < 2 && a.x > p.rows[1].x + 4)) { p.align = 'center'; p.left = p.first = 0; if (rest.length) { const side = Math.max(0, (wide - (right - x)) / 2 - 3); p.left = p.right = side } }
    else if (r - right < 2 && a.x - l > wide * 0.35 && (!rest.length || p.rows.every((q) => r - q.right < 2))) { p.align = 'right'; p.left = p.first = 0 }
    else if (even && r - right < 3) p.align = 'both'
    else if (rest.length && r - right > 8) p.right = Math.max(0, r - right - 4)
    // Satırı tam dolduran yazı, Word'ün küçük genişlik farkı yüzünden ikinci satıra taşmasın.
    if (!rest.length && p.align === 'left' && r - right < 3) p.right = -8
    if (!rest.length && p.align === 'left' && hang === undefined && usual > 6 && Math.abs(p.left - usual) < 2.5) { p.first = p.left; p.left = 0 }
  }
  return out
}

/** Kesişen yatay ve dikey çizgilerden tablo; birleşik hücreler tanınır. */
function toGrids(across: Bar[], down: Bar[], width: number, height: number): { color: string; box: Rect; xs: number[]; ys: number[]; cells: Omit<Cell, 'text' | 'valign'>[] }[] {
  const H = across.filter((b) => b.b - b.a > 6)
  const V = down.filter((b) => b.b - b.a > 6)
  const cross = (h: Bar, v: Bar): boolean => v.at > h.a - 2.5 && v.at < h.b + 2.5 && h.at > v.a - 2.5 && h.at < v.b + 2.5
  const left = new Set([...H, ...V])
  const out: ReturnType<typeof toGrids> = []
  for (const s of H) {
    if (!left.has(s)) continue
    const [hs, vs] = [new Set([s]), new Set<Bar>()]
    left.delete(s)
    for (let grew = true; grew;) {
      grew = false
      for (const v of V) if (left.has(v) && [...hs].some((h) => cross(h, v))) { vs.add(v); left.delete(v); grew = true }
      for (const h of H) if (left.has(h) && [...vs].some((v) => cross(h, v))) { hs.add(h); left.delete(h); grew = true }
    }
    const spots = (l: Bar[]): number[] => [...l.map((b) => b.at)].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 2.5)
    const [xs, ys] = [spots([...vs]), spots([...hs])]
    if (xs.length < 2 || ys.length < 2) continue
    const box = { x: xs[0], y: ys[0], w: xs.at(-1)! - xs[0], h: ys.at(-1)! - ys[0] }
    if (box.w < 20 || box.h < 8 || (xs.length === 2 && ys.length === 2 && box.w * box.h > width * height * 0.6)) continue
    const wallV = (x: number, y0: number, y1: number): boolean => [...vs].some((v) => Math.abs(v.at - x) < 2.5 && overlap(v.a, v.b, y0, y1) > (y1 - y0) * 0.6)
    const wallH = (y: number, x0: number, x1: number): boolean => [...hs].some((h) => Math.abs(h.at - y) < 2.5 && overlap(h.a, h.b, x0, x1) > (x1 - x0) * 0.6)
    const [R, C] = [ys.length - 1, xs.length - 1]
    const used = Array.from({ length: R }, () => Array<boolean>(C).fill(false))
    const cells: Omit<Cell, 'text' | 'valign'>[] = []
    for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) {
      if (used[i][j]) continue
      let [cs, rs] = [1, 1]
      while (j + cs < C && !used[i][j + cs] && !wallV(xs[j + cs], ys[i], ys[i + 1])) cs++
      const open = (row: number): boolean => { for (let k = j; k < j + cs; k++) if (used[row][k] || wallH(ys[row], xs[k], xs[k + 1]) || (k > j && wallV(xs[k], ys[row], ys[row + 1]))) return false; return true }
      while (i + rs < R && open(i + rs)) rs++
      for (let a = i; a < i + rs; a++) for (let b = j; b < j + cs; b++) used[a][b] = true
      cells.push({ row: i, col: j, rows: rs, cols: cs, sides: [wallH(ys[i], xs[j], xs[j + cs]), wallV(xs[j + cs], ys[i], ys[i + rs]), wallH(ys[i + rs], xs[j], xs[j + cs]), wallV(xs[j], ys[i], ys[i + rs])] })
    }
    const tones = [...hs, ...vs].map((b) => b.color ?? '000000')
    out.push({ color: tones.sort((a, b) => tones.filter((t) => t === b).length - tones.filter((t) => t === a).length)[0], box, xs, ys, cells })
  }
  return out
}

/** Çizgisiz tablo: alt alta satırlarda sütunları hizalı parçalar. */
function loose(rows: Row[], from: number): { to: number; cols: { l: number; r: number }[]; lines: Row[][] } | null {
  const many = (r: Row): boolean => r.segs.length > 1 && !r.segs.some((s) => s.pic) && !DOTS.test(rowText(r)) && !BULLET.test(said(r.segs[0].runs).trim())
  if (!many(rows[from])) return null
  const cols: { l: number; r: number }[] = []
  const put = (s: Seg): number => cols.findIndex((c) => overlap(c.l, c.r, s.x, s.right) > 0)
  const lines: Row[][] = []
  let to = from
  for (; to < rows.length; to++) {
    const r = rows[to]
    const prev = rows[to - 1]
    if (to > from && r.base - prev.base > Math.max(r.size, prev.size) * 3) break
    if (many(r)) {
      const next = cols.map((c) => ({ ...c }))
      let ok = true
      for (const s of r.segs) {
        const hit = next.filter((c) => overlap(c.l, c.r, s.x, s.right) > 0)
        if (hit.length > 1 || (hit.length && r.segs.some((q) => q !== s && overlap(hit[0].l, hit[0].r, q.x, q.right) > 0))) { ok = false; break }
        if (hit.length) { hit[0].l = Math.min(hit[0].l, s.x); hit[0].r = Math.max(hit[0].r, s.right) } else next.push({ l: s.x, r: s.right })
      }
      if (!ok) break
      cols.splice(0, cols.length, ...next.sort((a, b) => a.l - b.l))
      lines.push([r]); continue
    }
    const s = r.segs[0]
    if (r.segs.length === 1 && !s.pic && lines.length && r.base - prev.base < r.size * 1.7) {
      const i = put(s)
      if (i >= 0 && Math.abs(cols[i].l - s.x) < 3 && (i > 0 || s.right < (cols[1]?.l ?? 0))) { cols[i].r = Math.max(cols[i].r, s.right); lines.at(-1)!.push(r); continue }
    }
    break
  }
  // Sonradan genişleyen sütunlar birbirine değiyorsa bu bir tablo değildir.
  if (cols.some((c, i) => i && c.l < cols[i - 1].r + 2)) return null
  return cols.length > 1 && (lines.length > 2 || (lines.length > 1 && cols.length > 2)) ? { to, cols, lines } : null
}

export interface Raw { back: Pic[]; fills: Area[]; paper: boolean; width: number; height: number; rows: Row[]; grids: (ReturnType<typeof toGrids>[number] & { inside: Row[][]; fills: (string | undefined)[] })[]; across: Bar[] }
const NUMBER = /^[ivxlcdm]+$|^\d{1,4}$/i

/** Sayfayı harf ve çizgilerden satırlara, tablolara ve şekillere ayırır. */
export function readPage(d: PdfDocument, index: number): Raw {
  const { list, turned, slant, art: a, width, height } = d.withText(index, (page, tp) => ({ ...letters(d, page, tp), art: ink(d, page), width: d.m.FPDF_GetPageWidthF(page), height: d.m.FPDF_GetPageHeightF(page) }))
  const [across, down] = [fuse(a.across), fuse(a.down)]
  // Saydam ya da başka çizimin altında kalan dolgu sayfada görünmez; görüntüde o renk yoksa sayılmaz.
  if (a.fills.length) {
    const b = d.render(index, 0.5)
    const k = b.width / width
    a.fills = a.fills.filter((f) => {
      const want = [0, 2, 4].map((i) => parseInt(f.color.slice(i, i + 2), 16))
      let hit = 0
      for (let i = 0; i < 49; i++) {
        const [x, y] = [Math.floor((f.x + f.w * ((i % 7) + 0.5) / 7) * k), Math.floor((f.y + f.h * (Math.floor(i / 7) + 0.5) / 7) * k)]
        const o = (Math.min(b.height - 1, Math.max(0, y)) * b.width + Math.min(b.width - 1, Math.max(0, x))) * 4
        if (want.every((v, c) => Math.abs(b.data[o + c] - v) < 7)) hit++
      }
      return hit > (f.w * f.h > width * height * 0.5 ? 26 : 16)
    })
  }
  const area = width * height
  let grids = toGrids(across, down, width, height)
  // Eksenleri ve ızgarası olan çizim tablo değil, şekildir.
  const free = a.art.filter((r) => r.w * r.h < area * 0.85)
  const drawn = cluster(free, 6).filter((r) => r.w > 24 && r.h > 14)
  const grids0 = grids.filter((g) => !drawn.some((r) => overlap(r.x, r.x + r.w, g.box.x, g.box.x + g.box.w) > g.box.w * 0.7 && overlap(r.y, r.y + r.h, g.box.y, g.box.y + g.box.h) > g.box.h * 0.7))
  const lost = grids.filter((g) => !grids0.includes(g))
  grids = grids0.filter((g) => g.cells.length > 30 && !list.some((c) => holds(g.box, (c.x + c.r) / 2, c.base)) ? false : g.cells.length > 1 ? true : list.some((c) => holds(g.box, (c.x + c.r) / 2, c.base)))
  grids = grids.filter((g) => {
    if (g.cells.length < 9) return true
    const lines = toRows(list.filter((c) => holds(g.box, (c.x + c.r) / 2, c.base)), []).flatMap((row) => row.segs.map((q) => ({ q, y: row.base - row.size * 0.3 })))
    const cut = lines.filter(({ q, y }) => down.some((v) => v.at > q.x + 3 && v.at < q.right - 3 && v.a < y && v.b > y)).length
    return cut <= lines.length * 0.3
  })
  // Çizgilerle çizilmiş barkod.
  const bars = cluster(a.down.filter((b) => b.b - b.a > 8 && b.b - b.a < 90).map((b) => ({ x: b.at - 0.5, y: b.a, w: 1, h: b.b - b.a })), 3).filter((q) => q.w > 40 && a.down.filter((b) => b.at >= q.x && b.at <= q.x + q.w && Math.abs(b.a - q.y) < 2 && Math.abs(b.b - q.y - q.h) < 2).length > Math.max(15, q.w / 8))
  grids = grids.filter((g) => !bars.some((q) => overlap(q.x, q.x + q.w, g.box.x, g.box.x + g.box.w) > g.box.w * 0.7 && overlap(q.y, q.y + q.h, g.box.y, g.box.y + g.box.h) > g.box.h * 0.7))
  const inGrid = (r: Rect): boolean => grids.some((g) => holds(g.box, r.x + r.w / 2, r.y + r.h / 2))
  const full = (r: Rect): boolean => r.w * r.h > area * 0.7
  const figures: (Rect & { px: number })[] = []
  const shapes = [...a.pictures.filter((r) => !full(r)), ...[...drawn, ...bars, ...lost.map((g) => g.box)].filter((r) => !full(r)).map((r) => ({ ...r, px: 0 }))].filter((r) => r.w > 6 && r.h > 6)
  // Bir iki sözcüğün arkasındaki renkli kutucuk şekil değil, yazının zeminidir.
  const chip = (r: Rect & { px: number }): boolean => { if (r.px || r.h > 26) return false; const on = list.filter((c) => holds(r, (c.x + c.r) / 2, c.base - c.size * 0.3)); return on.length > 1 && on.reduce((n, c) => n + c.r - c.x, 0) > r.w * 0.35 }
  for (const r of shapes) if (!chip(r)) figures.push({ ...r })
  for (let again = true; again;) {
    again = false
    for (let i = 0; i < figures.length; i++) for (let j = figures.length - 1; j > i; j--) {
      const [n, q] = [figures[i], figures[j]]
      if (overlap(n.x, n.x + n.w, q.x, q.x + q.w) <= 2 || overlap(n.y, n.y + n.h, q.y, q.y + q.h) <= 2) continue
      const u = join(n, q)
      figures[i] = { ...u, px: n.px && q.px ? Math.max(n.px * u.w / n.w, q.px * u.w / q.w) : 0 }
      figures.splice(j, 1); again = true
    }
  }
  // Üstüne yazı yazılmış süsleme şekil değildir: yazısız görüntüsü sayfanın arkasına konur.
  const back: Pic[] = []
  const crossed = (q: Rect): boolean => new Set(list.filter((c) => holds(q, (c.x + c.r) / 2, c.base - c.size * 0.3) && list.some((o) => Math.abs(o.base - c.base) < 1 && !holds(q, (o.x + o.r) / 2, o.base - o.size * 0.3) && Math.max(o.x - c.r, c.x - o.r) < c.size * 0.6)).map((c) => Math.round(c.base))).size > 0
  if (list.length && (figures.some((q) => q.w * q.h > area * 0.85 || (q.w * q.h > area * 0.25 && crossed(q))) || (figures.reduce((n, q) => n + q.w * q.h, 0) > area * 0.35 && figures.filter(crossed).length > (figures.length > 3 ? 0 : 1)))) {
    const b = bareOf(d, index)
    back.push({ x: 0, y: 0, w: width, h: height, data: jpeg.encode(b, 88).data, type: 'jpg' })
    figures.length = 0; turned.length = 0
    for (const f of a.fills) f.behind = true
  } else for (const f of a.fills) {
    // Kenar çubuğu ve sayfa zemini boydan boya sürer; tablo hücresine sığmaz.
    if (f.h < height * 0.85 || f.w < width * 0.06) continue
    f.behind = true
    back.push({ x: f.x, y: f.y, w: f.w, h: f.h, data: png(1, 1, new Uint8Array([...[0, 2, 4].map((i) => parseInt(f.color.slice(i, i + 2), 16)), 255])), type: 'png' })
  }
  if (slant > 2 && !back.some((b) => b.type === 'jpg')) { const b = bareOf(d, index, true); back.push({ x: 0, y: 0, w: width, h: height, data: png(b.width, b.height, clear(b.data)), type: 'png' }) }
  // Resmin kenarına taşan yazı satırı yazı olarak kalır, resim oradan kırpılır.
  for (const q of figures) for (const c of list) {
    if (!holds(q, (c.x + c.r) / 2, (c.top + c.bottom) / 2) || !list.some((o) => Math.abs(o.base - c.base) < 1 && !holds(q, (o.x + o.r) / 2, (o.top + o.bottom) / 2) && Math.max(o.x - c.r, c.x - o.r) < c.size * 0.6)) continue
    const [up, dn] = [c.base - c.size * 0.8, c.base + c.size * 0.3]
    if (dn < q.y + q.h * 0.35) { q.h -= dn - q.y; q.y = dn } else if (up > q.y + q.h * 0.65) q.h = up - q.y
  }
  if (!list.length && a.pictures.some(full)) figures.splice(0, figures.length, { x: 0, y: 0, w: width, h: height, px: Math.max(...a.pictures.map((p) => p.px)) })
  for (const t of cluster(turned, 4)) if (!figures.some((q) => touch(q, t, 14) && Object.assign(q, join(q, t)))) figures.push({ ...t, px: 0 })
  const inFigure = (c: Ch): boolean => figures.some((q) => holds(q, (c.x + c.r) / 2, (c.top + c.bottom) / 2))
  let rest = list.filter((c) => !inFigure(c))

  // Ayrı satırda duran denklem: kesir ve kök yazıya çevrilince bozulur, görüntüsü alınır.
  const lineUp = toRows(rest, [])
  const sums: Rect[] = []
  const marked = lineUp.map((r) => { const signs = r.segs.flatMap((q) => q.runs.flatMap((x) => [...x.text.replace(/\s/g, '')].map((c) => isMath(x.font, c.codePointAt(0)!)))); return { r, n: signs.length, math: signs.filter(Boolean).length, prose: r.segs.some((q) => said(q.runs).length > 20 && !q.runs.every((x) => isMath(x.font, 0))), box: { x: r.x, y: r.base - r.size * 0.85, w: r.right - r.x, h: r.size * 1.1 } } })
  for (const s of marked) {
    if (s.math < s.n * 0.5 || s.math < 1 || inGrid(s.box)) continue
    if (marked.some((o) => o !== s && o.prose && overlap(o.box.y, o.box.y + o.box.h, s.box.y, s.box.y + s.box.h) > s.box.h * 0.4 && overlap(o.r.x, o.r.right, s.r.x, s.r.right) > 0)) continue
    sums.push(s.box)
  }
  const near = cluster([...sums, ...marked.filter((o) => !o.prose && !inGrid(o.box) && sums.some((s) => overlap(s.y, s.y + s.h, o.box.y, o.box.y + o.box.h) > 1)).map((o) => o.box), ...across.filter((b) => b.b - b.a < width * 0.5 && sums.some((s) => b.at > s.y - 6 && b.at < s.y + s.h + 6 && overlap(b.a, b.b, s.x, s.x + s.w) > -20)).map((b) => ({ x: b.a, y: b.at - 0.5, w: b.b - b.a, h: 1 }))], 3)
  const equations: Rect[] = []
  for (const s of near) {
    const o = equations.find((q) => overlap(q.y, q.y + q.h, s.y, s.y + s.h) > 0)
    if (o) Object.assign(o, join(o, s)); else equations.push({ ...s })
  }
  const taken = equations.filter((q) => {
    const cs = rest.filter((c) => holds(q, (c.x + c.r) / 2, c.base - c.size * 0.3, 1))
    // Kısa satırdaki tek tük simge yazı olarak kalır.
    const bar = across.some((b) => b.a > q.x - 2 && b.b < q.x + q.w + 2 && b.at > q.y && b.at < q.y + q.h && b.b - b.a < width * 0.5)
    if (cs.filter((c) => c.math).length < (bar ? 1 : 3)) return false
    for (const c of cs) Object.assign(q, join(q, { x: c.x, y: Math.max(c.top, c.base - c.size), w: c.r - c.x, h: Math.min(c.bottom, c.base + c.size * 0.35) - Math.max(c.top, c.base - c.size) }))
    return true
  })
  rest = rest.filter((c) => !taken.some((q) => holds(q, (c.x + c.r) / 2, c.base - c.size * 0.3, 1)))

  const shots: Pic[] = []
  if (figures.length + taken.length) {
    const want: { r: Rect; scale: number; sum?: boolean }[] = [...figures.map((r) => ({ r, scale: r.px ? Math.min(4, Math.max(1.5, r.px / r.w)) : 3 })), ...taken.map((r) => ({ r: { x: r.x - 1, y: r.y - 1, w: r.w + 2, h: r.h + 2 }, scale: 4, sum: true }))]
    const scale = Math.max(...want.map((w) => w.scale))
    const b = d.render(index, scale)
    const k = b.width / width
    for (const { r, sum } of want) {
      const [x, y] = [Math.max(0, Math.floor(r.x * k)), Math.max(0, Math.floor(r.y * k))]
      const [w, h] = [Math.min(b.width - x, Math.ceil(r.w * k)), Math.min(b.height - y, Math.ceil(r.h * k))]
      if (w < 2 || h < 2) continue
      const cut = new Uint8Array(w * h * 4)
      for (let i = 0; i < h; i++) cut.set(b.data.subarray(((y + i) * b.width + x) * 4, ((y + i) * b.width + x + w) * 4), i * w * 4)
      let [data, type]: [Uint8Array, Pic['type']] = [png(w, h, cut), 'png']
      // Fotoğraf JPEG olarak çok daha küçüktür; çizim PNG kalır.
      if (data.length > 300_000) { const j = jpeg.encode({ data: cut, width: w, height: h }, 90).data; if (j.length < data.length * 0.5) [data, type] = [j, 'jpg'] }
      shots.push({ x: x / k, y: y / k, w: w / k, h: h / k, data, type, ...(sum && { sum }) })
    }
  }
  const inside = grids.map((g) => g.cells.map((c) => {
    const [x0, x1, y0, y1] = [g.xs[c.col], g.xs[c.col + c.cols], g.ys[c.row], g.ys[c.row + c.rows]]
    const own = rest.filter((q) => (q.x + q.r) / 2 >= x0 && (q.x + q.r) / 2 < x1 && q.base - q.size * 0.3 >= y0 && q.base - q.size * 0.3 < y1)
    const set = new Set(own)
    rest = rest.filter((q) => !set.has(q))
    const pics = shots.filter((s) => holds({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, s.x + s.w / 2, s.y + s.h / 2))
    for (const s of pics) shots.splice(shots.indexOf(s), 1)
    return [...toRows(own, []), ...pics.map(picture)].sort((p, q) => p.top - q.top)
  }))
  const fills = (g: (typeof grids)[number]): (string | undefined)[] => g.cells.map((c) => { const b = { x: g.xs[c.col], y: g.ys[c.row], w: g.xs[c.col + c.cols] - g.xs[c.col], h: g.ys[c.row + c.rows] - g.ys[c.row] }; return a.fills.findLast((q) => !q.behind && overlap(q.x, q.x + q.w, b.x, b.x + b.w) > b.w * 0.8 && overlap(q.y, q.y + q.h, b.y, b.y + b.h) > b.h * 0.7)?.color })
  // Yan yana şekiller tek satırdır.
  const rows = toRows(rest, across.filter((b) => !grids.some((g) => b.at > g.box.y - 1 && b.at < g.box.y + g.box.h + 1)))
  for (const s of shots.sort((p, q) => p.y - q.y)) {
    const o = rows.find((r) => r.segs.every((q) => q.pic) && overlap(r.top, r.bottom, s.y, s.y + s.h) > 0.5 * Math.min(r.bottom - r.top, s.h))
    if (!o) { rows.push(picture(s)); continue }
    o.segs.push(...picture(s).segs); o.segs.sort((p, q) => p.x - q.x); o.x = Math.min(o.x, s.x); o.right = Math.max(o.right, s.x + s.w); o.top = Math.min(o.top, s.y); o.bottom = o.base = Math.max(o.bottom, s.y + s.h)
  }
  rows.sort((p, q) => p.base - q.base || p.x - q.x)
  // Çizim olarak konmuş madde işaretleri.
  for (const q of a.dots) {
    const row = rows.find((r) => !r.segs[0].pic && q.y + q.h / 2 > r.base - r.size * 0.75 && q.y + q.h / 2 < r.base + 1 && r.x > q.x + q.w && r.x - q.x < r.size * 2.6)
    if (!row) continue
    row.segs.unshift({ x: q.x, right: q.x + q.w, lead: q.w, runs: [{ ...row.segs[0].runs[0], text: '•', bold: false, italic: false, color: q.color }] })
    row.x = q.x
  }
  const read = columns(rows, width)
  return { back, width, height, across, fills: a.fills, paper: read !== rows, grids: grids.map((g, i) => ({ ...g, inside: inside[i], fills: fills(g) })), rows: read }
}
/** Beyazı saydam yapar. */
function clear(b: Uint8Array): Uint8Array { for (let i = 0; i < b.length; i += 4) if (b[i] > 250 && b[i + 1] > 250 && b[i + 2] > 250) b[i + 3] = 0; return b }
/** Sayfanın düz yazıları çizilmeden alınmış görüntüsü; çapraz filigran kalır. `only`: yalnızca filigran. */
function bareOf(d: PdfDocument, index: number, only = false): { width: number; height: number; data: Uint8Array } {
  const { m } = d
  return d.render(index, 2, false, false, true, (page) => {
    const walk = (count: number, get: (i: number) => number, depth: number): void => {
      for (let i = 0; i < count; i++) {
        const o = get(i)
        const type = m.FPDFPageObj_GetType(o)
        if (type === 5 && depth < 5) walk(m.FPDFFormObj_CountObjects(o), (k) => m.FPDFFormObj_GetObject(o, k), depth + 1)
        if (type !== 1) { if (only && type !== 5) m.FPDFPageObj_SetIsActive(o, false); continue }
        const slant = d.withMem(24, (p) => m.FPDFPageObj_GetMatrix(o, p) && Math.min(Math.abs(d.view().getFloat32(p, true)), Math.abs(d.view().getFloat32(p + 4, true))) > 0.01)
        if (!slant) m.FPDFPageObj_SetIsActive(o, false)
      }
    }
    walk(m.FPDFPage_CountObjects(page), (i) => m.FPDFPage_GetObject(page, i), 0)
  })
}
const picture = (s: Pic): Row => ({ x: s.x, right: s.x + s.w, top: s.y, bottom: s.y + s.h, base: s.y + s.h, size: 10, segs: [{ x: s.x, right: s.x + s.w, runs: [], pic: s, lead: s.w }] })

/** Gazete düzeni: iki sütunlu bölüm önce sol, sonra sağ sütun olarak okunur. */
function columns(rows: Row[], width: number): Row[] {
  const pieces = rows.flatMap((r) => r.segs.map((s) => ({ r, s })))
  let best: { x: number; n: number } | null = null
  for (let x = width * 0.35; x <= width * 0.65; x += 3) {
    const left = pieces.filter(({ s }) => s.right < x - 3 && s.right - s.x > width * 0.22 && s.right > x - width * 0.12)
    const right = pieces.filter(({ s }) => s.x > x + 3 && s.right - s.x > width * 0.22 && s.x < x + width * 0.12)
    const n = Math.min(left.length, right.length)
    if (n >= (pieces.length === left.length + right.length ? 5 : 8) && n > (best?.n ?? 0) && pieces.filter(({ s }) => s.x < x && s.right > x).length < n * 0.6) best = { x, n }
  }
  if (!best) return rows
  const { x } = best
  const out: Row[] = []
  let [a, b]: [Row[], Row[]] = [[], []]
  const flush = (): void => { out.push(...a, ...b); a = []; b = [] }
  const part = (r: Row, segs: Seg[]): Row => ({ ...r, segs, x: segs[0].x, right: segs.at(-1)!.right })
  for (const r of rows) {
    if (r.segs.some((s) => s.x < x && s.right > x)) { flush(); out.push(r); continue }
    const [l, q] = [r.segs.filter((s) => s.right <= x), r.segs.filter((s) => s.x >= x)]
    if (l.length) a.push(part(r, l))
    if (q.length) b.push(part(r, q))
  }
  flush()
  return out
}

const mode = (list: number[], step = 1): number | undefined => { const n = new Map<number, number>(); for (const v of list) { const k = Math.round(v / step); n.set(k, (n.get(k) ?? 0) + 1) } const top = [...n].sort((p, q) => q[1] - p[1])[0]; return top && list.filter((v) => Math.round(v / step) === top[0]).reduce((s, v) => s + v, 0) / top[1] }

/** Üstbilgi ve altbilgi: komşu sayfalarda aynı yerde yinelenen satır ya da sırayla artan sayfa numarası. */
function strips(raw: Raw[]): { head: Row[]; foot: Row[] }[] {
  const out = raw.map(() => ({ head: [] as Row[], foot: [] as Row[] }))
  const shape = (r: Row): string => rowText(r).replace(/\d+/g, '#').trim()
  const numeral = (r: Row): string | undefined => { const t = rowText(r).replace(/[-–—\s]/g, ''); return NUMBER.test(t) ? t : undefined }
  for (const side of ['foot', 'head'] as const) {
    const edge = raw.map((p) => p.rows.filter((r) => !r.segs.some((s) => s.pic) && (side === 'foot' ? r.top > p.height * 0.88 : r.bottom < p.height * 0.11)))
    raw.forEach((_, i) => {
      for (const r of edge[i]) {
        const twin = [i - 2, i - 1, i + 1, i + 2].some((j) => edge[j]?.some((q) => Math.abs(q.base - r.base) < 3 && (shape(q) === shape(r) || (numeral(q) && numeral(r)))))
        if (twin || (numeral(r) && raw.length > 1 && [i - 1, i + 1].some((j) => edge[j]?.some(numeral)))) out[i][side].push(r)
      }
    })
  }
  raw.forEach((p, i) => { const gone = new Set([...out[i].head, ...out[i].foot]); p.rows = p.rows.filter((r) => !gone.has(r)) })
  return out
}

/** Bütün sayfaları Word öğelerine çevirir; sayfadan sayfaya süren paragraflar tek paragraf olur. */
export function toSheets(raw: Raw[]): Sheet[] {
  const edges = strips(raw)
  const kept = new Set<string>()
  const every = raw.flatMap((p) => [...p.rows, ...p.grids.flatMap((g) => g.inside.flat())])
  for (const r of every) for (const m of rowText(r).matchAll(/\p{L}+-\p{L}+/gu)) kept.add(m[0].toLocaleLowerCase('tr'))
  const key = (p: Raw): string => `${Math.round(p.width / 4)}x${Math.round(p.height / 4)}`
  const frames = new Map<string, { left: number; right: number; top: number; usual: number }>()
  for (const k of new Set(raw.map(key))) {
    const own = raw.filter((p) => key(p) === k)
    const lines = own.flatMap((p) => p.rows.filter((r) => r.right - r.x > p.width * 0.3))
    // Kenar, satırların çoğu orada başlıyor ya da bitiyorsa kenardır; formlarda en dıştaki yazı alınır.
    const firm = (v: number | undefined, list: number[]): number | undefined => v !== undefined && list.filter((q) => Math.abs(q - v) < 2).length >= Math.max(5, list.length * 0.25) ? v : undefined
    const outer = [...own.flatMap((p) => p.rows.map((r) => r.right)), ...own.flatMap((p) => p.grids.map((g) => g.box.x + g.box.w))].sort((a, b) => a - b)
    const width = own[0].width
    const left = firm(mode(lines.map((r) => r.x)), lines.map((r) => r.x)) ?? Math.min(72, ...own.flatMap((p) => p.rows.map((r) => r.x)))
    const long = lines.filter((r) => r.right - r.x > width * 0.4).map((r) => r.right)
    const right = firm(mode(long), long) ?? outer[Math.floor((outer.length - 1) * (outer.length > 60 ? 0.98 : 1))] ?? width - left
    // Girintili ilk satırlar dolu satırlardan çok olabilir; asıl kenar daha soldaysa o alınır.
    const further = mode(lines.filter((r) => r.x < left - 4 && lines.filter((q) => Math.abs(q.x - r.x) < 1).length > Math.max(3, lines.length * 0.08)).map((r) => r.x))
    const real = Math.max(8, further ?? left)
    const starts = lines.filter((r) => r.x - real > 6 && r.x - real < 80).map((r) => r.x - real)
    frames.set(k, { left: real, right: Math.min(width - 8, Math.max(right, real + width * 0.4)), usual: mode(starts) ?? 0, top: Math.max(8, Math.min(...own.flatMap((p) => [...p.rows.map((r) => r.top), ...p.grids.map((g) => g.box.y)]), own[0].height * 0.2)) })
  }
  return raw.map((p, page) => {
    const f = frames.get(key(p))!
    const ruled = (g: Raw['grids'][number], left: number, depth: number): Placed => {
      const gaps = g.cells.flatMap((c, i) => g.inside[i].map((r) => r.x - g.xs[c.col])).filter((v) => v >= 0)
      const pad = Math.min(5.4, Math.max(1, gaps.length ? Math.min(...gaps) - 0.2 : 5.4))
      const cells: Cell[] = g.cells.map((c, i) => {
        const rows = g.inside[i]
        const [y0, y1] = [g.ys[c.row], g.ys[c.row + c.rows]]
        const [up, dn] = rows.length ? [Math.min(...rows.map((r) => r.base - r.size * 0.9)) - y0, y1 - Math.max(...rows.map((r) => r.base + r.size * 0.22))] : [0, 0]
        return { ...c, fill: g.fills[i], text: rows.length ? stack(rows, [], g.xs[c.col] + pad, g.xs[c.col + c.cols] - pad, 0, rows[0].segs[0].pic ? rows[0].top : rows[0].base + rows[0].size * 0.22 - rows[0].size * 1.15, g.fills[i], depth + 1).map((x) => x.item) : [], valign: up > 3 && Math.abs(up - dn) < Math.max(3, (up + dn) * 0.25) ? 'center' : up > dn + 4 ? 'bottom' : 'top' }
      })
      const item: Grid = { kind: 'grid', x: g.box.x - left, widths: g.xs.slice(1).map((x, i) => x - g.xs[i]), heights: g.ys.slice(1).map((y, i) => y - g.ys[i]), cells, pad, before: 0, after: 0, page, color: g.color }
      return { top: g.box.y, bottom: g.box.y + g.box.h, item }
    }
    /** Bir bölgedeki satırları ve tabloları alt alta dizer. Yan yana bağımsız bölümler tek satırlık, çizgisiz tablo olur. */
    const stack = (rows: Row[], grids: Raw['grids'], l: number, r: number, usual: number, from: number, under?: string, depth = 0): Placed[] => {
      const bands = p.paper || depth > 3 ? [{ rows, grids }] : panels(rows, grids, p.fills)
      const items: Placed[] = []
      for (const b of bands) {
        if (b.table) { const all = b.table.lines.flat(); items.push({ top: Math.min(...all.map((q) => q.base - q.size * 0.95)), bottom: Math.max(...all.map((q) => q.base + q.size * 0.3)), item: plainGrid(b.table.cols, b.table.lines, p.across, { left: l, right: r }, page, kept) }); continue }
        if (!b.cols) { items.push(...plain(b.rows, b.grids, l, r, usual, depth)); continue }
        const [y0, y1] = [Math.min(...b.cols.map((c) => c.top)), Math.max(...b.cols.map((c) => c.bottom))]
        const back = b.cols.map((c) => p.fills.findLast((f) => f.color !== under && f.x <= c.l + 2 && f.x + f.w >= c.r - 2 && overlap(f.y, f.y + f.h, c.top, c.bottom) > (c.bottom - c.top) * 0.8))
        const starts = b.cols.map((c, i) => back[i] ? Math.max(i ? b.cols![i - 1].r : 0, back[i]!.x) : c.l)
        const ends = b.cols.map((c, i) => starts[i + 1] ?? Math.max(c.r + 2, back[i] ? Math.min(p.width, back[i]!.x + back[i]!.w) : c.r + 2))
        const cells = b.cols.map((c, i): Cell => ({ row: 0, col: i, rows: 1, cols: 1, sides: [false, false, false, false], valign: 'top', ...(back[i] && !back[i]!.behind && { fill: back[i]!.color }), inset: [c.l - starts[i], Math.max(0, ends[i] - c.r - 3)], text: stack(c.rows, c.grids, c.l, c.r, 0, y0, back[i]?.color ?? under, depth + 1).map((x) => x.item) }))
        items.push({ top: y0, bottom: y1, item: { kind: 'grid', x: starts[0] - l, widths: starts.map((x, i) => ends[i] - x), heights: [y1 - y0], cells, pad: 0, before: 0, after: 0, page, loose: true } })
      }
      // Öğelerin arasındaki boşluk yazıların kendi aralığına eklenir.
      let y = from
      items.forEach(({ top, bottom, item }, i) => {
        const prev = items[i - 1]?.item
        const text = item.kind === 'text' ? item : null
        if (text) paint(text, under)
        // Çizgisiz tabloda satırın renkli zemini hücreye geçer.
        else if (item.kind === 'grid' && item.open) for (const c of item.cells) for (const t of c.text) if (t.kind === 'text') { paint(t, under); if (t.fill) { c.fill = t.fill; delete t.fill } }
        if (item.kind === 'grid' && item.open) for (const c of item.cells) c.fill ??= item.cells.find((q) => q.row === c.row && q.fill)?.fill
        const up = text && !text.segs?.some((s) => s.pic) ? lineTop(text) : top
        const gap = Math.max(0, Math.min(up - y, p.height * 0.8))
        if (prev?.kind === 'text' && item.kind === 'grid') prev.after = gap; else if (prev || gap > 2) item.before = up < y - 40 ? 0 : gap
        y = text && !text.segs?.some((s) => s.pic) ? text.rows.at(-1)!.base + text.rows.at(-1)!.size * 0.22 : bottom
      })
      return items
    }
    /** Renkli şeridin üstündeki yazı şeridiyle gelir; zemini alınamayan beyaz yazı okunur renge döner. */
    const paint = (t: Text, under?: string): void => {
      const row = t.rows[0]
      const back = p.fills.findLast((f) => holds(f, (row.x + row.right) / 2, row.base - row.size * 0.3))
      if (back && !back.behind && back.color !== under && back.h < p.height * 0.5 && back.w > (row.right - row.x) * 0.9 && !t.segs?.some((s) => s.pic)) t.fill = back.color
      const pale = (c: string): boolean => [0, 2, 4].every((i) => parseInt(c.slice(i, i + 2), 16) > 200)
      if (!t.fill && !(back?.behind && (back.w < p.width * 0.9 || !pale(back.color))) && !(p.back.some((b) => b.type === 'jpg')) && (!under || pale(under))) for (const x of [...t.runs, ...t.segs?.flatMap((s) => s.runs) ?? []]) if (x.color && pale(x.color)) x.color = '404040'
    }
    const plain = (rows: Row[], raw: Raw['grids'], left: number, right: number, usual: number, depth: number): Placed[] => {
      const items: Placed[] = []
      // Aynı hizadaki ama taban çizgisi azıcık kayan parçalar tek satırdır.
      if (!p.paper) rows = rows.reduce<Row[]>((all, q) => {
        const o = all.at(-1)
        if (!o || q.segs.some((s) => s.pic) || o.segs.some((s) => s.pic) || Math.abs(o.base - q.base) > 0.3 * q.size || Math.abs(o.size - q.size) > 1 || o.segs.some((s) => q.segs.some((z) => overlap(s.x, s.right, z.x, z.right) > -q.size))) return [...all, q]
        const segs = [...o.segs, ...q.segs].sort((m, n) => m.x - n.x)
        return [...all.slice(0, -1), { ...o, segs, x: segs[0].x, right: Math.max(o.right, q.right), top: Math.min(o.top, q.top), bottom: Math.max(o.bottom, q.bottom) }]
      }, [])
      const grids = raw.map((g) => ruled(g, left, depth))
      // Tablolar yazının arasına yerinde girer.
      let run: Row[] = []
      const flush = (): void => {
        if (!run.length) return
        const l = Math.min(...run.map((r) => r.x))
        // Sağ sütun kendi kenarlarına göre dizilir.
        const side = p.paper && l > p.width * 0.42 && run.length > 7 && Math.max(...run.map((r) => r.right)) > right - 20
        const half = p.paper && Math.max(...run.map((r) => r.right)) < p.width * 0.58 && run.length > 7 && run.filter((r) => r.right - r.x > p.width * 0.22).length > 6
        const [a, b] = side || half ? [l, mode(run.map((r) => r.right))!] : [left, right]
        for (const t of space(toTexts(run, a, b, page, kept, side || half ? 0 : usual), run[0].top)) items.push({ top: t.rows[0].top, bottom: t.rows.at(-1)!.bottom, item: t })
        run = []
      }
      const waiting = grids.sort((a, b) => a.top - b.top)
      for (let i = 0; i < rows.length;) {
        while (waiting.length && waiting[0].top < rows[i].top && (i === 0 || rows[i].base >= rows[i - 1].base)) { flush(); items.push(waiting.shift()!) }
        const t = loose(rows, i)
        if (t) {
          flush()
          const [y0, y1] = [rows[i].top, rows[t.to - 1].bottom]
          items.push({ top: y0, bottom: y1, item: plainGrid(t.cols, t.lines, p.across, { left, right }, page, kept) })
          i = t.to; continue
        }
        const before = run.at(-1)
        if (before && rows[i].base < before.base - 20) flush()
        run.push(rows[i++])
      }
      flush()
      items.push(...waiting)
      return items
    }
    const items = stack(p.rows, p.grids, f.left, f.right, f.usual, f.top)
    const list = items.map((x) => x.item)
    if (list[0]) list[0].start = true
    // Word satırları bir iki nokta kaydırır; geniş boşluklardan pay ayrılır ki son satır ikinci sayfaya düşmesin.
    const low = Math.max(f.top, ...items.map((x) => x.bottom))
    const ease = (list: Item[]): void => {
      // Kendi sayfasında kalması gereken sayfada geniş boşluk yoksa küçüklerden de alınır.
      for (const [most, keep] of p.back.length ? [[16, 12], [6, 4]] : [[16, 12]]) {
        const wide = list.flatMap((x) => (['before', 'after'] as const).filter((k) => x[k] > most).map((k) => ({ x, k })))
        const all = wide.reduce((n, { x, k }) => n + x[k] - keep, 0)
        const cut = Math.min(all * 0.7, p.height * 0.06)
        for (const { x, k } of wide) x[k] -= (cut * (x[k] - keep)) / all
        if (cut > p.height * 0.03) break
      }
      for (const x of list) if (x.kind === 'grid' && x.loose && x.heights[0] > p.height * 0.4) for (const c of x.cells) ease(c.text)
    }
    if (low > p.height * 0.86) ease(list)
    return { width: p.width, height: p.height, top: f.top, left: f.left, right: f.right, low, items: list, back: p.back, ...edges[page] }
  })
}
interface Placed { top: number; bottom: number; item: Item }
interface Column { l: number; r: number; top: number; bottom: number; rows: Row[]; grids: Raw['grids'] }
interface Band { rows: Row[]; grids: Raw['grids']; cols?: Column[]; /** Hücreleri birden çok satır olan çizgisiz tablo. */ table?: { cols: { l: number; r: number }[]; lines: Row[][] } }

/** Yan yana duran ama satırları birbirini tutmayan bölümleri (kenar çubuğu, logo yanındaki yazı, iki kutu) bulur. */
function panels(rows: Row[], grids: Raw['grids'], fills: Area[]): Band[] {
  interface Box { x: number; r: number; top: number; bottom: number; row?: Row; seg?: Seg; grid?: Raw['grids'][number] }
  const boxes: Box[] = [
    ...rows.flatMap((row) => row.segs.map((seg): Box => {
      // Renkli şerit bütün genişliğiyle yer tutar.
      const back = seg.pic ? undefined : fills.find((f) => f.h < row.size * 3.2 && holds(f, (seg.x + seg.right) / 2, row.base - row.size * 0.3))
      return seg.pic ? { x: seg.pic.x, r: seg.pic.x + seg.pic.w, top: seg.pic.y, bottom: seg.pic.y + seg.pic.h, row, seg } : { x: Math.min(seg.x, back?.x ?? seg.x), r: Math.max(seg.right, back ? back.x + back.w : 0), top: row.base - row.size * 0.75, bottom: row.base + row.size * 0.2, row, seg }
    })),
    ...grids.map((grid): Box => ({ x: grid.box.x, r: grid.box.x + grid.box.w, top: grid.box.y, bottom: grid.box.y + grid.box.h, grid }))
  ].sort((a, b) => a.top - b.top)
  const slabs: { boxes: Box[]; bottom: number }[] = []
  for (const b of boxes) { const s = slabs.at(-1); if (s && b.top < s.bottom - 0.5) { s.boxes.push(b); s.bottom = Math.max(s.bottom, b.bottom) } else slabs.push({ boxes: [b], bottom: b.bottom }) }
  const heavy = (b: Box): boolean => !!b.grid || (!!b.seg!.pic && !b.seg!.pic.sum && b.bottom - b.top > 26)
  const apart = (A: Box[], B: Box[]): boolean => {
    const [y0, y1] = [Math.max(Math.min(...A.map((b) => b.top)), Math.min(...B.map((b) => b.top))), Math.min(Math.max(...A.map((b) => b.bottom)), Math.max(...B.map((b) => b.bottom)))]
    const [a, b] = [A, B].map((l) => l.filter((q) => q.bottom > y0 + 1 && q.top < y1 - 1))
    if (!a.length || !b.length) return false
    const [ta, tb] = [a, b].map((l) => l.filter((q) => !heavy(q)))
    const [ha, hb] = [a, b].map((l) => l.filter(heavy))
    const [few, more] = ta.length < tb.length ? [ta, tb] : [tb, ta]
    const matched = few.filter((q) => more.some((o) => Math.abs((o.row?.base ?? 0) - (q.row?.base ?? 9)) < 0.25 * (q.row?.size ?? 6))).length
    if (ha.length || hb.length) {
      if ([...ha, ...hb].some((q) => q.grid)) return true
      const beside = (t: Box[], h: Box[]): boolean => t.some((q) => h.some((o) => (q.top + q.bottom) / 2 > o.top + 2 && (q.top + q.bottom) / 2 < o.bottom - 2))
      if (beside(ta, hb) || beside(tb, ha)) return true
      return !(ha.length === hb.length && ha.every((q, i) => overlap(q.top, q.bottom, hb[i].top, hb[i].bottom) > 0.6 * Math.min(q.bottom - q.top, hb[i].bottom - hb[i].top)) && matched >= few.length * 0.6)
    }
    return few.length > 1 && matched < few.length * 0.6
  }
  const split = (list: Box[]): Box[][] | null => {
    const groups: { r: number; list: Box[] }[] = []
    for (const b of [...list].sort((p, q) => p.x - q.x)) { const g = groups.at(-1); if (g && b.x < g.r + (b.grid && g.list.every((q) => q.grid) ? 1 : 7)) { g.list.push(b); g.r = Math.max(g.r, b.r) } else groups.push({ r: b.r, list: [b] }) }
    for (let i = 1; i < groups.length;) { if (apart(groups[i - 1].list, groups[i].list)) i++; else { groups[i - 1].list.push(...groups[i].list); groups[i - 1].r = groups[i].r; groups.splice(i, 1); i = Math.max(1, i - 1) } }
    return groups.length > 1 ? groups.map((g) => g.list) : null
  }
  /** Parçalardan yeniden satır kurar. */
  const gather = (list: Box[]): { rows: Row[]; grids: Raw['grids'] } => {
    const by = new Map<Row, Seg[]>()
    for (const b of list) if (b.row) by.set(b.row, [...by.get(b.row) ?? [], b.seg!])
    return { grids: list.flatMap((b) => b.grid ? [b.grid] : []), rows: rows.filter((r) => by.has(r)).map((r) => { const own = by.get(r)!; if (own.length === r.segs.length) return r; const segs = r.segs.filter((s) => own.includes(s)); const pics = segs.flatMap((s) => s.pic ? [s.pic] : []); const base = Math.max(...pics.map((q) => q.y + q.h)); return { ...r, segs, x: segs[0].x, right: Math.max(...segs.map((s) => s.right)), ...(pics.length === segs.length && { top: Math.min(...pics.map((q) => q.y)), bottom: base, base }) } }).sort((p, q) => p.base - q.base) }
  }
  // Art arda gelen, sütunları hizalı satırlar tablodur; bölümler onun üstünden atlayamaz.
  const level = slabs.map(({ boxes: l }) => {
    if (l.some(heavy)) return -1
    const cols: Box[][] = []
    for (const b of [...l].sort((p, q) => p.x - q.x)) { const c = cols.at(-1); if (c && b.x < Math.max(...c.map((q) => q.r)) + 2) c.push(b); else cols.push([b]) }
    if (cols.length < 2) return 0
    const [tops, mids] = [cols.map((c) => Math.min(...c.map((b) => b.top))), cols.map((c) => (Math.min(...c.map((b) => b.top)) + Math.max(...c.map((b) => b.bottom))) / 2)]
    return [tops, mids].some((v) => Math.max(...v) - Math.min(...v) < 1.3) ? 1 : -1
  })
  const fixed = new Set<number>()
  for (let i = 0; i < level.length;) { let [j, n] = [i, 0]; while (j < level.length && (level[j] > 0 || (level[j] === 0 && level[j + 1] === 1))) n += level[j++]; if (n > 3) { let [a, b] = [i, j - 1]; while (level[a] < 1) a++; while (level[b] < 1) b--; for (; a <= b; a++) fixed.add(a) } i = j + 1 }
  const stop = (i: number): number => { let j = i; while (j < slabs.length && !fixed.has(j)) j++; return j }
  const out: Band[] = []
  let rest: Box[] = []
  const flush = (): void => { if (rest.length) out.push(gather(rest)); rest = [] }
  for (let i = 0; i < slabs.length; i++) {
    let hit: Box[][] | null = null
    let j = Math.min(stop(i), i + 120) - 1
    for (; j >= i; j--) { hit = split(slabs.slice(i, j + 1).flatMap((s) => s.boxes)); if (hit) break }
    if (!hit) {
      // Birkaç satırlık hücresi olan hizalı satırlar tek tablodur.
      let e = i
      while (e < slabs.length && level[e] === 1) e++
      // Sütunları birbirine karışan satırda tablo biter.
      let cols: { l: number; r: number }[] = []
      const merge = (list: { l: number; r: number }[]): { l: number; r: number }[] => { const out: { l: number; r: number }[] = []; for (const b of [...list].sort((p, q) => p.l - q.l)) { const c = out.at(-1); if (c && b.l < c.r + 2) c.r = Math.max(c.r, b.r); else out.push({ ...b }) } return out }
      let to = i
      for (; to < e; to++) {
        const own = merge(slabs[to].boxes.map((b) => ({ l: b.seg!.x, r: b.seg!.right })))
        const next = merge([...cols, ...own])
        if (next.some((c) => cols.filter((q) => overlap(q.l, q.r, c.l, c.r) > 0).length > 1 || own.filter((q) => overlap(q.l, q.r, c.l, c.r) > 0).length > 1)) break
        cols = next
      }
      const part = slabs.slice(i, to)
      if (part.length > 1 && cols.length > 1 && part.some((q) => new Set(q.boxes.map((b) => b.row)).size > 1)) { flush(); out.push({ rows: [], grids: [], table: { cols, lines: part.map((q) => gather(q.boxes).rows) } }); i = to - 1; continue }
      rest.push(...slabs[i].boxes); continue
    }
    flush()
    out.push({ rows: [], grids: [], cols: hit.map((l) => ({ l: Math.min(...l.map((b) => b.x)), r: Math.max(...l.map((b) => b.r)), top: Math.min(...l.map((b) => b.top)), bottom: Math.max(...l.map((b) => b.bottom)), ...gather(l) })) })
    i = j
  }
  flush()
  return out
}
export const lineHeight = (t: Text): number => t.pitch || t.rows[0].size * 1.15
/** Word satır aralığını harfin üstüne ekler; satırın üst kenarı buna göre bulunur. */
const lineTop = (t: Text): number => t.rows[0].base + t.rows[0].size * 0.22 - lineHeight(t)
function space(list: Text[], from: number): Text[] {
  let y = from
  list.forEach((t, i) => {
    const pic = t.segs?.some((s) => s.pic)
    const top = pic ? t.rows[0].top : lineTop(t)
    if (i) t.before = Math.max(0, Math.min(200, top - y))
    y = pic ? t.rows[0].bottom : t.rows.at(-1)!.base + t.rows.at(-1)!.size * 0.22
  })
  return list
}
function plainGrid(cols: { l: number; r: number }[], lines: Row[][], across: Bar[], f: { left: number; right: number }, page: number, kept: Set<string>): Grid {
  const xs = [cols[0].l - 2, ...cols.slice(1).map((c, i) => (cols[i].r + c.l) / 2 > c.l - 6 ? (cols[i].r + c.l) / 2 : c.l - 4), Math.max(cols.at(-1)!.r + 8, Math.min(f.right, cols.at(-1)!.r + 40))]
  const tops = lines.map((l) => l[0].base - l[0].size * 0.95)
  const low = (l: Row[]): number => l.at(-1)!.base + l.at(-1)!.size * 0.3
  const heights = lines.map((l, i) => (tops[i + 1] ?? low(l)) - tops[i])
  const line = (y0: number, y1: number, x: number, r: number): boolean => across.some((b) => b.at >= y0 && b.at <= y1 && overlap(b.a, b.b, x, r) > (r - x) * 0.6)
  const cells = lines.flatMap((l, i) => cols.map((c, j): Cell => {
    const own = l.flatMap((r) => r.segs.filter((s) => overlap(c.l, c.r, s.x, s.right) > 0).map((s) => ({ ...r, segs: [s], x: s.x, right: s.right })))
    const [above, below] = [i ? low(lines[i - 1]) - 1 : tops[0] - 7, i + 1 < lines.length ? lines[i + 1][0].base - lines[i + 1][0].size * 0.6 : low(l) + 7]
    const text = space(toTexts(own, c.l, c.r, page, kept, 0), own[0]?.top ?? 0)
    // Sağa dayalı sayı sütunu.
    const right = j > 0 && lines.every((q) => q.every((r) => r.segs.every((s) => overlap(c.l, c.r, s.x, s.right) <= 0 || Math.abs(s.right - c.r) < 1.5))) && lines.some((q) => q[0].segs.some((s) => overlap(c.l, c.r, s.x, s.right) > 0 && s.x > c.l + 3))
    for (const t of text) { t.left = t.first = t.right = 0; t.align = right ? 'right' : t.align === 'center' && cols[j].r - cols[j].l > 60 ? 'center' : 'left' }
    const mid = own.length > 0 && l.length > own.length && Math.abs((own[0].base + own.at(-1)!.base) / 2 - (l[0].base + l.at(-1)!.base) / 2) < 2
    return { row: i, col: j, rows: 1, cols: 1, text, valign: mid ? 'center' : 'top', sides: [line(above, l[0].base - l[0].size * 0.6, xs[j], xs[j + 1]), false, line(low(l) - 1, below, xs[j], xs[j + 1]), false] }
  }))
  return { kind: 'grid', x: xs[0] - f.left, widths: xs.slice(1).map((x, i) => x - xs[i]), heights, cells, pad: 2, before: 0, after: 0, page, open: true }
}
