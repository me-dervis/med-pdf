/** Ekrandaki önizleme ile belgeye yazılan şekil aynı yoldan çizilsin diye ikisi de burayı kullanır. Noktalar sayfanın sol üst köşesine göredir. */
import type { Rect } from './types'

export type Point = [number, number]
export type Drawn = 'line' | 'arrow' | 'rect' | 'oval' | 'ring' | 'polygon' | 'polyline' | 'cloud' | 'cross' | 'check' | 'dot' | 'caret' | 'clip'

const HEAD = 5
const PUFF = 7
export const isFilled = (s: Drawn): boolean => s === 'dot' || s === 'caret'
/** Çizginin, noktaların dışına ne kadar taşabileceği. */
export const overhang = (s: Drawn, pen: number): number => s === 'arrow' ? pen * (HEAD + 1) : s === 'cloud' ? PUFF + pen : pen
export const around = (p: Point[], grow = 0): Rect => {
  const [xs, ys] = [p.map((q) => q[0]), p.map((q) => q[1])]
  const [x, y] = [Math.min(...xs) - grow, Math.min(...ys) - grow]
  return { x, y, w: Math.max(...xs) + grow - x, h: Math.max(...ys) + grow - y }
}
export const corners = (r: Rect): Point[] => [[r.x, r.y], [r.x + r.w, r.y + r.h]]
const poly = (p: Point[]): string => p.map(([x, y], i) => `${i ? 'L' : 'M'} ${x} ${y}`).join(' ')

export function arrowHead(from: Point, to: Point, pen: number): string {
  const turn = Math.atan2(to[1] - from[1], to[0] - from[0])
  const [a, b] = [2.6, -2.6].map((s): Point => [to[0] + Math.cos(turn + s) * pen * HEAD, to[1] + Math.sin(turn + s) * pen * HEAD])
  return poly([a, to, b])
}
function cloud(p: Point[]): string {
  const area = p.reduce((s, [x, y], i) => { const [u, v] = p[(i + 1) % p.length]; return s + x * v - u * y }, 0)
  let d = `M ${p[0][0]} ${p[0][1]}`
  p.forEach(([x, y], i) => {
    const [u, v] = p[(i + 1) % p.length]
    const long = Math.hypot(u - x, v - y)
    const n = Math.max(1, Math.round(long / (PUFF * 1.7)))
    const r = Math.max(0.1, long / n * 0.55)
    for (let j = 1; j <= n; j++) d += ` A ${r} ${r} 0 0 ${area > 0 ? 1 : 0} ${x + (u - x) * j / n} ${y + (v - y) * j / n}`
  })
  return `${d} Z`
}

/** Kutu biçimli şekiller iki köşeyle, ötekiler kendi noktalarıyla verilir. */
export function shapePath(s: Drawn, p: Point[], pen: number): string {
  if (s === 'line' || s === 'polyline') return poly(p)
  if (s === 'arrow') return `${poly(p)} ${arrowHead(p[0], p[1], pen)}`
  if (s === 'polygon') return `${poly(p)} Z`
  if (s === 'cloud') return cloud(p)
  const { x, y, w, h } = around(p)
  const at = (a: number, b: number): Point => [x + w * a, y + h * b]
  if (s === 'cross') return `${poly([at(0.14, 0.14), at(0.86, 0.86)])} ${poly([at(0.86, 0.14), at(0.14, 0.86)])}`
  if (s === 'check') return poly([at(0.1, 0.55), at(0.38, 0.84), at(0.9, 0.16)])
  if (s === 'caret') return `${poly([at(0, 1), at(0.5, 0), at(1, 1), at(0.5, 0.72)])} Z`
  if (s === 'clip') return `M ${at(0.68, 0.3).join(' ')} L ${at(0.68, 0.72).join(' ')} A ${w * 0.18} ${w * 0.18} 0 0 1 ${at(0.32, 0.72).join(' ')} L ${at(0.32, 0.24).join(' ')} A ${w * 0.13} ${w * 0.13} 0 0 1 ${at(0.58, 0.24).join(' ')} L ${at(0.58, 0.68).join(' ')}`
  // Kalem kutunun içinde kalır.
  const i = Math.min(pen / 2, w / 2, h / 2)
  const [l, t, r, b] = s === 'dot' ? [x + w * 0.2, y + h * 0.2, x + w * 0.8, y + h * 0.8] : [x + i, y + i, x + w - i, y + h - i]
  if (s === 'rect') return `${poly([[l, t], [r, t], [r, b], [l, b]])} Z`
  if (s === 'ring') {
    const c = Math.min(r - l, b - t) / 2
    return `M ${l + c} ${t} L ${r - c} ${t} A ${c} ${c} 0 0 1 ${r} ${t + c} L ${r} ${b - c} A ${c} ${c} 0 0 1 ${r - c} ${b} L ${l + c} ${b} A ${c} ${c} 0 0 1 ${l} ${b - c} L ${l} ${t + c} A ${c} ${c} 0 0 1 ${l + c} ${t} Z`
  }
  const [rx, ry, m] = [(r - l) / 2, (b - t) / 2, (t + b) / 2]
  return `M ${l} ${m} A ${rx} ${ry} 0 0 1 ${r} ${m} A ${rx} ${ry} 0 0 1 ${l} ${m} Z`
}
