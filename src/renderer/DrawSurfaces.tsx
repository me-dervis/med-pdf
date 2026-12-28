/** Sayfanın üstüne açılan çizim alanları: sürüklenen şekiller, tıklanarak çizilen çok noktalı şekiller ve silgi. */
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { around, shapePath, type Drawn, type Point } from '../shared/shapes'
import type { Color, NewNote } from '../shared/types'

const css = (c: Color): string => `rgb(${c.join(' ')})`
type OneOf<T> = T extends unknown ? Omit<T, 'page'> : never
export type Draft = OneOf<NewNote>
export type DragShape = 'line' | 'arrow' | 'rect' | 'oval' | 'ring' | 'strike'
export type ClickShape = 'polygon' | 'polyline' | 'cloud'
interface Item { shape: Drawn; points: Point[]; color: Color; pen: number }
interface Props { k: number; color: Color; pen: number; painted: number; onDone(n: Draft): Promise<boolean> }

const pointAt = (e: React.PointerEvent, k: number): Point => {
  const b = e.currentTarget.getBoundingClientRect()
  return [Math.max(0, Math.min(b.width, e.clientX - b.left)) / k, Math.max(0, Math.min(b.height, e.clientY - b.top)) / k]
}
const Shape = ({ item: { shape, points, color, pen }, k }: { item: Item; k: number }) => <path d={shapePath(shape, points, pen)} transform={`scale(${k})`} stroke={css(color)} strokeWidth={pen} />

/** Eklenen şekil, sayfa yeni haliyle çizilene kadar ekranda kalır. */
function useSent(painted: number): [Item[], (item: Item, job: Promise<boolean>) => void] {
  const [sent, setSent] = useState<Item[]>([])
  useEffect(() => setSent([]), [painted])
  return [sent, (item, job) => { setSent((s) => [...s, item]); void job.then((ok) => { if (!ok) setSent((s) => s.filter((x) => x !== item)) }) }]
}

export function ShapeSurface({ k, shape: tool, color, pen, painted, onDone }: Props & { shape: DragShape }) {
  const shape = tool === 'strike' ? 'line' : tool
  const flat = shape === 'line' || shape === 'arrow'
  const [drag, setDrag] = useState<Point[] | null>(null)
  const [sent, send] = useSent(painted)
  const point = (e: React.PointerEvent, from?: Point): Point => {
    const p = pointAt(e, k)
    if (!from || !e.shiftKey) return p
    const [dx, dy] = [p[0] - from[0], p[1] - from[1]]
    const b = e.currentTarget.getBoundingClientRect()
    let to: Point
    if (flat) { const turn = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4); const long = Math.hypot(dx, dy); to = [from[0] + Math.cos(turn) * long, from[1] + Math.sin(turn) * long] }
    else { const side = Math.max(Math.abs(dx), Math.abs(dy)); to = [from[0] + side * (Math.sign(dx) || 1), from[1] + side * (Math.sign(dy) || 1)] }
    return [Math.max(0, Math.min(b.width / k, to[0])), Math.max(0, Math.min(b.height / k, to[1]))]
  }
  const finish = (): void => {
    if (!drag) return
    setDrag(null)
    const [from, to] = drag
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) * k < 6) return
    const r = around(drag)
    const box = { ...r, w: Math.max(r.w, pen * 2), h: Math.max(r.h, pen * 2) }
    send({ shape, points: drag, color, pen }, onDone(flat ? { kind: shape as 'line', color, width: pen, from, to } : { kind: shape as 'rect', color, width: pen, ...box }))
  }
  return (
    <svg className="surface ink" aria-label="Çizim alanı"
      onPointerDown={(e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); const p = point(e); setDrag([p, p]) }}
      onPointerMove={(e) => { if (drag) flushSync(() => setDrag([drag[0], point(e, drag[0])])) }}
      onPointerCancel={() => setDrag(null)} onPointerUp={finish}>
      {sent.map((s, i) => <Shape key={i} item={s} k={k} />)}
      {drag && <Shape item={{ shape, points: drag, color, pen }} k={k} />}
    </svg>
  )
}

/** Her tıklama bir köşe koyar. Bulut, sürüklenerek dikdörtgen biçiminde de çizilebilir. */
export function PolySurface({ k, shape, color, pen, painted, onDone }: Props & { shape: ClickShape }) {
  const [points, setPoints] = useState<Point[]>([])
  const [at, setAt] = useState<Point | null>(null)
  const [box, setBox] = useState<Point[] | null>(null)
  const [sent, send] = useSent(painted)
  const least = shape === 'polyline' ? 2 : 3
  const near = (a: Point, b: Point): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) * k < 9
  const add = (list: Point[]): void => {
    setPoints([]); setAt(null)
    if (list.length >= least) send({ shape, points: list, color, pen }, onDone({ kind: shape, color, width: pen, points: list }))
  }
  const now = useRef({ points, add })
  now.current = { points, add }
  // Araç değişince yarım kalan şekil, yeterince köşesi varsa eklenir.
  const leave = useRef(() => undefined as void)
  useEffect(() => { leave.current = () => { if (points.length >= least) void onDone({ kind: shape, color, width: pen, points }) } })
  useEffect(() => () => leave.current(), [])
  useEffect(() => {
    if (!points.length) return
    const key = (e: KeyboardEvent): void => {
      const { points, add } = now.current
      if (e.key === 'Escape') setPoints([])
      else if (e.key === 'Enter') add(points)
      else if (e.key === 'Backspace') setPoints(points.slice(0, -1))
      else return
      e.preventDefault(); e.stopPropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [points.length > 0])
  const press = (e: React.PointerEvent<SVGSVGElement>): void => {
    if (e.button) return
    const p = pointAt(e, k)
    if (points.length && near(p, points.at(-1)!)) { add(points); return } // çift tıklama bitirir
    if (points.length >= least && shape !== 'polyline' && near(p, points[0])) { add(points); return }
    if (!points.length && shape === 'cloud') { e.currentTarget.setPointerCapture(e.pointerId); setBox([p, p]) }
    setPoints([...points, p]); setAt(p)
  }
  const release = (): void => {
    if (!box) return
    setBox(null)
    const { x, y, w, h } = around(box)
    if (Math.min(w, h) * k > 12) add([[x, y], [x + w, y], [x + w, y + h], [x, y + h]])
  }
  const live = box && !near(box[0], box[1]) ? (([[a, b], [c, d]]) => [[a, b], [c, b], [c, d], [a, d]] as Point[])(box) : at && points.length ? [...points, at] : points
  return (
    <svg className="surface ink" aria-label="Çizim alanı" onPointerDown={press} onPointerUp={release} onPointerCancel={() => setBox(null)}
      onPointerMove={(e) => { const p = pointAt(e, k); if (box) flushSync(() => setBox([box[0], p])); else if (points.length) setAt(p) }}>
      {sent.map((s, i) => <Shape key={i} item={s} k={k} />)}
      {live.length > 1 && <Shape item={{ shape: live.length > 2 ? shape : 'line', points: live, color, pen }} k={k} />}
      {!box && points.map(([x, y], i) => <circle key={i} cx={x * k} cy={y * k} r={i ? 2.5 : 5} stroke={css(color)} strokeWidth={1.5} />)}
    </svg>
  )
}

export const RUBBER = 6
/** Silgi hareketleri sırayla işlenir; biri sürerken yapılanlar birikir ve birlikte gönderilir. */
export function EraserSurface({ k, painted, onErase }: { k: number; painted: number; onErase(paths: Point[][]): Promise<boolean> }) {
  const [path, setPath] = useState<Point[] | null>(null)
  const [waiting, setWaiting] = useState<Point[][]>([])
  const [shown, setShown] = useState<Point[][]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => setShown([]), [painted])
  useEffect(() => {
    if (busy || !waiting.length) return
    setWaiting([]); setShown((s) => [...s, ...waiting]); setBusy(true)
    void onErase(waiting).then((ok) => { if (!ok) setShown([]); setBusy(false) })
  }, [busy, waiting])
  const size = RUBBER * 2 * k
  return (
    <svg className="surface ink eraser" aria-label="Silgi alanı"
      onPointerDown={(e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); setPath([pointAt(e, k)]) }}
      onPointerMove={(e) => { if (path) { const p = pointAt(e, k); if (Math.hypot(p[0] - path.at(-1)![0], p[1] - path.at(-1)![1]) > 1) flushSync(() => setPath([...path, p])) } }}
      onPointerCancel={() => setPath(null)}
      onPointerUp={() => { if (path) setWaiting((w) => [...w, path]); setPath(null) }}>
      {[...shown, ...waiting, ...(path ? [path] : [])].map((p, i) => <path key={i} d={`M ${p.map((q) => q.join(' ')).join(' L ')} l 0.01 0`} transform={`scale(${k})`} strokeWidth={size / k} />)}
    </svg>
  )
}
