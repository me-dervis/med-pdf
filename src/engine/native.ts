/** Yerel motor: işletim sistemine özel derlenmiş PDFium ve Rust tarama hattı. Kaynağı `yerel/medpdf.cc` ve `pas/`. */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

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
let loaded: Native | undefined
/** Eklenti yalnızca kullanılınca yüklenir; her platformda bulunmaz. */
export const native = new Proxy({} as Native, { get: (_, k: keyof Native) => (loaded ??= createRequire(import.meta.url)(join(folder, 'medpdf.node')) as Native)[k] })
