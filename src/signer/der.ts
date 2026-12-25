/** İmza yapısını kurmak için gereken kadar DER kodlayıcı. */
const len = (n: number): Buffer => {
  if (n < 128) return Buffer.from([n])
  const b: number[] = []
  for (let v = n; v; v = Math.floor(v / 256)) b.unshift(v % 256)
  return Buffer.from([0x80 | b.length, ...b])
}
export const tlv = (tag: number, ...parts: Uint8Array[]): Buffer => {
  const body = Buffer.concat(parts)
  return Buffer.concat([Buffer.from([tag]), len(body.length), body])
}
export const seq = (...p: Uint8Array[]): Buffer => tlv(0x30, ...p)
/** DER, SET OF öğelerinin sıralı olmasını ister. */
export const setOf = (...p: Uint8Array[]): Buffer => tlv(0x31, ...[...p].sort(Buffer.compare))
export const octets = (b: Uint8Array): Buffer => tlv(0x04, b)
export const nul = Buffer.from([5, 0])
export const uint = (b: Uint8Array): Buffer => {
  let i = 0
  while (i < b.length - 1 && b[i] === 0) i++
  const v = b.subarray(i)
  return v[0] & 0x80 ? tlv(2, Buffer.from([0]), v) : tlv(2, v)
}
export const int = (n: number): Buffer => uint(Buffer.from([n]))
export const oid = (s: string): Buffer => {
  const [a, b, ...rest] = s.split('.').map(Number)
  const out = [a * 40 + b]
  for (const n of rest) {
    const g = [n % 128]
    for (let v = Math.floor(n / 128); v; v = Math.floor(v / 128)) g.unshift((v % 128) | 0x80)
    out.push(...g)
  }
  return tlv(6, Buffer.from(out))
}
/** Verinin başındaki tek DER öğesinin toplam uzunluğu; sonraki dolgu baytlarını ayırmak için. */
export function derLength(b: Uint8Array): number {
  if (b.length < 2) throw new Error('Eksik DER verisi')
  if (b[1] < 128) return 2 + b[1]
  const n = b[1] & 0x7f
  if (n < 1 || n > 4 || b.length < 2 + n) throw new Error('Geçersiz DER uzunluğu')
  let v = 0
  for (let i = 0; i < n; i++) v = v * 256 + b[2 + i]
  if (2 + n + v > b.length) throw new Error('Eksik DER verisi')
  return 2 + n + v
}

export interface Node { tag: number; body: Uint8Array; raw: Uint8Array }
/** Yan yana duran DER öğelerini tek tek verir; büyük iptal listeleri belleğe ağaç olarak açılmadan taranır. */
export function* children(b: Uint8Array): Generator<Node> {
  for (let at = 0; at < b.length;) {
    const rest = b.subarray(at)
    const n = derLength(rest)
    yield { tag: rest[0], raw: rest.subarray(0, n), body: rest.subarray(rest[1] < 128 ? 2 : 2 + (rest[1] & 0x7f), n) }
    at += n
  }
}
export function decodeOid(b: Uint8Array): string {
  const out: number[] = []
  let v = 0
  for (const x of b) { v = v * 128 + (x & 0x7f); if (!(x & 0x80)) { out.push(v); v = 0 } }
  const a = Math.min(2, Math.floor(out[0] / 40))
  return [a, out[0] - a * 40, ...out.slice(1)].join('.')
}
/** UTCTime ve GeneralizedTime. */
export function decodeTime(n: Node): number {
  const s = Buffer.from(n.body).toString('latin1')
  const m = /^(\d{2}|\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/.exec(s)
  if (!m || (n.tag !== 0x17 && n.tag !== 0x18)) throw new Error('Geçersiz tarih')
  const y = m[1].length === 4 ? Number(m[1]) : Number(m[1]) + (Number(m[1]) < 50 ? 2000 : 1900)
  return Date.UTC(y, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
}
