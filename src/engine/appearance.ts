/**
 * Not ve form alanlarının sayfada görünen hali. PDFium'un kendi yazı tipinde ğ, ş, ı ve İ yoktur ve bunları sessizce atlar;
 * bu yüzden yazılı görünümler burada, belgeye gömülen Arimo ile çizilir.
 */
import * as fontkit from '@cantoo/fontkit'
import { LineCapStyle, LineJoinStyle, PDFDocument, PDFName, rgb, setLineJoin, type PDFFont, type PDFPage } from '@cantoo/pdf-lib'
import { arrowHead, around, corners, type Point } from '../shared/shapes'
import type { Color, Rect } from '../shared/types'
import bold from './fonts/Arimo-Bold.ttf?inline'
import regular from './fonts/Arimo-Regular.ttf?inline'

export class TextError extends Error {}
const LINE = 1.2
export const ink = ([r, g, b]: Color): ReturnType<typeof rgb> => rgb(r / 255, g / 255, b / 255)

/** w ve h, sayfanın döndürülmemiş haline göredir; çizim ise okuyanın gördüğü yöne göre yapılır. */
export interface Box { w: number; h: number; rotate: number }
const seen = (b: Box): { w: number; h: number } => b.rotate % 180 ? { w: b.h, h: b.w } : { w: b.w, h: b.h }

const bytesOf = (uri: string): Buffer => Buffer.from(uri.split(',')[1], 'base64')
let known: Set<number> | undefined
/** Belgeye doğrudan gömülecek yazı tipleri ve içlerindeki harfler. */
export const FONTS = {
  regular: (): Buffer => bytesOf(regular), bold: (): Buffer => bytesOf(bold),
  chars: (): Set<number> => known ??= new Set((fontkit.create(bytesOf(regular) as never) as unknown as { characterSet: number[] }).characterSet)
}
export async function newDocument(heavy: boolean): Promise<{ doc: PDFDocument; font: PDFFont; chars: Set<number> }> {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit as never)
  const font = await doc.embedFont(Buffer.from((heavy ? bold : regular).split(',')[1], 'base64'), { subset: true })
  return { doc, font, chars: new Set(font.getCharacterSet()) }
}
export function clean(text: string, chars: Set<number>): string {
  const t = text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, '    ')
  const missing = [...new Set([...t].filter((c) => c !== '\n' && !chars.has(c.codePointAt(0)!)))]
  if (missing.length) throw new TextError(`Şu karakterler henüz yazılamıyor: ${missing.slice(0, 8).join(' ')}`)
  return t
}

/** PDFium, sayfayı görünüme çevirirken kaynakları yalnızca `EPDFWRAP` adıyla bağlar; içerik bu yüzden o addaki nesneye konur. */
async function wrap(from: PDFDocument, b: Box): Promise<Uint8Array> {
  const source = (await PDFDocument.load(await from.save())).getPage(0)
  const doc = await PDFDocument.create()
  const turn = ({ 90: [0, 1, -1, 0, b.w, 0], 180: [-1, 0, 0, -1, b.w, b.h], 270: [0, -1, 1, 0, 0, b.h] } as Record<number, number[]>)[b.rotate] ?? [1, 0, 0, 1, 0, 0]
  const inner = await doc.embedPage(source, undefined, turn as [number, number, number, number, number, number])
  await doc.flush()
  const page = doc.addPage([b.w, b.h])
  page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { EPDFWRAP: inner.ref } }))
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream('/EPDFWRAP Do')))
  return doc.save()
}

export function fold(text: string, font: PDFFont, size: number, width: number): string[] {
  const fits = (s: string): boolean => font.widthOfTextAtSize(s, size) <= width
  return text.split('\n').flatMap((row) => {
    const lines: string[] = []
    let line = ''
    for (const word of row.split(/(?<= )/)) {
      if (fits((line + word).trimEnd())) { line += word; continue }
      if (line) lines.push(line.trimEnd())
      line = ''
      for (const c of word) { if (line && !fits(line + c)) { lines.push(line); line = '' } line += c }
    }
    return [...lines, line.trimEnd()]
  })
}
const PAD = 3

const turned = (doc: PDFDocument, w: number, h: number, rotate: number): Promise<Uint8Array> => wrap(doc, rotate % 180 ? { w: h, h: w, rotate } : { w, h, rotate })

export interface Part { d: string; color: Color; pen?: number; fill?: Color }
function paint(page: PDFPage, area: Rect, parts: Part[]): void {
  page.pushOperators(setLineJoin(LineJoinStyle.Round))
  for (const { d, color, pen, fill } of parts)
    page.drawSvgPath(d, { x: -area.x, y: area.h + area.y, ...(fill && { color: ink(fill) }), ...(pen && { borderColor: ink(color), borderWidth: pen, borderLineCap: LineCapStyle.Round }) })
}
/** Şekilleri, sayfada görünen `area` dikdörtgenine çizer. PDFium'un kendi çizimi ok uçlarını ve bulutu doğru vermiyor. */
export async function drawing(area: Rect, parts: Part[], rotate: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  paint(doc.addPage([area.w, area.h]), area, parts)
  return turned(doc, area.w, area.h, rotate)
}

/** `area` ve `line`, kutunun sol üst köşesine göredir; ok yoksa `area` kutunun kendisidir. */
export interface TextLook { box: { w: number; h: number }; area: Rect; line: Point[] | null; pdf: Uint8Array }
export const PAPER: Color = [255, 251, 224]
/** Metin kutusu. Genişlik en çok `width` olur; kutu yazıya göre daralır ve uzar. */
export async function textBox(raw: string, size: number, color: Color, width: number, rotate: number, frame?: { tip: Point | null }): Promise<TextLook> {
  const { doc, font, chars } = await newDocument(false)
  const pad = frame ? PAD * 2 : PAD
  const lines = fold(clean(raw, chars), font, size, Math.max(size, width - pad * 2))
  const w = Math.max(...lines.map((l) => font.widthOfTextAtSize(l, size))) + pad * 2 + 0.5
  const h = lines.length * size * LINE + pad * 2
  const tip = frame?.tip
  const near = tip && ([[0, h / 2], [w, h / 2], [w / 2, 0], [w / 2, h]] as Point[]).reduce((a, b) => Math.hypot(b[0] - tip[0], b[1] - tip[1]) < Math.hypot(a[0] - tip[0], a[1] - tip[1]) ? b : a)
  const line = tip && near ? [tip, near] : null
  const all: Rect = line ? around([[0, 0], [w, h], ...corners(around([tip!], 8))]) : { x: 0, y: 0, w, h }
  const page = doc.addPage([all.w, all.h])
  if (line) paint(page, all, [{ d: `M ${line[1].join(' ')} L ${line[0].join(' ')} ${arrowHead(line[1], line[0], 1.2)}`, color, pen: 1.2 }])
  const [left, top] = [-all.x, all.h + all.y]
  if (frame) page.drawRectangle({ x: left + 0.5, y: top - h + 0.5, width: w - 1, height: h - 1, color: ink(PAPER), borderColor: ink(color), borderWidth: 1 })
  lines.forEach((l, i) => { if (l) page.drawText(l, { x: left + pad, y: top - pad - size * (0.92 + i * LINE), size, font, color: ink(color) }) })
  return { box: { w, h }, area: all, line, pdf: await turned(doc, all.w, all.h, rotate) }
}

export async function stamp(raw: string, color: Color, rotate: number): Promise<{ w: number; h: number; pdf: Uint8Array }> {
  const { doc, font, chars } = await newDocument(true)
  const [title, sub] = clean(raw, chars).split('\n')
  const w = Math.max(font.widthOfTextAtSize(title, 22), sub ? font.widthOfTextAtSize(sub, 9) : 0) + 28
  const h = sub ? 50 : 38
  const page = doc.addPage([w, h])
  page.drawRectangle({ x: 1.5, y: 1.5, width: w - 3, height: h - 3, borderWidth: 2.5, borderColor: ink(color), color: rgb(1, 1, 1), opacity: 0.75 })
  page.drawText(title, { x: (w - font.widthOfTextAtSize(title, 22)) / 2, y: sub ? 21 : 11.5, size: 22, font, color: ink(color) })
  if (sub) page.drawText(sub, { x: (w - font.widthOfTextAtSize(sub, 9)) / 2, y: 8.5, size: 9, font, color: ink(color) })
  return { w, h, pdf: await turned(doc, w, h, rotate) }
}

export interface FieldStyle {
  color: Color; size: number; align: number; background: Color | null; border: Color | null; borderWidth: number
  multiline: boolean; password: boolean; comb: number
  /** Doluysa liste kutusudur; seçili satır boyanır. */
  options: string[] | null
}

export async function fieldLook(raw: string, box: Box, s: FieldStyle): Promise<Uint8Array> {
  const { doc, font, chars } = await newDocument(false)
  const { w, h } = seen(box)
  const text = clean(raw, chars)
  const page = doc.addPage([w, h])
  const edge = s.border ? s.borderWidth : 0
  if (s.background || s.border)
    page.drawRectangle({ x: edge / 2, y: edge / 2, width: w - edge, height: h - edge, ...(s.background && { color: ink(s.background) }), ...(s.border && { borderColor: ink(s.border), borderWidth: edge }) })
  const pad = Math.max(2, edge * 2)
  const room = { w: Math.max(1, w - pad * 2), h: Math.max(1, h - pad * 2) }
  const row = (p: PDFPage, line: string, size: number, y: number): void => {
    const free = room.w - font.widthOfTextAtSize(line, size)
    if (line) p.drawText(line, { x: pad + (s.align === 1 ? free / 2 : s.align === 2 ? free : 0), y, size, font, color: ink(s.color) })
  }
  if (s.options) {
    const size = Math.min(s.size || 12, room.h / LINE)
    s.options.forEach((o, i) => {
      const top = h - pad - i * size * LINE
      if (top <= pad) return
      const bottom = Math.max(pad, top - size * LINE)
      if (o === text) page.drawRectangle({ x: pad, y: bottom, width: room.w, height: top - bottom, color: rgb(0.6, 0.76, 0.85) })
      row(page, clean(o, chars), size, top - size * 0.95)
    })
  } else if (s.multiline) {
    let size = Math.min(s.size || 12, room.h / LINE)
    let lines = fold(text, font, size, room.w)
    while (!s.size && size > 4 && lines.length * size * LINE > room.h) { size -= 0.5; lines = fold(text, font, size, room.w) }
    lines.forEach((l, i) => row(page, l, size, h - pad - size * (0.92 + i * LINE)))
  } else {
    const line = s.password ? '*'.repeat([...text].length) : text.replace(/\n/g, ' ')
    const natural = Math.min(room.h * 0.8, 24)
    // Kutudan taşan yazı okunmaz; belgenin istediği boy kutuya sığmıyorsa küçültülür.
    const size = s.size ? Math.min(s.size, h * 0.8) : Math.max(4, s.comb ? natural : Math.min(natural, room.w / Math.max(0.01, font.widthOfTextAtSize(line, 1))))
    const y = (h - size * 0.72) / 2
    if (s.comb) [...line].forEach((c, i) => page.drawText(c, { x: (w / s.comb) * (i + 0.5) - font.widthOfTextAtSize(c, size) / 2, y, size, font, color: ink(s.color) }))
    else row(page, line, size, y)
  }
  return wrap(doc, box)
}
