/** Taranmış sayfadaki yazıları bilgisayarın içinde tanır. İnternete hiçbir şey gönderilmez. */
import type { PdfDocument } from '../engine/pdf-document'
import type { Item } from './overlay'
import type { Env } from './jobs'
import { using } from './jobs'
import { Reader, type Line, type Word } from './reader'

export interface OcrPage { page: number; angle: number; items: Item[]; words: number; confidence: number }

const SMALL = '⁰¹²³⁴⁵⁶⁷⁸⁹'
/** Bitişik parçalar aranırken bir bütün bulunsun diye tek sözcük olur: “m” ve “2”, “m²” diye yazılır. */
function whole(words: Word[]): Word[] {
  const out: Word[] = []
  for (const w of words) {
    const text = w.up ? w.text.replace(/\d/g, (c) => SMALL[Number(c)]).replace(/-/g, '⁻') : w.text
    const last = out.at(-1)
    if (w.glue && last) out[out.length - 1] = { text: last.text + text, conf: Math.min(last.conf, w.conf), box: { x0: last.box.x0, y0: Math.min(last.box.y0, w.box.y0), x1: w.box.x1, y1: Math.max(last.box.y1, w.box.y1) } }
    else out.push({ ...w, text })
  }
  return out
}
const high = (l: Line): number => { const v = l.words.map((w) => w.box); return Math.max(...v.map((b) => b.y1)) - Math.min(...v.map((b) => b.y0)) }

export async function ocrPage(reader: Reader, d: PdfDocument, page: number, deskew: boolean): Promise<OcrPage> {
  const { angle, dpi, lines } = await reader.read(d, page, { deskew, bare: false })
  const k = 72 / dpi
  const items: Item[] = []
  const sure: number[] = []
  for (const l of lines) {
    const { x0, y0, x1, y1 } = l.baseline
    const slope = x1 > x0 ? (y1 - y0) / (x1 - x0) : 0
    for (const w of whole(l.words)) {
      if (w.conf < 20) continue
      sure.push(w.conf)
      const base = y0 + slope * ((w.box.x0 + w.box.x1) / 2 - x0)
      items.push({ kind: 'text', hidden: true, text: `${w.text} `, x: w.box.x0 * k, y: base * k, width: (w.box.x1 - w.box.x0) * k * 1.02, size: Math.max(3, (high(l) * k) / 1.05) })
    }
  }
  return { page, angle, items, words: sure.length, confidence: sure.length ? sure.reduce((a, b) => a + b, 0) / sure.length : 0 }
}
export async function ocr(env: Env, bytes: Uint8Array, password: string, pages: number[], langs: string, deskew: boolean): Promise<OcrPage[]> {
  const reader = await Reader.start(langs)
  return using(env.m, bytes, password, async (d) => {
    const out: OcrPage[] = []
    for (const [n, page] of pages.entries()) { env.progress(`${page + 1}. sayfa tanınıyor`, (100 * n) / pages.length); out.push(await ocrPage(reader, d, page, deskew)) }
    return out
  })
}
/** Tanınacak yazısı olmayan, yani zaten seçilebilir metin taşıyan sayfaları ayırır. */
export const textless = (env: Env, bytes: Uint8Array, password: string, pages: number[]): Promise<number[]> =>
  using(env.m, bytes, password, (d) => pages.filter((p) => d.withText(p, (_, tp) => d.m.FPDFText_CountChars(tp)) < 8))
