/** Ölçme hesapları. Uzunluklar sayfa noktasıdır (1/72 inç); ölçek 1:`per` ile gerçek uzunluğa çevrilir. */
import type { Point } from './shapes'

export const MM = 25.4 / 72
export const UNITS = { mm: 1, cm: 10, m: 1000, km: 1e6, inç: 25.4, ft: 304.8 } as const
export type Unit = keyof typeof UNITS
export type MeasureKind = 'distance' | 'perimeter' | 'area'
export interface Measured { kind: MeasureKind; page: number; points: Point[]; closed: boolean }
/** Coğrafi belgede bilinen noktalar; `x` ve `y` sayfanın görünen hâline göredir. */
export interface Region { rect: { x: number; y: number; w: number; h: number }; known: { x: number; y: number; lat: number; lon: number }[] }
/** Belgenin içinde yazılı ölçek ve konum. */
export interface PageFacts { per: number | null; unit: Unit | null; userUnit: number; regions: Region[]
  /** Yazılı baskı sınırları, sayfanın görünen hâline göre. */
  boxes: { kind: 'crop' | 'trim' | 'bleed' | 'art'; rect: Region['rect'] }[] }
export interface Layer { index: number; name: string; on: boolean; locked: boolean }

export const lengthOf = (p: Point[], closed = false): number => p.reduce((s, [x, y], i) => i || closed ? s + Math.hypot(x - p.at(i - 1)![0], y - p.at(i - 1)![1]) : s, 0)
export const areaOf = (p: Point[]): number => Math.abs(p.reduce((s, [x, y], i) => s + x * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * y, 0)) / 2
/** Kenarları birbirini kesen şeklin alanı anlamlı değildir. */
export function crosses(p: Point[]): boolean {
  const side = (a: Point, b: Point, c: Point): number => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
  for (let i = 0; i < p.length; i++) for (let j = i + 2; j < p.length; j++) {
    if (i === 0 && j === p.length - 1) continue
    const [a, b, c, d] = [p[i], p[i + 1], p[j], p[(j + 1) % p.length]]
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true
  }
  return false
}
export function show(v: number, unit: string): string {
  const digits = v === 0 ? 0 : Math.abs(v) >= 1000 ? 1 : Math.abs(v) >= 1 ? 2 : Math.min(6, 2 - Math.floor(Math.log10(Math.abs(v))))
  return `${v.toLocaleString('tr-TR', { maximumFractionDigits: digits })} ${unit}`
}
export const real = (points: number, per: number, unit: Unit): number => points * MM * per / UNITS[unit]
export function result(m: Measured, per: number, unit: Unit): string {
  const k = real(1, per, unit)
  if (m.kind === 'area') return `${show(areaOf(m.points) * k * k, `${unit}²`)}, çevre ${show(lengthOf(m.points, true) * k, unit)}`
  return show(lengthOf(m.points, m.closed) * k, unit)
}

/** Bilinen noktalardan enlem ve boylamı en küçük kareler yoluyla kestirir. */
export function locate(r: Region, x: number, y: number): { lat: number; lon: number } | null {
  if (x < r.rect.x || y < r.rect.y || x > r.rect.x + r.rect.w || y > r.rect.y + r.rect.h || r.known.length < 3) return null
  const [mx, my] = [r.known.reduce((s, p) => s + p.x, 0) / r.known.length, r.known.reduce((s, p) => s + p.y, 0) / r.known.length]
  let [xx, xy, yy] = [0, 0, 0]
  for (const p of r.known) { xx += (p.x - mx) ** 2; xy += (p.x - mx) * (p.y - my); yy += (p.y - my) ** 2 }
  const det = xx * yy - xy * xy
  if (Math.abs(det) < 1e-6) return null
  const fit = (k: 'lat' | 'lon'): number => {
    const mean = r.known.reduce((s, p) => s + p[k], 0) / r.known.length
    let [a, b] = [0, 0]
    for (const p of r.known) { a += (p.x - mx) * (p[k] - mean); b += (p.y - my) * (p[k] - mean) }
    return mean + ((a * yy - b * xy) * (x - mx) + (b * xx - a * xy) * (y - my)) / det
  }
  return { lat: fit('lat'), lon: fit('lon') }
}
export const degreesText = ({ lat, lon }: { lat: number; lon: number }): string => `${Math.abs(lat).toFixed(5).replace('.', ',')}° ${lat < 0 ? 'G' : 'K'}, ${Math.abs(lon).toFixed(5).replace('.', ',')}° ${lon < 0 ? 'B' : 'D'}`
