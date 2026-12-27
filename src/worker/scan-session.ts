/** Açık kalan okuma süreci: dil verisi bir kez yüklenir, sayfalar tek tek istenir. */
import { PdfDocument } from '../engine/pdf-document'
import type { Env } from './jobs'
import { cut } from './jobs'
import { ocrPage, type OcrPage } from './ocr'
import { Reader } from './reader'
import { liftDraw, liftRead, type LiftPage, type Metric, type RawPage } from './scan-edit'

let doc: PdfDocument | undefined
let reader: Promise<Reader> | undefined
/** Harf ölçüleri açık belgeye bağlı yazı tiplerinden okunur; belge değişince yenilenir. */
let metrics = new Map<string, Metric>()

export function scanOpen(env: Env, bytes: Uint8Array, password: string): void {
  doc?.close()
  metrics = new Map()
  doc = PdfDocument.open(env.m, bytes, password)
}
const open = (): PdfDocument => { if (!doc) throw new Error('Okunacak belge açılmadı.'); return doc }
const started = (langs: string): Promise<Reader> => (reader ??= Reader.start(langs))
export const scanOcr = async (_: Env, page: number, langs: string, deskew: boolean): Promise<OcrPage> => ocrPage(await started(langs), open(), page, deskew)
export const scanLift = async (_: Env, page: number, langs: string): Promise<RawPage> => liftRead(await started(langs), open(), page, metrics)
export const scanDraw = (_: Env, p: RawPage, font: string): Promise<LiftPage> => liftDraw(open(), p, font, metrics)

/** Büyük belgeyi bir süreç tutar, okuyuculara yalnızca sıradaki sayfaları keser. */
export async function scanCut(env: Env, pages: number[], password: string): Promise<Uint8Array> {
  const out = await cut(env, open(), pages)
  // Kesilen sayfaların görüntüleri belge kapanana dek bellekte kalır.
  if (open().held > 256 * 2 ** 20) scanOpen(env, open().source, password)
  return out
}
