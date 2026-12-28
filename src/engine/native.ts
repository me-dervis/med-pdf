/** Yerel motor: işletim sistemine özel derlenmiş PDFium ve Rust tarama hattı. Kaynağı `yerel/medpdf.cc` ve `pas/`. */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { WrappedPdfiumModule } from '@embedpdf/pdfium'

type Fn = (...a: never[]) => unknown
interface Native {
  start(desk: ArrayBuffer): void
  openForm(): number; closeForm(f: number): void; initForm(doc: number, info: number): number; exitForm(form: number): void
  setField(form: number, annot: number, text: number): boolean
  insertAt(page: number, obj: number, at: number): boolean; generate(page: number): boolean; closePage(page: number): void
  openSource(b: Uint8Array): number; sourceRead(s: number): number; closeSource(s: number): void
  openSink(known: Uint8Array): number; closeSink(s: number, ok: boolean): Uint8Array | null
  copy(p: number, n: number): Uint8Array
  taramaDil(lang: string, data: Uint8Array): void
  taramaAc(libs: string, bytes: Uint8Array, password: string, langs: string, fonts: string, sizes: Float64Array, bare: boolean, team: number): number
  taramaIs(s: number, kind: number, page: number, deskew: boolean, raw: Uint8Array | null, font: number): void
  taramaAl(s: number): [page: number, state: number, data: Uint8Array, picture: Uint8Array] | null
  taramaKapat(s: number): void; taramaCokme(n: number): void
}
/** Paketleyici bu dosyayı `out/main/chunks` altına koyar; testler kaynaktan çalışır. İkisinde de proje köküne çıkılır. */
export const folder = ['../..', '../../..'].map((up) => join(import.meta.dirname, up, 'yerel', `${process.platform}-${process.arch}`).replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked')).find((f) => existsSync(f)) ?? ''
export const native = createRequire(import.meta.url)(join(folder, 'medpdf.node')) as Native

/** JS ile PDFium'un ortak masası. Üstüne konan kaldırılmadan altındaki kaldırılmaz (`withMem` iç içe çalışır). Yalnızca dokunulan yer bellekte yer tutar. */
const DESK = 256 * 2 ** 20
export const desk = new Uint8Array(DESK)
export const view = new DataView(desk.buffer)
let top = 64
export function take(size: number): number {
  const p = top
  if (p + size > DESK) return 0
  top = (p + size + 15) & ~15
  return p
}
export const drop = (p: number): void => { top = p }
/** Masadaki yerin ya da PDFium'un kendi belleğindeki yerin kopyası. */
export const copy = (p: number, n: number): Uint8Array => p < DESK ? desk.slice(p, p + n) : native.copy(p, n)

native.start(desk.buffer)
export const pdfium = Object.assign({}, native as unknown as Record<string, Fn>, {
  PDFiumExt_OpenFormFillInfo: native.openForm, PDFiumExt_CloseFormFillInfo: native.closeForm,
  PDFiumExt_InitFormFillEnvironment: native.initForm, PDFiumExt_ExitFormFillEnvironment: native.exitForm,
  EPDFAnnot_SetFormFieldValue: native.setField,
  FPDFPage_InsertObjectAtIndex: native.insertAt, FPDFPage_GenerateContent: native.generate, FPDF_ClosePage: native.closePage
}) as unknown as WrappedPdfiumModule
