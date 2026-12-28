/**
 * Düzenleme kipi: sayfadaki yazıları satır ve paragraf kutularına ayırır, kutuda yapılan değişikliği sayfaya işler.
 * Bütün ölçüler ekranda görünen sayfaya göredir (sol üst köken, nokta). Değişmeyen satırların nesnelerine dokunulmaz.
 */
import { NO_ROOM, SIDE_EFFECT } from '../shared/types'
import type { Align, BlockChange, Color, ContentEdit, EditBlock, EditLine, EditPage, EditRun, LiftWord, OutLine, Rect, RunStyle } from '../shared/types'
import { bounds, commit, OBJ, layPicture, picture, withAt } from './content'
import { face, families, nearest, type Face } from './families'
import { DRAWN, mathCodes, objectTexts, type Drawn, type Dotted } from './mend'
import { PdfDocument, PdfError } from './pdf-document'
import { pushDown, type Thing } from './push'
import { readRules, type Bar, type Rules } from './rules'
import { subset } from './subset'

const fail = (text: string): never => { throw new PdfError('FAILED', text) }
type M6 = [number, number, number, number, number, number]
/** Önce `n`, sonra `m` uygulanır. */
const mul = (m: M6, n: M6): M6 => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]
const inv = (m: M6): M6 => { const k = m[0] * m[3] - m[1] * m[2] || 1e-9; return [m[3] / k, -m[1] / k, -m[2] / k, m[0] / k, (m[2] * m[5] - m[3] * m[4]) / k, (m[1] * m[4] - m[0] * m[5]) / k] }
const put = (m: M6, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
const ONE: M6 = [1, 0, 0, 1, 0, 0]

interface Leaf { obj: number; form: number; /** Nesnenin içinde durduğu yerden ekrana. */ out: M6; top: number }
interface Piece extends Leaf { text: string; x: number; end: number; base: number; size: number; style: RunStyle; key: string; font: number; name: string; alpha: number; angle: number; m: M6; blank: boolean; rect: Rect; /** Adı yazılmamış "i" içeriyor. */ fixed: boolean; pt: number; /** Harflerin olağan yerleşiminden artan boşluk. */ loose: number; /** Birkaç hücreye yayılan nesnenin bu hücreye düşen parçası. */ part?: Part }
/** `whole`: nesnenin bütünü, `of`: kaç parçaya ayrıldığı. */
interface Part { whole: Piece; of: number; glyphs: Glyph[] }
interface Glyph { c: string; x: number; y: number; end: number }
interface Line { pieces: Piece[]; x: number; end: number; base: number; size: number }
interface Block { view: EditBlock; lines: Line[]; leaf?: Leaf; /** Paragraf satırları iki yana yaslı. */ tight?: boolean }
interface Sheet { blocks: Block[]; pieces: Piece[]; toUser: M6; w: number; h: number; scanned: boolean; all: { leaf: Leaf; type: number; rect: Rect | null }[] }

const matrixOf = (d: PdfDocument, o: number): M6 => d.withMem(24, (p) => d.m.FPDFPageObj_GetMatrix(o, p) ? Array.from({ length: 6 }, (_, i) => d.view().getFloat32(p + i * 4, true)) as M6 : ONE)
const transform = (d: PdfDocument, o: number, m: M6): void => { d.m.FPDFPageObj_Transform(o, ...m) }
const advance = (d: PdfDocument, font: number, c: number, size: number): number => d.withMem(4, (p) => d.m.FPDFFont_GetGlyphWidth(font, c, size, p) ? d.view().getFloat32(p, true) : 0)
const nameOf = (d: PdfDocument, font: number): string => d.withMem(256, (p) => { const n = d.m.FPDFFont_GetBaseFontName(font, p, 256); return new TextDecoder().decode(d.bytes(p, Math.max(0, Math.min(n, 256) - 1))) }).replace(/^[A-Z]{6}\+/, '')

function leaves(d: PdfDocument, page: number, view: M6): Leaf[] {
  const list: Leaf[] = []
  const walk = (form: number, out: M6, top: number, deep: number): void => {
    const n = form ? d.m.FPDFFormObj_CountObjects(form) : d.m.FPDFPage_CountObjects(page)
    for (let i = 0; i < n; i++) {
      const obj = form ? d.m.FPDFFormObj_GetObject(form, i) : d.m.FPDFPage_GetObject(page, i)
      if (!obj) continue
      const at = form ? top : i
      if (d.m.FPDFPageObj_GetType(obj) === OBJ.form) { if (deep < 6) walk(obj, mul(out, matrixOf(d, obj)), at, deep + 1) }
      else list.push({ obj, form, out, top: at })
    }
  }
  walk(0, view, 0, 0)
  return list
}
function seenRect(d: PdfDocument, l: Leaf): Rect | null {
  const b = bounds(d, l.obj)
  if (!b) return null
  const c = [[b.l, b.b], [b.r, b.b], [b.l, b.t], [b.r, b.t]].map(([x, y]) => put(l.out, x, y))
  const [x, y] = [Math.min(...c.map((p) => p[0])), Math.min(...c.map((p) => p[1]))]
  return { x, y, w: Math.max(...c.map((p) => p[0])) - x, h: Math.max(...c.map((p) => p[1])) - y }
}

const onPage = (d: PdfDocument, l: Leaf): ((x: number, y: number) => [number, number]) => { let m: M6 | null = null; return (x, y) => put(m ??= mul(l.out, matrixOf(d, l.obj)), x, y) }

/** Yazı tipi bilgisi sayfa başına bir kez okunur. */
function fontBook(d: PdfDocument): (font: number) => { name: string; near: string; bold: boolean; italic: boolean; width(c: number): number } {
  const known = new Map<number, ReturnType<ReturnType<typeof fontBook>>>()
  return (font) => {
    let f = known.get(font)
    if (!f) {
      const name = nameOf(d, font)
      const widths = new Map<number, number>()
      const flags = d.m.FPDFFont_GetFlags(font)
      f = { name, near: nearest(name, Math.max(0, flags)), bold: /bold|black|heavy|semibold|demi/i.test(name) || d.m.FPDFFont_GetWeight(font) >= 600, italic: /italic|oblique/i.test(name) || (flags > 0 && !!(flags & 0x40)),
        width: (c) => { let w = widths.get(c); if (w === undefined) { w = advance(d, font, c, 1000) / 1000; widths.set(c, w) } return w } }
      known.set(font, f)
    }
    return f
  }
}

function readPieces(d: PdfDocument, tp: number, all: Leaf[]): Piece[] {
  const book = fontBook(d)
  const read = objectTexts(d, tp)
  const math = mathCodes(d, tp)
  const out: Piece[] = []
  for (const l of all) {
    if (d.m.FPDFPageObj_GetType(l.obj) !== OBJ.text) continue
    const mode = d.m.FPDFTextObj_GetTextRenderMode(l.obj)
    if (mode === 3 || mode === 7) continue
    // PDFium satır sonundaki tireyi özel bir işaretle verir.
    const { text: raw, fixed } = read(l.obj)
    const own = d.drawn(d.m.FPDFTextObj_GetFont(l.obj))
    let k = 0
    const text = raw.replace(/[\u{10000}-\u{10ffff}]/gu, (c) => { const code = math.get(l.obj)?.[k++]; return code ? String.fromCharCode(DRAWN + code) : c }).replace(/[\u0002\ufffe\u00ad]/g, '-').replace(/[\u0000-\u001f\uffff]+/g, '').replace(/[\u00a0 ]+/g, ' ').replace(/[!-\u00ff]/g, (c) => own?.unnamed.has(c.charCodeAt(0)) ? String.fromCharCode(DRAWN + c.charCodeAt(0)) : c)
    if (!text) continue
    const pt0 = d.withMem(4, (p) => d.m.FPDFTextObj_GetFontSize(l.obj, p) ? d.view().getFloat32(p, true) : 0)
    // Bazı programlar yazıyı eksi boyla ve ters çevrilmiş ölçekle yazar; ikisi birbirini götürür.
    const m = mul(mul(l.out, matrixOf(d, l.obj)), pt0 < 0 ? [-1, 0, 0, -1, 0, 0] : ONE)
    const pt = Math.abs(pt0)
    const [w, tall] = [Math.hypot(m[0], m[1]), Math.abs(m[0] * m[3] - m[1] * m[2]) / (Math.hypot(m[0], m[1]) || 1)]
    const size = pt * tall
    if (!(size > 0.5) || !(w > 0)) continue
    const font = d.m.FPDFTextObj_GetFont(l.obj)
    const f = book(font)
    const dot = fixed ? d.dotted(font) : null
    const [r, g, b, alpha] = d.withMem(16, (p) => d.m.FPDFPageObj_GetFillColor(l.obj, p, p + 4, p + 8, p + 12) ? [0, 4, 8, 12].map((k) => d.view().getUint32(p + k, true)) : [0, 0, 0, 255])
    const rect = seenRect(d, l) ?? { x: m[4], y: m[5] - size, w: 0, h: size }
    const blank = !text.trim()
    const chars = [...text]
    // Bazı harflerin (matematik simgeleri) genişliği bilinmez; onlarda çizimin kendisi ölçülür.
    const ink = !blank && (chars.length > 1 || !(f.width(chars[0].codePointAt(0)!) > 0)) ? rect.x + rect.w : 0
    const natural = chars.reduce((s, c) => s + (dot && c === 'i' ? dot.width : own?.widths.get(c.codePointAt(0)! - DRAWN) ?? f.width(c.codePointAt(0)!)), 0) * pt * w
    const tail = text.length - text.trimEnd().length
    const inner = natural - tail * f.width(32) * pt * w
    // Harf aralığı açılmış başlıklar, düzenlenince de açık kalır.
    const spaced = text.trim().includes(' ')
    // Aralığında boşluk olan yazıda fazlalık çoğu zaman sözcük arasıdır; yalnızca büyük harfli başlıkta harf aralığı sayılır.
    const track = chars.length - tail > 2 && ink && (!spaced || text === text.toLocaleUpperCase('tr')) ? (ink - m[4] - inner) / (chars.length - tail - 1) : 0
    const angle = Math.abs(m[1]) < 0.02 * w && m[0] > 0 && m[3] < 0 ? 0 : Math.round((Math.atan2(m[1], m[0]) * 180) / Math.PI) || 180
    const slant = f.italic || Math.abs(m[2] / (m[3] || 1)) > 0.12
    const stretch = Math.round((w / tall) * 100) / 100
    const style: RunStyle = { ...(own ? { drawn: own.family } : {}), source: out.length, family: null, near: f.near, size: Math.round(size * 100) / 100, color: [r, g, b] as Color, bold: f.bold, italic: slant, stretch, track: Math.abs(track) > size * 0.04 && track > 0 && track < size ? Math.round(track * 100) / 100 : 0 }
    out.push({ ...l, text, x: m[4], end: ink || m[4] + natural, base: m[5], size, style, font, name: f.name, alpha, angle, m, blank, rect, fixed, pt, loose: ink ? ink - m[4] - inner : 0, key: `${f.name} ${style.bold} ${style.size} ${style.color} ${stretch} ${slant}` })
  }
  return out
}

/** Yazının iki parçası arasından geçen tablo çizgisi. */
const walled = (walls: Bar[], base: number, size: number, from: number, to: number): boolean => to - from > 0.1 * size && walls.some((w) => w.at > from - 0.15 * size && w.at < to + 0.15 * size && w.a < base - 0.3 * size && w.b > base - 0.3 * size)
/** Tek nesnede birkaç hücre yazılmışsa nesne hücrelere bölünür; belgede ancak düzenlenince ayrılır (`detach`). Karekod tipinde harfler gerçek harf değildir; bölünmez. */
function cut(d: PdfDocument, tp: number, pieces: Piece[], walls: Bar[], toUser: M6): Piece[] {
  const wide = pieces.filter((p) => !p.angle && !p.blank && p.text.trim().length > 1 && !/[\u0080-\u009f]/.test(p.text) && (p.loose > 0.8 * p.size || walls.some((w) => w.at > p.x + 0.3 * p.size && w.at < p.end - 0.3 * p.size && w.a < p.base - 0.3 * p.size && w.b > p.base - 0.3 * p.size)))
  if (!wide.length) return pieces
  const book = fontBook(d)
  const chars = new Map<number, number[]>(wide.map((p) => [p.obj, []]))
  for (let i = 0, n = d.m.FPDFText_CountChars(tp); i < n; i++) chars.get(d.m.FPDFText_GetTextObject(tp, i))?.push(i)
  const toSeen = inv(toUser)
  const split = new Map<Piece, Piece[]>()
  for (const p of wide) {
    const list = chars.get(p.obj)!.filter((i) => { const c = d.m.FPDFText_GetUnicode(tp, i); return c > 32 && c !== 0xa0 && !(c >= 0xdc00 && c <= 0xdfff) })
    const text = [...p.text]
    if (list.length !== text.filter((c) => c.trim()).length) continue
    const own = d.drawn(p.font)
    const dot = p.fixed ? d.dotted(p.font) : null
    const scale = p.pt * Math.hypot(p.m[0], p.m[1])
    let k = 0
    const all = text.map((c): Glyph | null => {
      if (!c.trim()) return null
      const [x, y] = d.withMem(16, (q) => d.m.FPDFText_GetCharOrigin(tp, list[k++], q, q + 8) ? put(toSeen, d.view().getFloat64(q, true), d.view().getFloat64(q + 8, true)) : [NaN, NaN])
      return { c, x, y, end: x + (dot && c === 'i' ? dot.width : own?.widths.get(c.codePointAt(0)! - DRAWN) ?? book(p.font).width(c.codePointAt(0)!)) * scale }
    })
    const seen = all.filter((g) => g !== null)
    // Birleşik harf (ﬁ) iki harf okunur ama tek yerdedir; öyle bir nesne bölünemez.
    if (seen.some((g, i) => !(i ? g.x > seen[i - 1].x + 0.01 * p.size : Number.isFinite(g.x)))) continue
    const gaps = seen.slice(1).map((g, i) => g.x - seen[i].end)
    const usual = gaps.filter((g) => g > 0.15 * p.size).sort((a, b) => a - b)
    const middle = usual.length > 3 ? usual[usual.length >> 1] : Infinity
    // Boşluk tuşuyla açılmış ara (boşluk genişliğinin tam katı) yazının kendisidir; sütun arası sayılmaz. PDFium art arda boşlukları tek okur.
    const space = book(p.font).width(32) * scale
    const at = gaps.map((full, i) => { const g = space > 0 && full < 10 * p.size && Math.abs(full / space - Math.round(full / space)) < 0.03 ? 0 : full; return g > 2.4 * p.size || (g > 1.35 * p.size && g > 2.5 * middle) || walled(walls, p.base, p.size, seen[i].end, seen[i + 1].x) })
    if (!at.includes(true)) continue
    const parts: { text: string; glyphs: Glyph[] }[] = [{ text: '', glyphs: [] }]
    let n = 0
    for (const [i, g] of all.entries()) {
      if (g) { if (n && at[n - 1]) parts.push({ text: '', glyphs: [] }); n++; parts.at(-1)!.glyphs.push(g) }
      parts.at(-1)!.text += text[i]
    }
    split.set(p, parts.map(({ text, glyphs }) => {
      const [x, end] = [glyphs[0].x, glyphs.at(-1)!.end]
      const inner = glyphs.slice(1).map((g, i) => g.x - glyphs[i].end).sort((a, b) => a - b)
      const track = inner.length > 1 && inner[inner.length >> 1] > 0.04 * p.size ? Math.round(inner[inner.length >> 1] * 100) / 100 : 0
      const made: Piece = { ...p, text: text.trim(), x, end, m: [p.m[0], p.m[1], p.m[2], p.m[3], x, p.base], rect: { ...p.rect, x, w: end - x }, style: { ...p.style, source: pieces.length, track }, loose: 0, part: { whole: p, of: parts.length, glyphs } }
      pieces.push(made)
      return made
    }))
  }
  return split.size ? pieces.filter((p) => !p.part).flatMap((p) => split.get(p) ?? [p]) : pieces
}

const BULLET = /^([•▪■●○◦‣·*–-]|[\uf000-\uf0ff]|\d{1,2}-|\(?(\d{1,2}|[a-zA-Z])[.)])$/
/** Üst ve alt simgeler (x², H₁, 25°) yanındaki yazının satırına katılır; üst üste duran kesirlere dokunulmaz. */
function scripts(rows: Piece[][], walls: Bar[]): void {
  const sizeOf = (r: Piece[]): number => Math.max(...r.map((p) => p.size))
  const small = rows.flat().filter((p) => !p.blank).sort((a, b) => a.x - b.x)
  const hostOf = (p: Piece): Piece[] | undefined => {
    const home = rows.find((r) => r.includes(p))!
    return rows.find((r) => {
      const size = sizeOf(r)
      return r !== home && p.size <= 0.85 * size && Math.abs(r[0].base - p.base) <= 0.6 * size && r.some((q) => !q.blank && q.x < p.x && p.x - q.end > -0.2 * size && p.x - q.end < 0.35 * size && !walled(walls, p.base, p.size, q.end, p.x))
    })
  }
  for (const p of small) {
    const home = rows.find((r) => r.includes(p))!
    const host = hostOf(p)
    if (!host) continue
    // Alt alta satırların simgeleri kesir değildir: üstteki ve alttaki kendi satırının yazısına bitişiktir.
    if (small.some((q) => q !== p && !q.style.rise && [undefined, host].includes(hostOf(q)) && q.size <= 0.85 * sizeOf(host) && Math.abs(q.base - p.base) > 0.3 * p.size && Math.abs(q.base - p.base) < 2.4 * p.size && q.x < p.end - 0.2 * p.size && q.end > p.x + 0.2 * p.size)) continue
    const rise = Math.round((host[0].base - p.base) * 100) / 100
    home.splice(home.indexOf(p), 1)
    p.style = { ...p.style, rise }
    p.key += ` ${rise}`
    host.push(p)
  }
  for (let i = rows.length - 1; i >= 0; i--) if (!rows[i].length) rows.splice(i, 1)
}
/** Satır madde işaretiyle başlıyorsa işaretten sonraki yazının işarete uzaklığı. */
function hangOf(l: Line): number {
  let text = ''
  for (const [i, p] of l.pieces.entries()) {
    text += p.text
    if (!BULLET.test(text.trim())) return 0
    const next = l.pieces.slice(i + 1).find((q) => !q.blank)
    if (!next) return 0
    if (next.x - p.end > 0.15 * p.size || /\s$/.test(p.text) || l.pieces[i + 1].blank) return next.x - l.x
  }
  return 0
}
function readLines(pieces: Piece[], walls: Bar[]): Line[] {
  const flat = pieces.filter((p) => !p.angle).sort((a, b) => a.base - b.base || a.x - b.x)
  const rows: Piece[][] = []
  for (const p of flat) {
    const row = rows.findLast((r, i) => i >= rows.length - 4 && Math.abs(r[0].base - p.base) <= 0.18 * Math.min(r[0].size, p.size))
    if (row) row.push(p); else rows.push([p])
  }
  scripts(rows, walls)
  const crossed = (p: Piece, w: Bar): boolean => {
    if (p.blank || w.a >= p.base - 0.3 * p.size || w.b <= p.base - 0.3 * p.size) return false
    const inside = (x: number, end: number, by: number): boolean => w.at > x + by * p.size && w.at < end - by * p.size
    return p.part ? p.part.glyphs.some((g) => inside(g.x, g.end, 0.1)) : !/\s/.test(p.text.trim()) && p.loose < 0.3 * p.size && inside(p.x, p.end, 0.2)
  }
  const lines: Line[] = []
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x)
    // Sözcüklerin içinden geçip duran ızgara tablo değil, yazının arkasındaki süstür. Hücresinden taşan tek sözcük tabloyu bozmaz.
    const hits = new Map<object | undefined, number>()
    for (const w of walls) if (row.some((p) => crossed(p, w))) hits.set(w.net, (hits.get(w.net) ?? 0) + 1)
    const back = new Set([...hits].filter(([net, n]) => n > 1 && n * 3 >= walls.filter((w) => w.net === net && w.at > row[0].x && w.at < row.at(-1)!.end && w.a < row[0].base && w.b > row[0].base - row[0].size).length).map(([net]) => net))
    const own = back.size ? walls.filter((w) => !back.has(w.net)) : walls
    let now: Piece[] = []
    const close = (): void => {
      while (now.length && now.at(-1)!.blank) now.pop()
      if (!now.length) return
      // Yanlış yerden bölünmüş nesne yeniden bütün olur.
      now = now.flatMap((p) => !p.part || p.style.rise || now.filter((q) => q.part?.whole === p.part!.whole).length < p.part.of ? [p] : p.part.glyphs[0].x === Math.min(...now.filter((q) => q.part?.whole === p.part!.whole).map((q) => q.x)) ? [p.part.whole] : [])
      const size = Math.max(...now.map((p) => p.size))
      lines.push({ pieces: now, x: now[0].x, end: Math.max(...now.map((p) => p.end)), base: (now.find((p) => !p.blank && !p.style.rise) ?? now[0]).base, size })
    }
    // İki yana yaslı satırda sözcük araları hep geniştir; bunlar sütun arası sanılmaz.
    const gaps = row.slice(1).map((p, i) => p.x - row[i].end).filter((g, i) => g > 0.15 * row[i].size).sort((a, b) => a - b)
    const usual = gaps.length > 2 && gaps.at(-1)! < 1.3 * gaps[0] ? gaps[0] : 0
    let end = 0
    for (const p of row) {
      if (!now.length && p.blank) continue
      const big = Math.max(p.size, now.at(-1)?.size ?? 0)
      // Madde işareti ya da numara, yazısından ayrılmaz.
      const mark = now.length < 5 && BULLET.test(now.map((q) => q.text).join('').trim())
      if (now.length && p.x - end > Math.max((mark ? 3.5 : 1.05) * big, Math.min((usual < 1.05 * big ? 2.6 : 1.4) * usual, 2.4 * big)) || (now.length && !p.blank && walled(own, p.base, p.size, now.findLast((q) => !q.blank)!.end, p.x))) { close(); now = []; if (p.blank) continue }
      now.push(p)
      end = now.length === 1 ? p.end : Math.max(end, p.end)
    }
    close()
  }
  return lines
}

const GAP = 0.26
/** Satırın parçaları, aynı görünenler birleşmiş olarak. */
function runsOf(line: Line): EditRun[] {
  const runs: (EditRun & { key: string })[] = []
  const gaps = line.pieces.slice(1).map((p, i) => p.x - line.pieces[i].end).filter((_, i) => [...line.pieces[i].text].length === 1).sort((a, b) => a - b)
  const usual = gaps.length > 3 ? Math.max(0, gaps[gaps.length >> 2]) : 0
  let before: Piece | null = null
  for (const p of line.pieces) {
    // Kalın görünsün diye üst üste iki kez yazılmış harfler bir kez okunur.
    if (before && p.text === before.text && Math.abs(p.x - before.x) < 0.12 * p.size) continue
    const last = runs.at(-1)
    if (last && before && p.x - before.end > 0.15 * p.size + usual && !/\s$/.test(last.text) && !/^\s/.test(p.text)) last.text += ' '
    if (last && before && runs.length === 1 && BULLET.test(last.text.trim()) && !p.blank) { const from = line.pieces.findLast((q, i) => !q.blank && i < line.pieces.indexOf(p))!; last.text = last.text.trimEnd() + ' '.repeat(Math.max(1, Math.round((p.x - from.end) / (GAP * p.size)))) }
    const text = last && /\s$/.test(last.text) ? p.text.trimStart() : p.text
    if (last && (last.key === p.key || p.blank)) last.text += text
    else runs.push({ text, style: usual > 0.05 * p.size && !p.style.track ? { ...p.style, track: Math.round(usual * 100) / 100 } : p.style, key: p.key })
    before = p
  }
  const end = runs.at(-1)
  if (end) end.text = end.text.trimEnd()
  return runs.map(({ text, style }) => ({ text, style }))
}
const flatText = (runs: EditRun[]): string => runs.map((r) => r.text).join('')

/** Sayı, birimli sayı, iki nokta ya da çizgi: tablo değeri. */
const FIGURE = /^(?:[^\p{L}\d]*\d[\d.,:/%+\-–— ]*(?:\s?\p{L}{1,4}\.?|[₺$€£°])?|[:—–-])$/u
function boxes(lines: Line[], paths: Rect[], { across, walls }: Rules): Line[][] {
  // Tablonun yatay çizgisi satırları ayırır. Yazının altı çizili olabilir; o çizgi yazıdan geniş değildir.
  const rules = paths.flatMap((r) => (r.h < 3 ? [r.y] : [r.y, r.y + r.h]).map((y) => ({ y, x: r.x, end: r.x + r.w })))
  // Tablo çizgisi, üstündeki başlıktan dar olsa da alttaki satırı ondan ayırır. Harflerin hemen altındaki çizgi alt çizgidir.
  const parted = (a: Line, b: Line): boolean => across.some((r) => {
    if (r.at <= a.base || r.at >= b.base - 0.4 * b.size) return false
    const [from, to] = [Math.max(a.x, b.x), Math.min(a.end, b.end)]
    if (r.grid) return Math.min(r.b, to) - Math.max(r.a, from) > 0.5 * (to - from)
    return r.at > a.base + 0.3 * a.size && r.a < b.x + 1 && r.b > b.end - 1 && !(Math.abs(r.a - a.x) < 2 && Math.abs(r.b - a.end) < 2 && r.at < a.base + 0.45 * a.size)
  })
  const ruled = (a: Line, b: Line): boolean => parted(a, b) || rules.some((r) => r.y > a.base && r.y < b.base - 0.4 * b.size && r.x < Math.min(a.x, b.x) - 1 && r.end > Math.max(a.end, b.end) + 1)
  // Çizgisiz tablo: alt alta iki satırda da yan yana yazılar ve aynı sütunda birer sayı varsa hücreler birleşmez.
  const rows: { base: number; list: Line[]; figures: Line[] }[] = []
  const rowOf = new Map<Line, (typeof rows)[number]>()
  for (const l of [...lines].sort((a, b) => a.base - b.base)) {
    let r = rows.at(-1)
    if (!r || l.base - r.base > 0.18 * l.size) rows.push(r = { base: l.base, list: [], figures: [] })
    r.list.push(l)
    if (FIGURE.test(l.pieces.map((p) => p.text).join('').trim())) r.figures.push(l)
    rowOf.set(l, r)
  }
  const tabled = (a: Line, b: Line): boolean => { const [p, q] = [rowOf.get(a)!, rowOf.get(b)!]; return p.list.length > 1 && q.list.length > 1 && p.figures.some((x) => q.figures.some((y) => x.x < y.end && y.x < x.end)) && !celled(p.list, b.base) }
  // Aralarından ortak bir dikey çizgi geçiyorsa hücreleri çizgiler belirler; iki satır aynı hücrededir.
  const celled = (list: Line[], to: number): boolean => { const [from, end] = [Math.min(...list.map((l) => l.end)), Math.max(...list.map((l) => l.x))]; return walls.some((w) => w.at > from && w.at < end && w.a < list[0].base && w.b > to) }
  const open: { list: Line[]; pitch: number }[] = []
  for (const l of [...lines].sort((a, b) => a.base - b.base || a.x - b.x)) {
    let best: (typeof open)[number] | null = null
    for (const b of open) {
      const last = b.list.at(-1)!
      const pitch = l.base - last.base
      const big = Math.max(l.size, last.size)
      if (pitch < 0.6 * big || pitch > 1.75 * big || (b.pitch && pitch > b.pitch * 1.3) || Math.max(l.size, last.size) / Math.min(l.size, last.size) > 1.36) continue
      if (l.x > last.end || l.end < last.x || ruled(last, l) || tabled(last, l)) continue
      const left = Math.min(...b.list.map((x) => x.x))
      const near = Math.abs(l.x - left) < 0.5 * big || Math.abs(l.x - last.x) < 0.5 * big || Math.abs((l.x + l.end) - (last.x + last.end)) < big || (Math.abs(l.end - last.end) < 0.5 * big && b.list.length > 0)
        || (b.list.length === 1 && hangOf(last) > 0 && Math.abs(l.x - last.x - hangOf(last)) < 0.5 * big)
        || (b.list.length === 1 && last.x > l.x && last.x - l.x < 4 * big && last.end - last.x > 12 * big)
      if (near && (!best || last.base > best.list.at(-1)!.base)) best = b
    }
    // Aynı hizadaki iki satır (iki sütun) tek kutuya girmez.
    if (best) { const last = best.list.at(-1)!; best.pitch = best.pitch ? Math.max(best.pitch, l.base - last.base) : l.base - last.base; best.list.push(l) } else open.push({ list: [l], pitch: 0 })
  }
  return open.map((b) => b.list)
}

const alike = (a: RunStyle, b: RunStyle): boolean => a.bold === b.bold && Math.abs(a.size - b.size) < 0.1 * a.size && a.color.join() === b.color.join()
function view(lines: Line[], index: number): EditBlock {
  const [x, end] = [Math.min(...lines.map((l) => l.x)), Math.max(...lines.map((l) => l.end))]
  const slack = 0.35 * lines[0].size
  const all = (f: (l: Line) => boolean): boolean => lines.length > 1 && lines.every(f)
    const hangs = lines.map(hangOf)
  // Madde işaretli paragrafın alt satırları, işaretin değil yazının hizasındadır.
  const edge = (l: Line): boolean => l.x - x < slack || lines.some((q, i) => hangs[i] > 0 && Math.abs(l.x - q.x - hangs[i]) < slack)
  const [left, right] = [all(edge), all((l) => end - l.end < slack)]
  const full = lines.length > 2 && lines.slice(0, -1).filter((l) => end - l.end < slack).length >= (lines.length - 1) * 0.6 && lines.slice(1).every(edge)
  const align: Align = full && lines.slice(0, -1).every((l) => end - l.end < 0.06 * l.size || end - l.end > 2 * l.size) ? 'justify' : left ? 'left' : right ? 'right' : all((l) => Math.abs(l.x + l.end - x - end) < slack * 2) ? 'center' : 'left'
  const [top, bottom] = [Math.min(...lines.map((l) => l.base - 0.95 * l.size)), Math.max(...lines.map((l) => l.base + 0.27 * l.size))]
  const runs = lines.map(runsOf)
  const main = (list: EditRun[], last: boolean): RunStyle => { const flat = list.filter((q) => !q.style.rise); return ((last ? flat.at(-1) : flat[0]) ?? list[0]).style }
  let rest: number | null = null
  const out = lines.map((l, i): EditLine => {
    const next = lines[i + 1]
    const word = next && flatText(runs[i + 1]).split(' ')[0].length * next.size * 0.5
    const hang = hangs[i]
    const from = rest ?? (hang ? l.x + hang : null)
    const soft = !!next && alike(main(runs[i], true), main(runs[i + 1], false)) && l.end + word + 0.25 * l.size > end && (from === null ? next.x - x < slack : Math.abs(next.x - from) < slack) && !hangs[i + 1] && !/^\s*([•▪‣-]|\d+[.)])\s/.test(flatText(runs[i + 1]))
    rest = soft ? from : null
    return { runs: runs[i], ...(hang ? { hang } : {}), rect: { x: l.x, y: l.base - 0.95 * l.size, w: l.end - l.x, h: 1.22 * l.size }, base: l.base, soft }
  })
  // Paragraf arası boşluk, satır aralığını büyütmesin.
  const steps = lines.slice(1).map((l, i) => ({ by: l.base - lines[i].base, soft: out[i].soft }))
  const inner = (steps.some((s) => s.soft) ? steps.filter((s) => s.soft) : steps).map((s) => s.by).sort((a, b) => a - b)
  const pitch = inner.length ? inner[inner.length >> 1] : lines[0].size * 1.2
  const fonts = [...new Set(lines.flatMap((l) => l.pieces.map((p) => p.name)))]
  return { index, guard: `${out.map((l) => flatText(l.runs)).join('\n')}@${Math.round(x)},${Math.round(top)}`.slice(0, 400), kind: 'text', rect: { x, y: top, w: end - x, h: bottom - top }, angle: 0, lines: out, align, pitch, fonts, nested: lines.some((l) => l.pieces.some((p) => p.form)) }
}

/** Tek satırlık yazı sayfanın sağ boşluğuna, yanındaki yazıya ya da tablo çizgisine kadar uzar. */
function makeRoom(blocks: EditBlock[], paths: Rect[], walls: Bar[], w: number): void {
  const texts = blocks.filter((b) => b.kind === 'text' && !b.angle)
  const edge = Math.min(w - 8, Math.max(...texts.map((b) => b.rect.x + b.rect.w), w - Math.max(8, Math.min(...texts.map((b) => b.rect.x)))))
  for (const b of texts) {
    const r = b.rect
    const size = b.lines[0].runs[0]?.style.size ?? 12
    const beside = (q: Rect): boolean => q.x >= r.x + r.w - 1 && Math.min(q.y + q.h, r.y + r.h) - Math.max(q.y, r.y) > 0.4 * Math.min(q.h, r.h)
    const stops = [...blocks.filter((q) => q !== b && beside(q.rect)).map((q) => q.rect.x - 0.4 * size), ...paths.filter((q) => q.w < 4 && q.h > 0.6 * size && beside(q)).map((q) => q.x - 0.3 * size), ...walls.filter((q) => q.at >= r.x + r.w - 1 && q.a < b.lines[0].base - 0.3 * size && q.b > b.lines[0].base - 0.3 * size).map((q) => q.at - 0.3 * size)]
    b.room = Math.max(r.w, Math.min(edge, ...stops) - r.x)
  }
}
function sheet(d: PdfDocument, page: number, tp: number): Sheet {
  return withAt(d, page, (at, w, h) => {
    const [o, x, y] = [at(0, 0), at(w, 0), at(0, h)]
    const toUser: M6 = [(x[0] - o[0]) / w, (x[1] - o[1]) / w, (y[0] - o[0]) / h, (y[1] - o[1]) / h, o[0], o[1]]
    const all = leaves(d, page, inv(toUser))
    const pieces = readPieces(d, tp, all)
    const blocks: Block[] = []
    const seen = all.map((leaf) => { const type = d.m.FPDFPageObj_GetType(leaf.obj); return { leaf, type, rect: type === OBJ.text ? null : seenRect(d, leaf) } })
    const paths = seen.flatMap((x) => x.type === OBJ.path && x.rect ? [x.rect] : [])
    const rules: Rules = pieces.length ? readRules(d, seen.flatMap((x) => x.type === OBJ.path && x.rect ? [{ obj: x.leaf.obj, rect: x.rect, put: onPage(d, x.leaf) }] : [])) : { across: [], walls: [] }
    for (const lines of boxes(readLines(cut(d, tp, pieces, rules.walls, toUser), rules.walls), paths, rules)) {
      const v = view(lines, blocks.length)
      const soft = v.lines.filter((l) => l.soft)
      const edge = v.rect.x + v.rect.w
      blocks.push({ view: v, lines, tight: soft.length > 1 && soft.filter((l) => edge - l.rect.x - l.rect.w < 0.09 * l.runs[0].style.size).length >= soft.length * 0.6 })
    }
    for (const p of pieces) if (p.angle && !p.blank) blocks.push({ lines: [], leaf: p, view: { index: blocks.length, guard: `${p.text}@${Math.round(p.x)},${Math.round(p.base)}`, kind: 'text', rect: p.rect, angle: p.angle, lines: [{ runs: [{ text: p.text, style: p.style }], rect: p.rect, base: p.base, soft: false }], align: 'left', pitch: p.size * 1.2, fonts: [p.name], nested: !!p.form } })
    let cover = false
    for (const l of all) {
      if (d.m.FPDFPageObj_GetType(l.obj) !== OBJ.image) continue
      const rect = seenRect(d, l)
      if (!rect || rect.w < 2 || rect.h < 2 || rect.x > w || rect.y > h || rect.x + rect.w < 0 || rect.y + rect.h < 0) continue
      if (rect.w * rect.h > 0.8 * w * h) { cover = true; continue }
      blocks.push({ lines: [], leaf: l, view: { index: blocks.length, guard: `resim@${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.w)}`, kind: 'image', rect, angle: 0, lines: [], align: 'left', pitch: 0, fonts: [], nested: !!l.form } })
    }
    // Parça parça taranmış ya da yazıları çizgiye çevrilmiş sayfa da taranmış sayılır.
    const area = blocks.reduce((n, b) => n + (b.view.kind === 'image' ? b.view.rect.w * b.view.rect.h : 0), 0)
    const drawn = all.filter((l) => d.m.FPDFPageObj_GetType(l.obj) === OBJ.path).length
    makeRoom(blocks.map((b) => b.view), paths, rules.walls, w)
    return { blocks, pieces, toUser, w, h, all: seen, scanned: pieces.filter((p) => !p.blank).length < 3 && (cover || area > 0.6 * w * h || drawn > 60 || blocks.filter((b) => b.view.kind === 'image').length > 15) }
  })
}
export const editPage = (d: PdfDocument, index: number): EditPage => d.withText(index, (page, tp) => { const s = sheet(d, page, tp); const glyphs = new Map<string, Uint8Array>(); for (const p of s.pieces) { const g = d.drawn(p.font); if (g) glyphs.set(g.family, g.data) } return { blocks: s.blocks.map((b) => b.view), scanned: s.scanned, families: families(), ...(glyphs.size ? { glyphs: [...glyphs].map(([family, data]) => ({ family, data })) } : {}) } })

/** Harflerin ölçüsünü bilen ve sayfaya yazabilen yazı tipi. Belgedeki bir yazı tipi birkaç parça hâlinde gömülmüş olabilir; harf hangisindeyse o kullanılır. */
interface Ink { font: number; text: string; /** Harf yerine yazılacak numara. */ code?: number }
interface Pen { width(text: string): number; /** Yazıyı, aynı yazı tipi nesnesiyle yazılan parçalara böler. */ parts(text: string): Ink[]; space: boolean; slant: boolean }
class Pens {
  private made = new Map<string, Pen>()
  private wanted = new Map<string, Set<number>>()
  private faces = new Map<string, Face>()
  private known = new Map<number, Set<string>>()
  private twins = new Map<string, number[]>()
  private tried = new Map<string, boolean>()
  constructor(private d: PdfDocument, private page: number, private s: Sheet) {
    for (const p of s.pieces) {
      const k = this.known.get(p.font) ?? new Set<string>()
      const own = d.drawn(p.font)
      for (const c of p.text) if (c.length === 1 && (c !== 'i' || !p.fixed) && !own?.widths.has(c.codePointAt(0)! - DRAWN)) k.add(c)
      this.known.set(p.font, k)
      const t = this.twins.get(p.name) ?? []
      if (!t.includes(p.font)) t.push(p.font)
      this.twins.set(p.name, t)
    }
  }
  private dots = new Map<number, Dotted | null>()
  private dot(font: number): Dotted | null { let v = this.dots.get(font); if (v === undefined) { v = this.d.dotted(font); this.dots.set(font, v) } return v }
  private marks = new Map<number, Drawn | null>()
  private mark(font: number): Drawn | null { let v = this.marks.get(font); if (v === undefined) { v = this.d.drawn(font); this.marks.set(font, v) } return v }
  /** Adı yazılmamış harfler, harf olarak değil numarasıyla yazılır. */
  private coded(font: number, c: string): { code: number; width: number } | null {
    const code = c.codePointAt(0)! - DRAWN
    const width = code > 0 && code < 256 ? this.mark(font)?.widths.get(code) : undefined
    if (width !== undefined) return { code, width }
    return c === 'i' && !this.known.get(font)?.has('i') ? this.dot(font) : null
  }
  /** Belgenin kendi yazı tipi bu harfi yazabiliyor mu? Gömülü tipte çoğu zaman yalnızca belgede geçen harfler bulunur. */
  private fontFor(p: Piece, c: string): number {
    const all = [p.font, ...this.twins.get(p.name)!]
    return all.find((f) => this.known.get(f)!.has(c)) ?? all.find((f) => this.coded(f, c)) ?? all.find((f) => this.prove(f, c)) ?? 0
  }
  private own(st: RunStyle, text: string): Piece | null {
    const p = this.s.pieces[st.source]
    if (!p) return null
    // Hangi harf olduğu bilinmeyen işaret, yazı tipi değiştirilse de belgedeki çizimiyle kalır.
    if ([...text].every((c) => this.mark(p.font)?.widths.has(c.codePointAt(0)! - DRAWN))) return p
    if (st.family || st.bold !== p.style.bold || st.italic !== p.style.italic) return null
    return [...new Set(text)].every((c) => c === ' ' || this.fontFor(p, c)) ? p : null
  }
  /** Harf yazı tipinde gerçekten var mı: çizimi boş olmamalı ve geri okununca aynı harf çıkmalı. */
  private prove(font: number, c: string): boolean {
    const key = `${font} ${c}`
    const done = this.tried.get(key)
    if (done !== undefined) return done
    const { m } = this.d
    const code = c.codePointAt(0)!
    let ok = false
    // Adı yazılmamış harfin yerinde görünen işaret, o yazı tipinde aslında yoktur.
    if (code <= 0xffff && this.dot(font)?.code !== code && !this.mark(font)?.unnamed.has(code) && advance(this.d, font, code, 10) > 0) {
      const path = m.FPDFFont_GetGlyphPath(font, code, 10)
      if (path && m.FPDFGlyphPath_CountGlyphSegments(path) > 0) {
        const o = m.FPDFPageObj_CreateTextObj(this.d.doc, font, 10)
        if (o && this.d.withUtf16(c, (q) => m.FPDFText_SetText(o, q))) {
          m.FPDFPageObj_Transform(o, 1, 0, 0, 1, 20, 20)
          m.FPDFPage_InsertObject(this.page, o)
          const tp = m.FPDFText_LoadPage(this.page)
          ok = this.d.readUtf16((b, n) => m.FPDFTextObj_GetText(o, tp, b, n)).trim() === c
          m.FPDFText_ClosePage(tp)
          m.FPDFPage_RemoveObject(this.page, o)
        }
        if (o) m.FPDFPageObj_Destroy(o)
      }
    }
    this.tried.set(key, ok)
    return ok
  }
  owns(r: EditRun): boolean { return r.text.split(/([\ue000-\uf8ff]+)/).every((t) => !t || !!this.own(r.style, t)) }
  private familyOf(st: RunStyle): string { const p = this.s.pieces[st.source]; return st.family ?? (p ? nearest(p.name, Math.max(0, this.d.m.FPDFFont_GetFlags(p.font))) : families()[0]) }
  /** Yazılacak bütün harfler önce bildirilir ki yazı tipi bir kez ve küçük gömülsün. */
  want(st: RunStyle, text: string): void {
    if (this.own(st, text)) return
    const key = `${this.familyOf(st)} ${st.bold} ${st.italic}`
    const f = this.faces.get(key) ?? face(this.familyOf(st), st.bold, st.italic)
    this.faces.set(key, f)
    const missing = [...new Set(text)].filter((c) => !f.has(c.codePointAt(0)!))
    if (missing.some((c) => /[\p{C}]/u.test(c))) fail('Bu yazı barkod gibi özel bir yazı tipiyle yapılmış; başka harflerle değiştirilemez.')
    if (missing.length) fail(`Bu yazı tipinde şu karakterler yok: ${missing.slice(0, 8).join(' ')}. Başka bir yazı tipi seç.`)
    const w = this.wanted.get(key) ?? new Set<number>([32])
    for (const c of text) w.add(c.codePointAt(0)!)
    this.wanted.set(key, w)
  }
  get(st: RunStyle, text: string): Pen {
    const { d } = this
    const p = this.own(st, text)
    const key = p ? `belge ${p.font}` : `${this.familyOf(st)} ${st.bold} ${st.italic}`
    let pen = this.made.get(key)
    if (pen) return pen
    let fresh = 0
    const f = p ? null : this.faces.get(key)
    if (f) {
      const data = subset(f.bytes, [...this.wanted.get(key)!])
      fresh = d.withBytes(data, (q) => d.m.FPDFText_LoadFont(d.doc, q, data.length, 2, true))
    }
    if (!p && !fresh) fail('Yazı tipi belgeye eklenemedi.')
    const fontOf = (c: string): number => p ? this.fontFor(p, c) : fresh
    const widths = new Map<string, number>()
    // Boşluğu olmayan yazı tipi, yerine içi boş bir kutu çizer; öyleyse boşluk yazılmaz, sözcükler ayrı ayrı konur.
    const blank = (font: number): boolean => { const g = d.m.FPDFFont_GetGlyphPath(font, 32, 10); return !g || d.m.FPDFGlyphPath_CountGlyphSegments(g) <= 0 }
    const gap = p ? advance(d, p.font, 32, 1000) / 1000 : 0
    const space = !p || (this.known.get(p.font)!.has(' ') && gap > 0.12 && gap < 0.7 && blank(p.font))
    const width = (c: string): number => {
      let v = widths.get(c)
      if (v === undefined) { v = c === ' ' ? (space ? advance(d, p?.font ?? fresh, 32, 1000) / 1000 : GAP) : (p && this.coded(fontOf(c), c)?.width) || advance(d, fontOf(c), c.codePointAt(0)!, 1000) / 1000; widths.set(c, v) }
      return v
    }
    pen = {
      space,
      // Belgedeki eğik yazı, düz tipin yatırılmasıyla yapılmış olabilir.
      slant: p ? Math.abs(p.m[2] / (p.m[3] || 1)) > 0.12 : f!.slant,
      width: (t) => [...t].reduce((n, c) => n + width(c), 0),
      parts: (t) => {
        const out: Ink[] = []
        for (const c of t) { const font = c === ' ' ? out.at(-1)?.font ?? (p?.font ?? fresh) : fontOf(c); const l = out.at(-1); const code = p ? this.coded(font, c)?.code : undefined; if (l && l.font === font && l.code === undefined && code === undefined) l.text += c; else out.push({ font, text: c, code }) }
        return out
      }
    }
    this.made.set(key, pen)
    return pen
  }
}
interface Word { runs: EditRun[]; /** Sözcükten sonra boşluk var. */ gap: boolean }
const runWidth = (pens: Pens, r: EditRun): number => (pens.get(r.style, r.text).width(r.text) * r.style.size + r.style.track * [...r.text].length) * r.style.stretch
const wide = (pens: Pens, runs: EditRun[]): number => runs.reduce((n, r) => n + runWidth(pens, r), 0)
function words(runs: EditRun[]): Word[] {
  const list: Word[] = [{ runs: [], gap: false }]
  for (const r of runs) for (const part of r.text.split(/(?<= )|(?= )/)) {
    if (!part) continue
    if (part === ' ') { const w = list.at(-1)!; w.runs.push({ text: ' ', style: r.style }); w.gap = true } else {
      if (list.at(-1)!.gap) list.push({ runs: [], gap: false })
      list.at(-1)!.runs.push({ text: part, style: r.style })
    }
  }
  return list.filter((w) => w.runs.length)
}
const join = (list: Word[]): EditRun[] => {
  const out: EditRun[] = []
  for (const r of list.flatMap((w) => w.runs)) { const l = out.at(-1); if (l && JSON.stringify(l.style) === JSON.stringify(r.style)) l.text += r.text; else out.push({ text: r.text, style: r.style }) }
  return out
}
const trimmed = (runs: EditRun[]): EditRun[] => { const out = runs.map((r) => ({ ...r })); while (out.length) { const l = out.at(-1)!; l.text = l.text.trimEnd(); if (l.text) break; out.pop() } return out }

/** Sözcük satır sonunda tireyle bölünmüşse parçalar birleşir. */
function glue(a: Word[], b: Word[]): Word[] {
  const [x, y] = [a.at(-1), b[0]]
  if (!x) return b
  const [end, start] = [x.runs.at(-1)!, y?.runs[0]]
  if (start && /\p{Ll}-$/u.test(end.text) && /^\p{Ll}/u.test(start.text)) {
    const head = [...x.runs.slice(0, -1), { ...end, text: end.text.slice(0, -1) }]
    return [...a.slice(0, -1), { runs: [...head, ...y.runs], gap: y.gap }, ...b.slice(1)]
  }
  return [...a.slice(0, -1), x.gap ? x : { runs: [...x.runs, { text: ' ', style: end.style }], gap: true }, ...b]
}
interface Laid { from: number | null; same: boolean; runs: EditRun[]; soft: boolean; /** Satırın ve sığmayıp altına geçenlerin kutunun soluna uzaklığı. */ at: number; rest: number }
/** Uzayan satırdan taşan sözcükler sonraki satıra geçer, kısalan satıra sonrakinden sözcük gelir. Değişmeyen satırlarda durur. */
function flow(pens: Pens, lines: OutLine[], view: EditBlock | null, whole: number, all: boolean): Laid[] {
  const place = (from: number | null): { at: number; rest: number } => {
    if (from === null || !view || (view.align !== 'left' && view.align !== 'justify')) return { at: 0, rest: 0 }
    const l = view.lines[from]
    const at = all ? 0 : l.rect.x - view.rect.x
    return { at, rest: !all && l.soft && view.lines[from + 1] ? view.lines[from + 1].rect.x - view.rect.x : at + (l.hang ?? 0) }
  }
  const todo: Laid[] = lines.map((l, i) => ({ ...place(l.from), from: l.from, same: l.same && !all, runs: l.runs, soft: l.soft ?? (l.from !== null && !!view?.lines[l.from]?.soft && lines[i + 1]?.from === l.from + 1) }))
  const out: Laid[] = []
  while (todo.length) {
    const l = todo.shift()!
    if (l.same) { out.push(l); continue }
    // İçeriden başlayan satıra daha az yazı sığar.
    const limit = whole - l.at
    let list = words(l.runs)
    const size = (w: Word[]): number => wide(pens, trimmed(join(w)))
    const over: Word[] = []
    while (list.length > 1 && size(list) > limit * 1.004) over.unshift(list.pop()!)
    if (over.length) {
      const next = l.soft ? todo[0] : undefined
      if (next) { next.runs = join(glue(over, words(next.runs))); next.same = false }
      else todo.unshift({ from: null, same: false, runs: join(over), soft: false, at: l.rest, rest: l.rest })
      l.soft = true
    } else while (l.soft && todo[0]) {
      const next = words(todo[0].runs)
      const more = next.length ? glue(list, [next[0]]) : list
      if (!next.length || size(more) > limit * 0.985) break
      list = more
      todo[0].runs = join(next.slice(1)); todo[0].same = false
      if (next.length === 1) { l.soft = todo[0].soft; todo.shift() }
    }
    out.push({ ...l, runs: trimmed(join(list)) })
  }
  return out
}

interface Spot { top: number; alpha: number }
/** Bir satırı `x` noktasından başlayarak yazar. `spread`: iki yana yaslı satırda sözcük başına eklenen boşluk. */
function write(d: PdfDocument, page: number, pens: Pens, toUser: M6, runs: EditRun[], x: number, base: number, spot: Spot, spread = 0): void {
  const { m } = d
  let at = x
  for (const r of runs) {
    const pen = pens.get(r.style, r.text)
    const st = r.style
    // Harf arası açıksa harf harf, boşluğu olmayan yazı tipinde ve yaslı satırda sözcük sözcük yazılır.
    const parts = st.track ? [...r.text] : !pen.space || spread ? r.text.split(/(?<= )|(?= )/) : [r.text]
    for (const { text: part, font, code } of parts.flatMap((x) => pen.parts(x))) {
      if (part.trim()) {
        const o = m.FPDFPageObj_CreateTextObj(d.doc, font, st.size)
        if (!o || !(code === undefined ? d.withUtf16(part, (p) => m.FPDFText_SetText(o, p)) : d.withMem(4, (p) => { d.view().setUint32(p, code, true); return m.FPDFText_SetCharcodes(o, p, 1) }))) fail('Yazı eklenemedi.')
        const own = mul(toUser, [st.stretch, 0, pen.slant ? 0.21 : 0, -1, at, base - (st.rise ?? 0)])
        d.withMem(24, (p) => { own.forEach((v, i) => d.view().setFloat32(p + i * 4, v, true)); m.FPDFPageObj_SetMatrix(o, p) })
        m.FPDFPageObj_SetFillColor(o, ...st.color, spot.alpha)
        m.FPDFPage_InsertObjectAtIndex(page, o, spot.top++)
      }
      at += runWidth(pens, { text: part, style: st }) + (spread && part === ' ' ? spread : 0)
    }
  }
}
function drop(d: PdfDocument, page: number, l: Leaf): void {
  if (!(l.form ? d.m.FPDFFormObj_RemoveObject(l.form, l.obj) : d.m.FPDFPage_RemoveObject(page, l.obj))) fail('Öge silinemedi.')
  d.m.FPDFPageObj_Destroy(l.obj)
}
/** Birkaç hücreye yayılan nesneleri, harfleri yerinden oynatmadan hücre başına ayrı nesnelere böler. */
function detach(d: PdfDocument, page: number, s: Sheet, only: (p: Piece) => boolean): void {
  const { m } = d
  const list = s.blocks.flatMap((b) => b.lines.flatMap((l) => l.pieces)).filter((p) => p.part)
  const pens = new Pens(d, page, s)
  for (const whole of new Set(list.filter(only).map((p) => p.part!.whole))) {
    const at = Math.min(whole.top + (whole.form ? 1 : 0), m.FPDFPage_CountObjects(page))
    let top = at
    const mode = m.FPDFTextObj_GetTextRenderMode(whole.obj)
    const fresh = s.pieces.filter((p) => p.part?.whole === whole).map((p) => {
      const objs: Leaf[] = []
      const pen = pens.get(p.style, p.text.replace(/ /g, ''))
      let run: { font: number; text: string; code?: number; from: Glyph; end: number } | null = null
      const flush = (): void => {
        if (!run) return
        const { font, text, code, from } = run
        const o = m.FPDFPageObj_CreateTextObj(d.doc, font, p.pt)
        if (!o || !(code === undefined ? d.withUtf16(text, (q) => m.FPDFText_SetText(o, q)) : d.withMem(4, (q) => { d.view().setUint32(q, code, true); return m.FPDFText_SetCharcodes(o, q, 1) }))) fail('Yazı ayrılamadı.')
        d.withMem(24, (q) => { mul(s.toUser, [p.m[0], p.m[1], p.m[2], p.m[3], from.x, from.y]).forEach((v, i) => d.view().setFloat32(q + i * 4, v, true)); m.FPDFPageObj_SetMatrix(o, q) })
        for (const [read, write] of [[m.FPDFPageObj_GetFillColor, m.FPDFPageObj_SetFillColor], [m.FPDFPageObj_GetStrokeColor, m.FPDFPageObj_SetStrokeColor]] as const) d.withMem(16, (q) => { if (read(whole.obj, q, q + 4, q + 8, q + 12)) { const [r, g, b, a] = [0, 4, 8, 12].map((k) => d.view().getUint32(q + k, true)); write(o, r, g, b, a) } })
        if (mode > 0) m.FPDFTextObj_SetTextRenderMode(o, mode)
        m.FPDFPage_InsertObjectAtIndex(page, o, top)
        objs.push({ obj: o, form: 0, out: inv(s.toUser), top: top++ })
        run = null
      }
      for (const g of p.part!.glyphs) {
        const [{ font, code }] = pen.parts(g.c)
        // Harf, bir öncekinin bittiği yerde değilse ayrı nesneyle kendi yerine konur.
        if (run && (run.font !== font || run.code !== undefined || code !== undefined || Math.abs(g.x - run.end) > 0.004 * p.size)) flush()
        if (!run) run = { font, text: '', code, from: g, end: g.x }
        run.text += g.c
        run.end += pen.width(g.c) * p.pt * Math.hypot(p.m[0], p.m[1])
      }
      flush()
      return { p, objs }
    })
    for (const p of [...s.pieces, ...s.all.map((x) => x.leaf)]) if (p.top >= at && p.obj !== whole.obj) p.top += top - at - (whole.form ? 0 : 1)
    drop(d, page, whole)
    for (const { p, objs } of fresh) {
      const line = s.blocks.flatMap((b) => b.lines).find((l) => l.pieces.includes(p))!
      line.pieces.splice(line.pieces.indexOf(p), 1, ...objs.map((o, i): Piece => ({ ...p, ...o, text: i ? '' : p.text, part: undefined })))
      Object.assign(p, objs[0], { part: undefined })
    }
  }
}
/** Ekran ölçüsündeki bir dönüşümü, nesnenin kendi yerinde uygular. */
const shift = (d: PdfDocument, l: Leaf, t: M6): void => { const m = mul(inv(l.out), mul(t, l.out)); transform(d, l.obj, m); d.m.FPDFPageObj_TransformClipPath(l.obj, ...m) }

/** Uzayan kutunun altındaki yazı, resim ve çizgileri aşağı kaydırır. */
function makeWay(d: PdfDocument, page: number, s: Sheet, b: Block, from: number, to: number, base: number, by: number, force: boolean): boolean {
  // Kayan hücre, aynı nesnedeki yan hücreyi sürüklemesin.
  detach(d, page, s, () => true)
  const things: (Thing & { leaves: Leaf[] })[] = []
  for (const o of s.blocks) if (o !== b && o.view.kind === 'text') things.push({ rect: o.view.rect, kind: 'text', leaves: o.leaf ? [o.leaf] : o.lines.flatMap((l) => l.pieces) })
  for (const x of s.all) if (x.rect && x.type !== OBJ.text) things.push({ rect: x.rect, kind: x.type === OBJ.path ? 'path' : 'image', leaves: [x.leaf] })
  const p = pushDown(things, s, b.view.rect, from, to, base, by, b.view.pitch)
  if (p.over && !force) fail(NO_ROOM)
  for (const m of p.moves) for (const l of things[m.index].leaves) shift(d, l, [1, 0, 0, 1, 0, m.down])
  for (const g of p.grows) {
    const { rect: r, leaves: [l] } = things[g.index]
    // Bütün tabloyu tek çizimde taşıyan çerçeve uzatılınca satırları kayar; ona dokunulmaz.
    if (d.m.FPDFPath_CountSegments(l.obj) > 12) continue
    const k = (r.h + g.by) / r.h
    shift(d, l, [1, 0, 0, k, 0, r.y * (1 - k)])
  }
  return p.moves.length + p.grows.length > 0
}

function setText(d: PdfDocument, page: number, s: Sheet, b: Block, c: Extract<BlockChange, { do: 'text' }>, force: boolean): Rect {
  const v = b.view
  if (!b.lines.length) fail('Eğik yazı yerinde değiştirilemez; silip yeniden yazabilirsin.')
  const pens = new Pens(d, page, s)
  // Simge yazı tipinin işaretleri, yanlarına yazılan harflerden ayrılır; başka yazı tipinde karşılıkları yoktur.
  c = { ...c, lines: c.lines.map((l) => l.same ? l : { ...l, runs: l.runs.flatMap((r) => r.text.split(/([\ue000-\uf8ff]+)/).filter(Boolean).map((text) => ({ ...r, text }))) }) }
  for (const l of c.lines) for (const r of l.runs) if (!l.same || c.width !== undefined || v.lines.length > 1) pens.want(r.style, r.text)
  const single = v.lines.length === 1 && c.width === undefined
  const x0 = c.x ?? v.rect.x
  const box = c.width ?? v.rect.w
  // Tek satırlık kutu yazıldıkça sayfa kenarına kadar uzar.
  // Kendi yazı tipiyle yeniden yazılan satır, aralık farkı yüzünden kıl payı taşıp bölünmesin.
  const own = c.width !== undefined || single ? 0 : Math.max(0, ...c.lines.flatMap((l) => l.same || l.from === null ? [] : [v.lines[l.from]]).filter((l) => l.runs.every((r) => pens.owns(r))).map((l) => wide(pens, l.runs) * 1.002))
  const limit = Math.max(12, own, single && c.align === 'left' ? v.room ?? s.w - x0 - 8 : single ? s.w : Math.max(box, 1))
  const laid = flow(pens, c.lines, v, limit, c.width !== undefined)
  const realign = c.align !== v.align || c.x !== undefined || c.width !== undefined
  const first = b.lines[0].pieces[0]
  const spot: Spot = { top: Math.min(first.top + (first.form ? 1 : 0), d.m.FPDFPage_CountObjects(page)), alpha: first.alpha }
  let y = v.lines[0].base
  let prev: Laid | null = null
  const kept = new Set<Piece>()
  const jobs: { l: Laid; x: number; y: number; spread: number }[] = []
  laid.forEach((l, i) => {
    if (prev) {
      const gap = l.from ? v.lines[l.from].base - v.lines[l.from - 1].base : v.pitch
      const grown = Math.max(1, ...l.runs.map((r) => r.style.size / (s.pieces[r.style.source]?.size || r.style.size)))
      y += gap * c.spread * (l.same ? 1 : grown)
    }
    // Paragrafa eklenen satır, paragrafın öteki satırlarıyla aynı hizadan başlar.
    const side = x0 + (c.align === v.align ? l.at : 0)
    prev = l
    const old = l.from === null ? null : b.lines[l.from]
    const w = l.same && old ? old.end - old.x : wide(pens, l.runs)
    const next = laid[i + 1]
    const just = (c.align === 'justify' || (c.align === v.align && !!b.tight)) && l.soft && !!next
    const x = just ? side : c.align === 'center' ? x0 + (box - w) / 2 : c.align === 'right' ? x0 + box - w : side
    if (l.same && old && !(just && realign)) {
      const [dx, dy] = [c.align === v.align && !realign ? 0 : x - old.x, y - old.base]
      if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) for (const p of old.pieces) shift(d, p, [1, 0, 0, 1, dx, dy])
      old.pieces.forEach((p) => kept.add(p))
      return
    }
    const gaps = flatText(l.runs).split(' ').length - 1
    jobs.push({ l, x, y, spread: just && gaps ? Math.max(0, (box - (side - x0) - w) / gaps) : 0 })
  })
  for (const j of jobs) write(d, page, pens, s.toUser, j.l.runs, j.x, j.y, spot, j.spread)
  for (const l of b.lines) for (const p of l.pieces) if (!kept.has(p)) drop(d, page, p)
  const [from, to] = [Math.min(v.rect.x, x0, ...jobs.map((j) => j.x)), Math.max(v.rect.x + v.rect.w, x0 + box, ...jobs.map((j) => j.x + wide(pens, j.l.runs)))]
  const base = v.lines.at(-1)!.base
  const pushed = y - base > 1 && makeWay(d, page, s, b, from, Math.max(...jobs.map((j) => j.x + wide(pens, j.l.runs)), v.rect.x + v.rect.w), base, y - base, force)
  if (pushed) return { x: 0, y: v.rect.y - 4, w: s.w, h: s.h }
  return { x: from, y: v.rect.y - 4, w: to - from, h: Math.max(v.rect.h, y - v.rect.y + v.lines[0].runs[0].style.size) + 8 }
}

export function blockEdit(d: PdfDocument, e: Extract<ContentEdit, { type: 'block' | 'addText' }>): void {
  const before = e.force ? null : d.render(e.page, 1)
  const touched: Rect[] = []
  d.withText(e.page, (page, tp) => {
    const s = sheet(d, page, tp)
    if (e.type === 'addText') {
      const pens = new Pens(d, page, s)
      const lines = e.lines.map((runs): OutLine => ({ from: null, same: false, runs: runs.map((r) => ({ ...r, style: { ...r.style, source: -1 } })) }))
      for (const l of lines) for (const r of l.runs) pens.want(r.style, r.text)
      const laid = flow(pens, lines, null, Math.max(12, e.width), false)
      const spot: Spot = { top: d.m.FPDFPage_CountObjects(page), alpha: 255 }
      let y = e.y
      laid.forEach((l) => {
        const size = Math.max(0, ...l.runs.map((r) => r.style.size)) || e.lines[0]?.[0]?.style.size || 11
        y += y === e.y ? 0.95 * size : 1.2 * size
        const w = wide(pens, l.runs)
        write(d, page, pens, s.toUser, l.runs, e.align === 'center' ? e.x + (e.width - w) / 2 : e.align === 'right' ? e.x + e.width - w : e.x, y, spot)
      })
      touched.push({ x: 0, y: 0, w: s.w, h: s.h })
      commit(d, page)
      return
    }
    const b = s.blocks[e.block]
    if (!b || b.view.guard !== e.guard) fail('Sayfa bu arada değişti. Kutuyu yeniden seç.')
    const mine = new Set(b.lines.flatMap((l) => l.pieces))
    detach(d, page, s, (p) => mine.has(p))
    const own: Leaf[] = b.leaf ? [b.leaf] : b.lines.flatMap((l) => l.pieces)
    const c = e.change
    const r = b.view.rect
    const [cx, cy] = [r.x + r.w / 2, r.y + r.h / 2]
    const move = (t: M6): void => { for (const l of own) shift(d, l, t); const p = [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]].map(([x, y]) => put(t, x, y)); const [x, y] = [Math.min(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1]))]; touched.push({ x, y, w: Math.max(...p.map((q) => q[0])) - x, h: Math.max(...p.map((q) => q[1])) - y }) }
    touched.push(r)
    if (c.do === 'text') touched.push(setText(d, page, s, b, c, !!e.force))
    else if (c.do === 'move') move([1, 0, 0, 1, c.dx, c.dy])
    else if (c.do === 'fit') { const [kx, ky] = [c.rect.w / r.w, c.rect.h / r.h]; if (!(kx > 0.01 && ky > 0.01)) fail('Boyut çok küçük.'); move([kx, 0, 0, ky, c.rect.x - r.x * kx, c.rect.y - r.y * ky]) }
    else if (c.do === 'turn') { const k = Math.sign(c.by); move([0, k, -k, 0, cx + k * cy, cy - k * cx]) }
    else if (c.do === 'flip') move(c.axis === 'x' ? [-1, 0, 0, 1, 2 * cx, 0] : [1, 0, 0, -1, 0, 2 * cy])
    else if (c.do === 'delete') for (const l of own) drop(d, page, l)
    else {
      if (own.some((l) => l.form)) fail('Bu öge bir grubun içinde; sırası değiştirilemez.')
      const n = d.m.FPDFPage_CountObjects(page)
      own.forEach((l, i) => { d.m.FPDFPage_RemoveObject(page, l.obj); if (c.to === 'front') d.m.FPDFPage_InsertObjectAtIndex(page, l.obj, n - 1); else d.m.FPDFPage_InsertObjectAtIndex(page, l.obj, i) })
    }
    commit(d, page)
  })
  if (before) guardPage(d, e.page, before, touched)
}

/** Görüntüdeki sözcüğün harflerini, çevresindeki zeminle örter. Sözcüğün dışına taşan çizgi ve imza parçalarına dokunulmaz. */
function erase(data: Uint8Array, W: number, H: number, k: number, r: Rect): void {
  const pad = Math.max(2, Math.round(r.h * k * 0.18))
  const [x0, y0, x1, y1] = [Math.max(0, Math.floor(r.x * k) - pad), Math.max(0, Math.floor(r.y * k) - pad), Math.min(W, Math.ceil((r.x + r.w) * k) + pad), Math.min(H, Math.ceil((r.y + r.h) * k) + pad)]
  const [w, h] = [x1 - x0, y1 - y0]
  if (w < 3 || h < 3) return
  const light = (x: number, y: number): number => { const o = ((y0 + y) * W + x0 + x) * 4; return data[o] * 0.3 + data[o + 1] * 0.59 + data[o + 2] * 0.11 }
  const all: { l: number; o: number }[] = []
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) all.push({ l: light(x, y), o: ((y0 + y) * W + x0 + x) * 4 })
  // Zemin: alandaki en yaygın parlaklık. Koyu zemine açık yazı da böylece bulunur.
  const bins = new Uint32Array(33)
  for (const p of all) bins[p.l >> 3]++
  const peak = bins.indexOf(Math.max(...bins)) * 8 + 4
  const near = all.filter((p) => Math.abs(p.l - peak) < 14)
  const mid = (c: number): number => { const n = new Uint32Array(256); for (const p of near) n[data[p.o + c]]++; for (let v = 0, s = 0; v < 256; v++) if ((s += n[v]) > near.length >> 1) return v; return 255 }
  const ground = [mid(0), mid(1), mid(2)]
  const mark = new Uint8Array(w * h)
  for (let i = 0; i < all.length; i++) if (Math.abs(all[i].l - peak) > 26) mark[i] = 1
  // Tablo çizgisi ve sözcüğü boydan boya geçen çizgiler yerinde kalır.
  const run = (n: number, m: number, at: (i: number, j: number) => number, least: number): void => {
    for (let j = 0; j < m; j++) for (let i = 0, from = 0; i <= n; i++) if (i === n || !mark[at(i, j)]) { if (i - from > least || i - from === n) for (let q = from; q < i; q++) mark[at(q, j)] = 5; from = i + 1 }
  }
  const high = r.h * k
  // Eşittir ve tire de düz çizgidir; tablo çizgisi onlardan farklı olarak işaretin dışına taşar.
  const dash = r.h < 5 && r.w < 14 && r.h < 0.7 * r.w
  run(w, h, (i, j) => j * w + i, Math.max(high * 2, 16, dash ? r.w * k + 3 : 0))
  run(h, w, (i, j) => i * w + j, h * 0.94)
  const [ix0, iy0, ix1, iy1] = [Math.floor(r.x * k) - x0 - 1, Math.floor(r.y * k) - y0 - 1, Math.ceil((r.x + r.w) * k) - x0 + 1, Math.ceil((r.y + r.h) * k) - y0 + 1]
  for (let s = 0; s < mark.length; s++) {
    if (mark[s] !== 1) continue
    const part = [s]
    mark[s] = 2
    let [inside, long] = [0, false]
    for (let q = 0; q < part.length; q++) {
      const [x, y] = [part[q] % w, Math.floor(part[q] / w)]
      if (x >= ix0 && x <= ix1 && y >= iy0 && y <= iy1) inside++
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) long = true
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const [a, b] = [x + dx, y + dy]; if (a >= 0 && b >= 0 && a < w && b < h && mark[b * w + a] === 1) { mark[b * w + a] = 2; part.push(b * w + a) } }
    }
    const keep = (long && inside < part.length * 0.6) || inside < part.length * 0.35
    for (const i of part) mark[i] = keep ? 4 : 3
  }
  const soft = Math.max(1, Math.round(k * 0.45))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (mark[y * w + x] >= 4) continue
    let hit = false
    for (let b = Math.max(0, y - soft); b <= Math.min(h - 1, y + soft) && !hit; b++) for (let a = Math.max(0, x - soft); a <= Math.min(w - 1, x + soft); a++) if (mark[b * w + a] === 3) { hit = true; break }
    if (hit) { const o = ((y0 + y) * W + x0 + x) * 4; data[o] = ground[0]; data[o + 1] = ground[1]; data[o + 2] = ground[2] }
  }
}
/** Sayfanın yazıları silinmiş görüntüsü (JPEG). Uzun belgede sayfalar iş süreçlerinde hazırlanır; belge süreci yalnızca yerleştirir. */
export const liftPicture = (d: PdfDocument, page: number, dpi: number, words: Pick<LiftWord, 'ink'>[]): Uint8Array => picture(d, page, dpi, (data, w, h, k) => { for (const x of words) erase(data, w, h, k, x.ink) }, true)
export function lift(d: PdfDocument, e: Extract<ContentEdit, { type: 'lift' }>): void {
  const jpg = e.picture ?? liftPicture(d, e.page, e.dpi, e.words)
  d.withPage(e.page, (page) => {
    layPicture(d, page, jpg, true)
    const tp = d.m.FPDFText_LoadPage(page)
    if (!tp) fail('Sayfanın metni okunamadı.')
    const s = sheet(d, page, tp)
    d.m.FPDFText_ClosePage(tp)
    const pens = new Pens(d, page, s)
    const style = (x: LiftWord): RunStyle => ({ source: -1, family: x.family, near: x.family, size: x.size, color: x.color, bold: x.bold, italic: x.italic, stretch: x.stretch, track: 0 })
    const known = (x: LiftWord): LiftWord => { try { pens.want(style(x), x.text); return x } catch { const text = [...x.text].map((c) => { try { pens.want(style(x), c); return c } catch { return '' } }).join(''); return { ...x, text } } }
    const list = e.words.map(known).filter((x) => x.text)
    const spot: Spot = { top: d.m.FPDFPage_CountObjects(page), alpha: 255 }
    for (const x of list) write(d, page, pens, s.toUser, [{ text: x.text, style: style(x) }], x.x, x.base, spot)
    // Tablo çizgileri görüntünün altına da çizilir: görünmez, ama hücreler kaydedilip açılınca da bunlardan ayrılır.
    for (const r of e.rules ?? []) {
      const { m } = d
      const box = r.down ? [r.at - r.thick / 2, r.a, r.thick, r.b - r.a] : [r.a, r.at - r.thick / 2, r.b - r.a, r.thick]
      const [p, q] = [put(s.toUser, box[0], box[1]), put(s.toUser, box[0] + box[2], box[1] + box[3])]
      const o = m.FPDFPageObj_CreateNewRect(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]))
      if (!o) continue
      m.FPDFPageObj_SetFillColor(o, ...r.color, 255)
      m.FPDFPath_SetDrawMode(o, 1, false)
      m.FPDFPage_InsertObjectAtIndex(page, o, 0)
    }
    commit(d, page)
  })
}

/** PDFium sayfayı yeniden yazarken bazı gölge ve maskeleri koruyamaz. Dokunulmayan yerler değiştiyse kullanıcıya sorulur. */
function guardPage(d: PdfDocument, index: number, a: { width: number; height: number; data: Uint8Array }, touched: Rect[]): void {
  const now = d.render(index, 1)
  let off = 0
  for (let i = 0; i < a.data.length; i += 4) {
    if (Math.abs(a.data[i] - now.data[i]) + Math.abs(a.data[i + 1] - now.data[i + 1]) + Math.abs(a.data[i + 2] - now.data[i + 2]) < 40) continue
    const [x, y] = [(i / 4) % a.width, Math.floor(i / 4 / a.width)]
    if (!touched.some((r) => x >= r.x - 4 && x <= r.x + r.w + 4 && y >= r.y - 4 && y <= r.y + r.h + 4)) off++
  }
  if (off > a.width * a.height * 0.0004) fail(SIDE_EFFECT)
}
