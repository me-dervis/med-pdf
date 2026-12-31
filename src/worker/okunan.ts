/** Tarama hattının sayfa başına verdiği sonuçlar. Motoru yüklemez; ana süreç de kullanır. */
import type { LiftRule, LiftWord } from '../shared/types'
import type { Item } from './overlay'

export interface OcrPage { page: number; angle: number; items: Item[]; words: number; confidence: number }
/** `picture`: yazıları silinmiş sayfa görüntüsü. `formulas`: görüntü olarak bırakılan formül sayısı. */
export interface LiftPage { formulas: number; page: number; dpi: number; angle: number; words: LiftWord[]; rules: LiftRule[]; confidence: number; skipped: number; picture: Uint8Array }
/** Oku: yazılar ve yerleri. Çiz: yazı tipi seçilir, yazısı silinmiş görüntü hazırlanır. Ara: görünmez arama katmanı. */
export const [READ, DRAW, LAYER] = [0, 1, 2]
export interface Task { page: number; deskew?: boolean; /** Okunmuş sayfa ve belgenin yazı tipi. */ raw?: Uint8Array; font?: number }
/** `state`: 0 başladı, 1 bitti, 2 olmadı (`data` nedeni). */
export interface Reply { page: number; state: number; data: Uint8Array; picture: Uint8Array }

/** Belge çoğunlukla tek yazı tipiyle yazılır; çok yazılı sayfaların sözü daha ağırdır. Okunan sayfanın başında tiplerin uyumsuzluğu ve sözcük sayısı durur. */
export function commonFont(pages: Uint8Array[]): number {
  const sum: number[] = []
  for (const p of pages) { const v = new DataView(p.buffer, p.byteOffset); const n = v.getFloat64(0, true); for (let i = 0; i < n; i++) sum[i] = (sum[i] ?? 0) + v.getFloat64(8 + i * 8, true) * wordCount(p) }
  return Math.max(0, sum.indexOf(Math.min(...sum)))
}
export const wordCount = (raw: Uint8Array): number => { const v = new DataView(raw.buffer, raw.byteOffset); return v.getFloat64(8 + v.getFloat64(0, true) * 8, true) }
const parse = (r: Reply): object => JSON.parse(Buffer.from(r.data.buffer, r.data.byteOffset, r.data.length).toString()) as object
export const liftPage = (r: Reply): LiftPage => ({ ...parse(r) as Omit<LiftPage, 'page' | 'picture'>, page: r.page, picture: r.picture })
export const ocrPage = (r: Reply): OcrPage => ({ ...parse(r) as Omit<OcrPage, 'page'>, page: r.page })
