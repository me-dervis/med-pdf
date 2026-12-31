import { useEffect, useRef, useState } from 'react'
import type { DocState, Edit, NoteItem, OutlineItem } from '../shared/types'
import { draw } from './draw'
import { arrowKeys, Icon, Tool } from './icons'
import { KIND_ICONS, KIND_NAMES } from './Marks'
import { paint } from './Viewer'
import { ToolList } from './ToolList'
import type { ToolSpec } from '../shared/tools'

interface Props {
  doc: DocState
  page: number
  busy: boolean
  onGo(page: number): void
  onEdit(e: Edit): void
  onInsert(at: number): void
  onNote(n: NoteItem): void
  onNameBookmark(path: number[] | null, title: string): void
  favourites: string[]
  onTool(t: ToolSpec): void
  onAllTools(): void
}
const TAB = 'medpdf-yan-panel'
type TabName = 'tools' | 'pages' | 'outline' | 'notes'

export function Sidebar({ doc, page, busy, onGo, onEdit, onInsert, onNote, onNameBookmark, favourites, onTool, onAllTools }: Props) {
  const [tab, choose] = useState<TabName>(() => { const t = localStorage.getItem(TAB); return t === 'pages' || t === 'outline' || t === 'notes' ? t : 'tools' })
  const setTab = (t: TabName): void => { localStorage.setItem(TAB, t); choose(t) }
  const [selected, setSelected] = useState<number[]>([])
  const [drop, setDrop] = useState<number | null>(null)
  /** Sürüklenen küçük resim. Tarayıcının kendi sürüklemesi Mac penceresinde çalışmadığı için fareyle izlenir. */
  const dragged = useRef<{ from: number; x: number; y: number; at: number | null; on: boolean; timer: number } | null>(null)
  const moved = useRef(false)
  const count = doc.info.pages.length
  useEffect(() => setSelected([]), [doc.id, count])

  const target = selected.length ? selected : [page]
  const what = target.length > 1 ? `${target.length} sayfayı` : `${target[0] + 1}. sayfayı`

  const shift = (by: number): void => { const to = target[0] + by; onEdit({ type: 'move', from: target[0], to }); setSelected([to]) }

  const pick = (i: number, e: React.MouseEvent): void => {
    if (e.shiftKey) {
      const from = selected.at(-1) ?? page
      setSelected(Array.from({ length: Math.abs(i - from) + 1 }, (_, n) => Math.min(i, from) + n))
    } else if (e.ctrlKey || e.metaKey) setSelected(selected.includes(i) ? selected.filter((x) => x !== i) : [...selected, i])
    else { setSelected([i]); onGo(i) }
  }

  const track = (e: React.PointerEvent<HTMLLIElement>): void => {
    const d = dragged.current
    if (!d) return
    if (!(e.buttons & 1)) return letGo(false)
    if (!d.on && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return
    d.x = e.clientX; d.y = e.clientY
    const list = e.currentTarget.parentElement!
    const look = (): void => { const li = document.elementFromPoint(d.x, d.y)?.closest<HTMLElement>('.thumbs li'); d.at = li ? Number(li.dataset.at) : null; setDrop(d.at) }
    if (!d.on) {
      d.on = moved.current = true
      e.currentTarget.setPointerCapture(e.pointerId)
      // Listenin ucuna gelince sayfalar kayar.
      d.timer = window.setInterval(() => { const r = list.getBoundingClientRect(), by = d.y < r.top + 36 ? -14 : d.y > r.bottom - 36 ? 14 : 0; if (by) { list.scrollTop += by; look() } }, 30)
    }
    look()
  }
  const letGo = (put: boolean): void => {
    const d = dragged.current
    dragged.current = null
    if (!d) return
    clearInterval(d.timer)
    setDrop(null)
    if (put && d.on && d.at !== null && d.at !== d.from) onEdit({ type: 'move', from: d.from, to: d.at })
  }
  useEffect(() => () => clearInterval(dragged.current?.timer), [])

  return (
    <aside className="sidebar">
      <div className="segments" role="tablist" aria-label="Yan panel" onKeyDown={arrowKeys}>
        <button role="tab" aria-selected={tab === 'tools'} onClick={() => setTab('tools')}>Araçlar</button>
        <button role="tab" aria-selected={tab === 'pages'} onClick={() => setTab('pages')}>Sayfalar</button>
        <button role="tab" aria-selected={tab === 'outline'} onClick={() => setTab('outline')}>Yer imleri</button>
        <button role="tab" aria-selected={tab === 'notes'} onClick={() => setTab('notes')}>Notlar</button>
      </div>
      {tab === 'tools' ? <ToolList favourites={favourites} onPick={onTool} onAll={onAllTools} /> : tab === 'pages' ? (
        <>
          <div className="page-tools">
            <Tool icon="rotateLeft" label={`${what} sola döndür`} disabled={busy} onClick={() => onEdit({ type: 'rotate', pages: target, by: -90 })} />
            <Tool icon="rotateRight" label={`${what} sağa döndür`} disabled={busy} onClick={() => onEdit({ type: 'rotate', pages: target, by: 90 })} />
            <Tool icon="add" label={`${Math.max(...target) + 1}. sayfadan sonra PDF ekle`} disabled={busy} onClick={() => onInsert(Math.max(...target) + 1)} />
            <Tool icon="up" label={`${what} öne al`} disabled={busy || target.length > 1 || target[0] === 0} onClick={() => shift(-1)} />
            <Tool icon="down" label={`${what} arkaya al`} disabled={busy || target.length > 1 || target[0] + 1 >= count} onClick={() => shift(1)} />
            <Tool icon="trash" label={`${what} sil`} disabled={busy || target.length >= count} onClick={() => onEdit({ type: 'delete', pages: target })} />
          </div>
          <ol className={drop === null ? 'thumbs' : 'thumbs moving'}>
            {doc.info.pages.map((p, i) => (
              <li key={i} data-at={i} className={drop === i ? 'drop' : ''} onDragStart={(e) => e.preventDefault()}
                onPointerDown={(e) => { moved.current = false; if (!e.button && !busy && e.pointerType !== 'touch') dragged.current = { from: i, x: e.clientX, y: e.clientY, at: null, on: false, timer: 0 } }}
                onPointerMove={(e) => track(e)} onPointerUp={() => letGo(true)} onPointerCancel={() => letGo(false)}
                onClickCapture={(e) => { if (moved.current) { moved.current = false; e.preventDefault(); e.stopPropagation() } }}>
                <button className="thumb" aria-label={`Sayfa ${i + 1}`} aria-current={page === i} aria-pressed={selected.includes(i)}
                  onClick={(e) => pick(i, e)}>
                  <Thumb doc={doc} index={i} ratio={p.height / p.width} />
                  <span>{i + 1}</span>
                </button>
              </li>
            ))}
          </ol>
        </>
      ) : tab === 'notes' ? <Notes doc={doc} onNote={onNote} /> : <>
        <div className="page-tools"><Tool icon="add" label="Bulunduğun yere yer imi ekle" disabled={busy} onClick={() => onNameBookmark(null, `Sayfa ${page + 1}`)} /></div>
        {doc.info.outline.length ? <Outline items={doc.info.outline} path={[]} busy={busy} onGo={onGo} onName={onNameBookmark} onEdit={onEdit} /> : <p className="empty">Bu belgede yer imi yok. Artı düğmesiyle bulunduğun yere ekleyebilirsin.</p>}
      </>}
    </aside>
  )
}

function Notes({ doc, onNote }: { doc: DocState; onNote(n: NoteItem): void }) {
  const [list, setList] = useState<NoteItem[] | null>(null)
  useEffect(() => {
    let live = true
    window.medpdf.notes(doc.id).then((l) => { if (live) setList(threaded(l)) }, () => { if (live) setList([]) })
    return () => { live = false }
  }, [doc.id, doc.revision])
  if (!list) return <p className="empty">Notlar aranıyor</p>
  if (!list.length) return <p className="empty">Bu belgede not yok. Sayfanın yanındaki araç çubuğundan ekleyebilirsin.</p>
  return (
    <ul className="note-list">
      {list.map((n) => (
        <li key={`${n.page}-${n.index}`} className={n.replyTo === null ? undefined : 'reply'}>
          <button onClick={() => onNote(n)}><Icon name={KIND_ICONS[n.kind]} /><span>{n.text || KIND_NAMES[n.kind]}<small>Sayfa {n.page + 1}{n.author && `, ${n.author}`}</small></span></button>
        </li>
      ))}
    </ul>
  )
}

/** Yanıtlar, bağlı oldukları notun hemen altına gelir. */
function threaded(all: NoteItem[]): NoteItem[] {
  const under = (n: NoteItem, deep: number): NoteItem[] => [n, ...(deep > 8 ? [] : all.filter((r) => r.page === n.page && r.replyTo === n.index).flatMap((r) => under(r, deep + 1)))]
  return all.filter((n) => n.replyTo === null).flatMap((n) => under(n, 0))
}

function Thumb({ doc, index, ratio }: { doc: DocState; index: number; ratio: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: '300px' })
    io.observe(canvas.current!)
    return () => io.disconnect()
  }, [])
  const w = ratio > 1.3 ? 104 : Math.min(148, 136 / ratio)
  useEffect(() => {
    if (!visible) return
    let stop = (): void => undefined
    const scale = (w * window.devicePixelRatio) / doc.info.pages[index].width
    const t = setTimeout(() => {
      stop = draw(doc.id, index, scale, () => 2, (b) => { if (canvas.current) paint(canvas.current, b) })
    }, 150)
    return () => { stop(); clearTimeout(t) }
  }, [visible, doc.id, doc.revision, index, w])
  return <canvas ref={canvas} style={{ width: w, height: w * ratio }} />
}

function Outline({ items, path, busy, onGo, onName, onEdit }: { items: OutlineItem[]; path: number[]; busy: boolean; onGo(p: number): void; onName: Props['onNameBookmark']; onEdit: Props['onEdit'] }) {
  return (
    <ul className="outline">
      {items.map((o, i) => (
        <li key={i}>
          <div><button disabled={o.page === null} onClick={() => onGo(o.page!)}>{o.title}</button>
            <span className="outline-tools">
              <Tool icon="edit" label={`${o.title}: adını değiştir`} disabled={busy} onClick={() => onName([...path, i], o.title)} />
              <Tool icon="trash" label={`${o.title}: yer imini sil`} disabled={busy} onClick={() => onEdit({ type: 'bookmark', op: 'delete', path: [...path, i] })} />
            </span></div>
          {o.children.length > 0 && <Outline items={o.children} path={[...path, i]} {...{ busy, onGo, onName, onEdit }} />}
        </li>
      ))}
    </ul>
  )
}
