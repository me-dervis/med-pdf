import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Attachment, DocState, Edit, Layout, OpenResult, RecentFile, Rect, RecoveryItem, SearchHit, Settings, SignatureReport, SignRequest, UpdateState, Zoom } from '../shared/types'
import { GuidePanel, LayerPanel, MeasureBar, MediaPanel, NO_PROOF, NO_TECH, ProofPanel, RulerButton, TechContext, type Tech } from './Technical'
import { Home, type HomeView } from './Home'
import { AppMenu, type MenuItem, type MenuList } from './AppMenu'
import { EditContext, useEditSession } from './Editing'
import { EditPanel } from './EditPanel'
import { Attachments } from './Attachments'
import { ConfirmDialog, PreferencesDialog, PropertiesDialog, type Question } from './Dialogs'
import { Icon, Tool } from './icons'
import { FIRST_MARKING, MarkOptions, type Marking, type SendEdit, setMemory } from './Marks'
import { Modal } from './Modal'
import { QuickBar } from './QuickBar'
import { Sidebar } from './Sidebar'
import { ConfirmSign, SignaturesDialog, SignDialog, summary, type Draft } from './SignDialog'
import { signatureImage } from './signature-image'
import { BatchDialog, PromptDialog, ReportDialog, ToolForm, ToolsDialog } from './Tools'
import { defaults, TOOLS, type Report, type ToolResult, type ToolSpec, type Values } from '../shared/tools'
import { AutoScroll, PaperFilter, ReflowView, SpeechBar, type Speaking } from './Reading'
import { NO_ROOM, SIDE_EFFECT } from '../shared/types'
import { FIND, MAX_HITS, type FindOptions } from '../shared/match'
import { nextTheme, THEME_NAMES, useTheme } from './theme'
import { UpdateDialog } from './UpdateDialog'
import { Viewer, type Place, type ViewerHandle } from './Viewer'

const api = window.medpdf
const ZOOMS = [0.25, 0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4]
type Locked = Extract<OpenResult, { status: 'password' }>
const BAR = 'medpdf-arac-cubugu-durumu'
const NO_HITS: SearchHit[] = []
const NO_TRAIL: { back: Place[]; forward: Place[] } = { back: [], forward: [] }
const LAYOUTS: [Layout, string][] = [['single', 'Tek sayfa'], ['double', 'İki sayfa'], ['cover', 'Kapaklı iki sayfa']]

export function App() {
  const [docs, setDocs] = useState<DocState[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [locked, setLocked] = useState<Locked[]>([])
  const [recovery, setRecovery] = useState<RecoveryItem[]>([])
  const [notice, setNotice] = useState<{ text: string; bad: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [env, setEnv] = useState({ version: '', platform: '' })
  const [update, setUpdate] = useState<UpdateState>({ phase: 'idle' })
  const [showUpdate, setShowUpdate] = useState(false)
  const [side, setSide] = useState(true)
  const [clips, setClips] = useState(false)
  const [pageClips, setPageClips] = useState<{ id: string; items: Attachment[] }>({ id: '', items: [] })
  const [zoom, setZoom] = useState<Zoom>('fit')
  const [layout, setLayout] = useState<Layout>('single')
  const [mode, setMode] = useState<'normal' | 'read' | 'present'>('normal')
  const [settings, setSettings] = useState<Settings | null>(null)
  const [recent, setRecent] = useState<RecentFile[]>([])
  const [dialog, setDialog] = useState<'properties' | 'preferences' | null>(null)
  const [trail, setTrail] = useState(NO_TRAIL)
  const [tooling, setTooling] = useState<{ step: 'list' } | { step: 'pick' | 'form'; tool: ToolSpec; start: Values; page: number; rect?: Rect } | null>(null)
  const [report, setReport] = useState<Report | null>(null)
  const [homeView, setHomeView] = useState<HomeView>('tools')
  /** Başlangıçta seçilen araç; dosyası açılınca başlar. */
  const [wanted, setWanted] = useState<ToolSpec | null>(null)
  /** Sonuca gidilince liste kapanır; buradan geri açılır. */
  const [shelf, setShelf] = useState<Report | null>(null)
  const [options, setOptions] = useState<FindOptions>(FIND)
  const [choosing, setChoosing] = useState(false)
  const [naming, setNaming] = useState<{ path: number[] | null; title: string } | null>(null)
  const [reading, setReading] = useState<'speak' | 'reflow' | 'scroll' | null>(null)
  const [speaking, setSpeaking] = useState<Speaking | null>(null)
  const [lens, setLens] = useState(false)
  const [turn, setTurn] = useState(0)
  /** İkinci görünümün yakınlığı; null ise kapalı. */
  const [second, setSecond] = useState<Zoom | null>(null)
  const second2 = useRef<ViewerHandle>(null)
  const [secondScale, setSecondScale] = useState(1)
  const [scale, setScale] = useState(1)
  const [techs, setTechs] = useState<Record<string, Tech>>({})
  const [panel, setPanel] = useState<'guides' | 'layers' | 'proof' | 'media' | null>(null)
  const [page, setPage] = useState(0)
  const [editing, setEditing] = useState(false)
  const [finding, setFinding] = useState(false)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ q: string; hits: SearchHit[]; now: number } | null>(null)
  const theme = useTheme()
  const [signing, setSigning] = useState<{ step: 'setup' } | { step: 'place'; draft: Draft } | { step: 'confirm'; draft: Draft; page: number; rect: Rect; image: Uint8Array } | null>(null)
  const [reports, setReports] = useState<{ id: string; list: SignatureReport[] | null }>({ id: '', list: null })
  const [showSignatures, setShowSignatures] = useState(false)
  const [marking, setMarking] = useState<Marking>(FIRST_MARKING)
  const [bar, setBar] = useState(() => localStorage.getItem(BAR) !== 'gizli')
  const [opened, setOpened] = useState<{ page: number; index: number; at: number } | null>(null)
  const warned = useRef(new Set<string>())
  const viewer = useRef<ViewerHandle>(null)
  const scrolls = useRef(new Map<string, Place>())
  const starts = useRef(new Map<string, number>())
  const wishes = useRef<Settings | null>(null)
  wishes.current = settings
  const open = useRef(docs)
  open.current = docs
  const doc = docs.find((d) => d.id === active) ?? null
  const tech = (doc && techs[doc.id]) || NO_TECH
  const changeTech = useCallback((fn: (t: Tech) => Tech) => { if (active) setTechs((all) => ({ ...all, [active]: fn(all[active] ?? NO_TECH) })) }, [active])
  // Önizleme penceresi yokken hiçbir belge benzetilmiş renkle ya da sınır çizgisiyle kalmaz.
  useEffect(() => { if (panel !== 'proof') setTechs((all) => Object.fromEntries(Object.entries(all).map(([id, t]) => [id, { ...t, proof: NO_PROOF, boxes: false }]))) }, [panel])
  const techValue = useMemo(() => ({ tech, change: changeTech }), [tech, changeTech])
  const technical = !!tech.measure || tech.rulers || tech.coords || tech.grid || tech.boxes || panel === 'guides' || panel === 'proof'
  useEffect(() => {
    if (!doc || !technical) return
    let live = true
    api.drawing(doc.id).then(({ pages }) => { if (live) changeTech((t) => { const f = pages.find((p) => p.per && p.unit); return { ...t, pages, ...(f && !t.pages.length && t.per === 1 && { per: f.per!, unit: f.unit! }) } }) }, () => undefined)
    return () => { live = false }
  }, [doc?.id, doc?.revision, technical])

  const say = (text: string, bad = false): void => setNotice({ text, bad })
  const fail = (e: unknown): void => say((e as Error).message, true)
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), notice.bad ? 9000 : 3500)
    return () => clearTimeout(t)
  }, [notice])

  const [question, setQuestion] = useState<Question & { answer(ok: boolean): void } | null>(null)
  /** Yanıt gelene dek bekler. Aynı anda tek soru durur; yenisi gelirse öncekine “hayır” denmiş sayılır. */
  const confirm = (q: Question): Promise<boolean> => new Promise((answer) => setQuestion((old) => { old?.answer(false); return { ...q, answer } }))
  // Sıraya giren işlemler, ekrandaki değil en güncel belge durumunu görmeli.
  const states = useRef(new Map<string, DocState>())
  const queue = useRef<Promise<void>>(Promise.resolve())
  const shifting = useRef(0)
  const told = useRef(new Set<string>())
  /** Üzerinde araç çalışan belgeler. */
  const working = useRef(new Set<string>())
  const shiftedAt = useRef(new Map<string, number>())
  const put = useCallback((d: DocState) => {
    states.current.set(d.id, d)
    setDocs((all) => all.some((x) => x.id === d.id) ? all.map((x) => x.id === d.id ? d : x) : [...all, d])
  }, [])
  const accept = useCallback((results: OpenResult[]) => {
    for (const r of results) {
      if (r.status === 'ok') {
        const added = !states.current.has(r.doc.id)
        if (added) {
          starts.current.set(r.doc.id, r.page ?? 0)
          if (wishes.current) { setZoom(wishes.current.zoom); setLayout(wishes.current.layout) }
        }
        put(r.doc)
        const show = (): void => { setActive(r.doc.id); if (r.doc.info.attachments.length) setClips(true) }
        // Yarım kalan yazı varsa önce onun sorusu yanıtlanır; “Yazıya dön” denirse yeni belge sekmede bekler.
        const w = session.writer.current
        if (w) void w.commit().then((ok) => { if (ok) show(); else if (added) say(`${r.doc.name} yeni sekmede açıldı`) }); else show()
      }
      else if (r.status === 'password') setLocked((l) => [...l.filter((x) => x.token !== r.token), r])
      else say(`${r.name} açılamadı. ${r.message}`, true)
    }
  }, [put])
  const run = useCallback(async (fn: () => Promise<void>) => { try { await fn() } catch (e) { fail(e) } }, [])

  useEffect(() => {
    void run(async () => {
      const s = await api.ready()
      setEnv(s)
      setSettings(s.settings)
      wishes.current = s.settings
      setRecent(s.recent)
      setRecovery(s.recovery)
      setUpdate(s.update)
      accept(s.docs)
      if (s.paths.length) accept(await api.openPaths(s.paths))
    })
    const off = [api.onUpdate(setUpdate), api.onRecent(setRecent), api.onOpenPaths((p) => void run(async () => accept(await api.openPaths(p))))]
    return () => off.forEach((f) => f())
  }, [])

  // Sayfalara iliştirilmiş ekler belge açıldıktan sonra arka planda taranır.
  useEffect(() => {
    if (!doc) return
    let live = true
    const id = doc.id
    api.pageAttachments(id).then((items) => {
      if (!live) return
      setPageClips({ id, items })
      if (items.length && doc.revision === 0) setClips(true)
    }, () => undefined)
    return () => { live = false }
  }, [doc?.id, doc?.revision])
  const attachments = doc ? [...doc.info.attachments, ...(pageClips.id === doc.id ? pageClips.items : [])] : []

  useEffect(() => { setFound(null) }, [active, doc?.revision])
  useEffect(() => { setEditing(false); setSigning(null); setShowSignatures(false); setOpened(null); setTrail(NO_TRAIL); setTooling((t) => t?.step === 'pick' ? null : t); setReading(null); setTurn(0); setSecond(null); setDialog((d) => d === 'properties' ? null : d); if (!active) setMode('normal') }, [active])
  useEffect(() => { void api.fullScreen(mode === 'present') }, [mode === 'present'])
  // Kaldığı sayfa, kaydırma durulunca hatırlanır.
  useEffect(() => {
    if (!active) return
    const t = setTimeout(() => void api.savePage(active, page), 600)
    return () => clearTimeout(t)
  }, [active, page])
  useEffect(() => {
    if (!doc?.info.signatures) return
    let live = true
    const id = doc.id
    setReports({ id, list: null })
    const show = (list: SignatureReport[]): void => { if (live) setReports({ id, list }) }
    // Önce yalnızca belgedeki verilerle, sonra tanınan kurumlara iptal durumu sorularak.
    api.signatures(id, 'offline').then((list) => { show(list); return live ? api.signatures(id, 'auto').then(show) : undefined }).catch((e) => { if (live) fail(e) })
    return () => { live = false }
  }, [doc?.id, doc?.revision, doc?.info.signatures])

  /** Belge değişiklikleri sırayla uygulanır; işlem sürerken gelen geri al ve kaydet istekleri kaybolmaz. */
  const mutate = (fn: (d: DocState) => Promise<DocState | null>, shifts = true): Promise<void> => {
    if (!doc) return Promise.resolve()
    const id = doc.id
    setBusy(true)
    if (shifts) shifting.current++
    const job = queue.current.then(() => run(async () => {
      const d = states.current.get(id)
      const next = d && await fn(d)
      if (next) { put(next); if (shifts) shiftedAt.current.set(id, next.revision) }
    }))
    queue.current = job
    return job.finally(() => { if (shifts) shifting.current--; if (queue.current === job) setBusy(false) })
  }
  // Sayfa numarasına bağlı işlemler beklemede başka sayfaya denk gelebilir; bu yüzden meşgulken başlatılmaz.
  const apply = async (d: DocState, e: Edit): Promise<DocState | null> => {
    if (d.info.signatures && !warned.current.has(d.id)) {
      if (!await confirm({ title: 'Bu belge imzalı', text: 'Değiştirirsen imza geçersiz görünebilir. Bu belge için bir daha sorulmaz.', yes: 'Yine de değiştir' })) return null
      warned.current.add(d.id)
    }
    return api.edit(d.id, e)
  }
  const edit = (e: Edit): void => void (!busy && mutate((d) => apply(d, e)))
  /** Notlar ve form alanları art arda girilebilir. Yalnızca sayfa ya da not sırası değiştiyse eski yerlerine göre işlenmez. */
  const mark: SendEdit = async (e, seen, warning) => {
    if (!doc) return false
    const removes = e.type === 'noteDelete'
    if (shifting.current || seen < (shiftedAt.current.get(doc.id) ?? 0) || (removes && busy)) { say('Önceki işlem bitmeden yapılamadı. Yeniden dene.', true); return false }
    let ok = false
    await mutate(async (d) => { const next = await apply(d, e); ok = !!next; return next }, removes || e.type === 'erase')
    // Raptiye kapalıysa araç bir kez kullanılınca bırakılır; bu arada başka araç seçildiyse ona dokunulmaz.
    if (ok && (e.type === 'notes' || e.type === 'attachNote')) setMarking((m) => !m.keep && m.tool === marking.tool ? { ...m, tool: null } : m)
    if (ok && warning && !told.current.has(doc.id)) { told.current.add(doc.id); say(warning, true) }
    return ok
  }
  /** Son yazının belgeye neden geçemediği; boşsa kullanıcı vazgeçmiştir. */
  const refused = useRef('')
  const session = useEditSession(async (e) => {
    let ok = false
    refused.current = ''
    await mutate(async (d) => {
      let next: DocState | null
      try { next = await apply(d, e) } catch (err) {
        const why = (err as Error).message
        if (why !== SIDE_EFFECT && why !== NO_ROOM) { refused.current = why; throw err }
        if (!await confirm(why === NO_ROOM ? { title: 'Yazı bu sayfaya sığmıyor', text: 'Yine de değiştirirsen alttaki bölümler sıkışacak ya da sayfanın dışında kalacak.', yes: 'Yine de değiştir', no: 'Yazıya dön' } : { title: 'Sayfanın görünümü değişecek', text: why, yes: 'Yine de değiştir' })) return null
        try { next = await apply(d, { ...e, force: true }) } catch (e2) { refused.current = (e2 as Error).message; throw e2 }
      }
      ok = !!next
      return next
    })
    return ok
  }, async (at, all) => { const t = TOOLS.find((x) => x.id === 'scanEdit'); if (t) await run(async () => { const bad = await useTool(t, { ...defaults(t), pages: all ? '' : String(at + 1) }, at); if (bad) say(bad, true) }) })
  const save = (as = false): Promise<void> => mutate(async (d) => {
    if (!as && !d.dirty && d.path) return null
    const next = await api.save(d.id, as)
    if (next) say('Kaydedildi')
    return next
  }, false)
  const close = (id: string): Promise<void> => run(async () => {
    if (id === active && !await parted()) return
    await queue.current
    // Araç, üzerinde çalıştığı belge kapanırsa yarıda kalır ve penceresi kilitlenir.
    if (working.current.has(id)) { document.querySelector<HTMLElement>('.tool-form .actions button')?.focus(); say('Bu belgede bir iş sürüyor. Bitince ya da durdurunca kapatabilirsin.', true); return }
    if (id === active) await api.savePage(id, page)
    if (!await api.close(id)) return
    states.current.delete(id)
    scrolls.current.delete(id)
    starts.current.delete(id)
    // Beklerken başka belge açılmış ya da değişmiş olabilir; liste o anki hâlinden süzülür.
    const i = open.current.findIndex((d) => d.id === id)
    const rest = open.current.filter((d) => d.id !== id)
    setDocs((all) => all.filter((d) => d.id !== id))
    // Kapanan belge için açılmış araç penceresi başka belgeye uygulanmasın.
    if (active === id) setTooling((t) => t?.step === 'form' && t.tool.free ? t : null)
    setActive((a) => a === id ? rest[Math.min(i, rest.length - 1)]?.id ?? null : a)
  })
  const toggleBar = (): void => { localStorage.setItem(BAR, bar ? 'gizli' : 'acik'); setBar(!bar); setMarking({ ...marking, tool: null }) }
  const startSign = (): void => settled(() => { setEditing(false); setTurn(0); setReading(null); setMarking({ ...marking, tool: null }); setSigning({ step: 'setup' }) })
  const openClip = (key: string): void => void (doc && run(async () => { const r = await api.openAttachment(doc.id, key); if (r) accept([r]) }))
  const attach = (): void => void mutate((d) => api.addAttachment(d.id))
  const step = useCallback((dir: 1 | -1) => setZoom(() =>
    dir > 0 ? ZOOMS.find((z) => z > scale + 0.01) ?? ZOOMS.at(-1)! : ZOOMS.findLast((z) => z < scale - 0.01) ?? ZOOMS[0]), [scale])

  /** Uzağa atlayınca eski yer hatırlanır; "Önceki görünüm" oraya döner. */
  const jump = (p: number, y?: number): void => {
    const v = viewer.current
    if (!v) return
    const from = v.place()
    if (from.page !== p) setTrail((t) => ({ back: [...t.back.slice(-49), from], forward: [] }))
    v.goTo(p, y)
  }
  const travel = (dir: 'back' | 'forward'): void => {
    const v = viewer.current
    const to = trail[dir].at(-1)
    if (!v || !to) return
    const here = v.place()
    setTrail(dir === 'back' ? { back: trail.back.slice(0, -1), forward: [...trail.forward, here] } : { back: [...trail.back, here], forward: trail.forward.slice(0, -1) })
    v.restore(to)
  }
  /** Okuma ve tam ekranda araçlar görünmez; açık kalan araç da bırakılır. */
  const switchMode = (next: typeof mode): void => {
    if (doc) settled(() => {
      setMarking((m) => ({ ...m, tool: null }))
      setFinding(false)
      setMode(mode === next ? 'normal' : next)
      if (mode !== next) say('Çıkmak için Esc tuşuna bas')
    })
  }

  const accepted = (r: ToolResult): void => {
    if (r.state) { put(r.state); shiftedAt.current.set(r.state.id, r.state.revision) }
    if (r.open) accept(r.open)
    if (r.report) { setReport(r.report); setShelf(null) }
    if (r.message) say(r.message)
  }
  /** Araç, belgenin bekleyen değişiklikleri bitince çalışır. Hata metni pencerede gösterilmek üzere döner. */
  const useTool = async (tool: ToolSpec, values: Values, at: number, rect?: Rect): Promise<string | null> => {
    if (doc) working.current.add(doc.id)
    await queue.current
    setBusy(true)
    try {
      const r = await api.tool(tool.id, doc?.id ?? null, { values, page: at, rect })
      if (r) { setTooling(null); accepted(r) }
      return null
    } catch (e) { return (e as Error).message } finally { setBusy(false); if (doc) working.current.delete(doc.id) }
  }
  const startTool = async (tool: ToolSpec, start: Values = {}, at = page): Promise<void> => {
    if (!await settle()) return
    setMarking((m) => ({ ...m, tool: null }))
    setSigning(null)
    if (tool.local && !tool.pick) { setTooling(null); commands[tool.local](); return }
    if (tool.id === 'meta' && doc) { const p = await api.properties(doc.id); start = { Title: p.title, Author: p.author, Subject: p.subject, Keywords: p.keywords } }
    if (tool.pick) { setMode('normal'); setTurn(0); setReading(null); setTooling({ step: 'pick', tool, start, page: at }) }
    else if (tool.fields?.length || tool.warn || tool.id === 'batch') setTooling({ step: 'form', tool, start, page: at })
    else { setTooling(null); const working = `${tool.name}: çalışıyor`; say(working); const bad = await useTool(tool, start, at); if (bad) say(bad, true); else setNotice((n) => n?.text === working ? null : n) }
  }
  const openFor = async (tool: ToolSpec): Promise<void> => {
    const res = await api.openDialog()
    if (res.some((r) => r.status !== 'error')) setWanted(tool)
    accept(res)
  }
  useEffect(() => { if (doc && wanted) { setWanted(null); void run(() => startTool(wanted, {}, starts.current.get(doc.id) ?? 0)) } }, [doc?.id, wanted])
  const favourite = (id: string): void => void run(async () => {
    if (settings) setSettings(await api.setSettings({ ...settings, favourites: settings.favourites.includes(id) ? settings.favourites.filter((x) => x !== id) : [...settings.favourites, id] }))
  })
  const drawn = (tool: ToolSpec, start: Values, at: number, rect: Rect): void => {
    if (tool.local === 'zoomArea') { setTooling(null); const v = viewer.current; if (v) setZoom(v.zoomTo(at, rect)); return }
    if (tool.id === 'editText' && doc) {
      void run(async () => {
        const l = await api.lineAt(doc.id, at, rect.x, rect.y)
        if (l) setTooling({ step: 'form', tool, start: { text: l.text, size: l.size, color: `#${l.color.map((c) => c.toString(16).padStart(2, '0')).join('')}` }, page: at, rect })
        else say('Burada değiştirilebilen yazı yok. Sayfa taranmışsa yazı bir resmin parçasıdır.', true)
      })
      return
    }
    if (tool.fields?.length || tool.warn) setTooling({ step: 'form', tool, start, page: at, rect })
    else { setTooling(null); void useTool(tool, start, at, rect).then((bad) => { if (bad) say(bad, true) }) }
  }

  const asked = `${query}\n${JSON.stringify(options)}`
  const show = (hits: SearchHit[], now: number): void => { const h = hits[now]; jump(h.page, h.rects[0]?.y ?? 0) }
  const find = (dir: 1 | -1): Promise<void> => run(async () => {
    if (!doc || !query.trim()) return
    if (found?.q === asked) {
      if (!found.hits.length) return
      const now = (found.now + dir + found.hits.length) % found.hits.length
      setFound({ ...found, now })
      show(found.hits, now)
      return
    }
    const hits = await api.search(doc.id, query, options)
    const now = Math.max(0, hits.findIndex((h) => h.page >= page))
    setFound({ q: asked, hits, now })
    if (hits.length) show(hits, now)
  })

  const closeFind = (): void => { setFinding(false); setFound(null); document.querySelector<HTMLElement>('.toolbar [aria-label="Bul"]')?.focus() }
  // Sayfada yer seçilirken klavye doğrudan o sayfada başlar.
  const placing = signing?.step === 'place' || tooling?.step === 'pick'
  useEffect(() => { if (placing) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-page="${page}"] .placement`)?.focus({ preventScroll: true })) }, [placing])

  const place = (page: number, rect: Rect): Promise<void> => run(async () => {
    if (signing?.step !== 'place') return
    const { draft } = signing
    const when = new Date().toLocaleString('tr', { dateStyle: 'short', timeStyle: 'short' })
    const lines = draft.method.kind === 'visual' ? null : ['Elektronik imza', draft.method.cert.name, when, ...(draft.reason ? [draft.reason] : [])]
    setSigning({ step: 'confirm', draft, page, rect, image: await signatureImage(draft.graphic, lines, rect.w, rect.h) })
  })
  /** Başarılıysa null, değilse onay penceresinde gösterilecek hatayı döner. */
  const sign = async (pin: string): Promise<string | null> => {
    if (signing?.step !== 'confirm' || !doc) return null
    const { draft: { method, reason, tsa, certify }, page, rect, image } = signing
    if (method.kind === 'visual') { edit({ type: 'stamp', page, rect, image }); setSigning(null); return null }
    const source: SignRequest['source'] = method.kind === 'file' ? { kind: 'file', token: method.token, secret: method.password }
      : { kind: 'card', library: method.card.library, slot: method.card.slot, certId: method.cert.id, secret: pin }
    let problem: string | null = null
    let note = ''
    await mutate(async (d) => {
      try {
        const r = await api.sign(d.id, { page, rect, image, reason, tsa, source, certify })
        if (tsa && !r.longTerm) note = '. İptal bilgisi alınamadığı için uzun süreli doğrulama eklenemedi'
        return r.state
      } catch (e) { problem = (e as Error).message; return null }
    })
    if (problem) return problem
    setSigning(null)
    await mutate(async (d) => {
      const saved = await api.saveSigned(d.id)
      say(saved ? `İmzalandı ve ${saved.name} olarak kaydedildi${note}` : `İmzalandı, henüz kaydedilmedi${note}`)
      return saved
    })
    return null
  }

  /** İmleç hâlâ bir alandaysa yazılan değer önce belgeye geçer. */
  const settle = (): Promise<boolean> => { const w = written(); const el = document.activeElement as HTMLElement | null; if (el?.closest('.marks')) el.blur(); return w }
  /** Açık yazı kutusundaki yazı; `false`, kullanıcı “Yazıya dön” dedi ya da yazı işlenemedi demektir. */
  const written = (): Promise<boolean> => session.writer.current?.commit() ?? Promise.resolve(true)
  /** Kapanıştan önce: işlenemeyen yazı pencereyi kilitlemesin diye atılabilir. */
  const parted = async (): Promise<boolean> => await settle() || (!!refused.current && await confirm({ title: 'Yazdığın yazı belgeye eklenemedi', text: refused.current, yes: 'Yazıyı atıp kapat', no: 'Yazıya dön', danger: true }))
  /** Yazı kutusunu kapatacak her iş, yazı belgeye geçtikten sonra yapılır. */
  const settled = (then: () => void): void => void settle().then((ok) => { if (ok) then() })
  const commands: Record<string, () => void> = {
    open: () => void run(async () => accept(await api.openDialog())),
    edit: () => { if (doc) settled(() => { if (!editing) { setMode('normal'); setTurn(0); setSecond(null); setReading(null); setSigning(null); setSide(true); setPanel(null); setTooling(null); setMarking((m) => ({ ...m, tool: null })); changeTech((t) => ({ ...t, measure: null })) } session.setAdding(false); session.pick(null); setEditing(!editing) }) },
    sign: () => { if (doc) startSign() },
    save: () => settled(() => void save()), saveAs: () => settled(() => void save(true)),
    marks: () => { if (doc) toggleBar() },
    print: () => settled(() => void run(async () => { if (doc) { say('Yazdırma hazırlanıyor'); await queue.current; await api.print(doc.id) } })),
    close: () => { if (doc) void close(doc.id) },
    undo: () => void written().then((ok) => { if (ok) void mutate(async (d) => d.canUndo ? api.undo(d.id) : null) }),
    redo: () => void written().then((ok) => { if (ok) void mutate(async (d) => d.canRedo ? api.redo(d.id) : null) }),
    find: () => { if (doc) setFinding(true) },
    zoomIn: () => step(1), zoomOut: () => step(-1), fit: () => setZoom('fit'), fitPage: () => setZoom('page'), actual: () => setZoom(1),
    read: () => switchMode('read'), present: () => switchMode('present'),
    leavePresent: () => setMode((m) => m === 'present' ? 'normal' : m),
    back: () => travel('back'), forward: () => travel('forward'),
    goPage: () => { setMode('normal'); setTimeout(() => document.querySelector<HTMLInputElement>('.page-box input')?.focus()) },
    // Ekrandaki sayfa sorulur; art arda basışta `page` geride kalabilir.
    next: () => { const v = viewer.current; if (v && doc) v.goTo(Math.min(v.place().page + 1, doc.info.pages.length - 1)) },
    previous: () => { const v = viewer.current; if (v) v.goTo(Math.max(v.place().page - 1, 0)) },
    first: () => { if (doc) jump(0) }, last: () => { if (doc) jump(doc.info.pages.length - 1) },
    speak: () => { if (doc) setReading((r) => r === 'speak' ? null : 'speak') },
    reflow: () => { if (doc) { setMode('normal'); setReading((r) => r === 'reflow' ? null : 'reflow') } },
    autoScroll: () => { if (doc) setReading((r) => r === 'scroll' ? null : 'scroll') },
    lens: () => { if (doc) setLens((l) => { if (!l) say('Kapatmak için Esc tuşuna bas'); return !l }) },
    turnView: () => { if (doc) { setMarking((m) => ({ ...m, tool: null })); setTurn((t) => (t + 90) % 360); say(turn === 270 ? 'Görünüm eski hâline döndü' : 'Yalnızca görünüm döndü; bu sırada not eklenemez') } },
    divide: () => { if (doc) { setMode('normal'); setSecond((s) => s === null ? 'fit' : null) } },
    measure: () => { if (doc) settled(() => { setMode('normal'); setTurn(0); setReading(null); setMarking((m) => ({ ...m, tool: null })); changeTech((t) => ({ ...t, measure: t.measure ? null : 'distance' })) }) },
    stopMeasure: () => { if (tech.measure) changeTech((t) => ({ ...t, measure: null, done: [] })) },
    guides: () => { if (doc) { setMode('normal'); setTurn(0); setPanel((p) => p === 'guides' ? null : 'guides'); if (panel !== 'guides' && !tech.rulers && !tech.grid) changeTech((t) => ({ ...t, rulers: true, coords: true })) } },
    proof: () => { if (doc) { setMode('normal'); setPanel((p) => p === 'proof' ? null : 'proof') } },
    media: () => { if (doc) { setMode('normal'); setPanel((p) => p === 'media' ? null : 'media') } },
    layers: () => { if (doc) { setMode('normal'); setPanel((p) => p === 'layers' ? null : 'layers') } },
    tools: () => settled(() => { if (doc) setTooling({ step: 'list' }); else { setHomeView('tools'); requestAnimationFrame(() => document.querySelector<HTMLElement>('.home-search input')?.focus()) } }),
    properties: () => { if (doc) settled(() => setDialog('properties')) },
    preferences: () => settled(() => setDialog('preferences'))
  }
  useEffect(() => { if (settings) setMemory(settings.formMemory) }, [settings?.formMemory])
  const now = { commands, parted, mode, editing, placing, adding: session.adding, stopAdding: () => session.setAdding(false) }
  const latest = useRef(now)
  latest.current = now
  // Pencere kapanırken yarım kalan yazı önce belgeye geçer; “Yazıya dön” kapanışı durdurur.
  useEffect(() => api.onLeaving(() => latest.current.parted()), [])
  // Tam ekranda pencere açan komutlar çalışmaz.
  useEffect(() => api.onCommand((c) => {
    // Onay sorusu yanıtlanmadan kısayol çalışmaz; sırada beklerse yanıttan sonra beklenmedik iş yapar.
    if (c !== 'leavePresent' && document.querySelector('dialog.confirm[open]')) return
    if ((c === 'undo' || c === 'redo') && document.activeElement?.matches('input:not([type=checkbox], [type=radio]), textarea, [contenteditable=true]')) return void document.execCommand(c)
    if (latest.current.mode !== 'present' || ['present', 'leavePresent', 'save'].includes(c)) latest.current.commands[c]?.()
  }), [])
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      const typing = (e.target as HTMLElement).matches?.('input:not([type=checkbox], [type=radio]), textarea, [contenteditable=true]')
      if (e.key === 'Escape' && latest.current.editing && !document.querySelector('dialog[open]')) { if (latest.current.adding) latest.current.stopAdding(); else if (!latest.current.placing) latest.current.commands.edit() }
      if (e.key === 'Escape') { setLens(false); latest.current.commands.stopMeasure(); setReading((r) => r === 'scroll' ? null : r); setSigning((s) => s?.step === 'place' ? null : s); setTooling((t) => t?.step === 'pick' ? null : t); setMarking((m) => m.tool ? { ...m, tool: null } : m) }
      const { commands: run, mode } = latest.current
      if (document.querySelector('dialog[open]')) return
      const does = (name: string): void => { e.preventDefault(); run[name]() }
      if (mode === 'present') {
        const to = ({ ArrowRight: 'next', ArrowDown: 'next', PageDown: 'next', ' ': 'next', Enter: 'next', ArrowLeft: 'previous', ArrowUp: 'previous', PageUp: 'previous', Backspace: 'previous', Home: 'first', End: 'last', Escape: 'present', F11: 'present' } as Record<string, string>)[e.key]
        if (to && !e.ctrlKey && !e.metaKey) does(to)
        return
      }
      if (e.key === 'Escape' && mode === 'read' && !typing) does('read')
      if (e.key === 'F11') does('present')
      if (e.altKey && !typing && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) does(e.key === 'ArrowLeft' ? 'back' : 'forward')
      // Mac'te yazı alanının geri alması menüden gelir; menü belgeninkine ayrıldığı için burada yapılır.
      if (typing && e.metaKey && !e.altKey && e.key.toLowerCase() === 'z') { e.preventDefault(); document.execCommand(e.shiftKey ? 'redo' : 'undo'); return }
      if (!(e.ctrlKey || e.metaKey) || e.altKey || typing) return
      const letter = e.key.toLowerCase()
      if (letter === 'z') does(e.shiftKey ? 'redo' : 'undo')
      else if (letter === 'y') does('redo')
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  const item = (label: string, command: string, keys?: string, more?: Partial<MenuItem>): MenuItem => ({ label, keys, run: () => latest.current.commands[command](), ...more })
  const none = { disabled: !doc }
  const pick = (label: string, on: boolean, run: () => void, keys?: string): MenuItem => ({ label, keys, checked: on, run })
  const menu: MenuList = [
    item('Aç…', 'open', 'Ctrl+O'),
    { label: 'Son dosyalar', disabled: !recent.length, items: [...recent.map((r) => ({ label: r.name, run: () => openRecent(r) })), null, { label: 'Listeyi temizle', run: () => void run(api.clearRecent) }] },
    null,
    item('Kaydet', 'save', 'Ctrl+S', { disabled: !doc || (!busy && !doc.dirty && !!doc.path) }),
    item('Farklı kaydet…', 'saveAs', 'Ctrl+Shift+S', none),
    item('Yazdır…', 'print', 'Ctrl+P', none),
    item('Belgeyi kapat', 'close', 'Ctrl+W', none),
    null,
    item('Geri al', 'undo', 'Ctrl+Z', { disabled: !doc || (!busy && !doc.canUndo) }),
    item('Yinele', 'redo', 'Ctrl+Y', { disabled: !doc || (!busy && !doc.canRedo) }),
    item('Bul…', 'find', 'Ctrl+F', none),
    null,
    { label: 'Yakınlık', ...none, items: [
      item('Yakınlaştır', 'zoomIn', 'Ctrl++'), item('Uzaklaştır', 'zoomOut', 'Ctrl+-'), null,
      pick('Genişliğe sığdır', zoom === 'fit', () => setZoom('fit'), 'Ctrl+0'), pick('Sayfaya sığdır', zoom === 'page', () => setZoom('page'), 'Ctrl+2'), pick('Gerçek boyut', zoom === 1, () => setZoom(1), 'Ctrl+1')
    ] },
    { label: 'Sayfa düzeni', ...none, items: LAYOUTS.map(([l, name]) => pick(name, layout === l, () => setLayout(l))) },
    { label: 'Sayfada gezin', ...none, items: [
      item('Sayfaya git…', 'goPage', 'Ctrl+Shift+N'), item('İlk sayfa', 'first', undefined, { disabled: page === 0 }), item('Son sayfa', 'last', undefined, { disabled: page + 1 === doc?.info.pages.length }), null,
      item('Önceki görünüm', 'back', 'Alt+Sol', { disabled: !trail.back.length }), item('Sonraki görünüm', 'forward', 'Alt+Sağ', { disabled: !trail.forward.length })
    ] },
    item('Okuma modu', 'read', 'Ctrl+H', { ...none, checked: mode === 'read' }),
    item('Tam ekran', 'present', 'F11', none),
    { label: 'Okuma kolaylıkları', ...none, items: [
      item('Sesli oku', 'speak', 'Ctrl+Shift+V', { checked: reading === 'speak' }), item('Düz metin görünümü', 'reflow', 'Ctrl+4', { checked: reading === 'reflow' }), item('Kendiliğinden kaydır', 'autoScroll', undefined, { checked: reading === 'scroll' }),
      item('Büyüteç', 'lens', undefined, { checked: lens }), item('Görünümü döndür', 'turnView', 'Ctrl+Shift+R'), item('Yan yana iki görünüm', 'divide', undefined, { checked: second !== null })
    ] },
    { label: 'Ölçme ve çizim', ...none, items: [
      item('Ölç', 'measure', undefined, { checked: !!tech.measure }), item('Cetvel, ızgara ve kılavuz', 'guides', undefined, { checked: panel === 'guides' }), item('Katmanlar', 'layers', undefined, { checked: panel === 'layers' }), item('Baskı önizleme', 'proof', undefined, { checked: panel === 'proof' }), item('Ses ve video', 'media', undefined, { checked: panel === 'media' })
    ] },
    null,
    item('PDF Düzenle', 'edit', 'Ctrl+Shift+E', { ...none, checked: editing }),
    item('İmzala…', 'sign', undefined, none),
    item('Araçlar…', 'tools', 'Ctrl+Shift+A'),
    item('Belge özellikleri…', 'properties', 'Ctrl+D', none),
    item('Tercihler…', 'preferences', 'Ctrl+K'),
    { label: 'Sürüm ve güncelleme…', run: () => setShowUpdate(true) },
    null,
    { label: 'Çık', run: () => void api.quit() }
  ]
  const openRecent = (r: RecentFile): void => void run(async () => accept(await api.openPaths([r.path])))
  const normal = mode === 'normal'

  const ask = locked[0]
  const signatures = reports.id === doc?.id ? reports.list : null
  const badge = summary(signatures)
  return (
    <div className={`app ${env.platform} ${mode}${settings && settings.paper !== 'normal' ? ' papered' : ''}`} onDragOver={(e) => e.preventDefault()} onDrop={(e) => {
      e.preventDefault()
      const files = [...e.dataTransfer.files]
      if (files.length) void run(async () => accept(await api.openFiles(files)))
    }}>
      {mode !== 'present' && <header className="titlebar">
        <AppMenu list={menu} />
        <span className="brand">MED-PDF</span>
        <button className={doc ? 'home-tab' : 'home-tab on'} aria-current={!doc} aria-label="Başlangıç" title="Başlangıç" onClick={() => settled(() => setActive(null))}><Icon name="home" /><span>Başlangıç</span></button>
        <Tabs docs={docs} active={active} onPick={(id) => settled(() => setActive(id))} onClose={(id) => void close(id)} />
        <button className="update-button theme-button" title="Temayı değiştir" aria-label={`Tema: ${THEME_NAMES[theme]}. Değiştir`} onClick={nextTheme}>
          <Icon name={theme} />{THEME_NAMES[theme]}
        </button>
        <button className={update.phase === 'ready' || update.phase === 'available' ? 'update-button ready' : update.phase === 'downloading' ? 'update-button' : 'update-button calm'} title="Sürüm ve güncelleme" onClick={() => setShowUpdate(true)}>
          <Icon name="update" />{update.phase === 'ready' ? `${update.version} hazır` : update.phase === 'available' ? `${update.version} çıktı` : update.phase === 'downloading' ? `Yüzde ${update.percent}` : 'Güncelleme'}
        </button>
      </header>}

      {doc ? (
        <>
          {normal && <div className="toolbar" role="toolbar" aria-label="Belge araçları">
            <Tool icon="pages" label="Yan paneli göster" active={side} onClick={() => setSide(!side)} />
            <span className="gap" />
            <Tool icon="open" label="Aç" onClick={commands.open} />
            <Tool icon="save" label="Kaydet" disabled={!busy && !doc.dirty && !!doc.path} onClick={commands.save} />
            <Tool icon="print" label="Yazdır" onClick={commands.print} />
            <Tool icon="undo" label="Geri al" disabled={!busy && !doc.canUndo} onClick={commands.undo} />
            <Tool icon="redo" label="Yinele" disabled={!busy && !doc.canRedo} onClick={commands.redo} />
            <span className="fill" />
            <PageBox page={page} count={doc.info.pages.length} onGo={jump} />
            <span className="gap" />
            <Tool icon="minus" label="Uzaklaştır" onClick={commands.zoomOut} />
            <output className="zoom">%{Math.round(scale * 100)}</output>
            <Tool icon="add" label="Yakınlaştır" onClick={commands.zoomIn} />
            <Tool icon="fit" label="Genişliğe sığdır" active={zoom === 'fit'} onClick={commands.fit} />
            <span className="fill" />
            {doc.info.signatures > 0 && <button className={badge.bad ? 'signed bad' : 'signed'} title="İmza ayrıntıları" onClick={() => setShowSignatures(true)}><Icon name={badge.bad ? 'warn' : 'sign'} />{badge.text}</button>}
            <Tool icon="marker" label="Araç çubuğunu göster" active={bar} onClick={toggleBar} />
            <Tool icon="tools" label="Araçlar" onClick={commands.tools} />
            {editing && normal && <TechContext value={techValue}><RulerButton page={page} width={doc.info.pages[page]?.width ?? 595} onMore={commands.guides} /></TechContext>}
            <button className={editing ? 'sign-button on' : 'sign-button'} aria-pressed={editing} title="Yazıları ve resimleri yerinde değiştir (Ctrl+Shift+E)" aria-label="PDF Düzenle" onClick={commands.edit}><Icon name="editText" />PDF Düzenle</button>
            <Tool icon="search" label="Bul" active={finding} onClick={() => setFinding(!finding)} />
            <Tool icon="clip" label="Ekleri göster" active={clips} onClick={() => setClips(!clips)}>
              {attachments.length > 0 && <span className="count">{attachments.length}</span>}
            </Tool>
          </div>}
          {normal && settings?.toolRow && settings.favourites.length > 0 && <div className="tool-row" role="toolbar" aria-label="Sık kullanılan araçlar">
            {settings.favourites.map((id) => TOOLS.find((t) => t.id === id)).filter((t) => !!t).map((t) => <button key={t.id} type="button" title={t.hint} disabled={!doc && !t.free} onClick={() => void run(() => startTool(t))}>{t.name}</button>)}</div>}
          <TechContext value={techValue}><EditContext value={session}><main className="desk">
            {editing && normal && <EditPanel page={page} count={doc.info.pages.length} busy={busy} onClose={commands.edit} onTool={(t) => void run(() => startTool(t))} onEdit={(e) => settled(() => edit(e))}
              onReplace={() => { const p = session.picked; const t = TOOLS.find((x) => x.id === 'image')!; if (p) setTooling({ step: 'form', tool: { ...t, name: 'Resmi değiştir', action: 'Değiştir' }, start: {}, page: p.page, rect: p.block.rect }) }} />}
            {side && !editing && normal && <Sidebar favourites={settings?.favourites ?? []} onTool={(t) => void run(() => startTool(t))} onAllTools={commands.tools} doc={doc} page={page} busy={busy} onGo={(p) => jump(p)} onEdit={edit} onNameBookmark={(path, title) => setNaming({ path, title })}
              onNote={(n) => { setMarking({ ...marking, tool: null }); jump(n.page, n.rect.y); setOpened({ page: n.page, index: n.index, at: Date.now() }) }}
              onInsert={(at) => void mutate((d) => api.insert(d.id, at))} />}
            <div className={second !== null && normal ? 'center divided' : 'center'} data-ruled={tech.rulers && normal && !turn}>
              {finding && (
                <form className="find" role="search" onSubmit={(e) => { e.preventDefault(); void find(1) }}>
                  <input autoFocus value={query} placeholder="Belgede ara" aria-label="Belgede ara" onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Escape') { closeFind() } if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); void find(-1) } }} />
                  <output>{found && found.q === asked && (found.hits.length ? `${found.now + 1} / ${found.hits.length}${found.hits.length >= MAX_HITS ? '+' : ''}` : 'Sonuç yok')}</output>
                  <Tool icon="sliders" label="Arama seçenekleri" active={choosing || JSON.stringify(options) !== JSON.stringify(FIND)} onClick={() => setChoosing(!choosing)} />
                  <Tool icon="up" label="Önceki" onClick={() => void find(-1)} />
                  <Tool icon="down" label="Sonraki" onClick={() => void find(1)} />
                  <Tool icon="close" label="Aramayı kapat" onClick={() => { closeFind() }} />
                  {choosing && <fieldset>{([['matchCase', 'Büyük küçük harf ayrı'], ['accents', 'Aksanlar ayrı (ş ile s)'], ['word', 'Yalnızca tam sözcük'], ['near', 'Sözcükler yakın olsun']] as const).map(([k, l]) => <label key={k}><input type="checkbox" checked={options[k]} onChange={(e) => setOptions({ ...options, [k]: e.target.checked })} />{l}</label>)}</fieldset>}
                </form>
              )}
              {bar && normal && !editing && reading !== 'reflow' && signing?.step !== 'place' && tooling?.step !== 'pick' && <QuickBar value={marking} doc={doc} busy={busy} onChange={setMarking} onEdit={mark} onSign={startSign}
                onFind={() => setFinding(true)} onAttach={() => { setClips(true); attach() }} onHide={toggleBar} />}
              {!signing && <MarkOptions value={marking} onChange={setMarking} />}
              {signing?.step === 'place' && <div className="placing" role="status">İmza yerini sürükleyerek çiz ya da bir noktaya tıkla
                <button className="button" onClick={() => setSigning(null)}>Vazgeç</button></div>}
              {tooling?.step === 'pick' && <div className="placing" role="status">{tooling.tool.pick}
                <button className="button" onClick={() => setTooling(null)}>Vazgeç</button></div>}
              <Viewer key={doc.id} ref={viewer} doc={doc} turn={mode === 'present' ? 0 : turn} lens={lens} speaking={speaking} zoom={zoom} layout={layout} present={mode === 'present'} hits={found?.hits ?? NO_HITS} current={found?.now ?? -1}
                initialPlace={scrolls.current.get(doc.id)} initialPage={starts.current.get(doc.id) ?? 0} onScroll={(t) => scrolls.current.set(doc.id, t)}
                onPage={setPage} onScale={setScale} onZoom={step} marking={marking} editing={editing && normal} gutter={bar && normal && !editing} opened={opened} onEdit={mark} onFile={openClip}
                onPlace={signing?.step === 'place' ? (p, r) => void place(p, r) : tooling?.step === 'pick' ? (p, r) => drawn(tooling.tool, tooling.start, p, r) : null}
                exact={tooling?.step === 'pick'} point={tooling?.step === 'pick' && !!tooling.tool.point} onLink={(l) => { if (l.page !== null) jump(l.page); else if (l.uri) void run(() => api.openLink(l.uri!)) }} />
              {second !== null && normal && <div className="second">
                <div className="second-bar"><Tool icon="minus" label="İkinci görünümü uzaklaştır" onClick={() => setSecond(ZOOMS.findLast((z) => z < secondScale - 0.01) ?? ZOOMS[0])} /><Tool icon="add" label="İkinci görünümü yakınlaştır" onClick={() => setSecond(ZOOMS.find((z) => z > secondScale + 0.01) ?? ZOOMS.at(-1)!)} />
                  <Tool icon="close" label="İkinci görünümü kapat" onClick={() => setSecond(null)} /></div>
                <Viewer key={`${doc.id}-2`} ref={second2} doc={doc} turn={turn} lens={false} speaking={null} zoom={second} layout="single" present={false} hits={NO_HITS} current={-1} initialPlace={undefined} initialPage={page}
                  onScroll={() => undefined} onPage={() => undefined} onScale={setSecondScale} onZoom={(d) => setSecond(d > 0 ? ZOOMS.find((z) => z > secondScale + 0.01) ?? ZOOMS.at(-1)! : ZOOMS.findLast((z) => z < secondScale - 0.01) ?? ZOOMS[0])}
                  onPlace={null} exact={false} onLink={(l) => { if (l.page !== null) second2.current?.goTo(l.page); else if (l.uri) void run(() => api.openLink(l.uri!)) }} marking={null} gutter={false} opened={null} onEdit={mark} onFile={openClip} />
              </div>}
              {tech.measure && normal && reading !== 'reflow' && <MeasureBar page={page} onClose={() => changeTech((t) => ({ ...t, measure: null, done: [] }))}
                onNotes={(notes) => void mark({ type: 'notes', notes }, doc.revision)} onCopy={(t) => void run(async () => { await navigator.clipboard.writeText(t); say('Ölçüler kopyalandı') })} />}
              {panel === 'guides' && normal && <GuidePanel page={page} onClose={() => setPanel(null)} />}
              {panel === 'proof' && normal && <ProofPanel page={page} onClose={commands.proof} />}
              {panel === 'media' && normal && <MediaPanel doc={doc} onGo={jump} onClose={() => setPanel(null)} onSave={(index) => void run(async () => { const r = await api.tool('media', doc.id, { values: { index }, page: 0 }); if (r?.message) say(r.message) })} />}
              {panel === 'layers' && normal && <LayerPanel doc={doc} busy={busy} onClose={() => setPanel(null)} onSet={(on) => void mutate((d) => api.tool('layers', d.id, { values: { on: on.map(Number).join('') }, page: 0 }).then((r) => r?.state ?? null))} />}
              {reading === 'reflow' && normal && <ReflowView doc={doc} page={page} onPage={(p) => { setPage(p); viewer.current?.goTo(p) }} onClose={() => setReading(null)} />}
              {reading === 'speak' && mode !== 'present' && <SpeechBar key={`${doc.id}-ses`} doc={doc} from={page} onClose={() => setReading(null)}
                onAt={(s) => { setSpeaking(s); if (s) { const v = viewer.current; const here = v?.place(); if (here && (here.page !== s.page || s.rect.y < here.y || s.rect.y + s.rect.h > here.y + window.innerHeight / (scale * 96 / 72) - 160)) v!.goTo(s.page, s.rect.y) } }} />}
              {reading === 'scroll' && mode !== 'present' && <AutoScroll onClose={() => setReading(null)} />}
              {mode === 'present' && <div className="present-cover" aria-label="Sonraki sayfa için tıkla" onClick={commands.next} onContextMenu={(e) => { e.preventDefault(); commands.previous() }} />}
            </div>
            {clips && normal && <Attachments items={attachments} busy={busy}
              onOpen={(a) => openClip(a.key)}
              onSave={(a) => void run(async () => { if (await api.saveAttachment(doc.id, a.key)) say(`${a.name} kaydedildi`) })}
              onRemove={(a) => edit({ type: 'detach', key: a.key })}
              onAdd={attach} />}
          </main></EditContext></TechContext>
        </>
      ) : (
        <Home view={homeView} onView={setHomeView} recent={recent} recovery={recovery} favourites={settings?.favourites ?? []} onOpen={commands.open} onRecent={openRecent} onPreferences={commands.preferences} onFavourite={favourite}
          onPick={(t) => void run(() => t.free ? startTool(t) : openFor(t))}
          onRecover={(r) => void run(async () => {
            const res = await api.recover(r.id); accept([res])
            if (res.status === 'ok') setRecovery((l) => l.filter((x) => x.id !== r.id))
          })}
          onDiscard={(r) => void run(async () => {
            if (!await confirm({ title: 'Kurtarma kopyası silinsin mi?', text: `“${r.name}” belgesinin kaydedilmemiş değişiklikleri kalıcı olarak silinir.`, yes: 'Kalıcı olarak sil', danger: true })) return
            await api.discardRecovery(r.id); setRecovery((l) => l.filter((x) => x.id !== r.id))
          })} />
      )}

      <div className="notice-area" role="status">{notice && <div className={notice.bad ? 'notice bad' : 'notice'}>{notice.text}
        <Tool icon="close" label="Bildirimi kapat" onClick={() => setNotice(null)} /></div>}</div>
      {question && <ConfirmDialog key={question.title} ask={question} onAnswer={(ok) => { setQuestion(null); question.answer(ok) }} />}
      {ask && <PasswordDialog key={`${ask.token}${ask.wrong}`} ask={ask}
        onCancel={() => { setWanted(null); void api.cancelUnlock(ask.token); setLocked((l) => l.slice(1)) }}
        onSubmit={(pw) => run(async () => { const r = await api.unlock(ask.token, pw); if (r.status !== 'password') setLocked((l) => l.slice(1)); accept([r]) })} />}
      {doc && signing?.step === 'setup' && <SignDialog signed={!!doc?.info.signatures} onClose={() => setSigning(null)} onNext={(draft) => setSigning({ step: 'place', draft })} />}
      {doc && signing?.step === 'confirm' && <ConfirmSign draft={signing.draft} image={signing.image} onSign={sign}
        onCancel={() => setSigning({ step: 'place', draft: signing.draft })} />}
      {doc && showSignatures && <SignaturesDialog list={signatures} onCheck={async () => { const id = doc.id; const list = await api.signatures(id, 'force'); setReports((r) => r.id === id ? { id, list } : r) }} onClose={() => setShowSignatures(false)} />}
      {doc && dialog === 'properties' && <PropertiesDialog doc={doc} page={page} onClose={() => setDialog(null)} />}
      {settings && dialog === 'preferences' && <PreferencesDialog settings={settings} onClose={() => setDialog(null)} onClearRecent={() => void run(api.clearRecent)}
        onSave={(s) => run(async () => { setSettings(await api.setSettings(s)); say('Tercihler kaydedildi') })} />}
      {tooling?.step === 'list' && <ToolsDialog favourites={settings?.favourites ?? []} onClose={() => setTooling(null)} onPick={(t) => void run(() => startTool(t))}
        onFavourite={favourite} />}
      {tooling?.step === 'form' && tooling.tool.id === 'batch' && settings && <BatchDialog recipes={settings.recipes} onRecipes={(recipes) => void run(async () => setSettings(await api.setSettings({ ...settings, recipes })))}
        onClose={() => setTooling(null)} onRun={(v) => useTool(tooling.tool, v, 0)} />}
      {tooling?.step === 'form' && tooling.tool.id !== 'batch' && <ToolForm key={tooling.tool.id} tool={tooling.tool} start={tooling.start} doc={doc ?? null} onClose={() => setTooling(null)} onRun={async (v) => {
        const old = tooling.tool.name === 'Resmi değiştir' ? session.picked : null
        const bad = await useTool(tooling.tool, v, tooling.page, tooling.rect)
        // Yeni resim en üste eklendiği için eskisinin sırası değişmez.
        if (!bad && old) await session.send({ type: 'block', page: old.page, block: old.block.index, guard: old.block.guard, change: { do: 'delete' } })
        return bad
      }} />}
      {report && <ReportDialog report={report} onClose={() => { setReport(null); setShelf(null) }} onGo={(l) => {
        setReport(null); setShelf(report)
        if (!l.file) return jump(l.page!)
        void run(async () => {
          const r = await api.openPaths([l.file!])
          const known = r[0]?.status === 'ok' && states.current.has(r[0].doc.id) ? r[0].doc.id : null
          accept(r.map((x) => x.status === 'ok' ? { ...x, page: l.page } : x))
          if (known === active) jump(l.page!)
          else if (known) scrolls.current.set(known, { page: l.page!, y: 0 })
        })
      }} />}
      {shelf && !report && mode !== 'present' && <div className="shelf"><button className="button" onClick={() => setReport(shelf)}>Sonuçlara dön</button><Tool icon="close" label="Sonuçları unut" onClick={() => setShelf(null)} /></div>}
      {naming && doc && <PromptDialog title={naming.path ? 'Yer iminin adı' : 'Yer imi ekle'} label="Yer imi adı" value={naming.title} action={naming.path ? 'Değiştir' : 'Ekle'} onClose={() => setNaming(null)} onSubmit={(title) => {
        const at = viewer.current?.place()
        edit(naming.path ? { type: 'bookmark', op: 'rename', path: naming.path, title } : { type: 'bookmark', op: 'add', items: [{ title, page: at?.page ?? page, y: Math.max(0, at?.y ?? 0) }] })
        setNaming(null)
      }} />}
      <PaperFilter settings={settings} />
      {showUpdate && <UpdateDialog state={update} version={env.version} automatic={settings?.autoUpdate ?? true} onClose={() => setShowUpdate(false)}
        onCheck={() => void run(async () => setUpdate(await api.checkUpdate()))}
        onInstall={() => void run(async () => { await api.installUpdate() })} onPage={() => void run(async () => { await api.updatePage() })} />}
    </div>
  )
}

/** Sekmeler sığmayınca yana kayar; etkin sekme her zaman görünür. */
function Tabs({ docs, active, onPick, onClose }: { docs: DocState[]; active: string | null; onPick(id: string): void; onClose(id: string): void }) {
  const nav = useRef<HTMLElement>(null)
  // Yeni tarayıcıda scrollIntoView bir söz döndürür; etkiden dışarı verilmez.
  const show = (): void => { void nav.current?.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }
  useLayoutEffect(show, [active, docs.length])
  useEffect(() => { const ro = new ResizeObserver(show); ro.observe(nav.current!); return () => ro.disconnect() }, [])
  return (
    <nav ref={nav} className="tabs" aria-label="Açık belgeler" onWheel={(e) => { e.currentTarget.scrollLeft += e.deltaY }}>
      {docs.map((d) => (
        <div key={d.id} className={d.id === active ? 'tab on' : 'tab'}>
          <button className="tab-name" aria-current={d.id === active} title={d.path ?? d.name} onClick={() => onPick(d.id)}>
            {d.dirty && <b aria-label="kaydedilmedi" />}{d.name}
          </button>
          <button className="tab-close" aria-label={`${d.name} belgesini kapat`} onClick={() => onClose(d.id)}><Icon name="close" /></button>
        </div>
      ))}
    </nav>
  )
}

function PageBox({ page, count, onGo }: { page: number; count: number; onGo(p: number): void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const go = (): void => {
    const n = Number(draft)
    if (draft !== null && Number.isInteger(n) && n >= 1) onGo(Math.min(n, count) - 1)
    setDraft(null)
  }
  return (
    <label className="page-box">
      <input inputMode="numeric" aria-label="Sayfa numarası" value={draft ?? page + 1} onFocus={(e) => e.target.select()}
        onChange={(e) => setDraft(e.target.value)} onBlur={go} onKeyDown={(e) => { if (e.key === 'Enter') go() }} />
      / {count}
    </label>
  )
}

function PasswordDialog({ ask, onCancel, onSubmit }: { ask: Locked; onCancel(): void; onSubmit(pw: string): Promise<void> }) {
  const [pw, setPw] = useState('')
  const [wait, setWait] = useState(false)
  return (
    <Modal onClose={onCancel}>
      <form onSubmit={(e) => { e.preventDefault(); setWait(true); void onSubmit(pw).finally(() => setWait(false)) }}>
        <h2>Bu PDF parolalı</h2>
        <p>{ask.name} belgesini açmak için parolasını yaz.</p>
        <input type="password" autoFocus autoComplete="off" aria-label="PDF parolası" value={pw} aria-invalid={ask.wrong} onChange={(e) => setPw(e.target.value)} />
        {ask.wrong && <p className="field-error" role="alert">Parola yanlış. Büyük ve küçük harflere dikkat et.</p>}
        <div className="actions">
          <button type="button" className="button quiet" onClick={onCancel}>Vazgeç</button>
          <button className="button primary" disabled={!pw || wait}>Belgeyi aç</button>
        </div>
      </form>
    </Modal>
  )
}
