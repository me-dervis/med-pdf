/** Sayfadaki harflerden paragraf, tablo ve resim çıkarır. Dışa aktarma biçimlerinin ortak girdisidir. */
import { deflateSync, crc32 } from 'node:zlib'
import type { PdfDocument } from '../engine/pdf-document'
import { mended } from '../engine/mend'
import type { Rect } from '../shared/types'

export interface Style { size: number; bold: boolean; italic: boolean; color: string }
export interface Span extends Style { text: string }
export interface Line extends Rect { spans: Span[]; size: number }
export interface Para extends Rect { kind: 'para'; lines: Line[]; spans: Span[]; align: 'left' | 'center' | 'right'; level: 0 | 1 | 2 | 3 }
export interface Table extends Rect { kind: 'table'; rows: string[][]; widths: number[] }
export interface Picture extends Rect { kind: 'image'; png: Uint8Array; pw: number; ph: number }
export type Block = Para | Table | Picture
export interface Layout { width: number; height: number; blocks: Block[] }

interface Word extends Rect, Style { text: string }
const IMAGE = 3
const same = (a: Style, b: Style): boolean => a.bold === b.bold && a.italic === b.italic && a.color === b.color && Math.abs(a.size - b.size) < 0.6
export const textOf = (l: { spans: Span[] }): string => l.spans.map((s) => s.text).join('')

/** RGBA pikselleri PNG yapar. */
export function png(width: number, height: number, rgba: Uint8Array): Uint8Array {
  let alpha = false
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { alpha = true; break }
  const n = alpha ? 4 : 3
  const raw = Buffer.alloc((width * n + 1) * height)
  for (let y = 0, o = 0, i = 0; y < height; y++) { o++; for (let x = 0; x < width; x++, i += 4) for (let k = 0; k < n; k++) raw[o++] = rgba[i + k] }
  const chunk = (t: string, d: Uint8Array): Buffer => {
    const b = Buffer.concat([Buffer.alloc(4), Buffer.from(t), d, Buffer.alloc(4)])
    b.writeUInt32BE(d.length, 0); b.writeUInt32BE(crc32(b.subarray(4, -4)), b.length - 4)
    return b
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = alpha ? 6 : 2
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

/** PDFium bitmap'ini RGBA'ya çevirir ve siler. */
export function takeBitmap(d: PdfDocument, bmp: number): { width: number; height: number; data: Uint8Array } | null {
  if (!bmp) return null
  const m = d.m
  try {
    const [width, height, stride, format, at] = [m.FPDFBitmap_GetWidth(bmp), m.FPDFBitmap_GetHeight(bmp), m.FPDFBitmap_GetStride(bmp), m.FPDFBitmap_GetFormat(bmp), m.FPDFBitmap_GetBuffer(bmp)]
    if (!width || !height || width * height > 60e6) return null
    const src = d.view()
    const data = new Uint8Array(width * height * 4)
    const n = [0, 1, 3, 4, 4, 4][format] ?? 4
    for (let y = 0, o = 0; y < height; y++) for (let x = 0; x < width; x++, o += 4) {
      const p = at + y * stride + x * n
      const [b, g, r] = n === 1 ? [src.getUint8(p), src.getUint8(p), src.getUint8(p)] : [src.getUint8(p), src.getUint8(p + 1), src.getUint8(p + 2)]
      data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = format === 4 || format === 5 ? src.getUint8(p + 3) : 255
    }
    return { width, height, data }
  } finally { m.FPDFBitmap_Destroy(bmp) }
}

/** Sayfadaki resim nesneleri; form içindekiler de gezilir. */
export function eachImage(d: PdfDocument, page: number, fn: (obj: number) => void): void {
  const walk = (count: number, get: (i: number) => number, depth: number): void => {
    for (let i = 0; i < count; i++) {
      const o = get(i)
      const t = d.m.FPDFPageObj_GetType(o)
      if (t === IMAGE) fn(o)
      else if (t === 5 && depth < 4) walk(d.m.FPDFFormObj_CountObjects(o), (k) => d.m.FPDFFormObj_GetObject(o, k), depth + 1)
    }
  }
  walk(d.m.FPDFPage_CountObjects(page), (i) => d.m.FPDFPage_GetObject(page, i), 0)
}

function words(d: PdfDocument, index: number): Word[] {
  const m = d.m
  return d.withText(index, (page, tp) => d.withMem(24, (p) => {
    const out: Word[] = []
    let w: Word | null = null
    const count = m.FPDFText_CountChars(tp)
    const fix = mended(d, tp)
    for (let i = 0; i < count; i++) {
      const code = fix.has(i) ? 0x69 : m.FPDFText_GetUnicode(tp, i)
      if (code <= 32 || code === 0xa0) { if (code !== 2) w = null; else if (w) w.text += '-'; continue }
      if (!m.FPDFText_GetLooseCharBox(tp, i, p)) continue
      const v = d.view()
      const [l, t, r, b] = [0, 4, 8, 12].map((o) => v.getFloat32(p + o, true))
      const box = d.toSeen(page, l, t, r, b)
      const weight = m.FPDFText_GetFontWeight(tp, i)
      m.FPDFText_GetFillColor(tp, i, p, p + 4, p + 8, p + 12)
      const color = [0, 4, 8].map((o) => (d.view().getUint32(p + o, true) & 255).toString(16).padStart(2, '0')).join('')
      m.FPDFText_GetFontInfo(tp, i, 0, 0, p)
      const flags = d.view().getInt32(p, true)
      // Yazı boyu, metin nesnesinin dönüşümüyle çarpılınca sayfada görünen boydur.
      const scale = m.FPDFText_GetMatrix(tp, i, p) ? Math.hypot(d.view().getFloat32(p + 8, true), d.view().getFloat32(p + 12, true)) : 1
      const size = m.FPDFText_GetFontSize(tp, i) * scale
      const st: Style = { size: Math.round((size > 0.5 && size < 2000 ? size : box.h / 1.15) * 2) / 2 || 10, bold: weight >= 600 || (flags & (1 << 18)) !== 0, italic: (flags & 64) !== 0, color }
      const c = String.fromCodePoint(code)
      if (w && Math.abs(box.y - w.y) < w.h * 0.5 && box.x - (w.x + w.w) < w.h * 0.35 && box.x > w.x - 1 && same(w, st)) {
        const right = Math.max(w.x + w.w, box.x + box.w), bottom = Math.max(w.y + w.h, box.y + box.h)
        w.y = Math.min(w.y, box.y); w.w = right - w.x; w.h = bottom - w.y; w.text += c
      } else out.push(w = { ...box, ...st, text: c })
    }
    return out
  }))
}

/** Aynı satırda, arada sütun boşluğu olmadan süren sözcükler. */
function toLines(list: Word[]): Line[] {
  const out: Line[] = []
  let last: Word | undefined
  for (const w of list) {
    const l = out.at(-1)
    const gap = last ? w.x - (last.x + last.w) : 0
    if (l && last && Math.abs(w.y + w.h / 2 - last.y - last.h / 2) < Math.max(w.h, last.h) * 0.45 && gap > -w.h * 0.4 && gap < Math.max(w.h, last.h) * 1.1) {
      const s = l.spans.at(-1)!
      const space = gap > w.h * 0.1 ? ' ' : ''
      if (same(s, w)) s.text += space + w.text
      else { s.text += space; l.spans.push({ text: w.text, size: w.size, bold: w.bold, italic: w.italic, color: w.color }) }
      const y = Math.min(l.y, w.y); l.h = Math.max(l.y + l.h, w.y + w.h) - y; l.y = y; l.w = Math.max(l.x + l.w, w.x + w.w) - l.x; l.size = Math.max(l.size, w.size)
    } else out.push({ x: w.x, y: w.y, w: w.w, h: w.h, size: w.size, spans: [{ text: w.text, size: w.size, bold: w.bold, italic: w.italic, color: w.color }] })
    last = w
  }
  return out
}

/** Yan yana duran parçalar tablo satırıdır; alt alta en az iki satır varsa tablo sayılır. */
function toTables(lines: Line[]): (Line | Table)[] {
  const rows: Line[][] = []
  for (const l of lines) {
    const r = rows.at(-1)
    const p = r?.at(-1)
    if (p && Math.abs(l.y + l.h / 2 - p.y - p.h / 2) < Math.max(l.h, p.h) * 0.5 && l.x > p.x + p.w) r!.push(l)
    else rows.push([l])
  }
  const out: (Line | Table)[] = []
  for (let i = 0; i < rows.length;) {
    let j = i
    let wide = 0
    while (j < rows.length) {
      const near = j === i || rows[j][0].y - rows[j - 1][0].y < Math.max(60, rows[j][0].h * 4) && rows[j][0].y > rows[j - 1][0].y
      if (!near) break
      if (rows[j].length >= 2) { wide++; j++; continue }
      // Hücrede alt satıra taşan yazı: ardından tablo sürüyorsa ya da bir sütunla hizalıysa tabloya aittir.
      const one = rows[j][0]
      const prev = rows[j - 1]
      if (j > i && prev.length && one.y - prev[0].y < one.h * 1.6 && rows.slice(i, j).some((r) => r.length > 1 && r.slice(1).some((c) => Math.abs(c.x - one.x) < 3))) { j++; continue }
      break
    }
    if (wide < 2) { out.push(...rows[i]); i++; continue }
    const part = rows.slice(i, j)
    const most = Math.max(...part.map((r) => r.length))
    const cols: { l: number; r: number }[] = []
    for (const c of part.filter((r) => r.length === most).flat().sort((a, b) => a.x - b.x)) {
      const k = cols.at(-1)
      if (k && c.x < k.r) k.r = Math.max(k.r, c.x + c.w); else cols.push({ l: c.x, r: c.x + c.w })
    }
    if (cols.length < 2) { out.push(...rows[i]); i++; continue }
    const near = (c: Line): number => {
      let [best, score] = [0, -Infinity]
      cols.forEach((k, n) => { const s = Math.min(k.r, c.x + c.w) - Math.max(k.l, c.x); if (s > score) { best = n; score = s } })
      return best
    }
    const grid: string[][] = []
    for (const r of part) {
      const add = r.length === 1 && grid.length > 0
      const row = add ? grid.at(-1)! : cols.map(() => '')
      for (const c of r) { const n = near(c); row[n] += (row[n] ? ' ' : '') + textOf(c).trim() }
      if (!add) grid.push(row)
    }
    const all = part.flat()
    const [x, y] = [Math.min(...all.map((c) => c.x)), Math.min(...all.map((c) => c.y))]
    out.push({ kind: 'table', rows: grid, x, y, w: Math.max(...all.map((c) => c.x + c.w)) - x, h: Math.max(...all.map((c) => c.y + c.h)) - y,
      widths: cols.map((c, n) => (cols[n + 1]?.l ?? c.r + 6) - c.l) })
    i = j
  }
  return out
}

const BULLET = /^([•▪●◦‣·*–-]|\(?\d{1,3}[.)]|\(?[a-zçğıöşü][.)])\s/i
function toParas(items: (Line | Table)[], width: number): (Para | Table)[] {
  const lines = items.filter((l): l is Line => 'spans' in l)
  const weight = new Map<number, number>()
  for (const l of lines) weight.set(l.size, (weight.get(l.size) ?? 0) + textOf(l).length)
  const body = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 11
  const out: (Para | Table)[] = []
  for (const l of items) {
    if ('kind' in l) { out.push(l); continue }
    const p = out.at(-1)
    const prev = p?.kind === 'para' ? p.lines.at(-1) : undefined
    if (p?.kind === 'para' && prev) {
      const step = l.y - prev.y
      const right = Math.max(...lines.filter((o) => Math.abs(o.x - p.x) < 40).map((o) => o.x + o.w))
      const full = prev.x + prev.w > right - Math.max(40, (right - p.x) * 0.15)
      const centered = Math.abs(prev.x + prev.w / 2 - l.x - l.w / 2) < 3 && Math.abs(prev.x - l.x) > 8
      if (step > 0 && step < prev.h * 1.75 && Math.abs(l.size - prev.size) < 1 && (full || centered) && Math.abs(l.x - p.x) < prev.h * 3 + (centered ? 500 : 0) && !BULLET.test(textOf(l))) {
        const last = p.spans.at(-1)!
        const hyphen = /\p{L}[-\u00ad]$/u.test(last.text) && /^\p{Ll}/u.test(l.spans[0].text)
        if (hyphen) last.text = last.text.slice(0, -1); else last.text += ' '
        l.spans.forEach((s, i) => { if (!i && same(last, s)) last.text += s.text; else p.spans.push({ ...s }) })
        p.lines.push(l)
        const x = Math.min(p.x, l.x); p.w = Math.max(p.x + p.w, l.x + l.w) - x; p.x = x; p.h = l.y + l.h - p.y
        continue
      }
    }
    const ratio = l.size / body
    const short = textOf(l).length < 120
    out.push({ kind: 'para', x: l.x, y: l.y, w: l.w, h: l.h, lines: [l], spans: l.spans.map((s) => ({ ...s })), align: 'left', level: !short || ratio < 1.18 ? 0 : ratio >= 1.7 ? 1 : ratio >= 1.35 ? 2 : 3 })
  }
  const paras = out.filter((p): p is Para => p.kind === 'para')
  const left = Math.min(...paras.map((p) => p.x), width)
  const right = Math.max(...paras.map((p) => p.x + p.w), 0)
  for (const p of paras) {
    if (p.x - left < 20) continue
    if (Math.abs(p.x + p.w / 2 - width / 2) < 8) p.align = 'center'
    else if (right - p.x - p.w < 3 && p.x > width * 0.45) p.align = 'right'
  }
  return out
}

export function layout(d: PdfDocument, index: number, images = true): Layout {
  const { width, height } = d.withPage(index, (p) => ({ width: d.m.FPDF_GetPageWidthF(p), height: d.m.FPDF_GetPageHeightF(p) }))
  const blocks: Block[] = toParas(toTables(toLines(words(d, index))), width)
  if (!images) return { width, height, blocks }
  if (!blocks.length) {
    const b = d.render(index, 150 / 72)
    if (b.data.some((v, i) => i % 4 !== 3 && v < 250)) blocks.push({ kind: 'image', x: 0, y: 0, w: width, h: height, png: png(b.width, b.height, b.data), pw: b.width, ph: b.height })
    return { width, height, blocks }
  }
  const found: Picture[] = []
  d.withPage(index, (page) => eachImage(d, page, (o) => {
    const r = d.withMem(16, (p) => {
      if (!d.m.FPDFPageObj_GetBounds(o, p, p + 4, p + 8, p + 12)) return null
      const [l, b, rr, t] = [0, 4, 8, 12].map((k) => d.view().getFloat32(p + k, true))
      return d.toSeen(page, l, t, rr, b)
    })
    // Taranmış sayfanın kendisi yazının altında kalır; yalnızca yazı aktarılır.
    if (!r || r.w < 8 || r.h < 8 || r.w * r.h > width * height * 0.85 || found.length > 200) return
    const b = takeBitmap(d, d.m.FPDFImageObj_GetRenderedBitmap(d.doc, page, o))
    if (b) found.push({ kind: 'image', ...r, png: png(b.width, b.height, b.data), pw: b.width, ph: b.height })
  }))
  for (const f of found) { const at = blocks.findIndex((b) => b.kind !== 'image' && b.y > f.y); if (at < 0) blocks.push(f); else blocks.splice(at, 0, f) }
  return { width, height, blocks }
}
