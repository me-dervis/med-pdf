/** Sayfaların üstüne serilecek katmanı küçük bir PDF olarak hazırlar. Koordinatlar sol üst kökenli ve noktadır. */
import { degrees, PDFDocument, popGraphicsState, pushGraphicsState, setCharacterSqueeze, TextRenderingMode, type PDFImage } from '@cantoo/pdf-lib'
import { clean, ink, newDocument } from '../engine/appearance'
import bold from '../engine/fonts/Arimo-Bold.ttf?inline'
import type { Color, Rect } from '../shared/types'

export type Item =
  /** `x` ve `y` yazının taban çizgisidir. `width` varsa yazı yatayda bu genişliğe oturtulur (OCR katmanı). */
  | { kind: 'text'; text: string; x: number; y: number; size: number; color?: Color; opacity?: number; angle?: number; align?: 'left' | 'center' | 'right'; bold?: boolean; hidden?: boolean; width?: number }
  /** `turn`, resmi orta noktası çevresinde döndürür. */
  | { kind: 'image'; rect: Rect; bytes: Uint8Array; opacity?: number; turn?: number }
  | { kind: 'box'; rect: Rect; color: Color; opacity?: number }
export interface Sheet { w: number; h: number; items: Item[] }

export const isPng = (b: Uint8Array): boolean => b[0] === 0x89 && b[1] === 0x50
export async function embed(doc: PDFDocument, bytes: Uint8Array): Promise<PDFImage> {
  try { return isPng(bytes) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes) }
  catch { throw new Error('Resim okunamadı.') }
}
export async function overlay(sheets: Sheet[]): Promise<Uint8Array> {
  const { doc, font, chars } = await newDocument(false)
  const boldFont = sheets.some((s) => s.items.some((i) => i.kind === 'text' && i.bold)) ? await doc.embedFont(Buffer.from(bold.split(',')[1], 'base64'), { subset: true }) : font
  const images = new Map<Uint8Array, PDFImage>()
  for (const s of sheets) {
    const page = doc.addPage([s.w, s.h])
    for (const i of s.items) {
      if (i.kind === 'box') page.drawRectangle({ x: i.rect.x, y: s.h - i.rect.y - i.rect.h, width: i.rect.w, height: i.rect.h, color: ink(i.color), opacity: i.opacity ?? 1 })
      else if (i.kind === 'image') {
        const img = images.get(i.bytes) ?? await embed(doc, i.bytes)
        images.set(i.bytes, img)
        const a = ((i.turn ?? 0) * Math.PI) / 180
        const [cx, cy] = [i.rect.x + i.rect.w / 2, s.h - i.rect.y - i.rect.h / 2]
        const [dx, dy] = [-i.rect.w / 2, -i.rect.h / 2]
        page.drawImage(img, { x: cx + dx * Math.cos(a) - dy * Math.sin(a), y: cy + dx * Math.sin(a) + dy * Math.cos(a), width: i.rect.w, height: i.rect.h, rotate: degrees(i.turn ?? 0), opacity: i.opacity ?? 1 })
      } else {
        const f = i.bold ? boldFont : font
        // Görünmez katmanda yazı tipinde bulunmayan bir işaret bütün sayfayı düşürmemeli.
        const text = i.hidden ? [...i.text.normalize('NFC')].filter((c) => chars.has(c.codePointAt(0)!)).join('') : clean(i.text, chars)
        if (!text) continue
        const natural = f.widthOfTextAtSize(text, i.size)
        const a = ((i.angle ?? 0) * Math.PI) / 180
        const shift = i.align === 'center' ? natural / 2 : i.align === 'right' ? natural : 0
        page.pushOperators(pushGraphicsState(), ...(i.width && natural > 0 ? [setCharacterSqueeze((100 * i.width) / natural)] : []))
        page.drawText(text, { x: i.x - shift * Math.cos(a), y: s.h - i.y - shift * Math.sin(a), size: i.size, font: f, color: ink(i.color ?? [0, 0, 0]), rotate: degrees(i.angle ?? 0), opacity: i.opacity ?? 1, ...(i.hidden && { renderMode: TextRenderingMode.Invisible }) })
        page.pushOperators(popGraphicsState())
      }
    }
  }
  return doc.save()
}
