import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DocState } from '../shared/types'
import { Icon, type IconName } from './icons'
import { colorsFor, hasPen, PENS, pickTool, TOOLS, type Marking, type SendEdit } from './Marks'

interface Item { icon: IconName; label: string; tool?: Marking['tool']; run?(): void }
interface Props {
  value: Marking
  doc: DocState
  busy: boolean
  onChange(m: Marking): void
  onEdit: SendEdit
  onSign(): void
  onFind(): void
  onAttach(): void
  onHide(): void
}
const PLACE = 'medpdf-arac-cubugu'
const START = { x: 11, y: 14 }
const saved = (): { x: number; y: number } => {
  try { const p = JSON.parse(localStorage.getItem(PLACE) ?? ''); return Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : START } catch { return START }
}
const tools = (...names: Marking['tool'][]): Item[] => names.map((n) => { const [tool, icon, label] = TOOLS.find(([t]) => t === n)!; return { tool, icon, label } })
const GROUPS: { name: string; items: Item[] }[] = [
  { name: 'Seçim araçları', items: [{ tool: null, icon: 'cursor', label: 'Seç' }, { tool: 'hand', icon: 'hand', label: 'Sayfayı kaydır' }] },
  { name: 'Not araçları', items: tools('comment', 'replace', 'insert', 'textNote', 'file') },
  { name: 'İşaretleme araçları', items: tools('highlight', 'underline', 'strikeout') },
  { name: 'Çizim araçları', items: tools('ink', 'line', 'arrow', 'rect', 'oval', 'callout', 'polygon', 'cloud', 'polyline', 'stamp') },
  { name: 'Yazma ve form işaretleri', items: tools('text', 'cross', 'check', 'dot', 'ring', 'strike') }
]

const DRAWING = 3

/** Yanda açılan liste. Aşağı sığmıyorsa yukarı kayar. */
function Flyout({ name, children }: { name: string; children: React.ReactNode }) {
  const el = useRef<HTMLDivElement>(null)
  const [up, setUp] = useState(0)
  useLayoutEffect(() => {
    const room = el.current!.closest('.quickbar')!.parentElement!.getBoundingClientRect()
    setUp(Math.max(0, el.current!.getBoundingClientRect().bottom - room.bottom + 6))
  }, [])
  return <div ref={el} className="flyout" role="group" aria-label={name} style={{ top: -up }}>{children}</div>
}

/** Sayfanın yanında duran, sürüklenebilen araç çubuğu. Her düğme kendi grubunda son kullanılan aracı açar. */
export function QuickBar({ value, doc, busy, onChange, onEdit, onSign, onFind, onAttach, onHide }: Props) {
  const [at, setAt] = useState(saved)
  const [open, setOpen] = useState<number | 'more' | 'color' | 'pen' | null>(null)
  const [tall, setTall] = useState(0)
  const [last, setLast] = useState(() => GROUPS.map(() => 0))
  const bar = useRef<HTMLDivElement>(null)
  const grip = useRef<{ x: number; y: number } | null>(null)
  useLayoutEffect(() => setTall(bar.current!.offsetHeight)) // düğme sayısı araca göre değişir

  /** Açılır liste kapanınca odak onu açan düğmede kalır. */
  const shut = (): void => {
    if (document.activeElement?.closest('.flyout')) document.activeElement.closest('.slot')?.querySelector<HTMLElement>(':scope > button')?.focus()
    setOpen(null)
  }
  useEffect(() => {
    if (open === null) return
    const away = (e: PointerEvent): void => { if (!bar.current?.contains(e.target as Node)) setOpen(null) }
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); shut() } }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', key, true) }
  }, [open])

  const move = (x: number, y: number): void => {
    const el = bar.current!
    const room = el.parentElement!
    const next = { x: Math.max(4, Math.min(x, room.clientWidth - el.offsetWidth - 4)), y: Math.max(4, Math.min(y, room.clientHeight - el.offsetHeight - 4)) }
    setAt(next)
    localStorage.setItem(PLACE, JSON.stringify(next))
  }
  const choose = (group: number, i: number): boolean => {
    setLast((l) => l.map((v, g) => g === group ? i : v))
    return pickTool(value, GROUPS[group].items[i].tool!, doc, onChange, onEdit)
  }
  const press = (g: number): void => {
    const many = GROUPS[g].items.length > 1
    setOpen(choose(g, last[g]) && many && open !== g ? g : null)
  }
  const more: Item[] = [
    { icon: 'search', label: 'Belgede ara', run: onFind },
    { icon: 'clip', label: 'Dosya iliştir', run: onAttach },
    { icon: 'close', label: 'Çubuğu gizle', run: onHide }
  ]
  const flyout = (name: string, items: Item[], onPick: (i: number) => void, active: Marking['tool'] | undefined): React.ReactNode => (
    <Flyout name={name}>
      {items.map((x, i) => (
        <button key={x.label} aria-pressed={x.run ? undefined : x.tool === active} disabled={x.icon === 'clip' && busy} onClick={() => { shut(); onPick(i) }}><Icon name={x.icon} />{x.label}</button>
      ))}
    </Flyout>
  )
  const right = bar.current && at.x > bar.current.parentElement!.clientWidth / 2
  const { tool } = value
  const marker = tool && tool !== 'hand' && tool !== 'eraser' ? tool : null
  const drawing = tool === 'eraser' || GROUPS[DRAWING].items.some((x) => x.tool === tool)
  const toggle = (what: 'more' | 'color' | 'pen'): void => setOpen(open === what ? null : what)
  return (
    <div ref={bar} className={right ? 'quickbar flip' : 'quickbar'} role="toolbar" aria-orientation="vertical" aria-label="Hızlı araçlar"
      style={{ left: `clamp(4px, ${at.x}px, calc(100% - 52px))`, top: `clamp(4px, ${at.y}px, calc(100% - ${tall + 4}px))` }} onMouseDown={(e) => e.preventDefault()}>
      <button className="grip" aria-label="Çubuğu taşı" title="Çubuğu taşı"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); const b = bar.current!; grip.current = { x: e.clientX - b.offsetLeft, y: e.clientY - b.offsetTop }; setOpen(null) }}
        onPointerMove={(e) => { if (grip.current) move(e.clientX - grip.current.x, e.clientY - grip.current.y) }}
        onPointerUp={() => { grip.current = null }} onPointerCancel={() => { grip.current = null }}
        onKeyDown={(e) => {
          const d = ({ ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] } as Record<string, number[]>)[e.key]
          if (d) { e.preventDefault(); move(bar.current!.offsetLeft + d[0], bar.current!.offsetTop + d[1]) }
        }} />
      {GROUPS.map(({ name, items }, g) => {
        const now = items.findIndex((x) => x.tool === value.tool)
        const shown = items[now < 0 ? last[g] : now]
        return (
          <span className="slot" key={name}>
            <button className={items.length > 1 ? 'tool many' : 'tool'} title={shown.label} aria-label={shown.label} aria-pressed={now >= 0}
              aria-expanded={items.length > 1 ? open === g : undefined} onClick={() => press(g)}><Icon name={shown.icon} /></button>
            {open === g && flyout(name, items, (i) => choose(g, i), value.tool)}
          </span>
        )
      })}
      <button className="tool" title="İmza ekle" aria-label="İmza ekle" disabled={busy} onClick={onSign}><Icon name="sign" /></button>
      {(marker || drawing) && <hr />}
      {drawing && <button className="tool" title="Silgi" aria-label="Silgi" aria-pressed={tool === 'eraser'}
        onClick={() => { setOpen(null); pickTool(value, tool === 'eraser' ? GROUPS[DRAWING].items[last[DRAWING]].tool! : 'eraser', doc, onChange, onEdit) }}><Icon name="eraser" /></button>}
      {marker && <button className="tool" title={value.keep ? 'Araç açık kalıyor' : 'Araç bir kez kullanılınca bırakılıyor'} aria-label="Aracı açık tut" aria-pressed={value.keep}
        onClick={() => onChange({ ...value, keep: !value.keep })}><Icon name="pin" /></button>}
      {marker && <span className="slot">
        <button className="tool" title="Renk" aria-label="Renk" aria-expanded={open === 'color'} onClick={() => toggle('color')}><i className="ink-dot" style={{ background: `rgb(${value.colors[marker].join(' ')})` }} /></button>
        {open === 'color' && <Flyout name="Renk">{colorsFor(marker).map(([name, c]) => (
          <button key={name} aria-pressed={String(value.colors[marker]) === String(c)} onClick={() => { shut(); onChange({ ...value, colors: { ...value.colors, [marker]: c } }) }}><i className="ink-dot" style={{ background: `rgb(${c.join(' ')})` }} />{name}</button>
        ))}</Flyout>}
      </span>}
      {hasPen(tool) && <span className="slot">
        <button className="tool" title="Çizgi kalınlığı" aria-label="Çizgi kalınlığı" aria-expanded={open === 'pen'} onClick={() => toggle('pen')}><Icon name="weight" /></button>
        {open === 'pen' && <Flyout name="Çizgi kalınlığı">{PENS.map(([n, name]) => (
          <button key={n} aria-pressed={value.pen === n} onClick={() => { shut(); onChange({ ...value, pen: n }) }}><i className="pen-line" style={{ height: n + 0.5 }} />{name}</button>
        ))}</Flyout>}
      </span>}
      {(marker || drawing) && <hr />}
      <span className="slot">
        <button className="tool" title="Diğer" aria-label="Diğer" aria-expanded={open === 'more'} onClick={() => toggle('more')}><Icon name="more" /></button>
        {open === 'more' && flyout('Diğer', more, (i) => more[i].run!(), undefined)}
      </span>
    </div>
  )
}
