/** Sayfanın üstündeki not araçları, notlar ve doldurulabilir form alanları. Ölçüler sayfa noktasıdır; `k` ekrana çevirir. */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { Color, DocState, Edit, Field, NewNote, Note, NoteKind, PageMarks, Rect, TextRun } from '../shared/types'
import { around, type Point } from '../shared/shapes'
import { EraserSurface, PolySurface, RUBBER, ShapeSurface, type ClickShape, type Draft, type DragShape } from './DrawSurfaces'
import { Icon, type IconName } from './icons'

/** `seen`, yapılan işin hangi sürüme bakılarak yapıldığıdır. İş belgeye geçtiyse doğru döner. */
export type SendEdit = (e: Edit, seen: number, warning?: string) => Promise<boolean>
const CALCULATED = 'Bu formda kendiliğinden hesaplanan alanlar var. Bir bölümünü MED-PDF hesaplayamıyor; toplamları kontrol et.'
type Tick = 'cross' | 'check' | 'dot'
type PointTool = 'comment' | 'insert' | 'textNote' | 'callout' | 'file' | 'text' | 'stamp' | Tick
export type MarkTool = 'highlight' | 'underline' | 'strikeout' | 'replace' | 'ink' | DragShape | ClickShape | PointTool
/** `keep` kapalıysa araç bir kez kullanılınca bırakılır. */
export interface Marking { tool: MarkTool | 'hand' | 'eraser' | null; colors: Record<MarkTool, Color>; pen: number; size: number; tick: number; stamp: string; custom: string; dated: boolean; keep: boolean }

const YELLOW: Color = [255, 213, 0], GREEN: Color = [120, 214, 110], SKY: Color = [120, 200, 255], PINK: Color = [255, 160, 200]
const BLACK: Color = [20, 20, 20], BLUE: Color = [22, 72, 180], RED: Color = [196, 28, 28], PINE: Color = [18, 110, 62]
const LIGHT: [string, Color][] = [['Sarı', YELLOW], ['Yeşil', GREEN], ['Mavi', SKY], ['Pembe', PINK]]
const DARK: [string, Color][] = [['Siyah', BLACK], ['Mavi', BLUE], ['Kırmızı', RED], ['Yeşil', PINE]]
const STAMPS = ['ONAYLANDI', 'REDDEDİLDİ', 'TASLAK', 'GİZLİ', 'ÖDENDİ', 'KOPYA', 'ASLI GİBİDİR']
const OWN = 'kendi'
export const FIRST_MARKING: Marking = {
  tool: null, colors: { highlight: YELLOW, underline: RED, strikeout: RED, ink: BLUE, line: RED, arrow: RED, rect: RED, oval: RED, comment: YELLOW, text: BLACK, stamp: RED,
    replace: BLUE, insert: BLUE, textNote: BLUE, callout: RED, file: BLUE, polygon: RED, polyline: RED, cloud: RED, cross: BLACK, check: BLACK, dot: BLACK, ring: BLACK, strike: BLACK },
  pen: 2, size: 12, tick: 14, keep: true, stamp: STAMPS[0], custom: '', dated: true
}
const among = <T extends string>(...list: T[]) => (t: Marking['tool']): t is T & MarkTool => (list as unknown[]).includes(t)
const isDrag = among<DragShape>('line', 'arrow', 'rect', 'oval', 'ring', 'strike')
const isClick = among<ClickShape>('polygon', 'polyline', 'cloud')
const isTick = among<Tick>('cross', 'check', 'dot')
const isPoint = among<PointTool>('comment', 'insert', 'textNote', 'callout', 'file', 'text', 'stamp', 'cross', 'check', 'dot')
const isTyped = among('text', 'textNote', 'callout')
export const hasPen = (t: Marking['tool']): boolean => t === 'ink' || isDrag(t) || isClick(t)
export const TOOLS: [MarkTool, IconName, string, string][] = [
  ['highlight', 'marker', 'Vurgula', 'Vurgulanacak yazıyı seç'],
  ['underline', 'underline', 'Altını çiz', 'Altı çizilecek yazıyı seç'],
  ['strikeout', 'strike', 'Üstünü çiz', 'Üstü çizilecek yazıyı seç'],
  ['ink', 'pen', 'Serbest çizim', 'Sayfanın üzerine çiz'],
  ['line', 'line', 'Çizgi', 'Sürükleyerek çiz, düz olması için Shift’e bas'],
  ['arrow', 'arrow', 'Ok', 'Okun ucuna doğru sürükle, düz olması için Shift’e bas'],
  ['rect', 'rect', 'Dikdörtgen', 'Sürükleyerek çiz, kare için Shift’e bas'],
  ['oval', 'oval', 'Oval', 'Sürükleyerek çiz, daire için Shift’e bas'],
  ['callout', 'callout', 'Metin açıklaması', 'Gösterilecek yerden yazının duracağı yere sürükle'],
  ['polygon', 'polygon', 'Çokgen', 'Köşelere tıkla, bitirmek için ilk köşeye tıkla ya da Enter’a bas'],
  ['cloud', 'cloud', 'Bulut', 'Sürükle ya da köşelere tıkla, bitirmek için Enter’a bas'],
  ['polyline', 'polyline', 'Bağlı çizgiler', 'Köşelere tıkla, bitirmek için çift tıkla ya da Enter’a bas'],
  ['replace', 'replace', 'Seçili metni değiştir', 'Değişecek yazıyı seç'],
  ['insert', 'insert', 'Araya metin ekle', 'Eklemenin yapılacağı harflerin arasına tıkla'],
  ['textNote', 'textNote', 'Metin yorumu', 'Yorum kutusunun duracağı yere tıkla'],
  ['file', 'clip', 'Dosya iliştir', 'Ataç simgesinin duracağı yere tıkla'],
  ['cross', 'close', 'Çarpı işareti', 'İşaretin konacağı yere tıkla'],
  ['check', 'check', 'Onay işareti', 'İşaretin konacağı yere tıkla'],
  ['dot', 'dot', 'Nokta', 'Noktanın konacağı yere tıkla'],
  ['ring', 'ring', 'Daire içine al', 'Daire içine alınacak yerin üzerinden sürükle'],
  ['strike', 'strikeLine', 'Üstüne çizgi çek', 'Çizgiyi sürükleyerek çek, düz olması için Shift’e bas'],
  ['comment', 'note', 'Yapışkan not', 'Notun duracağı yere tıkla'],
  ['text', 'textBox', 'Metin yaz', 'Yazının başlayacağı yere tıkla'],
  ['stamp', 'stamp', 'Damga', 'Damganın basılacağı yere tıkla']
]
export const KIND_NAMES: Record<NoteKind, string> = { highlight: 'Vurgu', underline: 'Altı çizili', strikeout: 'Üstü çizili', ink: 'Çizim', comment: 'Yapışkan not', text: 'Metin', stamp: 'Damga', shape: 'Şekil', caret: 'Metin düzeltme', file: 'İliştirilmiş dosya', tick: 'Form işareti' }
export const KIND_ICONS: Record<NoteKind, IconName> = { highlight: 'marker', underline: 'underline', strikeout: 'strike', ink: 'pen', comment: 'note', text: 'textBox', stamp: 'stamp', shape: 'pen', caret: 'insert', file: 'clip', tick: 'check' }
type TextMark = 'highlight' | 'underline' | 'strikeout'
const isTextMark = among<TextMark>('highlight', 'underline', 'strikeout')
const css = (c: Color): string => `rgb(${c.join(' ')})`

const stampText = (m: Marking): string => {
  const title = (m.stamp === OWN ? m.custom.trim().toLocaleUpperCase('tr') : m.stamp)
  return title && m.dated ? `${title}\n${new Date().toLocaleDateString('tr')}` : title
}

// --- araç seçimi ve ayarları

/** Aracı seçer. Yazı önceden seçildiyse işaret doğrudan ona uygulanır ve araç açılmaz; o zaman yanlış döner. */
export function pickTool(value: Marking, tool: Marking['tool'], doc: DocState, onChange: (m: Marking) => void, onEdit: SendEdit): boolean {
  // Düğmeler odağı almadığı için, yazılmakta olan metin araç değişmeden önce burada sayfaya eklenir.
  const typing = document.activeElement as HTMLElement | null
  if (typing?.closest('.marks')) typing.blur()
  if (isTextMark(tool)) {
    const notes = selectionNotes(document, doc, tool, value.colors[tool])
    if (notes.length) { getSelection()?.removeAllRanges(); void onEdit({ type: 'notes', notes }, doc.revision); return false }
  }
  onChange({ ...value, tool })
  return true
}

/** Aracın seçilebilecek renkleri. */
export const colorsFor = (tool: MarkTool): [string, Color][] => tool === 'highlight' || tool === 'comment' ? LIGHT : DARK
export const PENS: [number, string][] = [[1, 'İnce'], [2, 'Orta'], [5, 'Kalın']]

export function MarkOptions({ value, onChange }: { value: Marking; onChange(m: Marking): void }) {
  const { tool } = value
  if (!tool || tool === 'hand') return null
  return (
    <div className="placing mark-options" role="group" aria-label="Araç ayarları">
      {isTyped(tool) && <select aria-label="Yazı boyu" value={value.size} onChange={(e) => onChange({ ...value, size: Number(e.target.value) })}>
        {[8, 10, 12, 14, 18, 24, 36].map((n) => <option key={n} value={n}>{n} punto</option>)}</select>}
      {isTick(tool) && <select aria-label="İşaret boyu" value={value.tick} onChange={(e) => onChange({ ...value, tick: Number(e.target.value) })}>
        <option value={10}>Küçük</option><option value={14}>Orta</option><option value={22}>Büyük</option></select>}
      {tool === 'stamp' && <>
        <select aria-label="Damga yazısı" value={value.stamp} onChange={(e) => onChange({ ...value, stamp: e.target.value })}>
          {STAMPS.map((s) => <option key={s}>{s}</option>)}<option value={OWN}>Kendi yazım</option></select>
        {value.stamp === OWN && <input autoFocus aria-label="Kendi damga yazın" placeholder="Damga yazısı" maxLength={40} value={value.custom} onChange={(e) => onChange({ ...value, custom: e.target.value })} />}
        <label className="check"><input type="checkbox" checked={value.dated} onChange={(e) => onChange({ ...value, dated: e.target.checked })} />Tarih ekle</label>
      </>}
      <span className="mark-hint" role="status">{tool === 'eraser' ? 'Serbest çizimin silinecek yerinin üzerinden geç' : TOOLS.find(([t]) => t === tool)?.[3]}</span>
      <button className="button" onClick={() => onChange({ ...value, tool: null })}>Bitir</button>
    </div>
  )
}

// --- seçili yazıyı işaretleme

/** Metin katmanındaki satırların motordan gelen hali; seçimin yeri buradan hesaplanır. */
export const RUNS = new WeakMap<Element, TextRun[]>()

function selectionNotes(root: ParentNode, doc: DocState, kind: TextMark, color: Color): NewNote[] {
  const s = getSelection()
  if (!s || s.isCollapsed || !s.rangeCount) return []
  const range = s.getRangeAt(0)
  const notes: NewNote[] = []
  for (const el of root.querySelectorAll<HTMLElement>('.page')) {
    if (!range.intersectsNode(el)) continue
    const page = Number(el.dataset.page)
    const at = el.getBoundingClientRect()
    const k = at.width / doc.info.pages[page].width
    const rects: Rect[] = []
    const layer = el.querySelector('.text')!
    const runs = RUNS.get(layer) ?? []
    ;[...layer.children].forEach((span, i) => {
      const run = runs[i]
      if (!run || !range.intersectsNode(span)) return
      const part = document.createRange()
      part.selectNodeContents(span)
      if (span.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset)
      if (span.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset)
      const before = document.createRange()
      before.selectNodeContents(span)
      before.setEnd(part.startContainer, part.startOffset)
      // Seçimin ucundaki boşluklar işaretlenmez.
      const picked = part.toString().slice(0, Math.max(0, run.text.length - before.toString().length))
      if (!picked.trim()) return
      const from = before.toString().length + picked.length - picked.trimStart().length
      const to = from + picked.trim().length
      if (run.edges) { rects.push({ x: run.x + run.edges[from], y: run.y, w: run.edges[to] - run.edges[from], h: run.h }); return }
      const b = part.getBoundingClientRect()
      if (b.width > 0) rects.push({ x: (b.left - at.left) / k, y: (b.top - at.top) / k, w: b.width / k, h: b.height / k })
    })
    if (rects.length) notes.push({ page, kind, color, rects })
  }
  return notes
}

type Struck = Extract<NewNote, { rects: Rect[] }>
/** Vurgulama açıkken seçim bitince uygulanır; çift tıklamanın ikinci tıklaması beklenir. Metin değiştirmede yeni yazı sorulacağı için seçilen yer döner. */
export function useTextMarking(box: RefObject<HTMLElement | null>, doc: DocState, marking: Marking | null, onEdit: SendEdit): [Struck[], () => void] {
  const [picked, setPicked] = useState<Struck[]>([])
  const now = useRef({ doc, marking, onEdit })
  now.current = { doc, marking, onEdit }
  const kind = marking?.tool ?? null
  useEffect(() => {
    if (!isTextMark(kind) && kind !== 'replace') return
    let t: ReturnType<typeof setTimeout> | undefined
    const down = (): void => { clearTimeout(t); t = undefined }
    const apply = (): void => {
      down()
      const { doc, marking, onEdit } = now.current
      if (!box.current || !marking) return
      const notes = selectionNotes(box.current, doc, kind === 'replace' ? 'strikeout' : kind, marking.colors[kind]) as Struck[]
      if (!notes.length) return
      getSelection()?.removeAllRanges()
      if (kind === 'replace') setPicked(notes)
      else void onEdit({ type: 'notes', notes }, doc.revision)
    }
    const up = (): void => { clearTimeout(t); t = setTimeout(apply, 260) }
    window.addEventListener('pointerdown', down)
    window.addEventListener('pointerup', up)
    if (kind === 'replace') apply() // yazı önceden seçilmiş olabilir
    return () => { if (t && kind !== 'replace') apply(); clearTimeout(t); setPicked([]); window.removeEventListener('pointerdown', down); window.removeEventListener('pointerup', up) }
  }, [kind])
  return [picked, () => setPicked([])]
}

// --- sayfa katmanı

interface LayerProps { doc: DocState; index: number; k: number; width: number; height: number; painted: number; marking: Marking | null; opened: { index: number; at: number } | null; onEdit: SendEdit; picked: Struck[]; onPicked(): void; onFile(key: string): void }
const NONE: PageMarks = { notes: [], fields: [] }
const inside = (r: Rect, x: number, y: number): boolean => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h

export function MarkLayer({ doc, index, k, width, height, painted, marking, opened, onEdit, picked, onPicked, onFile }: LayerProps) {
  /** Belgeye yazılmakta olan çizgi sayısı. */
  const drawing = useRef(0)
  const [{ marks, revision }, setMarks] = useState({ marks: NONE, revision: -1 })
  const [selected, setSelected] = useState<number | null>(null)
  const layer = useRef<HTMLDivElement>(null)
  const tool = marking?.tool ?? null

  useEffect(() => {
    let live = true
    const t = setTimeout(() => {
      window.medpdf.marks(doc.id, index).then((m) => { if (live) setMarks({ marks: m, revision: doc.revision }) }, () => { if (live) setMarks({ marks: NONE, revision: doc.revision }) })
    }, 60)
    return () => { live = false; clearTimeout(t) }
  }, [doc.id, doc.revision, index])
  // Yanıt seçilirse kartı, bağlı olduğu not açar.
  useEffect(() => { if (opened) setSelected(opened.index) }, [opened])
  useEffect(() => { const to = marks.notes.find((n) => n.index === selected)?.replyTo; if (to != null) setSelected(to) }, [selected, marks])
  useEffect(() => { if (tool) setSelected(null) }, [tool])

  // Vurgu ve çizimler yazı seçimini engellemesin diye tıklama sayfadan dinlenir.
  useEffect(() => {
    const page = layer.current!.parentElement!
    const click = (e: MouseEvent): void => {
      if (tool || (e.target as HTMLElement).closest('.marks')) return
      const b = page.getBoundingClientRect()
      const [x, y] = [(e.clientX - b.left) / k, (e.clientY - b.top) / k]
      const hit = getSelection()?.isCollapsed === false ? undefined : marks.notes.filter((n) => n.replyTo === null && inside(n.rect, x, y)).sort((a, b) => a.rect.w * a.rect.h - b.rect.w * b.rect.h)[0]
      setSelected(hit?.index ?? null)
    }
    page.addEventListener('click', click)
    return () => page.removeEventListener('click', click)
  }, [tool, marks, k])
  useEffect(() => {
    if (selected === null) return
    const outside = (e: PointerEvent): void => { if (!layer.current?.parentElement?.contains(e.target as Node)) setSelected(null) }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [selected])

  const add = (n: Draft): Promise<boolean> => onEdit({ type: 'notes', notes: [{ ...n, page: index } as NewNote] }, doc.revision)
  const send = (e: Edit): Promise<boolean> => onEdit(e, revision)
  const remove = (n: Note): void => { setSelected(null); void send({ type: 'noteDelete', page: index, index: n.index }) }
  const note = marks.notes.find((n) => n.index === selected)
  return (
    <div className="marks" ref={layer}>
      {!tool && marks.fields.map((f) => <FieldBox key={f.index} field={f} page={index} k={k} fresh={painted} onSet={(value) => onEdit({ type: 'field', page: index, index: f.index, value }, revision, marks.fields.some((x) => x.calculated) ? CALCULATED : undefined)} />)}
      {!tool && marks.notes.filter((n) => n.replyTo === null).map((n) => <NoteBox key={n.index} note={n} k={k} page={{ w: width / k, h: height / k }} on={n.index === selected}
        onSelect={() => setSelected(n.index)} onRemove={() => remove(n)} onMove={(x, y) => send({ type: 'noteMove', page: index, index: n.index, x, y })} />)}
      {note && !tool && <NoteCard key={note.index} note={note} replies={thread(marks.notes, note.index)} onReply={(text) => send({ type: 'reply', page: index, index: note.index, text })} k={k} width={width} height={height} onClose={() => setSelected(null)} onRemove={() => remove(note)}
        onFile={note.kind === 'file' && revision === doc.revision ? () => onFile(`p:${index}:${note.index}`) : undefined}
        onSave={async (text) => { if (await send({ type: 'noteText', page: index, index: note.index, text })) setSelected(null) }} />}
      {marking && tool === 'ink' && <InkSurface k={k} color={marking.colors.ink} pen={marking.pen} painted={painted}
        onDone={(strokes) => { drawing.current++; return onEdit({ type: 'notes', notes: [{ page: index, kind: 'ink', color: marking.colors.ink, width: marking.pen, strokes }] }, doc.revision).finally(() => { drawing.current-- }) }} />}
      {marking && isDrag(tool) && <ShapeSurface {...{ k, painted }} shape={tool} color={marking.colors[tool]} pen={marking.pen} onDone={add} />}
      {marking && isClick(tool) && <PolySurface key={tool} {...{ k, painted }} shape={tool} color={marking.colors[tool]} pen={marking.pen} onDone={add} />}
      {tool === 'eraser' && <EraserSurface {...{ k, painted }} onErase={async (paths) => {
        // Henüz işlenen çizgi listede görünmez; o sırada silgi atlanmaz. Notlar güncelse, çizime hiç değmeyen hareket boşuna gönderilmez.
        const near = (r: Rect): boolean => paths.some((p) => { const a = around(p, RUBBER); return a.x < r.x + r.w && r.x < a.x + a.w && a.y < r.y + r.h && r.y < a.y + a.h })
        if (!drawing.current && revision === doc.revision && !marks.notes.some((n) => n.kind === 'ink' && near(n.rect))) return false
        return onEdit({ type: 'erase', page: index, paths, radius: RUBBER }, doc.revision)
      }} />}
      {marking && isPoint(tool) && <PointSurface key={tool} {...{ tool, marking, k, width, height }} layer={layer} onAdd={add}
        onAttach={(x, y) => void onEdit({ type: 'attachNote', page: index, x, y, color: marking.colors.file }, doc.revision)} />}
      {tool === 'replace' && picked[0]?.page === index && <>
        <svg className="surface ink still">{picked[0].rects.map((r, i) => <path key={i} d={`M ${r.x * k} ${(r.y + r.h / 2) * k} h ${r.w * k}`} stroke={css(picked[0].color)} strokeWidth={1.5 * k} />)}</svg>
        <Compose x={picked[0].rects.at(-1)!.x * k} y={Math.max(...picked[0].rects.map((r) => r.y + r.h)) * k + 8} {...{ width, height }} hint="Yerine geçecek metni yaz" onCancel={onPicked}
          onAdd={async (text) => { const [first, ...rest] = picked; if (await onEdit({ type: 'notes', notes: [{ page: index, kind: 'replace', color: first.color, rects: first.rects, text }, ...rest] }, doc.revision)) onPicked() }} />
      </>}
    </div>
  )
}

function NoteBox({ note, k, page, on, onSelect, onRemove, onMove }: {
  note: Note; k: number; page: { w: number; h: number }; on: boolean; onSelect(): void; onRemove(): void; onMove(x: number, y: number): Promise<boolean>
}) {
  const from = useRef<{ x: number; y: number } | null>(null)
  const [by, setBy] = useState<{ x: number; y: number } | null>(null)
  const { rect } = note
  useEffect(() => setBy(null), [rect.x, rect.y])
  const x = Math.max(0, Math.min(page.w - rect.w, rect.x + (by?.x ?? 0)))
  const y = Math.max(0, Math.min(page.h - rect.h, rect.y + (by?.y ?? 0)))
  const drag = note.movable && {
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); from.current = { x: e.clientX, y: e.clientY } },
    onPointerMove: (e: React.PointerEvent) => {
      if (!from.current) return
      const d = { x: (e.clientX - from.current.x) / k, y: (e.clientY - from.current.y) / k }
      if (by || Math.hypot(d.x, d.y) * k > 4) flushSync(() => setBy(d))
    },
    onPointerCancel: () => { from.current = null; setBy(null) },
    onPointerUp: () => { from.current = null; if (by) void onMove(x, y).then((ok) => { if (!ok) setBy(null) }) }
  }
  return (
    <button className={`note${on ? ' on' : ''}${note.movable ? ' movable' : ''}${by ? ' moving' : ''}`} aria-label={`${KIND_NAMES[note.kind]}${note.text ? `: ${note.text}` : ''}`} title={note.text || KIND_NAMES[note.kind]}
      style={{ left: x * k - 3, top: y * k - 3, width: rect.w * k + 6, height: rect.h * k + 6 }}
      onClick={() => { if (!by) onSelect() }} onKeyDown={(e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); onRemove() } }} {...drag} />
  )
}

const CARD = 264
/** Nota verilen yanıtlar ve yanıtların yanıtları, sırayla. */
const thread = (all: Note[], to: number, deep = 0): Note[] => deep > 8 ? [] : all.filter((n) => n.replyTo === to).flatMap((n) => [n, ...thread(all, n.index, deep + 1)])
/** Notun günü, bu bilgisayarın saatiyle. Saat dilimi yazılmamışsa olduğu gibi gösterilir. */
export function noteDay(time: string): string {
  const m = /^D:(\d{4})(\d\d)(\d\d)(?:(\d\d)(\d\d))?(?:\d\d)?(Z|[+-]\d\d)?'?(\d\d)?/.exec(time)
  if (!m) return ''
  if (!m[4] || !m[6]) return `${m[3]}.${m[2]}.${m[1]}`
  const shift = m[6] === 'Z' ? 0 : Number(`${m[6][0]}1`) * (Number(m[6].slice(1)) * 60 + Number(m[7] ?? 0))
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5] - shift))
  return [d.getDate(), d.getMonth() + 1].map((x) => String(x).padStart(2, '0')).join('.') + `.${d.getFullYear()}`
}
const about = (n: Note): string => { return [n.author, noteDay(n.time)].filter(Boolean).join(', ') }
function NoteCard({ note, replies, onReply, k, width, height, onClose, onRemove, onSave, onFile }: { onFile?(): void; replies: Note[]; onReply(text: string): Promise<boolean>; note: Note; k: number; width: number; height: number; onClose(): void; onRemove(): void; onSave(text: string): Promise<void> }) {
  const [text, setText] = useState(note.text)
  const el = useRef<HTMLFormElement>(null)
  const [tall, setTall] = useState(0)
  useLayoutEffect(() => setTall(el.current!.offsetHeight), [replies.length])
  const below = (note.rect.y + note.rect.h) * k + 10
  const top = below + tall > height && note.rect.y * k - tall - 10 > 0 ? note.rect.y * k - tall - 10 : below
  const [answer, setAnswer] = useState<string | null>(null)
  return (
    <form className="note-card" ref={el} aria-label="Not" style={{ left: Math.max(0, Math.min(note.rect.x * k, width - CARD)), top, width: CARD }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.currentTarget.requestSubmit() } }}
      onSubmit={(e) => { e.preventDefault(); if (answer !== null) { if (answer.trim()) void onReply(answer).then((ok) => { if (ok) setAnswer(null) }) } else if (text === note.text) onClose(); else void onSave(text) }}>
      <header><Icon name={KIND_ICONS[note.kind]} /><span><strong>{KIND_NAMES[note.kind]}</strong>{about(note) && <small>{about(note)}</small>}</span></header>
      {note.editable ? <textarea autoFocus aria-label="Not yazısı" placeholder="Not ekle" rows={3} value={text} onChange={(e) => setText(e.target.value)} />
        : note.text && <p>{note.text}</p>}
      {replies.length > 0 && <ul className="replies">{replies.map((r) => <li key={r.index}><small>{about(r) || 'Yanıt'}</small>{r.text}</li>)}</ul>}
      {answer !== null && <textarea autoFocus aria-label="Yanıt" placeholder="Yanıtını yaz" rows={2} value={answer} onChange={(e) => setAnswer(e.target.value)} />}
      <div className="actions">
        <button type="button" className="button quiet" autoFocus={!note.editable} onClick={onRemove}><Icon name="trash" />Sil</button>
        {onFile && <button type="button" className="button primary" onClick={onFile}>Aç</button>}
        {answer === null && <button type="button" className="button" onClick={() => setAnswer('')}>Yanıtla</button>}
        {answer !== null ? <button className="button primary" disabled={!answer.trim()}>Yanıtı ekle</button> : note.editable && <button className="button primary" disabled={note.kind === 'text' && !text.trim()}>Kaydet</button>}
      </div>
    </form>
  )
}

/** Art arda çizilen çizgiler, kalem bir saniye durunca tek not olur. */
function InkSurface({ k, color, pen, painted, onDone }: { k: number; color: Color; pen: number; painted: number; onDone(s: [number, number][][]): Promise<boolean> }) {
  const [strokes, setStrokes] = useState<[number, number][][]>([])
  const [sent, setSent] = useState<{ strokes: [number, number][][]; style: { color: Color; pen: number } }[]>([])
  const live = useRef<[number, number][][]>([])
  const drawing = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const done = useRef(onDone)
  const flush = useRef(() => undefined as void)
  flush.current = () => {
    clearTimeout(timer.current)
    const all = live.current
    if (!all.length) return
    live.current = []
    setStrokes([])
    const item = { strokes: all, style: { color, pen } }
    setSent((s) => [...s, item])
    void done.current(all).then((ok) => { if (!ok) setSent((s) => s.filter((x) => x !== item)) })
  }
  // Renk ya da araç değişince bekleyen çizgi eski ayarıyla eklenir.
  useEffect(() => { done.current = onDone })
  useEffect(() => () => flush.current(), [])
  const style = `${color}${pen}`
  const last = useRef({ style, flush: flush.current })
  useLayoutEffect(() => { if (last.current.style !== style) last.current.flush(); last.current = { style, flush: flush.current } })
  useEffect(() => setSent([]), [painted])
  const point = (e: React.PointerEvent): [number, number] => { const b = e.currentTarget.getBoundingClientRect(); return [Math.max(0, Math.min(b.width, e.clientX - b.left)) / k, Math.max(0, Math.min(b.height, e.clientY - b.top)) / k] }
  const path = (s: [number, number][]): string => s.map(([x, y], i) => `${i ? 'L' : 'M'}${x * k} ${y * k}`).join('')
  return (
    <svg className="surface ink" aria-label="Çizim alanı"
      onPointerDown={(e) => { if (e.button) return; clearTimeout(timer.current); e.currentTarget.setPointerCapture(e.pointerId); drawing.current = true; live.current = [...live.current, [point(e)]]; setStrokes(live.current) }}
      onPointerMove={(e) => {
        if (!drawing.current) return
        const s = live.current.at(-1)!
        const p = point(e)
        if (Math.hypot(p[0] - s.at(-1)![0], p[1] - s.at(-1)![1]) < 0.7) return
        live.current = [...live.current.slice(0, -1), [...s, p]]
        setStrokes(live.current)
      }}
      onPointerUp={() => {
        if (!drawing.current) return
        drawing.current = false
        const s = live.current.at(-1)!
        if (s.length === 1) s.push([s[0][0] + 0.1, s[0][1]]) // tek dokunuş nokta olur
        timer.current = setTimeout(() => flush.current(), 1000)
      }}
      onPointerCancel={() => { drawing.current = false; live.current = live.current.slice(0, -1); setStrokes(live.current) }}>
      {[...sent, { strokes, style: { color, pen } }].map((g, i) => <path key={i} d={g.strokes.map(path).join('')} stroke={css(g.style.color)} strokeWidth={g.style.pen * k} />)}
    </svg>
  )
}

const PLACE = { comment: 'Notunu yaz', insert: 'Eklenecek metni yaz' }
function Compose({ x, y, width, height, hint, onAdd, onCancel }: { x: number; y: number; width: number; height: number; hint: string; onAdd(text: string): Promise<void>; onCancel(): void }) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  // Eklenemezse kart açık kalır; yazı kaybolmaz.
  const finish = async (): Promise<void> => { if (!text.trim() || sending) return; setSending(true); await onAdd(text); setSending(false) }
  return (
    <form className="note-card" aria-label="Yeni not" style={{ left: Math.max(0, Math.min(x, width - CARD)), top: Math.min(y, Math.max(0, height - 190)), width: CARD }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel() } if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void finish() } }}
      onSubmit={(e) => { e.preventDefault(); void finish() }}>
      <textarea autoFocus aria-label="Not yazısı" placeholder={hint} rows={3} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="actions">
        <button type="button" className="button quiet" onClick={onCancel}>Vazgeç</button>
        <button className="button primary" disabled={!text.trim() || sending}>Ekle</button>
      </div>
    </form>
  )
}

/** Tıklanan yere en yakın harf arası; yakında yazı yoksa tıklanan yerin kendisi. */
function gap(runs: TextRun[], x: number, y: number): { x: number; y: number; h: number } {
  let best = { x, y: y - 9, h: 12, far: 14 }
  for (const r of runs) {
    if (y < r.y - 3 || y > r.y + r.h + 3) continue
    for (const e of r.edges ?? [0, r.w]) if (Math.abs(r.x + e - x) < best.far) best = { x: r.x + e, y: r.y, h: r.h, far: Math.abs(r.x + e - x) }
  }
  return best
}

function PointSurface({ tool, marking, k, width, height, layer, onAdd, onAttach }: { tool: PointTool; marking: Marking; k: number; width: number; height: number; layer: RefObject<HTMLElement | null>; onAdd(n: Draft): Promise<boolean>; onAttach(x: number, y: number): void }) {
  const [at, setAt] = useState<{ x: number; y: number; h?: number; tip?: Point } | null>(null)
  const [drag, setDrag] = useState<{ from: Point; to: Point } | null>(null)
  const [text, setText] = useState('')
  const sending = useRef(false)
  const color = marking.colors[tool]
  const page = { w: width / k, h: height / k }
  const { size } = marking
  const framed = tool === 'textNote' || tool === 'callout'
  const wide = (x: number): number => Math.max(size * 4, Math.min(framed ? 180 : Infinity, page.w - x - 12))
  const top = (y: number): number => Math.max(0, y - size * 0.8)

  const place = (x: number, y: number, tip?: Point): void => {
    if (isTick(tool)) { void onAdd({ kind: tool, color, x: x - marking.tick / 2, y: y - marking.tick / 2, size: marking.tick }); return }
    if (tool === 'file') { onAttach(Math.max(0, Math.min(x - 9, page.w - 18)), Math.max(0, Math.min(y - 9, page.h - 18))); return }
    if (tool !== 'stamp') {
      if (at) return
      setText('')
      setAt(tool === 'insert' ? gap(RUNS.get(layer.current!.parentElement!.querySelector('.text')!) ?? [], x, y) : { x, y, tip })
      return
    }
    const label = stampText(marking)
    if (!label) return
    const w = Math.max(...label.split('\n').map((l) => l.length)) * 15 + 28
    void onAdd({ kind: 'stamp', color, text: label, x: Math.max(4, Math.min(x - w / 2, page.w - w - 4)), y: Math.max(4, Math.min(y - 25, page.h - 54)) })
  }
  const finish = async (): Promise<void> => {
    if (!at || sending.current) return
    if (!text.trim()) { setAt(null); return }
    sending.current = true
    const ok = await onAdd({ kind: 'text', color, text, size, x: at.x, y: top(at.y), width: wide(at.x), boxed: framed, tip: at.tip })
    sending.current = false
    if (ok) setAt(null) // olmadıysa yazı kaybolmaz, düzeltilebilir
  }
  const point = (e: React.PointerEvent): Point => { const b = e.currentTarget.getBoundingClientRect(); return [Math.max(0, Math.min(b.width, e.clientX - b.left)) / k, Math.max(0, Math.min(b.height, e.clientY - b.top)) / k] }
  const pull = tool === 'callout' && {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => { if (e.button || at) return; e.currentTarget.setPointerCapture(e.pointerId); const p = point(e); setDrag({ from: p, to: p }) },
    onPointerMove: (e: React.PointerEvent) => { if (drag) { const to = point(e); flushSync(() => setDrag({ ...drag, to })) } },
    onPointerCancel: () => setDrag(null),
    onPointerUp: () => {
      if (!drag) return
      setDrag(null)
      const { from, to } = drag
      // Yalnızca tıklandıysa kutu, gösterilen yerin sağ altına konur. Sola çekilirse kutu bırakılan yerin solunda durur.
      const [x, y] = Math.hypot(to[0] - from[0], to[1] - from[1]) * k < 12 ? [from[0] + 40, from[1] + 40] : to[0] < from[0] ? [to[0] - 120, to[1]] : to
      place(Math.max(4, Math.min(x, page.w - size * 4 - 12)), Math.min(y, page.h - size * 2), from)
    }
  }
  const line = drag ? [drag.from, drag.to] : at?.tip ? [at.tip, [at.x, at.y] as Point] : null
  return (
    <>
      <div className={`surface ${tool}`} role="button" tabIndex={0} aria-label={`${TOOLS.find(([t]) => t === tool)![2]}: bu sayfaya ekle`}
        onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); place(page.w / 3, page.h / 3, tool === 'callout' ? [page.w / 3 - 40, page.h / 3 - 40] : undefined) } }}
        onClick={(e) => { if (pull) return; const b = e.currentTarget.getBoundingClientRect(); place((e.clientX - b.left) / k, (e.clientY - b.top) / k) }} {...pull} />
      {line && <svg className="surface ink still"><path d={`M ${line.map((p) => p.join(' ')).join(' L ')}`} transform={`scale(${k})`} stroke={css(color)} strokeWidth={1.2} /></svg>}
      {at && isTyped(tool) && <textarea className={framed ? 'typing framed' : 'typing'} autoFocus aria-label="Metin" value={text} rows={Math.max(1, text.split('\n').length)}
        style={{ left: at.x * k, top: top(at.y) * k, width: wide(at.x) * k, fontSize: size * k, color: css(color), padding: (framed ? 6 : 3) * k }}
        onChange={(e) => setText(e.target.value)} onBlur={() => void finish()}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setAt(null) } if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void finish() } }} />}
      {at && (tool === 'comment' || tool === 'insert') && <Compose x={at.x * k} y={(at.y + (at.h ?? 0)) * k + (at.h ? 8 : 0)} {...{ width, height }} hint={PLACE[tool]} onCancel={() => setAt(null)}
        onAdd={async (text) => {
          if (await onAdd(tool === 'insert' ? { kind: 'caret', color, text, x: at.x, y: at.y, h: at.h! } : { kind: 'comment', color, text, x: Math.min(at.x, page.w - 22), y: Math.min(at.y, page.h - 22) })) setAt(null)
        }} />}
    </>
  )
}

// --- form alanları

/** Sayfadaki alanın üstünde durur. Boştayken görünmezdir, çünkü değeri sayfa zaten gösterir. */
const MEMORY = 'form-hafizasi'
const memory = (): Record<string, string[]> | null => { try { return JSON.parse(localStorage.getItem(MEMORY) ?? 'null') } catch { return null } }
/** Tercih kapatılınca saklananlar da silinir. */
export function setMemory(on: boolean): void { if (!on) localStorage.removeItem(MEMORY); else if (!memory()) localStorage.setItem(MEMORY, '{}') }
const keyOf = (f: Field): string => (f.label === 'Form alanı' ? f.name : f.label).toLocaleLowerCase('tr').trim()
function learn(f: Field, v: string): void {
  const m = memory()
  if (!m || f.password || f.kind !== 'text' || f.multiline || v.trim().length < 2 || v.length > 200) return
  m[keyOf(f)] = [v, ...(m[keyOf(f)] ?? []).filter((x) => x !== v)].slice(0, 8)
  const keys = Object.keys(m)
  if (keys.length > 300) delete m[keys[0]]
  localStorage.setItem(MEMORY, JSON.stringify(m))
}
function FieldBox({ field: f, page, k, fresh, onSet }: { field: Field; page: number; k: number; fresh: number; onSet(v: string | boolean): Promise<boolean> }) {
  const [draft, setDraft] = useState<string | null>(null)
  const [focus, setFocus] = useState(false)
  const committed = useRef(false)
  const sending = useRef<string | boolean | null>(null)
  // Yazılan değer, sayfa yeni haliyle çizilene kadar ekranda kalır.
  useEffect(() => { if (committed.current) { committed.current = false; setDraft(null) } }, [fresh])
  if (f.readOnly) return null
  const set = (v: string | boolean): void => {
    if (sending.current === v) return // Enter ve ardından alandan çıkış aynı değeri iki kez göndermesin
    committed.current = false
    sending.current = v
    void onSet(v).then((ok) => { sending.current = null; if (ok) committed.current = true; else setDraft(null) })
  }
  const commit = (): void => {
    setFocus(false)
    if (draft === null) return
    if (draft === f.value) setDraft(null)
    else { learn(f, draft); set(draft) }
  }
  const common = {
    'aria-label': f.label, title: f.label, required: f.required,
    style: { left: f.rect.x * k, top: f.rect.y * k, width: f.rect.w * k, height: f.rect.h * k, fontSize: Math.max(8, Math.min(f.multiline ? 12 * k : f.rect.h * k * 0.62, 24 * k)) }
  }
  const shown = focus || draft !== null
  if (f.kind === 'checkbox') return <input type="checkbox" className="field tick" {...common} checked={f.checked} onChange={(e) => set(e.target.checked)} />
  if (f.kind === 'radio') return <input type="radio" className="field tick round" name={`${page}:${f.name}`} {...common} checked={f.checked} onChange={() => set(true)} />
  if (f.kind === 'list' || (f.kind === 'combo' && !f.editable)) return (
    <select className={shown ? 'field shown' : 'field'} {...common} value={draft ?? f.value} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
      onChange={(e) => { setDraft(e.target.value); set(e.target.value) }}>
      {!f.options.includes(f.value) && <option value={f.value}>{f.value}</option>}
      {f.options.map((o, i) => <option key={i}>{o}</option>)}
    </select>
  )
  const typing = {
    ...common, className: shown ? 'field shown' : 'field', value: draft ?? f.value, maxLength: f.maxLength ?? undefined, spellCheck: false, autoComplete: 'off',
    onFocus: () => setFocus(true), onBlur: commit, onChange: (e: { target: { value: string } }) => { committed.current = false; setDraft(e.target.value) }
  }
  const escape = (e: React.KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); setDraft(null) } }
  if (f.multiline) return <textarea {...typing} onKeyDown={escape} />
  const offers = f.options.length ? f.options : focus && !f.password ? memory()?.[keyOf(f)] ?? [] : []
  return (
    <>
      <input type={f.password ? 'password' : 'text'} list={offers.length ? `o${page}-${f.index}` : undefined} {...typing}
        onKeyDown={(e) => { escape(e); if (e.key === 'Enter' && draft !== null) { e.preventDefault(); if (draft !== f.value) { learn(f, draft); set(draft) } else setDraft(null) } }} />
      {offers.length > 0 && <datalist id={`o${page}-${f.index}`}>{offers.map((o, i) => <option key={i} value={o} />)}</datalist>}
    </>
  )
}
