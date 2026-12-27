/** Belge süreci ile ana süreç arasındaki sözleşme. */
import type { DocInfo } from './types'

/** Çıkış kodları: beklenmeyen hata ve belleğin yetmemesi. */
export const EXIT_BROKEN = 70
export const EXIT_MEMORY = 71

/** Değişikliğin sonucu. Artımlı kayıtta büyük dosya süreçler arasında dolaşmasın diye yalnızca `base` baytından sonrası gelir; `seam`, öncesinin son baytlarıdır. */
export type Applied = { info: DocInfo } & ({ bytes: Uint8Array } | { base: number; seam: Uint8Array; tail: Uint8Array })
export const SEAM = 1024
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i])

export function assemble(before: Uint8Array, r: Applied): Uint8Array {
  if ('bytes' in r) return r.bytes
  if (!same(before.subarray(Math.max(0, r.base - SEAM), r.base), r.seam)) throw new Error('Değişiklik belgenin bu sürümüne uymuyor; belge değiştirilmedi.')
  const out = new Uint8Array(r.base + r.tail.length)
  out.set(before.subarray(0, r.base))
  out.set(r.tail, r.base)
  return out
}
