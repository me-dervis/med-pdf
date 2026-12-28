/**
 * Dosyayı PDFium'a kopyalamadan okutur ve kaydı kopyalamadan toplar. wasm belleği en çok 2 GB olabilir ve bir daha
 * küçülmez; bütün dosyayı oraya koymak büyük taramalarda belleği daha ilk kayıtta bitiriyordu.
 */
import type { WrappedPdfiumModule } from '@embedpdf/pdfium'

export interface Source { readonly bytes: Uint8Array; /** PDFium'un şimdiye dek okuduğu bayt; açılan görüntüler belge kapanana dek bellekte kalır. */ read: number }
interface Sink { parts: Uint8Array[]; size: number; /** Yazılması beklenen, saklanmayan baş kısım. */ known: Uint8Array; seen: number; room: Uint8Array; used: number }
interface Hub { sources: Map<number, Source>; sinks: Map<number, Sink>; read: number; write: number; next: number }
interface Runtime { HEAPU8: Uint8Array; addFunction(fn: (...a: number[]) => number, sig: string): number }
const PART = 16 * 2 ** 20

const hubs = new WeakMap<WrappedPdfiumModule, Hub>()
function hub(m: WrappedPdfiumModule): Hub {
  let h = hubs.get(m)
  if (h) return h
  const rt = m.pdfium as unknown as Runtime
  const sources = new Map<number, Source>()
  const sinks = new Map<number, Sink>()
  h = {
    sources, sinks, next: 1,
    read: rt.addFunction((id, at, to, size) => {
      const s = sources.get(id)
      ;[at, to, size] = [at >>> 0, to >>> 0, size >>> 0]
      if (!s || at + size > s.bytes.length) return 0
      rt.HEAPU8.set(s.bytes.subarray(at, at + size), to)
      s.read += size
      return 1
    }, 'iiiii'),
    write: rt.addFunction((id, from, size) => {
      const s = sinks.get(id)
      if (!s) return 0
      ;[from, size] = [from >>> 0, size >>> 0]
      let done = Math.min(size, s.known.length - s.seen)
      if (done && Buffer.compare(rt.HEAPU8.subarray(from, from + done), s.known.subarray(s.seen, s.seen + done))) return 0
      s.seen += done
      s.size += size - done
      while (done < size) {
        if (s.used === s.room.length) { s.room = new Uint8Array(PART); s.used = 0; s.parts.push(s.room) }
        const n = Math.min(size - done, s.room.length - s.used)
        s.room.set(rt.HEAPU8.subarray(from + done, from + done + n), s.used)
        s.used += n; done += n
      }
      return 1
    }, 'iiii')
  }
  hubs.set(m, h)
  return h
}
const fill = (m: WrappedPdfiumModule, p: number, v: number[]): void => { const view = new DataView((m.pdfium as unknown as Runtime).HEAPU8.buffer); v.forEach((n, i) => view.setUint32(p + i * 4, n, true)) }

/** Baytları okutacak yapıyı kurar; `ptr` ve kaynak, belge kapanana dek `release` edilmez. */
export function openSource(m: WrappedPdfiumModule, bytes: Uint8Array): { ptr: number; source: Source; release(): void } | null {
  const h = hub(m)
  const ptr = m.pdfium.wasmExports.malloc(12)
  if (!ptr) return null
  const id = h.next++
  const source: Source = { bytes, read: 0 }
  h.sources.set(id, source)
  fill(m, ptr, [bytes.length, h.read, id])
  return { ptr, source, release: () => { h.sources.delete(id); m.pdfium.wasmExports.free(ptr) } }
}

/** PDFium'un parça parça yazdığı dosyayı wasm belleğinin dışında toplar. Dosya `known` ile başlıyorsa yalnızca sonrası döner; başlamıyorsa null. */
export function collect(m: WrappedPdfiumModule, run: (writer: number) => boolean, known: Uint8Array = new Uint8Array()): Uint8Array | null {
  const h = hub(m)
  const ptr = m.pdfium.wasmExports.malloc(8)
  if (!ptr) return null
  const sink: Sink = { parts: [], size: 0, known, seen: 0, room: new Uint8Array(), used: 0 }
  h.sinks.set(ptr, sink)
  try {
    fill(m, ptr, [1, h.write])
    if (!run(ptr) || sink.seen < known.length) return null
    const out = new Uint8Array(sink.size)
    // Birleşen parçanın belleği çöp toplama beklenmeden geri verilir ki dosya bellekte iki kez durmasın.
    sink.parts.forEach((part, i) => { out.set(part.subarray(0, out.length - i * PART), i * PART); (part.buffer as ArrayBuffer).transfer(0) })
    return out
  } finally { h.sinks.delete(ptr); m.pdfium.wasmExports.free(ptr) }
}
