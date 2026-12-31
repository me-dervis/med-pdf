import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Align, BlockChange, ContentEdit, DocState, EditBlock, EditPage, Rect, RunStyle } from '../shared/types'
import { type Char, type Look, type Model, modelOf, outLines, plainText, runs, styleIndex, wholeLines } from '../shared/edit-model'
import { Tool } from './icons'

const hex = (c: readonly number[]): string => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`
const rgb = (s: string): RunStyle['color'] => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16)) as RunStyle['color']
const FRESH: RunStyle = { source: -1, family: 'Arial', near: 'Arial', size: 12, color: [0, 0, 0], bold: false, italic: false, stretch: 1, track: 0 }

export type Patch = Partial<Pick<Look, 'family' | 'size' | 'color' | 'bold' | 'italic'>>
/** Açık yazı kutusunun, soldaki panelin kullandığı uçları. */
export interface Writer { page: number; style(p: Patch): void; align(a: Align): void; spread(n: number): void; commit(): Promise<boolean>; dirty(): boolean; remove(): void }
export interface Picked { page: number; block: EditBlock }
export interface EditSession {
  picked: Picked | null
  pick(p: Picked | null): void
  adding: boolean
  setAdding(on: boolean): void
  look: Look | null
  setLook(l: Look | null): void
  families: string[]
  setFamilies(l: string[]): void
  writer: React.RefObject<Writer | null>
  /** Değişikliği belgeye işler; olmadıysa false döner ve yazılan yerinde kalır. */
  send(e: Extract<ContentEdit, { type: 'block' | 'addText' }>): Promise<boolean>
  onScan(page: number, all: boolean): void
  /** Taranmış sayfalar şu an çevriliyor. */
  scanning: boolean
}
export const EditContext = createContext<EditSession | null>(null)

export function useEditSession(send: EditSession['send'], scan: (page: number, all: boolean) => Promise<void>): EditSession {
  const [scanning, setScanning] = useState(false)
  const onScan = (page: number, all: boolean): void => { setScanning(true); void scan(page, all).finally(() => setScanning(false)) }
  const [picked, setPicked] = useState<Picked | null>(null)
  const [adding, setAdding] = useState(false)
  const [look, setLook] = useState<Look | null>(null)
  const [families, setFamilies] = useState<string[]>([])
  const writer = useRef<Writer | null>(null)
  /** Yazılan belgeye geçmeden başka kutuya geçilmez; geçmezse yazı kutusu açık kalır. */
  const pick = (p: Picked | null): void => { const w = writer.current; if (w) void w.commit().then((ok) => { if (ok) setPicked(p) }); else setPicked(p) }
  const latest = useRef({ send, onScan })
  latest.current = { send, onScan }
  return useMemo(() => ({ scanning, picked, pick, adding, setAdding, look, setLook, families, setFamilies, writer, send: (e) => latest.current.send(e), onScan: (p, a) => latest.current.onScan(p, a) }), [scanning, picked, adding, look, families])
}

const middle = (r: Rect): [number, number] => [r.x + r.w / 2, r.y + r.h / 2]
const label = (b: EditBlock): string => b.kind === 'image' ? 'Resim' : `Metin: ${b.lines[0].runs.map((r) => r.text).join('').replace(/[\ue000-\ue0ff]/g, '').slice(0, 60)}`

/** Bir sayfanın düzenlenebilir kutuları. Kutuya tıklanınca yazı yerinde açılır. */
export function EditLayer({ doc, index, k, width, height, painted, canvas }: { doc: DocState; index: number; k: number; width: number; height: number; painted: number; canvas: React.RefObject<HTMLCanvasElement | null> }) {
  const s = useContext(EditContext)!
  const [data, setData] = useState<{ revision: number; page: EditPage; failed?: string } | null>(null)
  const [draft, setDraft] = useState<{ x: number; y: number } | null>(null)
  const caret = useRef<{ x: number; y: number } | null>(null)
  /** Yeni eklenen yazının yeri; kutusu gelince en üste konur, Esc ile bitirildiyse seçilir. */
  const added = useRef<{ x: number; y: number; select: boolean } | null>(null)
  const [newest, setNewest] = useState('')
  const [drag, setDrag] = useState<Rect | null>(null)
  const [grown, setGrown] = useState<{ w: number; h: number } | null>(null)
  const start = useRef<{ x: number; y: number; how: string; rect: Rect } | null>(null)
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    window.medpdf.editPage(doc.id, index).then(async (page) => {
      await loadGlyphs(page.glyphs)
      if (!live) return
      setData({ revision: doc.revision, page })
      s.setFamilies(page.families)
      // Değişen kutu, yeni yerinde seçili kalır.
      if (s.picked?.page === index) {
        const [x, y] = middle(drag ?? s.picked.block.rect)
        const near = page.blocks.filter((b) => b.kind === s.picked!.block.kind).map((b) => ({ b, d: Math.hypot(middle(b.rect)[0] - x, middle(b.rect)[1] - y) })).sort((a, b) => a.d - b.d)[0]
        s.pick(near && near.d < 60 && s.picked.block.kind === 'image' ? { page: index, block: near.b } : null)
      }
      const a = added.current
      if (a) {
        added.current = null
        const old = new Set(data?.page.blocks.map((b) => b.guard))
        const far = ({ rect: r }: EditBlock): number => Math.hypot(Math.max(r.x - a.x, 0, a.x - r.x - r.w), Math.max(r.y - a.y, 0, a.y - r.y - r.h))
        const b = page.blocks.filter((b) => b.kind === 'text' && !old.has(b.guard)).sort((x, y) => far(x) - far(y))[0]
        if (b) { setNewest(b.guard); if (a.select && !s.picked) { caret.current = null; s.pick({ page: index, block: b }) } }
      }
      setDrag(null)
    }, (e: Error) => { if (live) setData({ revision: doc.revision, page: { blocks: [], scanned: false, families: [] }, failed: e.message }) })
    return () => { live = false }
  }, [doc.id, doc.revision, index])
  const ready = !!data && data.revision === doc.revision && painted === doc.revision
  /** Üst üste binen kutularda küçük olan üstte durur ki büyüğün altında kalıp tıklanamaz olmasın. */
  const rank = useMemo(() => {
    const area = (b: EditBlock): number => b.guard === newest ? 0 : b.rect.w * b.rect.h
    return new Map([...data?.page.blocks ?? []].sort((a, b) => area(b) - area(a)).map((b, i) => [b.index, i]))
  }, [data, newest])
  const mine = s.picked?.page === index ? s.picked.block : null

  const change = async (b: EditBlock, c: BlockChange): Promise<boolean> => s.send({ type: 'block', page: index, block: b.index, guard: b.guard, change: c })
  const at = (e: React.PointerEvent): { x: number; y: number } => { const r = layer.current!.getBoundingClientRect(); return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k } }
  const grab = (e: React.PointerEvent, how: string, rect: Rect): void => {
    if (e.button) return
    e.preventDefault(); e.stopPropagation()
    // Taşıma yazı kutusunu kapatır; yarım yazı önce belgeye geçer, kutu sonra taşınır.
    if (s.writer.current?.dirty()) { void s.writer.current.commit(); return }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    start.current = { ...at(e), how, rect }
  }
  const moved = (e: React.PointerEvent): Rect | null => {
    const g = start.current
    if (!g) return null
    const p = at(e)
    const [dx, dy] = [p.x - g.x, p.y - g.y]
    if (Math.hypot(dx, dy) * k < 4) return null
    const r = { ...g.rect }
    if (g.how === 'move') { r.x += dx; r.y += dy; return r }
    if (g.how.includes('e')) r.w = Math.max(8, r.w + dx)
    if (g.how.includes('s')) r.h = Math.max(8, r.h + dy)
    if (g.how.includes('w')) { r.x += Math.min(dx, r.w - 8); r.w = Math.max(8, r.w - dx) }
    if (g.how.includes('n')) { r.y += Math.min(dy, r.h - 8); r.h = Math.max(8, r.h - dy) }
    // Köşeden çekilince resmin oranı korunur; Shift ile serbest kalır.
    if (g.how.length === 2 && !e.shiftKey) {
      const f = Math.max(r.w / g.rect.w, r.h / g.rect.h)
      const [w, h] = [g.rect.w * f, g.rect.h * f]
      if (g.how.includes('w')) r.x = g.rect.x + g.rect.w - w
      if (g.how.includes('n')) r.y = g.rect.y + g.rect.h - h
      r.w = w; r.h = h
    }
    return r
  }
  const drop = (e: React.PointerEvent, b: EditBlock): void => {
    const r = moved(e)
    const g = start.current
    start.current = null
    if (!r || !g) { setDrag(null); return }
    setDrag(r)
    void (async () => {
      let ok: boolean
      if (g.how === 'move') ok = (!s.writer.current || await s.writer.current.commit()) && await change(b, { do: 'move', dx: r.x - g.rect.x, dy: r.y - g.rect.y })
      else if (b.kind === 'image') ok = await change(b, { do: 'fit', rect: r })
      else ok = await change(b, { do: 'text', lines: wholeLines(modelOf(b)), align: b.align, spread: 1, x: r.x, width: r.w })
      if (!ok) setDrag(null)
    })()
  }
  const frame = (b: EditBlock): React.ReactNode => {
    // Yazdıkça uzayan kutunun çerçevesi de uzar.
    const r = drag ?? (b.kind === 'text' && !b.angle && grown ? { ...b.rect, w: Math.max(b.rect.w, grown.w), h: Math.max(b.rect.h, grown.h) } : b.rect)
    const handles = b.kind === 'image' ? ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] : b.angle ? [] : ['w', 'e']
    return (
      <div className={drag ? 'edit-frame moving' : 'edit-frame'} style={{ left: r.x * k - 6, top: r.y * k - 6, width: r.w * k + 12, height: r.h * k + 12 }}>
        {['top', 'right', 'bottom', 'left'].map((side) => <i key={side} className={`edge ${side}`} onPointerDown={(e) => grab(e, 'move', b.rect)} onPointerMove={(e) => { if (start.current) setDrag(moved(e)) }} onPointerUp={(e) => drop(e, b)} onPointerCancel={() => { start.current = null; setDrag(null) }} />)}
        {handles.map((h) => <i key={h} className={`handle ${h}`} onPointerDown={(e) => grab(e, h, b.rect)} onPointerMove={(e) => { if (start.current) setDrag(moved(e)) }} onPointerUp={(e) => drop(e, b)} onPointerCancel={() => { start.current = null; setDrag(null) }} />)}
        <span className="edit-actions"><Tool icon="trash" label="Kutuyu sil" onClick={() => s.writer.current ? s.writer.current.remove() : void change(b, { do: 'delete' })} /></span>
      </div>
    )
  }
  return (
    <div ref={layer} className={s.adding ? 'edit-layer adding' : 'edit-layer'} data-ready={ready} onPointerDown={(e) => {
      if (e.target !== e.currentTarget || e.button) return
      const p = at(e)
      if (s.adding) { e.preventDefault(); s.setAdding(false); s.pick(null); setDraft({ x: p.x, y: p.y - FRESH.size * 0.6 }) } else s.pick(null)
    }}>
      <div className="edit-boxes">{data?.page.blocks.map((b) => mine?.guard === b.guard && mine.index === b.index ? null : (
        <button key={`${b.index} ${b.guard}`} type="button" className={`edit-box ${b.kind}`} aria-label={label(b)} tabIndex={s.adding ? -1 : 0}
          style={{ left: b.rect.x * k - 3, top: b.rect.y * k - 2, width: b.rect.w * k + 6, height: b.rect.h * k + 4, zIndex: rank.get(b.index) }}
          onPointerDown={(e) => { if (b.kind === 'image' && !s.adding) { s.pick({ page: index, block: b }); grab(e, 'move', b.rect) } }}
          onPointerMove={(e) => { if (start.current && b.kind === 'image') setDrag(moved(e)) }} onPointerUp={(e) => { if (start.current) drop(e, b) }}
          onClick={(e) => { if (s.adding) { const p = at(e as unknown as React.PointerEvent); s.setAdding(false); s.pick(null); setDraft({ x: p.x, y: p.y - FRESH.size * 0.6 }); return } caret.current = e.detail ? { x: e.clientX, y: e.clientY } : null; if (b.kind === 'text') s.pick({ page: index, block: b }) }} />
      ))}</div>
      {mine && (mine.kind === 'image' || mine.angle !== 0
        ? <div className="edit-image" role="group" tabIndex={0} ref={(el) => { if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true }) }} aria-label={`${label(mine)}. Oklarla taşı, Delete ile sil`} onKeyDown={(e) => {
          const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key]
          if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); void change(mine, { do: 'delete' }) }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); s.pick(null) }
          else if (d) { e.preventDefault(); const f = e.shiftKey ? 10 : 1; void change(mine, { do: 'move', dx: d[0] * f, dy: d[1] * f }) }
        }}>{frame(mine)}</div>
        : <>{!drag && <TextBox key={`${mine.guard}`} block={mine} page={index} k={k} canvas={canvas} caret={caret.current} pageWidth={width / k} fresh={false} onSize={setGrown}
          onSend={(lines, align, spread) => lines ? change(mine, { do: 'text', lines, align, spread }) : change(mine, { do: 'delete' })} onDone={() => s.pick(null)} />}{frame(mine)}</>)}
      {draft && <TextBox key={`yeni ${draft.x} ${draft.y}`} fresh page={index} block={{ index: -1, guard: '', kind: 'text', angle: 0, align: 'left', pitch: FRESH.size * 1.2, fonts: [], nested: false,
        rect: { x: draft.x, y: draft.y, w: Math.max(60, width / k - draft.x - 24), h: FRESH.size * 1.2 }, lines: [{ runs: [{ text: '', style: FRESH }], rect: { x: draft.x, y: draft.y, w: 0, h: FRESH.size }, base: draft.y + FRESH.size * 0.95, soft: false }] }}
      k={k} canvas={canvas} caret={null} pageWidth={width / k} onDone={() => setDraft(null)}
      onSend={async (lines, align, _, escaped) => {
        if (!lines) return true
        added.current = { x: draft.x, y: draft.y, select: escaped }
        const ok = await s.send({ type: 'addText', page: index, x: draft.x, y: draft.y, width: Math.max(60, width / k - draft.x - 24), lines: lines.map((l) => l.runs), align })
        if (!ok) added.current = null
        return ok
      }} />}
      {data?.page.scanned && ready && <ScanBar busy={s.scanning} onOne={() => s.onScan(index, false)} onAll={() => s.onScan(index, true)} many={doc.info.pages.length > 1} style={{ maxWidth: Math.max(240, width - 24) }} />}
      {ready && !data.page.blocks.length && !data.page.scanned && !draft && height > 60 && <p className="edit-empty">{data.failed ? `Bu sayfanın yazıları okunamadı. ${data.failed}` : 'Bu sayfada düzenlenebilen yazı ya da resim yok. Soldaki Metin ya da Resim ile ekleyebilirsin.'}</p>}
    </div>
  )
}

function ScanBar({ busy, onOne, onAll, many, style }: { busy: boolean; onOne(): void; onAll(): void; many: boolean; style: React.CSSProperties }): React.ReactNode {
  const [at, setAt] = useState<{ text: string; percent: number } | null>(null)
  // Birkaç işçi birden çalışır; çubuk geri gitmesin diye en ileri değer gösterilir.
  useEffect(() => { if (!busy) { setAt(null); return } return window.medpdf.onProgress((p) => setAt((old) => ({ text: p.text, percent: Math.max(old?.percent ?? 0, p.percent) }))) }, [busy])
  if (busy) return (
    <div className="scan-bar" role="group" aria-label="Taranmış sayfa" style={style}>
      <span><strong>Yazıya çevriliyor</strong>{at?.text ?? 'Sayfalar okunuyor'}</span>
      <progress max={100} value={at?.percent} aria-label="Çevirme" />
      <button type="button" className="button" onClick={() => void window.medpdf.cancelTool()}>Durdur</button>
    </div>
  )
  return (
    <div className="scan-bar" role="group" aria-label="Taranmış sayfa" style={style}>
      <span><strong>Bu sayfa taranmış</strong>Yazılar bir resmin parçası. Düzenlemek için önce gerçek yazıya çevir.</span>
      <button type="button" className="button primary" onClick={onOne}>Bu sayfayı çevir</button>
      {many && <button type="button" className="button" onClick={onAll}>Bütün sayfaları çevir</button>}
    </div>
  )
}

const pen = document.createElement('canvas').getContext('2d')!
const familyCss = (s: RunStyle): string => { const f = s.family ?? s.near; return (s.drawn ? `"${s.drawn}", ` : '') + (f === 'Arimo' ? 'Arial, sans-serif' : `"${f}", Arial, sans-serif`) }
const loaded = new Map<string, Promise<unknown>>()
/** Belgenin kendi çizimleri. Yüklenemezse yazı yine düzenlenir, yalnızca o işaretler ekranda boş kutu görünür. */
const loadGlyphs = (list: EditPage['glyphs']): Promise<unknown> => Promise.all((list ?? []).map((g) => {
  let p = loaded.get(g.family)
  if (!p) { const f = new FontFace(g.family, g.data.slice().buffer as ArrayBuffer); document.fonts.add(f); p = f.load().catch((e: unknown) => console.warn('Belgedeki yazı tipi yüklenemedi', e)); loaded.set(g.family, p) }
  return p
}))
/** Ekrandaki yazı tipi belgedekinden farklı olabilir; harf aralığı satırların belgedeki genişliğine göre ayarlanır. */
function spacing(b: EditBlock): Map<string, number> {
  const best = new Map<string, { n: number; v: number }>()
  b.lines.forEach((l) => {
    if (l.runs.length !== 1 || (b.align === 'justify' && l.soft)) return
    const { text, style } = l.runs[0]
    const n = [...text].length
    const id = `${style.source} ${style.size}`
    if (n < 4 || (best.get(id)?.n ?? 0) >= n) return
    pen.font = `${style.italic ? 'italic ' : ''}${style.bold ? '700' : '400'} 100px ${familyCss(style)}`
    best.set(id, { n, v: (l.rect.w - (pen.measureText(text).width * style.size) / 100) / n })
  })
  return new Map([...best].map(([i, { v }]) => [i, v]))
}
/** Kutunun altındaki zemin; yazarken eski yazıyı örtmek için kullanılır. */
function ground(c: HTMLCanvasElement | null, r: Rect, k: number): string {
  if (!c?.width) return '#ffffff'
  const f = (c.width / c.getBoundingClientRect().width) * k
  const [x, y] = [Math.max(0, Math.floor(r.x * f)), Math.max(0, Math.floor(r.y * f))]
  const [w, h] = [Math.min(c.width - x, Math.ceil(r.w * f)), Math.min(c.height - y, Math.ceil(r.h * f))]
  if (w < 1 || h < 1) return '#ffffff'
  const px = c.getContext('2d')!.getImageData(x, y, w, h).data
  const seen = new Map<number, number>()
  const step = Math.max(1, Math.floor((w * h) / 20000)) * 4
  for (let i = 0; i < px.length; i += step) { const v = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; seen.set(v, (seen.get(v) ?? 0) + 1) }
  const top = [...seen].sort((a, b) => b[1] - a[1])[0][0]
  return `rgb(${top >> 16} ${(top >> 8) & 255} ${top & 255})`
}

interface Spot { para: number; at: number }
/** Yazının sayfadaki yerinde değiştirildiği alan. İçerik modelden çizilir, her yazıştan sonra modele geri okunur. */
function TextBox({ block: b, page, k, canvas, caret, pageWidth, fresh, onSize, onSend, onDone }: {
  onSize?(s: { w: number; h: number } | null): void
  block: EditBlock; page: number; k: number; canvas: React.RefObject<HTMLCanvasElement | null>; caret: { x: number; y: number } | null; pageWidth: number; fresh: boolean
  onSend(lines: ReturnType<typeof outLines> | null, align: Align, spread: number, escaped: boolean): Promise<boolean>; onDone(): void
}) {
  const s = useContext(EditContext)!
  const el = useRef<HTMLDivElement>(null)
  const first = useMemo(() => modelOf(b), [b])
  const model = useRef<Model>({ paras: first.paras.map((p) => ({ ...p })), styles: [...first.styles] })
  const [shape, setShape] = useState<{ align: Align; spread: number }>({ align: b.align, spread: 1 })
  const shaped = useRef(shape)
  shaped.current = shape
  /** İmleç boş bir yerdeyken seçilen biçim, sonra yazılacak harflere uygulanır. */
  const nextStyle = useRef<number | null>(null)
  const past = useRef<{ list: { m: string; a: Spot; z: Spot }[]; at: number }>({ list: [], at: -1 })
  const held = useRef<{ a: Spot; z: Spot }>({ a: { para: 0, at: 0 }, z: { para: 0, at: 0 } })
  const [back] = useState(() => fresh ? 'transparent' : ground(canvas.current, b.rect, k))
  const extra = useMemo(() => spacing(b), [b])
  const single = b.lines.length === 1

  const css = (st: RunStyle): string => {
    const gap = (st.family ? 0 : extra.get(`${st.source} ${st.size}`) ?? st.track) * k
    return `font-family:${familyCss(st).replace(/"/g, "'")};font-size:${st.size * k}px;color:${hex(st.color)};font-weight:${st.bold ? 700 : 400};font-style:${st.italic ? 'italic' : 'normal'};letter-spacing:${gap.toFixed(3)}px${st.rise ? `;vertical-align:${(st.rise * k).toFixed(2)}px;line-height:0` : ''}`
  }
  const lift = (size: number): number => (b.pitch * shaped.current.spread) / 2 + 0.3465 * size
  const drawModel = (): void => {
    const m = model.current
    const box = el.current!
    let y = b.lines[0].base - lift(b.lines[0].runs[0]?.style.size ?? 12)
    box.style.top = `${y * k}px`
    box.replaceChildren(...m.paras.map((p, i) => {
      const div = document.createElement('div')
      const st = m.styles[p.chars[0]?.s ?? m.paras[i - 1]?.chars.at(-1)?.s ?? 0]
      div.dataset.from = p.from === null ? '' : String(p.from)
      const end = m.paras[i + 1]?.from ?? null
      if (p.from !== null) {
        const l = b.lines[p.from]
        // Paragraflar arasındaki özgün boşluk korunur.
        const top = l.base - lift(st.size)
        if (i && m.paras[i - 1].from !== null) div.style.marginTop = `${(top - y) * k}px`
        const n = (end ?? b.lines.length) - p.from
        y = top + n * b.pitch
        if (b.align === 'left' || b.align === 'justify') {
          const rest = n > 1 && l.soft ? Math.min(...b.lines.slice(p.from + 1, p.from + n).map((x) => x.rect.x)) : l.rect.x + (l.hang ?? 0)
          div.style.paddingLeft = `${Math.max(0, rest - b.rect.x) * k}px`
          div.style.textIndent = `${(l.rect.x - rest) * k}px`
        }
      }
      div.style.cssText += `;font-size:${st.size * k}px`
      for (const r of runs(p.chars, m.styles)) {
        const span = document.createElement('span')
        span.dataset.s = String(styleIndex(m, r.style))
        span.style.cssText = css(r.style)
        span.textContent = r.text
        div.append(span)
      }
      if (!p.chars.length) div.append(document.createElement('br'))
      return div
    }))
  }
  const readModel = (): void => {
    const m = model.current
    let s0 = 0
    const used = new Set<number>()
    m.paras = [...el.current!.childNodes].map((node) => {
      const chars: Char[] = []
      const walk = (n: Node): void => {
        if (n.nodeType === 3) { const own = (n.parentElement?.closest('[data-s]') as HTMLElement | null)?.dataset.s; if (own !== undefined) s0 = Number(own); for (const c of (n.textContent ?? '').replace(/[\n\r]/g, '').replace(/\u00a0/g, ' ')) chars.push({ c, s: s0 }) } else n.childNodes.forEach(walk)
      }
      walk(node)
      const raw = (node as HTMLElement).dataset?.from
      const from = raw ? Number(raw) : null
      // Enter ile bölünen paragrafın ikinci yarısı yeni paragraftır.
      const own = from !== null && !used.has(from) ? from : null
      if (own !== null) used.add(own)
      return { chars, from: own }
    })
    if (!m.paras.length) m.paras = [{ chars: [], from: 0 }]
  }
  const spotOf = (node: Node | null, offset: number): Spot => {
    const box = el.current!
    if (!node || !box.contains(node)) return held.current.a
    if (node === box) return { para: Math.min(offset, box.childNodes.length - 1), at: 0 }
    let top = node
    while (top.parentNode !== box) top = top.parentNode!
    const r = document.createRange()
    r.setStart(top, 0); r.setEnd(node, offset)
    return { para: [...box.childNodes].indexOf(top as ChildNode), at: [...r.toString()].length }
  }
  const selection = (): { a: Spot; z: Spot } => {
    const w = window.getSelection()
    if (!w?.anchorNode || !el.current?.contains(w.anchorNode)) return held.current
    const r = w.getRangeAt(0)
    return { a: spotOf(r.startContainer, r.startOffset), z: spotOf(r.endContainer, r.endOffset) }
  }
  const point = (p: Spot): [Node, number] => {
    const div = el.current!.childNodes[Math.min(p.para, el.current!.childNodes.length - 1)]
    let left = p.at
    const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT)
    let last: Node | null = null
    while (walker.nextNode()) { last = walker.currentNode; const n = [...last.textContent!]; if (left <= n.length) return [last, n.slice(0, left).join('').length]; left -= n.length }
    return last ? [last, last.textContent!.length] : [div, 0]
  }
  const select = (a: Spot, z: Spot): void => {
    held.current = { a, z }
    const w = window.getSelection()!
    w.setBaseAndExtent(...point(a), ...point(z))
  }
  const tell = (): void => {
    const { a, z } = selection()
    const m = model.current
    const inside = m.paras.flatMap((p, i) => p.chars.filter((_, j) => (i > a.para || (i === a.para && j >= a.at)) && (i < z.para || (i === z.para && j < z.at))))
    const left = m.paras[a.para]?.chars[Math.max(0, a.at - 1)] ?? m.paras.find((p) => p.chars.length)?.chars[0]
    const st = m.styles[nextStyle.current ?? inside[0]?.s ?? left?.s ?? 0]
    s.setLook({ family: st.family ?? '', size: Math.round(st.size * 10) / 10, color: hex(st.color), bold: st.bold, italic: st.italic, ...shaped.current })
  }
  const remember = (): void => {
    const h = past.current
    const { a, z } = selection()
    const m = JSON.stringify(model.current)
    if (h.list[h.at]?.m === m) return
    h.list = [...h.list.slice(Math.max(0, h.at - 200), h.at + 1), { m, a, z }]
    h.at = h.list.length - 1
  }
  const travel = (by: number): void => {
    const h = past.current
    const to = h.list[h.at + by]
    if (!to) return
    h.at += by
    model.current = JSON.parse(to.m) as Model
    drawModel(); select(to.a, to.z); tell()
  }
  const changed = (): boolean => JSON.stringify(outLines(b, model.current).map((l) => l.same)) !== JSON.stringify(b.lines.map(() => true)) || shaped.current.align !== b.align || shaped.current.spread !== 1
  /** Aynı anda gelen istekler tek sonucu bekler: soru açıkken gelen ikinci istek “olmadı” sayılmaz. */
  const pending = useRef<Promise<boolean> | null>(null)
  const commit = (escaped = false): Promise<boolean> => pending.current ??= deliver(escaped).finally(() => { pending.current = null })
  const deliver = async (escaped: boolean): Promise<boolean> => {
    const m = model.current
    const empty = !plainText(m).trim()
    if (fresh ? empty : !changed()) { finish(); return true }
    el.current?.setAttribute('contenteditable', 'false')
    const { align, spread } = shaped.current
    const ok = await onSend(empty ? null : outLines(b, m), align, spread, escaped)
    if (ok) { finish(); return true }
    el.current?.setAttribute('contenteditable', 'true')
    // Vazgeçilince yazmaya kalınan yerden sürülür; odak, tıklanan düğmede kalmaz.
    if (el.current && !document.querySelector('dialog[open]')) { const { a, z } = held.current; el.current.focus({ preventScroll: true }); select(a, z) }
    return false
  }
  const finish = (): void => { if (s.writer.current === api.current) s.writer.current = null; s.setLook(null); onDone() }
  const api = useRef<Writer>(null!)
  const live = useRef({ commit, tell, changed })
  live.current = { commit, tell, changed }

  useLayoutEffect(() => {
    drawModel()
    const box = el.current!
    box.focus({ preventScroll: true })
    const hit = caret && document.caretRangeFromPoint(caret.x, caret.y)
    if (hit && box.contains(hit.startContainer)) { const p = spotOf(hit.startContainer, hit.startOffset); select(p, p) } else { const p = { para: 0, at: 0 }; select(p, p) }
    remember(); tell()
    const ro = new ResizeObserver(() => onSize?.({ w: (box.offsetWidth - 4) / k, h: box.offsetHeight / k }))
    ro.observe(box)
    return () => { ro.disconnect(); onSize?.(null) }
  }, [])
  useLayoutEffect(() => { const now = selection(); drawModel(); if (document.activeElement === el.current) select(now.a, now.z) }, [k])
  useEffect(() => {
    const writer: Writer = {
      page,
      style: (p) => {
        const m = model.current
        let { a, z } = selection()
        const bare = a.para === z.para && a.at === z.at
        const turn = (i: number): number => styleIndex(m, { ...m.styles[i], ...(p.family !== undefined && { family: p.family || null }), ...(p.size !== undefined && { size: p.size }), ...(p.color !== undefined && { color: rgb(p.color) }), ...(p.bold !== undefined && { bold: p.bold }), ...(p.italic !== undefined && { italic: p.italic }) })
        if (bare && !m.paras.some((x) => x.chars.length)) { nextStyle.current = turn(nextStyle.current ?? 0); m.styles.unshift(m.styles[nextStyle.current]); nextStyle.current = 0; drawModel(); select(a, z); tell(); return }
        // Seçim yoksa biçim bütün kutuya uygulanır.
        if (bare) { a = { para: 0, at: 0 }; z = { para: m.paras.length - 1, at: Infinity } }
        const keep = selection()
        m.paras.forEach((q, i) => { q.chars = q.chars.map((x, j) => (i > a.para || (i === a.para && j >= a.at)) && (i < z.para || (i === z.para && j < z.at)) ? { ...x, s: turn(x.s) } : x) })
        drawModel(); select(keep.a, keep.z); remember(); tell()
      },
      align: (align) => { shaped.current = { ...shaped.current, align }; setShape(shaped.current); tell() },
      spread: (spread) => { shaped.current = { ...shaped.current, spread }; setShape(shaped.current); drawModel(); tell() },
      commit: () => live.current.commit(),
      dirty: () => live.current.changed(),
      remove: () => { if (fresh) finish(); else void onSend(null, 'left', 1, false).then((ok) => { if (ok) finish() }) }
    }
    api.current = writer
    s.writer.current = writer
    const away = (e: PointerEvent): void => { if (!(e.target as HTMLElement).closest?.('.edit-text, .edit-frame, .edit-panel')) void live.current.commit() }
    const watch = (): void => { if (window.getSelection()?.anchorNode && el.current?.contains(window.getSelection()!.anchorNode)) { held.current = selection(); live.current.tell() } }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('selectionchange', watch)
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('selectionchange', watch); if (s.writer.current === writer) { s.writer.current = null; s.setLook(null) } }
  }, [])

  const wide = b.rect.w * k * (b.lines.some((l) => l.soft) ? 1.012 : 1) + 2
  return (
    <div ref={el} className="edit-text" contentEditable suppressContentEditableWarning role="textbox" aria-multiline aria-label="Yazıyı düzenle" spellCheck={false} data-gramm="false"
      style={{ left: b.rect.x * k, background: back, boxShadow: fresh ? undefined : `0 0 0 3px ${back}`, lineHeight: `${b.pitch * shape.spread * k}px`, textAlign: shape.align,
        ...(fresh ? { maxWidth: wide, minWidth: 24, whiteSpace: 'pre-wrap' } : single && shape.align === 'left' ? { minWidth: wide, maxWidth: Math.max(wide, (b.room ?? pageWidth - b.rect.x - 8) * k), whiteSpace: 'pre-wrap', width: 'max-content' } : { width: wide, whiteSpace: 'pre-wrap' }) }}
      onKeyDown={(e) => {
        const letter = e.key.toLowerCase()
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void commit(true) }
        else if ((e.ctrlKey || e.metaKey) && !e.altKey) {
          if (letter === 'z') { e.preventDefault(); travel(e.shiftKey ? 1 : -1) }
          else if (letter === 'y') { e.preventDefault(); travel(1) }
          else if (letter === 'b' || letter === 'i') { e.preventDefault(); s.writer.current?.style(letter === 'b' ? { bold: !s.look?.bold } : { italic: !s.look?.italic }) }
        }
        e.stopPropagation()
      }}
      onPaste={(e) => { e.preventDefault(); e.clipboardData.getData('text/plain').replace(/\r/g, '').split('\n').forEach((t, i) => { if (i) document.execCommand('insertParagraph'); if (t) document.execCommand('insertText', false, t.replace(/\t/g, ' ')) }) }}
      onDrop={(e) => e.preventDefault()}
      onInput={(e) => {
        if ((e.nativeEvent as InputEvent).isComposing) return
        const now = selection()
        readModel()
        // Tarayıcının kendi eklediği biçimler temizlensin diye alan modelden yeniden çizilir.
        drawModel(); select(now.a, now.z); remember(); tell()
      }}
      onCompositionEnd={() => { const now = selection(); readModel(); drawModel(); select(now.a, now.z); remember(); tell() }} />
  )
}
