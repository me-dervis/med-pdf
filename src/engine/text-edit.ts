/** Sayfadaki yazı satırını ve tek tek nesneleri değiştirir. */
import type { Color, ContentEdit, Rect, TextLine } from '../shared/types'
import { FONTS } from './appearance'
import { bounds, commit, markName, objects, OBJ, withAt, type At } from './content'
import { objectTexts } from './mend'
import { PdfDocument, PdfError } from './pdf-document'

const fail = (text: string): never => { throw new PdfError('FAILED', text) }
interface Piece { obj: number; rect: Rect; text: string }

const seen = (d: PdfDocument, page: number, o: number): Rect | null => { const b = bounds(d, o); return b && d.toSeen(page, b.l, b.t, b.r, b.b) }
const matrix = (d: PdfDocument, o: number): number[] => d.withMem(24, (p) => { d.m.FPDFPageObj_GetMatrix(o, p); return Array.from({ length: 6 }, (_, i) => d.view().getFloat32(p + i * 4, true)) })
const setMatrix = (d: PdfDocument, o: number, v: number[]): boolean => d.withMem(24, (p) => { v.forEach((x, i) => d.view().setFloat32(p + i * 4, x, true)); return d.m.FPDFPageObj_SetMatrix(o, p) })
const fontSize = (d: PdfDocument, o: number): number => d.withMem(4, (p) => d.m.FPDFTextObj_GetFontSize(o, p) ? d.view().getFloat32(p, true) : 0)
const tall = (m: number[]): number => Math.hypot(m[2], m[3])
const fill = (d: PdfDocument, o: number): [number, number, number, number] => d.withMem(16, (p) => d.m.FPDFPageObj_GetFillColor(o, p, p + 4, p + 8, p + 12) ? [0, 4, 8, 12].map((k) => d.view().getUint32(p + k, true)) as [number, number, number, number] : [0, 0, 0, 255])
const fontName = (d: PdfDocument, f: number): string => d.withMem(256, (p) => { const n = d.m.FPDFFont_GetBaseFontName(f, p, 256); return new TextDecoder().decode(d.bytes(p, Math.max(0, Math.min(n, 256) - 1))) })

/** Tıklanan noktadaki satırın parçaları, soldan sağa. Araları açık olan sütunlar ayrı satır sayılır. */
function pieces(d: PdfDocument, page: number, tp: number, x: number, y: number): Piece[] {
  const read = objectTexts(d, tp)
  const all = objects(d, page).filter((o) => d.m.FPDFPageObj_GetType(o) === OBJ.text && !markName(d, o)).flatMap((obj): Piece[] => {
    const rect = seen(d, page, obj)
    const text = rect ? read(obj).text.replace(/[\r\n\0]+/g, '') : ''
    return rect && text.trim() && d.m.FPDFTextObj_GetTextRenderMode(obj) !== 3 ? [{ obj, rect, text }] : []
  })
  const near = (r: Rect): number => Math.hypot(Math.max(r.x - x, 0, x - r.x - r.w), Math.max(r.y - y, 0, y - r.y - r.h))
  const hit = all.filter((p) => near(p.rect) < 4).sort((a, b) => near(a.rect) - near(b.rect) || a.rect.w * a.rect.h - b.rect.w * b.rect.h)[0]
  if (!hit) return []
  const m = matrix(d, hit.obj)
  // Eğik ya da dikey yazıda satırın devamı aranmaz; yalnızca tıklanan parça değişir.
  if (d.m.FPDFPage_GetRotation(page) || Math.abs(m[1]) > 0.01 * Math.abs(m[0])) return [hit]
  const base = m[5]
  const h = Math.max(4, fontSize(d, hit.obj) * tall(m))
  const row = all.filter((p) => Math.abs(matrix(d, p.obj)[5] - base) < h * 0.25).sort((a, b) => a.rect.x - b.rect.x)
  let [from, to] = [row.indexOf(hit), row.indexOf(hit)]
  while (from > 0 && row[from].rect.x - row[from - 1].rect.x - row[from - 1].rect.w < h * 1.2) from--
  while (to < row.length - 1 && row[to + 1].rect.x - row[to].rect.x - row[to].rect.w < h * 1.2) to++
  return row.slice(from, to + 1)
}
function joined(row: Piece[], h: number): string {
  return row.map((p, i) => {
    const before = row[i - 1]
    return `${before && p.rect.x - before.rect.x - before.rect.w > h * 0.15 && !before.text.endsWith(' ') && !p.text.startsWith(' ') ? ' ' : ''}${p.text}`
  }).join('').trimEnd()
}
const around = (row: Piece[]): Rect => { const [x, y] = [Math.min(...row.map((p) => p.rect.x)), Math.min(...row.map((p) => p.rect.y))]; return { x, y, w: Math.max(...row.map((p) => p.rect.x + p.rect.w)) - x, h: Math.max(...row.map((p) => p.rect.y + p.rect.h)) - y } }
const heavy = (d: PdfDocument, f: number): boolean => /bold|black|heavy|semibold/i.test(fontName(d, f)) || d.m.FPDFFont_GetWeight(f) >= 600

export function lineAt(d: PdfDocument, index: number, x: number, y: number): TextLine | null {
  return d.withText(index, (page, tp) => {
    const row = pieces(d, page, tp, x, y)
    if (!row.length) return null
    const o = row[0].obj
    const size = fontSize(d, o) * tall(matrix(d, o))
    return { text: joined(row, size), size: Math.round(size * 10) / 10, color: fill(d, o).slice(0, 3) as Color, rect: around(row), bold: heavy(d, d.m.FPDFTextObj_GetFont(o)) }
  })
}

export function replaceText(d: PdfDocument, e: Extract<ContentEdit, { type: 'replaceText' }>): void {
  const { m } = d
  const text = e.text.replace(/[\r\n]+/g, ' ').normalize('NFC')
  d.withText(e.page, (page, tp) => {
    const row = pieces(d, page, tp, e.x, e.y)
    if (!row.length) fail('Burada değiştirilebilen yazı yok.')
    const first = row[0].obj
    const font = m.FPDFTextObj_GetFont(first)
    const place = matrix(d, first)
    const size = fontSize(d, first)
    const now = size * tall(place)
    const width = around(row).w
    const [, , , alpha] = fill(d, first)
    const name = fontName(d, font)
    // Gömülü yazı tipinde yalnızca belgede geçen harfler olabilir; bu sayfada görülen harflere güvenilir.
    const read = objectTexts(d, tp)
    const had = new Set(objects(d, page).filter((o) => m.FPDFPageObj_GetType(o) === OBJ.text && fontName(d, m.FPDFTextObj_GetFont(o)) === name).flatMap((o) => { const t = read(o); return t.fixed ? [...t.text].filter((c) => c !== 'i') : [...t.text] }))
    const spot = Math.max(0, objects(d, page).indexOf(first))
    const remove = (o: number): void => { if (!m.FPDFPage_RemoveObject(page, o)) fail('Yazı değiştirilemedi.'); m.FPDFPageObj_Destroy(o) }
    if (!text.trim()) { row.forEach((p) => remove(p.obj)); commit(d, page); return }
    let made = 0
    if ([...text].every((c) => had.has(c)) && [...text].every((c) => c === ' ' || d.withMem(4, (p) => m.FPDFFont_GetGlyphWidth(font, c.codePointAt(0)!, 10, p) && d.view().getFloat32(p, true) > 0))) {
      made = m.FPDFPageObj_CreateTextObj(d.doc, font, size)
      if (!made || !d.withUtf16(text, (p) => m.FPDFText_SetText(made, p))) { if (made) m.FPDFPageObj_Destroy(made); made = 0 }
    }
    if (!made) {
      if ([...text].some((c) => !FONTS.chars().has(c.codePointAt(0)!))) fail(`Şu karakterler henüz yazılamıyor: ${[...new Set([...text].filter((c) => !FONTS.chars().has(c.codePointAt(0)!)))].slice(0, 8).join(' ')}`)
      const data = heavy(d, font) ? FONTS.bold() : FONTS.regular()
      const f = d.withBytes(data, (p) => m.FPDFText_LoadFont(d.doc, p, data.length, 2, true))
      made = f && m.FPDFPageObj_CreateTextObj(d.doc, f, size)
      if (!made || !d.withUtf16(text, (p) => m.FPDFText_SetText(made, p))) fail('Yazı değiştirilemedi.')
    }
    m.FPDFPageObj_SetFillColor(made, ...e.color, alpha)
    const k = e.size / now
    const put = (sx: number): void => { setMatrix(d, made, [place[0] * k * sx, place[1] * k * sx, place[2] * k, place[3] * k, place[4], place[5]]) }
    put(1)
    m.FPDFPage_InsertObjectAtIndex(page, made, spot)
    if (e.fit) { const b = seen(d, page, made); if (b && b.w > width) put(width / b.w) }
    row.forEach((p) => remove(p.obj))
    commit(d, page)
  })
}

/** Noktadaki en üstteki nesne. Bütün sayfayı kaplayan zemin, üstünde başka bir şey varsa seçilmez. */
function objectAt(d: PdfDocument, page: number, x: number, y: number, only: 'any' | 'image'): number {
  const hits = objects(d, page).filter((o) => {
    if (only === 'image' && d.m.FPDFPageObj_GetType(o) !== OBJ.image) return false
    const r = seen(d, page, o)
    return r && x >= r.x - 2 && x <= r.x + r.w + 2 && y >= r.y - 2 && y <= r.y + r.h + 2
  })
  return hits.at(-1) ?? fail(only === 'image' ? 'Burada resim yok.' : 'Burada silinebilen ya da taşınabilen bir şey yok.')
}
export function removeAt(d: PdfDocument, e: Extract<ContentEdit, { type: 'removeAt' }>): void {
  d.withPage(e.page, (page) => {
    const o = objectAt(d, page, e.x, e.y, e.only)
    if (!d.m.FPDFPage_RemoveObject(page, o)) fail('Nesne silinemedi.')
    d.m.FPDFPageObj_Destroy(o)
    commit(d, page)
  })
}
/** Nesneyi orta noktası çevresinde büyütür, döndürür ve kaydırır. `dx` sağa, `dy` aşağıdır (nokta). */
export function moveAt(d: PdfDocument, e: Extract<ContentEdit, { type: 'moveAt' }>): void {
  d.withPage(e.page, (page) => withAt(d, page, (at: At) => {
    const o = objectAt(d, page, e.x, e.y, 'any')
    const b = bounds(d, o)!
    const [cx, cy] = [(b.l + b.r) / 2, (b.b + b.t) / 2]
    const [[ox, oy], [nx, ny]] = [at(0, 0), at(e.dx, e.dy)]
    const a = (-e.angle * Math.PI) / 180
    const [c, s] = [Math.cos(a) * e.scale, Math.sin(a) * e.scale]
    d.m.FPDFPageObj_Transform(o, c, s, -s, c, cx - cx * c + cy * s + nx - ox, cy - cx * s - cy * c + ny - oy)
    commit(d, page)
  }))
}
