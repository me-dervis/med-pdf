/** Teknik çizim yardımcıları: ölçme, cetvel, ızgara, kılavuz, imleç yeri ve katmanlar. Hiçbiri belgeyi kendiliğinden değiştirmez. */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { crosses, degreesText, lengthOf, locate, MM, real, result, show, UNITS, type Layer, type Measured, type MeasureKind, type PageFacts, type Unit } from '../shared/measure'
import type { Proof } from '../shared/proof'
import type { Point } from '../shared/shapes'
import type { DocState, NewNote } from '../shared/types'
import { Menu, type MenuList } from './AppMenu'
import { Icon, Tool } from './icons'

const api = window.medpdf
export interface Guide { page: number; axis: 'x' | 'y'; at: number }
export interface Tech {
  rulers: boolean; grid: boolean; step: number; snap: boolean; coords: boolean; guides: Guide[]; /** Kılavuzlar silinmeden gizli. */ hidden?: boolean
  measure: MeasureKind | null; per: number; unit: Unit; done: Measured[]
  pages: PageFacts[]
  proof: Proof; boxes: boolean
}
export const NO_PROOF: Proof = { gray: false, plates: [true, true, true, true] }
export const NO_TECH: Tech = { proof: NO_PROOF, boxes: false, rulers: false, grid: false, step: 10, snap: true, coords: false, guides: [], measure: null, per: 1, unit: 'mm', done: [], pages: [] }
type Change = (fn: (t: Tech) => Tech) => void
export const TechContext = createContext<{ tech: Tech; change: Change }>({ tech: NO_TECH, change: () => undefined })

const NEAR = 7
/** Sayfanın içinde duran katman: ızgara, kılavuzlar, ölçüler. */
export function TechLayer({ index, k, width, height }: { index: number; k: number; width: number; height: number }) {
  const { tech, change } = useContext(TechContext)
  const [points, setPoints] = useState<Point[]>([])
  const [at, setAt] = useState<Point | null>(null)
  const [drag, setDrag] = useState<{ i: number; at: number } | null>(null)
  const el = useRef<HTMLDivElement>(null)
  const guides = tech.hidden ? [] : tech.guides.map((g, i) => ({ ...g, i })).filter((g) => g.page === index)
  const measuring = tech.measure
  useEffect(() => { setPoints([]); setAt(null) }, [measuring])
  const live = useRef(points)
  live.current = points
  useEffect(() => {
    if (!measuring) return
    const key = (e: KeyboardEvent): void => {
      if (!live.current.length || (e.target as HTMLElement).matches?.('input, select')) return
      if (e.key === 'Escape') { e.stopImmediatePropagation(); setPoints([]) }
      else if (e.key === 'Enter') { e.preventDefault(); finish(live.current, false) }
      else if (e.key === 'Backspace') { e.preventDefault(); setPoints(live.current.slice(0, -1)) }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [measuring, index])
  const boxes = tech.boxes ? tech.pages[index]?.boxes ?? [] : []
  if (!measuring && !boxes.length && !tech.grid && !guides.length && !tech.done.some((d) => d.page === index)) return null

  const unit = tech.pages[index]?.userUnit ?? 1
  const gap = tech.step / MM / unit * k
  const spot = (e: React.PointerEvent | React.MouseEvent): Point => {
    const b = el.current!.getBoundingClientRect()
    let [x, y] = [Math.min(width, Math.max(0, e.clientX - b.left)), Math.min(height, Math.max(0, e.clientY - b.top))]
    const from = points.at(-1)
    if (e.shiftKey && from) {
      // Shift basılıyken çizgi 45 derecenin katlarına oturur.
      const [dx, dy] = [x - from[0] * k, y - from[1] * k]
      const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
      const far = dx * Math.cos(a) + dy * Math.sin(a)
      return [(from[0] * k + far * Math.cos(a)) / k, (from[1] * k + far * Math.sin(a)) / k]
    }
    const first = points[0]
    if (points.length > 2 && Math.hypot(x - first[0] * k, y - first[1] * k) < NEAR + 3) return first
    if (tech.snap) {
      const known = [...points, ...tech.done.filter((d) => d.page === index).flatMap((d) => d.points)].find(([u, v]) => Math.hypot(u * k - x, v * k - y) < NEAR)
      if (known) return known
      const pull = (v: number, axis: 'x' | 'y'): number => {
        const g = guides.find((q) => q.axis === axis && Math.abs(q.at * k - v) < NEAR)
        if (g) return g.at * k
        const near = Math.round(v / gap) * gap
        return tech.grid && gap > NEAR * 2 && Math.abs(near - v) < NEAR ? near : v
      }
      ;[x, y] = [pull(x, 'x'), pull(y, 'y')]
    }
    return [x / k, y / k]
  }
  const finish = (p: Point[], closed: boolean): void => {
    const clean = p.filter((q, i) => !i || Math.hypot(q[0] - p[i - 1][0], q[1] - p[i - 1][1]) * k > 1)
    setPoints([])
    if (clean.length < (measuring === 'area' ? 3 : 2)) return
    change((t) => ({ ...t, done: [...t.done, { kind: measuring!, page: index, points: clean, closed: closed || measuring === 'area' }] }))
  }
  const press = (e: React.PointerEvent): void => {
    if (e.button) return
    const p = spot(e)
    if (points.length > 2 && p === points[0]) return finish(points, true)
    const next = [...points, p]
    if (measuring === 'distance' && next.length === 2) finish(next, false)
    else setPoints(next)
  }
  const say = (m: Measured): string => result(m, tech.per * unit, tech.unit)
  const path = (p: Point[], closed: boolean): string => `${p.map(([x, y], i) => `${i ? 'L' : 'M'}${x * k} ${y * k}`).join(' ')}${closed ? ' Z' : ''}`
  const middle = (m: Measured): Point => m.kind === 'area'
    ? [m.points.reduce((s, p) => s + p[0], 0) / m.points.length * k, m.points.reduce((s, p) => s + p[1], 0) / m.points.length * k]
    : m.points.length === 2 ? [(m.points[0][0] + m.points[1][0]) / 2 * k, (m.points[0][1] + m.points[1][1]) / 2 * k] : [m.points.at(-1)![0] * k, m.points.at(-1)![1] * k]
  const now = measuring && points.length && at ? { kind: measuring, page: index, points: [...points, at], closed: false } as Measured : null
  const label = (m: Measured, key: string | number, cls = 'measure-label') => { const [x, y] = middle(m); return <span key={key} className={cls} style={{ left: x, top: y }}>{say(m)}</span> }
  return (
    <div className={measuring ? 'tech measuring' : 'tech'} ref={el} style={tech.grid && gap > 3 ? { backgroundSize: `${gap}px ${gap}px`, backgroundImage: 'linear-gradient(to right, #2a7f9b55 1px, transparent 1px), linear-gradient(to bottom, #2a7f9b55 1px, transparent 1px)' } : undefined}
      onPointerDown={measuring ? press : undefined} onPointerMove={measuring ? (e) => setAt(spot(e)) : undefined} onPointerLeave={() => setAt(null)}
      onDoubleClick={measuring ? () => finish(points, false) : undefined}>
      {boxes.map((b) => <span key={b.kind} className={`print-box ${b.kind}`} style={{ left: b.rect.x * k, top: b.rect.y * k, width: b.rect.w * k, height: b.rect.h * k }}>{BOXES[b.kind]}</span>)}
      <svg width={width} height={height}>
        {tech.done.map((m, i) => m.page === index && <g key={i} className="measured"><path d={path(m.points, m.closed)} className={m.kind === 'area' ? 'filled' : ''} />{m.points.map(([x, y], j) => <circle key={j} cx={x * k} cy={y * k} r={3} />)}</g>)}
        {now && <g className="measured now"><path d={path(now.points, false)} className={measuring === 'area' ? 'filled' : ''} />{points.map(([x, y], j) => <circle key={j} cx={x * k} cy={y * k} r={j ? 3 : 5} />)}</g>}
      </svg>
      {tech.done.map((m, i) => m.page === index && label(m, i))}
      {now && !(measuring === 'area' && now.points.length < 3) && label(now, 'now', 'measure-label now')}
      {guides.map((g) => {
        const v = drag?.i === g.i ? drag.at : g.at
        const pos = (e: React.PointerEvent): number => { const b = el.current!.getBoundingClientRect(); return (g.axis === 'x' ? e.clientX - b.left : e.clientY - b.top) / k }
        return <i key={g.i} className={`guide ${g.axis}`} title="Taşımak için sürükle, silmek için çift tıkla" style={g.axis === 'x' ? { left: v * k } : { top: v * k }}
          onPointerDown={(e) => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); setDrag({ i: g.i, at: g.at }) }}
          onPointerMove={(e) => { if (drag?.i === g.i) flushSync(() => setDrag({ i: g.i, at: pos(e) })) }}
          onPointerUp={() => { if (drag) change((t) => ({ ...t, guides: t.guides.map((q, i) => i === drag.i ? { ...q, at: drag.at } : q) })); setDrag(null) }}
          onDoubleClick={(e) => { e.stopPropagation(); change((t) => ({ ...t, guides: t.guides.filter((_, i) => i !== g.i) })) }} />
      })}
    </div>
  )
}

const BAND = 20
/** Kâğıt üzerindeki santimetreyi gösteren cetveller. Cetvelden sayfaya sürüklenince kılavuz bırakılır. */
export function Rulers({ box, page, k }: { box: React.RefObject<HTMLDivElement | null>; page: number; k: number }) {
  const { tech, change } = useContext(TechContext)
  const [mouse, setMouse] = useState<{ page: number; x: number; y: number; cx: number; cy: number } | null>(null)
  const [pull, setPull] = useState<{ axis: 'x' | 'y'; v: number } | null>(null)
  const top = useRef<HTMLCanvasElement>(null)
  const left = useRef<HTMLCanvasElement>(null)
  const [, redraw] = useState(0)
  const on = tech.rulers || tech.coords
  useEffect(() => {
    const el = box.current
    if (!on || !el) return
    const move = (e: PointerEvent): void => {
      const p = (e.target as HTMLElement).closest?.<HTMLElement>('[data-page]')
      const b = p?.getBoundingClientRect()
      setMouse(p && b ? { page: Number(p.dataset.page), x: (e.clientX - b.left) / k, y: (e.clientY - b.top) / k, cx: e.clientX, cy: e.clientY } : null)
    }
    const again = (): void => redraw((n) => n + 1)
    const size = new ResizeObserver(again)
    size.observe(el)
    el.addEventListener('pointermove', move)
    el.addEventListener('scroll', again)
    return () => { size.disconnect(); el.removeEventListener('pointermove', move); el.removeEventListener('scroll', again) }
  }, [on, k])
  const unit = tech.pages[page]?.userUnit ?? 1
  useEffect(() => {
    const el = box.current
    if (!tech.rulers || !el) return
    const b = el.getBoundingClientRect()
    const sheet = el.querySelector(`[data-page="${page}"]`)?.getBoundingClientRect()
    const style = getComputedStyle(document.documentElement)
    const inch = tech.unit === 'inç' || tech.unit === 'ft'
    const big = (inch ? 72 : 10 / MM) / unit * k
    for (const [c, across] of [[top.current, true], [left.current, false]] as const) {
      if (!c) continue
      const long = across ? el.clientWidth : el.clientHeight
      const r = window.devicePixelRatio
      c.width = (across ? long : BAND) * r; c.height = (across ? BAND : long) * r
      c.style.width = `${across ? long : BAND}px`; c.style.height = `${across ? BAND : long}px`
      const g = c.getContext('2d')!
      g.scale(r, r)
      g.fillStyle = style.getPropertyValue('--panel'); g.fillRect(0, 0, long + BAND, long + BAND)
      if (!sheet) continue
      const zero = across ? sheet.left - b.left : sheet.top - b.top
      const end = across ? sheet.width : sheet.height
      g.strokeStyle = g.fillStyle = style.getPropertyValue('--soft'); g.font = '10px sans-serif'; g.lineWidth = 1
      // Rakamlar sıkışmasın diye uzaklaşınca seyrekleşir.
      const every = [1, 2, 5, 10, 20, 50, 100].find((n) => n * big > 34) ?? 200
      const parts = big > 60 ? 10 : big > 18 ? 2 : 1
      for (let i = 0; i * big / parts <= end + 0.5; i++) {
        const v = zero + i * big / parts
        if (v < 0 || v > long) continue
        const whole = i % parts === 0
        const h = whole ? (i / parts) % every ? 7 : BAND : i % parts === parts / 2 ? 6 : 4
        g.beginPath()
        if (across) { g.moveTo(Math.round(v) + .5, BAND); g.lineTo(Math.round(v) + .5, BAND - h) } else { g.moveTo(BAND, Math.round(v) + .5); g.lineTo(BAND - h, Math.round(v) + .5) }
        g.stroke()
        if (whole && !((i / parts) % every)) {
          if (across) g.fillText(String(i / parts), v + 3, 9)
          else { g.save(); g.translate(9, v + 3); g.rotate(Math.PI / 2); g.fillText(String(i / parts), 0, 0); g.restore() }
        }
      }
      if (mouse) {
        g.strokeStyle = style.getPropertyValue('--accent'); g.lineWidth = 2
        const v = across ? mouse.cx - b.left : mouse.cy - b.top
        g.beginPath(); if (across) { g.moveTo(v, 0); g.lineTo(v, BAND) } else { g.moveTo(0, v); g.lineTo(BAND, v) } g.stroke()
      }
    }
  })
  const el = box.current
  if (!on || !el) return null
  const b = el.getBoundingClientRect()
  const drop = (axis: 'x' | 'y') => ({
    onPointerDown: (e: React.PointerEvent) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); setPull({ axis, v: axis === 'x' ? e.clientX : e.clientY }) },
    onPointerMove: (e: React.PointerEvent) => { if (pull) setPull({ axis, v: axis === 'x' ? e.clientX : e.clientY }) },
    onPointerCancel: () => setPull(null),
    onPointerUp: (e: React.PointerEvent) => {
      setPull(null)
      const p = document.elementsFromPoint(e.clientX, e.clientY).map((q) => q.closest<HTMLElement>('[data-page]')).find(Boolean)
      if (!p) return
      const s = p.getBoundingClientRect()
      change((t) => ({ ...t, hidden: false, guides: [...t.guides, { page: Number(p.dataset.page), axis, at: (axis === 'x' ? e.clientX - s.left : e.clientY - s.top) / k }] }))
    }
  })
  const facts = mouse && tech.pages[mouse.page]
  const place = facts?.regions.map((r) => locate(r, mouse!.x, mouse!.y)).find(Boolean)
  const length = (v: number): string => show(real(v * (facts?.userUnit ?? 1), tech.per, tech.unit), tech.unit)
  return (
    <>
      {tech.rulers && <>
        <canvas ref={top} className="ruler" aria-hidden style={{ left: b.left, top: b.top, cursor: 's-resize' }} {...drop('y')} />
        <canvas ref={left} className="ruler" aria-hidden style={{ left: b.left, top: b.top, cursor: 'e-resize' }} {...drop('x')} />
        <i className="ruler-corner" style={{ left: b.left, top: b.top }} />
        {pull && <i className={`guide ${pull.axis} pulled`} style={pull.axis === 'x' ? { left: pull.v, top: b.top, height: el.clientHeight } : { top: pull.v, left: b.left, width: el.clientWidth }} />}
      </>}
      {tech.coords && mouse && <output className="cursor-place" style={{ left: b.left + (tech.rulers ? 32 : 12), top: b.top + el.clientHeight - 42 }}>
        Sayfa {mouse.page + 1}: sağa {length(mouse.x)}, aşağı {length(mouse.y)}{place ? `. ${degreesText(place)}` : ''}</output>}
    </>
  )
}

const KINDS: [MeasureKind, string, string][] = [['distance', 'Mesafe', 'İki noktaya tıkla'], ['perimeter', 'Çevre', 'Köşelere tıkla, bitirmek için çift tıkla'], ['area', 'Alan', 'Köşelere tıkla, ilk köşeye dönünce biter']]
export function MeasureBar({ page, onNotes, onCopy, onClose }: { page: number; onNotes(n: NewNote[]): void; onCopy(text: string): void; onClose(): void }) {
  const { tech, change } = useContext(TechContext)
  const [truth, setTruth] = useState('')
  const last = tech.done.at(-1)
  const own = tech.pages[page]
  const factor = (m: Measured): number => tech.per * (tech.pages[m.page]?.userUnit ?? 1)
  const text = (m: Measured): string => result(m, factor(m), tech.unit)
  const bad = last?.kind === 'area' && crosses(last.points)
  const known = Number(truth.replace(',', '.'))
  return (
    <div className="measure-bar" role="group" aria-label="Ölçme">
      <div className="measure-row">
        {KINDS.map(([id, name, hint]) => <button key={id} type="button" className="button" title={hint} aria-pressed={tech.measure === id} onClick={() => change((t) => ({ ...t, measure: id }))}>{name}</button>)}
        <label>Ölçek 1:<input type="number" min={0.0001} step="any" value={tech.per} onChange={(e) => { const n = Number(e.target.value); if (n > 0) change((t) => ({ ...t, per: n })) }} /></label>
        <label>Birim<select value={tech.unit} onChange={(e) => change((t) => ({ ...t, unit: e.target.value as Unit }))}>{Object.keys(UNITS).map((u) => <option key={u}>{u}</option>)}</select></label>
        <Tool icon="close" label="Ölçmeyi kapat" onClick={onClose} />
      </div>
      <div className="measure-row">
        <output>{last ? text(last) : KINDS.find(([id]) => id === tech.measure)?.[2]}{bad && <em> Kenarlar kesişiyor; alan yanlış olabilir.</em>}</output>
        {last && last.kind !== 'area' && <form onSubmit={(e) => {
          e.preventDefault()
          const paper = lengthOf(last.points, last.closed) * MM * (tech.pages[last.page]?.userUnit ?? 1)
          if (known > 0 && paper > 0) { change((t) => ({ ...t, per: Number((known * UNITS[t.unit] / paper).toPrecision(6)) })); setTruth('') }
        }}><label title="Uzunluğunu bildiğin bir yeri ölç, gerçeğini yaz; ölçek buna göre ayarlanır">Gerçeği<input inputMode="decimal" value={truth} onChange={(e) => setTruth(e.target.value)} placeholder={tech.unit} /></label>
          <button className="button" disabled={!(known > 0)}>Ölçeği ayarla</button></form>}
        {own?.per && own.unit && (own.per !== tech.per || own.unit !== tech.unit) && <button type="button" className="button" onClick={() => change((t) => ({ ...t, per: own.per!, unit: own.unit! }))}>Belgedeki ölçek: 1:{own.per.toLocaleString('tr-TR')}</button>}
        {last && <>
          <button type="button" className="button" onClick={() => onCopy(tech.done.map((m) => `${m.page + 1}\t${KINDS.find(([id]) => id === m.kind)![1]}\t${text(m)}`).join('\n'))}>Kopyala</button>
          <button type="button" className="button" onClick={() => {
            onNotes(tech.done.flatMap((m): NewNote[] => {
              const [x, y] = [Math.max(...m.points.map((p) => p[0])), Math.min(...m.points.map((p) => p[1]))]
              const [color, t] = [[176, 40, 30] as [number, number, number], text(m)]
              const shape: NewNote = m.points.length === 2 ? { page: m.page, color, kind: 'line', from: m.points[0], to: m.points[1], width: 1.2, text: t } : { page: m.page, color, kind: m.closed ? 'polygon' : 'polyline', points: m.points, width: 1.2, text: t }
              return [shape, { page: m.page, color, kind: 'text', x: x + 4, y: Math.max(2, y - 4), width: 220, text: t, size: 9 }]
            }))
            change((t) => ({ ...t, done: [] }))
          }}>Not olarak ekle</button>
          <button type="button" className="button" onClick={() => change((t) => ({ ...t, done: [] }))}>Temizle</button>
        </>}
      </div>
    </div>
  )
}

/** Sayfanın ekranda görünen bölümünün ortası, sayfa birimiyle. */
function middleOf(page: number, axis: 'x' | 'y', width: number): number | null {
  const p = document.querySelector<HTMLElement>(`.center [data-page="${page}"]`)
  if (!p) return null
  const s = p.getBoundingClientRect()
  let box = p.parentElement
  while (box && box.scrollHeight <= box.clientHeight && box.scrollWidth <= box.clientWidth) box = box.parentElement
  const b = (box ?? document.documentElement).getBoundingClientRect()
  const [from, to] = axis === 'x' ? [Math.max(s.left, b.left) - s.left, Math.min(s.right, b.right) - s.left] : [Math.max(s.top, b.top) - s.top, Math.min(s.bottom, b.bottom) - s.top]
  return (to > from ? (from + to) / 2 : (axis === 'x' ? s.width : s.height) / 2) / (s.width / width)
}
/** PDF Düzenle açıkken üst şeritte duran cetvel düğmesi; oku küçük menüyü açar. */
export function RulerButton({ page, width, onMore }: { page: number; width: number; onMore(): void }) {
  const { tech, change } = useContext(TechContext)
  const [at, setAt] = useState<{ right: number; top: number } | null>(null)
  const root = useRef<HTMLSpanElement>(null)
  const arrow = useRef<HTMLButtonElement>(null)
  const open = !!at
  useEffect(() => {
    if (!open) return
    root.current!.querySelector<HTMLElement>('[role=menu] button:enabled')?.focus()
    const away = (e: Event): void => { if (!root.current?.contains(e.target as Node)) setAt(null) }
    const leave = (): void => setAt(null)
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('blur', leave)
    window.addEventListener('resize', leave)
    return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('blur', leave); window.removeEventListener('resize', leave) }
  }, [open])
  const close = (): void => { setAt(null); arrow.current?.focus() }
  const add = (axis: 'x' | 'y') => (): void => { const v = middleOf(page, axis, width); if (v !== null) change((t) => ({ ...t, hidden: false, guides: [...t.guides, { page, axis, at: v }] })) }
  const list: MenuList = [
    { label: 'Cetvel', many: true, checked: tech.rulers, run: () => change((t) => ({ ...t, rulers: !t.rulers })) },
    { label: 'Izgara', many: true, checked: tech.grid, run: () => change((t) => ({ ...t, grid: !t.grid })) },
    { label: 'Kılavuzları göster', many: true, checked: !tech.hidden && tech.guides.length > 0, disabled: !tech.guides.length, run: () => change((t) => ({ ...t, hidden: !t.hidden })) },
    null,
    { label: 'Dikey kılavuz ekle', run: add('x') }, { label: 'Yatay kılavuz ekle', run: add('y') },
    { label: 'Kılavuzları sil', disabled: !tech.guides.length, run: () => change((t) => ({ ...t, guides: [] })) },
    null, { label: 'Ayrıntılı ayarlar', run: onMore }]
  return (
    <span className="split" ref={root}>
      <Tool icon="ruler" label="Cetvel" active={tech.rulers} onClick={() => change((t) => ({ ...t, rulers: !t.rulers }))} />
      <button ref={arrow} type="button" className="split-arrow" aria-haspopup="menu" aria-expanded={open} aria-label="Cetvel, ızgara ve kılavuz seçenekleri" title="Cetvel, ızgara ve kılavuz seçenekleri"
        onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setAt(open ? null : { right: window.innerWidth - b.right, top: b.bottom + 5 }) }}><Icon name="down" /></button>
      {at && <span className="split-menu" style={at}><Menu name="Cetvel, ızgara ve kılavuz" list={list} onDone={close} onBack={close} /></span>}
    </span>
  )
}

export function GuidePanel({ page, onClose }: { page: number; onClose(): void }) {
  const { tech, change } = useContext(TechContext)
  const [axis, setAxis] = useState<'x' | 'y'>('x')
  const [at, setAt] = useState('20')
  const check = (key: 'rulers' | 'grid' | 'snap' | 'coords', label: string) => <label className="check"><input type="checkbox" checked={tech[key]} onChange={(e) => { const on = e.target.checked; change((t) => ({ ...t, [key]: on })) }} />{label}</label>
  const mm = Number(at.replace(',', '.'))
  return (
    <aside className="side-panel" aria-label="Cetvel ve ızgara">
      <header><h2>Cetvel ve ızgara</h2><Tool icon="close" label="Paneli kapat" onClick={onClose} /></header>
      {check('rulers', 'Cetvel')}{check('coords', 'İmlecin yeri')}{check('grid', 'Izgara')}
      <label className="line">Izgara aralığı (mm)<input type="number" min={1} max={500} value={tech.step} onChange={(e) => { const n = Number(e.target.value); if (n >= 1) change((t) => ({ ...t, step: n })) }} /></label>
      {check('snap', 'Ölçerken ızgaraya ve kılavuza tutun')}
      <form onSubmit={(e) => { e.preventDefault(); if (mm >= 0) change((t) => ({ ...t, hidden: false, guides: [...t.guides, { page, axis, at: mm / MM / (t.pages[page]?.userUnit ?? 1) }] })) }}>
        <label className="line">Kılavuz<select value={axis} onChange={(e) => setAxis(e.target.value as 'x')}><option value="x">Dikey, soldan</option><option value="y">Yatay, üstten</option></select></label>
        <label className="line">Uzaklık (mm)<input inputMode="decimal" value={at} onChange={(e) => setAt(e.target.value)} /></label>
        <button className="button" disabled={!(mm >= 0)}>Bu sayfaya ekle</button>
        <button type="button" className="button" disabled={!tech.guides.length} onClick={() => change((t) => ({ ...t, guides: [] }))}>Kılavuzları sil</button>
      </form>
      <p>Cetvelin üstünden sayfaya sürükleyerek de kılavuz bırakabilirsin. Bunlar yalnızca ekrandadır, belgeye yazılmaz.</p>
    </aside>
  )
}

const BOXES = { crop: 'Görünen alan', bleed: 'Taşma', trim: 'Kesim', art: 'İçerik' }
export function ProofPanel({ page, onClose }: { page: number; onClose(): void }) {
  const { tech, change } = useContext(TechContext)
  const { gray, plates } = tech.proof
  const set = (proof: Proof): void => change((t) => ({ ...t, proof }))
  const own = tech.pages[page]?.boxes ?? []
  return (
    <aside className="side-panel" aria-label="Baskı önizleme">
      <header><h2>Baskı önizleme</h2><Tool icon="close" label="Paneli kapat" onClick={onClose} /></header>
      <label className="check"><input type="checkbox" checked={gray} onChange={(e) => set({ gray: e.target.checked, plates })} />Gri tonlu</label>
      <div className="layer-list" role="group" aria-label="Mürekkepler">{['Camgöbeği (C)', 'Macenta (M)', 'Sarı (Y)', 'Siyah (K)'].map((n, i) => <label key={n} className="check"><input type="checkbox" disabled={gray} checked={plates[i]} onChange={(e) => set({ gray, plates: plates.map((v, j) => j === i ? e.target.checked : v) as Proof['plates'] })} />{n}</label>)}</div>
      <label className="check"><input type="checkbox" checked={tech.boxes} onChange={(e) => { const on = e.target.checked; change((t) => ({ ...t, boxes: on })) }} />Baskı sınırlarını göster</label>
      {tech.boxes && !own.length && <p>Bu sayfada yazılı baskı sınırı yok.</p>}
      <p>Mürekkepler ekrandaki renkten yaklaşık hesaplanır; matbaanın renk profili kullanılmaz. Belge değişmez.</p>
    </aside>
  )
}

type Clip = Awaited<ReturnType<typeof api.media>>[number]
export function MediaPanel({ doc, onGo, onSave, onClose }: { doc: DocState; onGo(page: number): void; onSave(index: number): void; onClose(): void }) {
  const [list, setList] = useState<Clip[] | null>(null)
  const [error, setError] = useState('')
  const [now, setNow] = useState<{ index: number; url: string } | null>(null)
  useEffect(() => {
    let live = true
    setNow(null)
    api.media(doc.id).then((l) => { if (live) setList(l) }, (e: Error) => { if (live) setError(e.message) })
    return () => { live = false }
  }, [doc.id, doc.revision])
  useEffect(() => () => { if (now) URL.revokeObjectURL(now.url) }, [now])
  const play = (index: number): void => {
    setError('')
    api.media(doc.id, index).then((l) => setNow({ index, url: URL.createObjectURL(new Blob([l[index].data as Uint8Array<ArrayBuffer>], { type: l[index].type })) }), (e: Error) => setError(e.message))
  }
  const cannot = (): void => { setNow(null); setError('Bu biçim burada oynatılamıyor. Kaydedip başka bir oynatıcıyla açabilirsin.') }
  const clip = now && list?.[now.index]
  return (
    <aside className="side-panel wide" aria-label="Ses ve video">
      <header><h2>Ses ve video</h2><Tool icon="close" label="Paneli kapat" onClick={onClose} /></header>
      {clip && (clip.type.startsWith('audio/') ? <audio key={now.url} src={now.url} controls autoPlay onError={cannot} /> : <video key={now.url} src={now.url} controls autoPlay onError={cannot} />)}
      {error && <p role="alert">{error}</p>}
      {!list ? !error && <p>Aranıyor</p> : !list.length ? <p>Bu belgede ses ya da video yok.</p> : <ul className="media-list">{list.map((m, i) => (
        <li key={i}><button type="button" className="media-name" title="Sayfasına git" onClick={() => onGo(m.page)}>{m.name}<small>Sayfa {m.page + 1}, {Math.max(1, Math.round(m.size / 1024)).toLocaleString('tr-TR')} KB</small></button>
          {/^(audio|video)\//.test(m.type) && <button type="button" className="button" onClick={() => play(i)}>Oynat</button>}<button type="button" className="button" onClick={() => onSave(i)}>Kaydet</button></li>))}</ul>}
    </aside>
  )
}

export function LayerPanel({ doc, busy, onSet, onClose }: { doc: DocState; busy: boolean; onSet(on: boolean[]): void; onClose(): void }) {
  const [layers, setLayers] = useState<Layer[] | null>(null)
  const [error, setError] = useState('')
  // İşlem sürerken liste istenmez, istenmiş olan da yok sayılır: geç gelen eski liste, yeni tıklanan kutuyu geri çevirmesin.
  useEffect(() => {
    if (busy) return
    let live = true
    api.drawing(doc.id).then((d) => { if (live) setLayers(d.layers) }, (e: Error) => { if (live) setError(e.message) })
    return () => { live = false }
  }, [doc.id, doc.revision, busy])
  const all = useMemo(() => layers?.map((l) => l.on) ?? [], [layers])
  return (
    <aside className="side-panel" aria-label="Katmanlar">
      <header><h2>Katmanlar</h2><Tool icon="close" label="Paneli kapat" onClick={onClose} /></header>
      {error ? <p role="alert">{error}</p> : !layers ? <p>Katmanlar okunuyor</p> : !layers.length ? <p>Bu belgede katman yok.</p> : <>
        <div className="layer-list">{layers.map((l) => <label key={l.index} className="check"><input type="checkbox" checked={l.on} disabled={busy || l.locked} onChange={(e) => { const on = e.target.checked; setLayers(layers.map((q) => q.index === l.index ? { ...q, on } : q)); onSet(all.map((v, i) => i === l.index ? on : v)) }} />{l.name}{l.locked && ' (kilitli)'}</label>)}</div>
        <p>Seçim belgeye yazılır; kaydedersen dosya böyle açılır.</p>
      </>}
    </aside>
  )
}
