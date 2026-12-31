import { useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { draw, onScreen } from './draw'
import type { Bitmap, DocState, Layout, PageLink, Rect, SearchHit, TextRun, Zoom } from '../shared/types'
import { applyProof, type Proof } from '../shared/proof'
import { Rulers, TechContext, TechLayer } from './Technical'
import { EditContext, EditLayer } from './Editing'
import { MarkLayer, RUNS, useTextMarking, type Marking, type SendEdit } from './Marks'

const GAP = 20
const PAD = 28
/** Yan yana duran iki sayfanın arası. */
const SPINE = 6
/** Araç çubuğu sayfanın yazısını örtmesin diye yanda bırakılan yer. */
const GUTTER = 66
export const PT = 96 / 72

export function paint(canvas: HTMLCanvasElement, b: Bitmap, proof?: Proof): void {
  canvas.width = b.width
  canvas.height = b.height
  const px = new Uint8ClampedArray(b.data.buffer as ArrayBuffer, b.data.byteOffset, b.data.length)
  if (proof && (proof.gray || proof.plates.includes(false))) applyProof(px, proof)
  canvas.getContext('2d')!.putImageData(new ImageData(px, b.width, b.height), 0, 0)
}

export interface Place { page: number; y: number }
export interface ViewerHandle {
  goTo(page: number, y?: number): void
  /** Ekranın üst kenarındaki yer; `restore` aynı yere döner. */
  place(): Place
  restore(p: Place): void
  /** Çizilen alanı ekrana sığdıran yakınlığı döner ve alanı ortaya getirir. */
  zoomTo(page: number, r: Rect): number
}
/** Her satırda yan yana duran sayfalar. Kapaklı düzende ilk sayfa tek başınadır. */
export function rowsOf(count: number, layout: Layout): number[][] {
  if (layout === 'single') return Array.from({ length: count }, (_, i) => [i])
  const rows: number[][] = layout === 'cover' && count ? [[0]] : []
  for (let i = rows.length; i < count; i += 2) rows.push(i + 1 < count ? [i, i + 1] : [i])
  return rows
}
interface Props {
  doc: DocState
  zoom: Zoom
  layout: Layout
  /** Görünümün geçici dönüşü (derece); belge değişmez. */
  turn: number
  /** Fareyi izleyen büyüteç. */
  lens: boolean
  /** Sesli okunan paragraf. */
  speaking: { page: number; rect: Rect } | null
  /** Tam ekran: her sayfa ekranı tek başına doldurur. */
  present: boolean
  hits: SearchHit[]
  current: number
  /** Daha önce açılmış sekmede kaldığı yer; yoksa `initialPage` gösterilir. */
  initialPlace: Place | undefined
  initialPage: number
  onScroll(place: Place): void
  onPage(page: number): void
  onScale(scale: number): void
  onZoom(direction: 1 | -1): void
  /** Doluysa sayfalar imza yeri seçmek için kullanılır. */
  onPlace: ((page: number, rect: Rect) => void) | null
  /** Alan sürüklenerek çizilir; tıklama hazır boyda kutu koymaz. */
  exact: boolean
  /** Tıklama da yeter; tek noktalık alan verir. */
  point?: boolean
  onLink(l: PageLink): void
  marking: Marking | null
  gutter: boolean
  /** Düzenleme kipi: yazı ve resim kutuları gösterilir, not araçları çekilir. */
  editing?: boolean
  /** Not listesinden seçilen not; `at` her seçimde değişir. */
  opened: { page: number; index: number; at: number } | null
  onEdit: SendEdit
  /** Sayfaya iliştirilmiş dosyayı açar. */
  onFile(key: string): void
  ref: Ref<ViewerHandle>
}

export function Viewer({ doc, zoom, layout, turn, lens, speaking, present, hits, current, initialPlace, initialPage, onScroll, onPage, onScale, onZoom, onPlace, exact, point, onLink, marking, gutter, editing = false, opened, onEdit, onFile, ref }: Props) {
  const side = present ? 0 : gutter ? GUTTER : PAD
  const pan = useRef<{ x: number; y: number } | null>(null)
  const hand = marking?.tool === 'hand' && !onPlace
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [top, setTop] = useState(0)
  const [asked, setAsked] = useState(initialPage)
  const pages = useMemo(() => turn % 180 ? doc.info.pages.map((p) => ({ width: p.height, height: p.width })) : doc.info.pages, [doc.info.pages, turn])
  const target = useRef<{ page: number; r: Rect } | null>(null)
  const [picked, onPicked] = useTextMarking(box, doc, marking, onEdit)

  const widest = useMemo(() => pages.reduce((m, p) => Math.max(m, p.width), 1), [pages])
  const tallest = useMemo(() => pages.reduce((m, p) => Math.max(m, p.height), 1), [pages])
  const rows = useMemo(() => rowsOf(pages.length, present ? 'single' : layout), [pages.length, layout, present])
  const paired = !present && layout !== 'single'
  const wide = (size.w - side * 2 - (paired ? SPINE : 0)) / (widest * (paired ? 2 : 1) * PT)
  const high = (size.h - (present ? 0 : PAD * 2)) / (tallest * PT)
  const mode = present ? 'page' : zoom
  const scale = typeof mode === 'number' ? mode : Math.max(0.1, Math.min(present ? 8 : 2.5, wide, mode === 'page' ? high : Infinity))
  const k = scale * PT

  /** `tops` satırların, `spots` sayfaların yeridir; `spots.x` sayfanın orta çizgiye uzaklığıdır. */
  const { tops, spots, total } = useMemo(() => {
    let y = present ? 0 : PAD
    const spots: { row: number; top: number; x: number }[] = []
    const tops = rows.map((row, r) => {
      const t = y
      const tall = Math.max(...row.map((i) => pages[i].height * k))
      row.forEach((i) => {
        // İki sayfalı düzende tek numaralar soldadır; kapak ise sağda, kapalı kitap gibi durur.
        const right = paired && (layout === 'cover' ? i % 2 === 0 : i % 2 === 1)
        const x = paired ? (pages[i].width * k + SPINE) / 2 * (right ? 1 : -1) : 0
        spots[i] = { row: r, top: present ? t + Math.max(0, (size.h - pages[i].height * k) / 2) : t, x }
      })
      y += present ? Math.max(size.h, tall) : tall + GAP
      return t
    })
    return { tops, spots, total: present ? y : y - GAP + PAD }
  }, [pages, k, rows, paired, layout, present, present ? size.h : 0])

  useLayoutEffect(() => {
    const el = box.current!
    const measure = (): void => setSize({ w: el.clientWidth, h: el.clientHeight })
    measure() // bildirim yavaş bilgisayarda saniyelerce gecikebilir
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const topOf = (p: number): number => { const s = spots[Math.min(p, spots.length - 1)]; return present ? tops[s.row] : s.top - GAP }

  // Yakınlaştırınca ekranın ortasındaki nokta yerinde kalır.
  const last = useRef({ k: 0, h: 0, spots, shape: '' })
  const shape = `${layout} ${present} ${turn}`
  /** Düzen değişince aynı sayfada kalmak için: en son kaydırılan yerdeki sayfa. */
  const anchor = useRef(initialPlace?.page ?? initialPage)
  /** Belge açılırken pencere daha yerleşiyor olabilir; kullanıcı dokunana ya da süre dolana dek istenen yer korunur. */
  const landing = useRef(true)
  /** Kaydırıldıkça dışarıda değişen yer değil, açılıştaki yer istenir. */
  const wanted = useRef(initialPlace).current
  const landingTop = (): number => !present && wanted && spots[wanted.page] ? spots[wanted.page].top + wanted.y * k : initialPage ? topOf(initialPage) : 0
  useEffect(() => {
    const el = box.current!
    const land = (): void => { landing.current = false }
    const t = setTimeout(land, 1500)
    for (const e of ['wheel', 'pointerdown', 'touchstart'] as const) el.addEventListener(e, land, { passive: true })
    window.addEventListener('keydown', land, true)
    return () => { clearTimeout(t); for (const e of ['wheel', 'pointerdown', 'touchstart'] as const) el.removeEventListener(e, land); window.removeEventListener('keydown', land, true) }
  }, [])
  useLayoutEffect(() => {
    if (!size.w) return
    const el = box.current!
    const prev = last.current
    if (!prev.k || landing.current && prev.shape === shape) el.scrollTop = landingTop()
    else if (prev.shape !== shape || mode === 'page') el.scrollTop = topOf(anchor.current)
    else if (prev.k !== k) {
      // Belge kısalınca tarayıcı kaydırmayı çoktan kısmış olur; önceki yer durumdan okunur.
      const middle = top + prev.h / 2
      const p = Math.max(0, prev.spots.findLastIndex((s) => s.top <= middle))
      if (top < 2) el.scrollTop = 0 // en üstteki belge pencere büyüyünce de üstte kalır
      else if (spots[p]) el.scrollTop = spots[p].top + (middle - prev.spots[p].top) / prev.k * k - size.h / 2
    }
    const t = target.current
    if (t && spots[t.page]) {
      landing.current = false
      target.current = null
      el.scrollTop = spots[t.page].top + (t.r.y + t.r.h / 2) * k - size.h / 2
      const left = el.querySelector<HTMLElement>(`[data-page="${t.page}"]`)
      const x = (el.scrollWidth - pages[t.page].width * k) / 2 + spots[t.page].x
      el.scrollLeft = (left ? left.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft : x) + (t.r.x + t.r.w / 2) * k - size.w / 2
    }
    setTop(el.scrollTop)
    last.current = { k, h: size.h, spots, shape }
    onScale(scale)
  }, [k, total, size.w, size.h, shape])

  const at = useCallback((y: number) => {
    let lo = 0
    let hi = tops.length - 1
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (tops[m] <= y) lo = m; else hi = m - 1 }
    return lo
  }, [tops])
  const first = rows[Math.max(0, at(top) - 1)][0]
  const lastVisible = rows[Math.min(rows.length - 1, at(top + size.h) + 1)].at(-1)!
  const edit = useContext(EditContext)
  const pageAt = (y: number): number => { const row = rows[at(y + size.h / 3)]; return row.includes(asked) ? asked : row[0] }
  const placeAt = (y: number): Place => { const p = pageAt(y); return { page: p, y: (y - spots[p].top) / k } }
  const page = pageAt(top)
  // Boyut bilinmeden hesaplanan sayfa yanlıştır; kaldığı yerin üstüne yazılmasın.
  useEffect(() => onPage(size.w ? page : anchor.current), [page, !size.w])

  /** Yer hemen bilinir; kaydırma olayı gelmeden boyut değişirse eski yere dönülmez. */
  const to = (y: number): void => { const el = box.current; if (el) { el.scrollTo({ top: y }); setTop(el.scrollTop) } }
  useImperativeHandle(ref, () => ({
    goTo: (p, y) => {
      landing.current = false
      setAsked(p)
      anchor.current = p
      to(y === undefined || present ? topOf(p) : spots[p].top + y * k - size.h / 3)
    },
    place: () => placeAt(box.current?.scrollTop ?? 0),
    zoomTo: (p, r) => {
      target.current = { page: p, r }
      return Math.max(0.1, Math.min(8, (size.w - 24) / (r.w * PT), (size.h - 24) / (r.h * PT)))
    },
    restore: ({ page: p, y }) => {
      if (!spots[p]) return
      landing.current = false
      setAsked(p)
      anchor.current = p
      to(present ? topOf(p) : spots[p].top + y * k)
    }
  }))

  useEffect(() => {
    const el = box.current!
    const wheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      onZoom(e.deltaY < 0 ? 1 : -1)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [onZoom])

  // Yazı kutusu açık olan sayfa uzağa kaydırılınca da durur; sökülürse yarım yazı kaybolur.
  const writing = editing ? edit?.writer.current?.page : undefined
  const shown = pages.slice(first, lastVisible + 1).map((_, i) => first + i)
  if (writing !== undefined && pages[writing] && !shown.includes(writing)) shown.push(writing)
  return (
    <div className={hand ? 'viewer hand' : 'viewer'} ref={box}
      onPointerDown={(e) => {
        // Kaydırma çubuğu tarayıcının kendisine kalır.
        const el = e.currentTarget
        const b = el.getBoundingClientRect()
        if (!hand || e.button || e.clientX - b.left > el.clientWidth || e.clientY - b.top > el.clientHeight) return
        el.setPointerCapture(e.pointerId)
        pan.current = { x: e.clientX + el.scrollLeft, y: e.clientY + el.scrollTop }
      }}
      onPointerMove={(e) => { if (pan.current) e.currentTarget.scrollTo(pan.current.x - e.clientX, pan.current.y - e.clientY) }}
      onPointerUp={() => { pan.current = null }} onPointerCancel={() => { pan.current = null }} tabIndex={0} aria-label="Belge sayfaları"
      onScroll={(e) => {
        const el = e.currentTarget
        if (landing.current && last.current.k) { const want = Math.min(landingTop(), el.scrollHeight - el.clientHeight); if (Math.abs(el.scrollTop - want) > 2) el.scrollTop = want }
        const y = el.scrollTop
        setTop(y); anchor.current = pageAt(y); if (!present) onScroll(placeAt(y))
      }}>
      <div className="stack" style={{ height: total, minWidth: widest * k * (paired ? 2 : 1) + (paired ? SPINE : 0) + side * 2 }}>
        {size.w > 0 && shown.map((n) => {
          const p = pages[n]
          return (
            <PageView key={n} doc={doc} turn={turn} spoken={speaking?.page === n ? speaking.rect : null} index={n} k={k} width={p.width * k} height={p.height * k} top={spots[n].top} x={spots[n].x}
              hits={hits} current={current} onPlace={onPlace} exact={exact} point={point} onLink={onLink}
              editing={editing} marking={marking} opened={opened?.page === n ? opened : null} onEdit={onEdit} {...{ picked, onPicked, onFile }} />
          )
        })}
      </div>
      {!turn && !present && marking && <Rulers box={box} page={page} k={k} />}
      {lens && <Lens doc={doc} box={box} k={k} turn={turn} />}
    </div>
  )
}

function PageView({ doc, turn, spoken, index, k, width, height, top, x, hits, current, onPlace, exact, point, onLink, editing, marking, opened, onEdit, ...rest }: {
  editing: boolean
  doc: DocState; turn: number; spoken: Rect | null; index: number; k: number; width: number; height: number; top: number; x: number; hits: SearchHit[]; current: number
  onPlace: Props['onPlace']; exact: boolean; point?: boolean; onLink: Props['onLink']; marking: Props['marking']; opened: Props['opened']; onEdit: SendEdit; onFile: Props['onFile']
  picked: ReturnType<typeof useTextMarking>[0]; onPicked(): void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => { if (layer.current) RUNS.set(layer.current, text) })
  const [text, setText] = useState<TextRun[]>([])
  const [links, setLinks] = useState<PageLink[]>([])
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [painted, setPainted] = useState(-1)
  const { proof } = useContext(TechContext).tech
  // Çizim ekran noktalarına birebir oturur: kesirli boy ya da yer, tarayıcının görüntüyü yeniden örneklemesine ve yazının bulanmasına yol açar.
  const [fit, setFit] = useState<React.CSSProperties>({})
  useLayoutEffect(() => {
    const c = canvas.current
    if (!c || turn) return
    const d = window.devicePixelRatio
    const b = c.parentElement!.getBoundingClientRect()
    const v = c.closest('.viewer')!
    const off = (n: number): number => (Math.round(n * d) - n * d) / d
    const next = { width: Math.round(width * d) / d, height: Math.round(height * d) / d, left: off(b.left + v.scrollLeft), top: off(b.top + v.scrollTop) }
    setFit((o) => o.width === next.width && o.height === next.height && o.left === next.left && o.top === next.top ? o : next)
  })

  useEffect(() => {
    let stop = (): void => undefined
    // Hızlı kaydırma ve yakınlaştırmada geçilen sayfalar için boşuna çizim istenmez.
    const t = setTimeout(() => {
      stop = draw(doc.id, index, k * window.devicePixelRatio, () => onScreen(canvas.current),
        (b) => { if (canvas.current) { paint(canvas.current, b, proof); setError(''); setPainted(doc.revision) } },
        (e) => setError(e.message), !turn && !proof.gray && !proof.plates.includes(false) && window.devicePixelRatio < 2)
    }, 60)
    return () => { stop(); clearTimeout(t) }
  }, [doc.id, doc.revision, index, k, attempt, proof, turn])

  useEffect(() => {
    let live = true
    let t = setTimeout(() => {
      // Motor o sırada yeniden başlıyorsa yazı katmanı boş kalmasın diye birkaç kez daha istenir.
      const ask = (left: number): void => { window.medpdf.text(doc.id, index).then((r) => { if (live) setText(r) }, () => { if (!live) return; setText([]); if (left) t = setTimeout(() => ask(left - 1), 400) }) }
      ask(3)
      window.medpdf.links(doc.id, index).then((l) => { if (live) setLinks(l) }, () => { if (live) setLinks([]) })
    }, 120)
    return () => { live = false; clearTimeout(t) }
  }, [doc.id, doc.revision, index])

  return (
    <div className="page" data-page={index} style={{ top, width: turn % 180 ? height : width, height: turn % 180 ? width : height, marginLeft: x, ...(turn && { transform: `translateY(${turn % 180 ? (height - width) / 2 : 0}px) rotate(${turn}deg)` }) }}>
      <canvas ref={canvas} style={turn ? undefined : fit} />
      {spoken && <i className="spoken" style={{ left: spoken.x * k - 4, top: spoken.y * k - 3, width: spoken.w * k + 8, height: spoken.h * k + 6 }} />}
      {hits.map((h, i) => h.page === index && h.rects.map((r, j) => (
        <i key={`${i}-${j}`} className={i === current ? 'hit now' : 'hit'}
          style={{ left: r.x * k - 1, top: r.y * k - 1, width: r.w * k + 2, height: r.h * k + 2 }} />
      )))}
      <div className="text" ref={layer}>{text.map((r, i) => <Run key={i} run={r} k={k} />)}</div>
      {editing && !onPlace && !turn && <EditLayer doc={doc} index={index} k={k} width={width} height={height} painted={painted} canvas={canvas} />}
      {!editing && !onPlace && !turn && <MarkLayer doc={doc} index={index} k={k} width={width} height={height} painted={painted} marking={marking} opened={opened} onEdit={onEdit} {...rest} />}
      {!editing && !onPlace && !marking?.tool && links.map((l, i) => <button key={i} className="page-link" title={l.uri ?? `Sayfa ${l.page! + 1}`} aria-label={`Bağlantı: ${l.uri ?? `sayfa ${l.page! + 1}`}`}
        style={{ left: l.rect.x * k, top: l.rect.y * k, width: l.rect.w * k, height: l.rect.h * k }} onClick={() => onLink(l)} />)}
      {!turn && <TechLayer index={index} k={k} width={width} height={height} />}
      {onPlace && <Placement exact={exact} point={point} k={k} width={width} height={height} onPlace={(r) => onPlace(index, r)} />}
      {error && (
        <div className="page-error" role="alert">
          <p>{index + 1}. sayfa gösterilemedi. {error}</p>
          <button className="button" onClick={() => setAttempt((n) => n + 1)}>Yeniden dene</button>
        </div>
      )}
    </div>
  )
}

const LENS = 240
const POWER = 2.5
/** Farenin altındaki yeri, o sayfanın büyük ölçekte yeniden çizilmiş hâlinden gösterir. */
function Lens({ doc, box, k, turn }: { doc: DocState; box: React.RefObject<HTMLDivElement | null>; k: number; turn: number }) {
  const [at, setAt] = useState<{ page: number; x: number; y: number; cx: number; cy: number } | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const sheet = useRef<HTMLCanvasElement | null>(null)
  const [ready, setReady] = useState('')
  useEffect(() => {
    const el = box.current!
    const move = (e: PointerEvent): void => {
      const p = (e.target as HTMLElement).closest?.<HTMLElement>('[data-page]')
      if (!p) return setAt(null)
      const b = p.getBoundingClientRect()
      // Dönmüş görünümde ekran noktası sayfanın kendi noktasına geri çevrilir.
      const [dx, dy] = [e.clientX - b.left - b.width / 2, e.clientY - b.top - b.height / 2]
      const a = (-turn * Math.PI) / 180
      const [rx, ry] = [dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a)]
      const [w, h] = turn % 180 ? [b.height, b.width] : [b.width, b.height]
      setAt({ page: Number(p.dataset.page), x: rx + w / 2, y: ry + h / 2, cx: e.clientX, cy: e.clientY })
    }
    const leave = (): void => setAt(null)
    el.addEventListener('pointermove', move); el.addEventListener('pointerleave', leave)
    return () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerleave', leave) }
  }, [turn])
  const key = at ? `${at.page} ${doc.revision} ${k}` : ''
  useEffect(() => {
    if (!at) return
    let live = true
    const t = setTimeout(() => void window.medpdf.render(doc.id, at.page, k * POWER * window.devicePixelRatio).then((b) => {
      if (!live) return
      sheet.current = document.createElement('canvas')
      paint(sheet.current, b)
      setReady(key)
    }, () => undefined), 80)
    return () => { live = false; clearTimeout(t) }
  }, [key])
  useEffect(() => {
    const c = canvas.current
    if (!c || !at) return
    const g = c.getContext('2d')!
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height)
    const s = sheet.current
    if (!s || ready !== key) return
    const p = doc.info.pages[at.page]
    const f = s.width / (p.width * k)
    const r = c.width / 2
    g.save(); g.translate(r, r); g.rotate((turn * Math.PI) / 180); g.drawImage(s, -at.x * f, -at.y * f); g.restore()
  }, [at, ready])
  const px = LENS * window.devicePixelRatio
  return at && <canvas ref={canvas} className="lens" width={px} height={px} style={{ width: LENS, height: LENS, left: at.cx - LENS / 2, top: at.cy - LENS / 2 }} />
}

const DEFAULT_SIZE = { w: 210, h: 74 }

/** İmza yeri: sürükleyerek çizilir, tek tıklamada ya da Enter'da hazır boyut kullanılır. */
function Placement({ exact, point: tap, k, width, height, onPlace }: { exact: boolean; point?: boolean; k: number; width: number; height: number; onPlace(r: Rect): void }) {
  const [from, setFrom] = useState<{ x: number; y: number } | null>(null)
  const [to, setTo] = useState({ x: 0, y: 0 })
  const point = (e: React.PointerEvent): { x: number; y: number } => {
    const b = e.currentTarget.getBoundingClientRect()
    return { x: Math.min(width, Math.max(0, e.clientX - b.left)), y: Math.min(height, Math.max(0, e.clientY - b.top)) }
  }
  /** Klavyeyle konan kutu, sayfa ölçüsünde: oklar taşır, Shift ile oklar boyutlandırır, Enter onaylar. */
  const [keyed, setKeyed] = useState<Rect | null>(null)
  const mark = useRef<HTMLElement>(null)
  useEffect(() => { mark.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [keyed])
  const onKey = (e: React.KeyboardEvent): void => {
    const W = width / k, H = height / k
    const w = Math.min(DEFAULT_SIZE.w, W), h = Math.min(DEFAULT_SIZE.h, H)
    const first = exact ? { x: (W - w) / 2, y: (H - h) / 2, w, h } : { x: Math.max(0, W - w - 40), y: Math.max(0, H - h - 40), w, h }
    const d = ({ ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] } as Record<string, [number, number]>)[e.key]
    if (e.key === 'Escape' && keyed) setKeyed(null)
    else if (d) setKeyed(!keyed ? first : e.shiftKey && !tap ? { ...keyed, w: Math.min(W - keyed.x, Math.max(10, keyed.w + d[0])), h: Math.min(H - keyed.y, Math.max(10, keyed.h + d[1])) }
      : { ...keyed, x: Math.max(0, Math.min(W - (tap ? 0 : keyed.w), keyed.x + d[0])), y: Math.max(0, Math.min(H - (tap ? 0 : keyed.h), keyed.y + d[1])) })
    else if (e.key !== 'Enter') return
    else if (keyed) onPlace(tap ? { x: keyed.x, y: keyed.y, w: 0.1, h: 0.1 } : keyed)
    else if (exact) setKeyed(first)
    else onPlace(first)
    e.preventDefault(); e.stopPropagation()
  }
  const box = from && { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), w: Math.abs(to.x - from.x), h: Math.abs(to.y - from.y) }
  const standard = (x: number, y: number): void => {
    const w = Math.min(DEFAULT_SIZE.w, width / k)
    const h = Math.min(DEFAULT_SIZE.h, height / k)
    onPlace({ x: Math.max(0, Math.min(x / k, width / k - w)), y: Math.max(0, Math.min(y / k, height / k - h)), w, h })
  }
  return (
    <div className="placement" role="button" tabIndex={0} aria-label={tap ? 'Sayfada bir yere tıkla' : exact ? 'Alanı sürükleyerek çiz' : 'İmzayı bu sayfanın sağ altına yerleştir'}
      aria-description="Klavyeyle: Enter ya da oklarla başla, oklarla taşı, Shift ve oklarla boyutlandır, Enter ile onayla." onKeyDown={onKey}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); const p = point(e); setKeyed(null); setFrom(p); setTo(p) }}
      onPointerMove={(e) => { if (from) flushSync(() => setTo(point(e))) }}
      onPointerCancel={() => setFrom(null)}
      onPointerUp={() => {
        if (!box) return
        setFrom(null)
        if (tap) onPlace({ x: from!.x / k, y: from!.y / k, w: 0.1, h: 0.1 })
        else if (exact) { if (box.w > 3 && box.h > 3) onPlace({ x: box.x / k, y: box.y / k, w: box.w / k, h: box.h / k }) }
        else if (box.w < 24 || box.h < 12) standard(box.x, box.y)
        else onPlace({ x: box.x / k, y: box.y / k, w: box.w / k, h: box.h / k })
      }}>
      {!box && keyed && <i ref={mark} style={{ left: keyed.x * k, top: keyed.y * k, width: tap ? 6 : keyed.w * k, height: tap ? 6 : keyed.h * k }} />}
      {box && !tap && <i style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
    </div>
  )
}

const TEXT_FONT = "Arial, 'Liberation Sans', sans-serif"
const ruler = document.createElement('canvas').getContext('2d')!

/** Görünmez, seçilebilir metin. Kelimeler sayfadaki yerlerine oturur ki seçim, görünen harflerle örtüşsün. */
function Run({ run, k }: { run: TextRun; k: number }) {
  const el = useRef<HTMLSpanElement>(null)
  const size = Math.max(1, run.h * k)
  const words = useMemo(() => {
    if (!run.edges) return null
    ruler.font = `100px ${TEXT_FONT}`
    let at = 0
    return run.text.split(/(?<=\s)(?=\S)/).map((word) => {
      const width = run.edges![at + word.length] - run.edges![at]
      at += word.length
      return { word, spare: width * k - (ruler.measureText(word).width * size) / 100 }
    })
  }, [run, k, size])
  useLayoutEffect(() => {
    const s = el.current!
    s.style.transform = ''
    if (words || !s.firstChild) return
    const only = document.createRange()
    only.selectNodeContents(s.firstChild)
    const real = only.getBoundingClientRect().width
    if (real) s.style.transform = `scaleX(${(run.w * k) / real})`
  }, [run, k, words])
  return (
    <span ref={el} style={{ left: run.x * k, top: run.y * k, fontSize: size, lineHeight: 1 }}>
      {words ? words.map(({ word, spare }, i) => <i key={i} style={{ letterSpacing: spare / word.length }}>{word}</i>) : <bdi>{run.text}</bdi>}{' '}
    </span>
  )
}
