/** Dosyayı PDFium'a kopyalamadan okutur ve kaydı bellekte toplar. İkisi de yerel motorda, JS'e uğramadan yürür. */
import type { WrappedPdfiumModule } from '@embedpdf/pdfium'
import { native } from './native'

export interface Source { readonly bytes: Uint8Array; /** PDFium'un şimdiye dek okuduğu bayt; açılan görüntüler belge kapanana dek bellekte kalır. */ read: number }

/** Baytları okutacak yapıyı kurar; `ptr` ve kaynak, belge kapanana dek `release` edilmez. */
export function openSource(_m: WrappedPdfiumModule, bytes: Uint8Array): { ptr: number; source: Source; release(): void } | null {
  const ptr = native.openSource(bytes)
  if (!ptr) return null
  let open = true
  // Kayıt sırasında okunan bayt, `read` eski değerine alınarak sayımdan düşülür.
  let skip = 0
  let last = 0
  const now = (): number => open ? native.sourceRead(ptr) : last
  const source: Source = { bytes, get read() { return now() - skip }, set read(n) { skip = now() - n } }
  return { ptr, source, release: () => { if (!open) return; last = now(); open = false; native.closeSource(ptr) } }
}

/** PDFium'un parça parça yazdığı dosyayı toplar. Dosya `known` ile başlıyorsa yalnızca sonrası döner; başlamıyorsa null. */
export function collect(_m: WrappedPdfiumModule, run: (writer: number) => boolean, known: Uint8Array = new Uint8Array()): Uint8Array | null {
  const sink = native.openSink(known)
  let done = false
  let out: Uint8Array | null = null
  try { done = run(sink) } finally { out = native.closeSink(sink, done) }
  return out
}
