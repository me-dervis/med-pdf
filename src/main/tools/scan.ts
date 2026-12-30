/** Tarama ve yazı tanıma. */
import { dialog } from 'electron'
import { availableParallelism, freemem, totalmem } from 'node:os'
import type { Edit } from '../../shared/types'
import type { OcrPage } from '../../worker/ocr'
import type { LiftPage, RawPage } from '../../worker/scan-edit'
import { crewSize, remaining, runCrew, SLICE, WHOLE, type CrewResult, type Helper, type Machine } from '../crew'
import { scanPage } from '../scanner'
import { Cancelled, helper, stoppable, tell } from '../worker-client'
import type { Context, Handler } from './context'

const machine = (): Machine => ({ platform: process.platform, cores: availableParallelism(), total: totalmem(), free: freemem() })

/** Seçilen sayfaları birkaç süreçte okur. “Durdur”, bitmiş sayfaları atmaz. */
async function each<T>(c: Context, pages: number[], title: string, [low, high]: [number, number], read: (h: Helper, page: number, at: number) => Promise<T>): Promise<CrewResult<T> & { stopped: boolean }> {
  const { bytes, password } = c.doc.version
  const big = bytes.length > WHOLE && pages.length > SLICE
  const team = new Set<Helper>()
  let stopped = false
  const release = stoppable(() => { stopped = true; for (const h of team) h.fire() })
  const hire = (): Helper => { const h = helper(); team.add(h); return h }
  // Büyük belgeyi tek bir süreç tutar; okuyuculara yalnızca sıradaki sayfalar gider.
  let holder: Helper | undefined
  let line: Promise<unknown> = Promise.resolve()
  const slice = (list: number[]): Promise<Uint8Array> => {
    const next = line.then(async () => {
      if (!holder || holder.dead) { holder = hire(); await holder.call('scanOpen', bytes, password) }
      return holder.call<Uint8Array>('scanCut', list, password)
    })
    line = next.catch(() => undefined)
    return next
  }
  const whole = new WeakSet<Helper>()
  const from = Date.now()
  const tick = (n: number): void => tell(`${title}: ${n} / ${pages.length} sayfa${remaining(n, pages.length, Date.now() - from)}`, low + ((high - low) * n) / pages.length)
  tick(0)
  try {
    const r = await runCrew<T>({
      pages, size: crewSize(pages.length, bytes.length, machine()), batch: big ? SLICE : 1, hire, tick, read,
      async load(h, list) {
        if (whole.has(h)) return list
        if (big) {
          const part = await slice(list).catch(() => null)
          if (part) { await h.call('scanOpen', part, ''); return list.map((_, i) => i) }
          if (stopped) throw new Cancelled()
        }
        // Belge küçükse ya da sayfa kesilemiyorsa bütünü açılır.
        await h.call('scanOpen', bytes, password)
        whole.add(h)
        return list
      },
      stopped: () => stopped
    })
    return { ...r, stopped }
  } finally { release(); for (const h of team) h.fire() }
}
const sorted = <T>(m: Map<number, T>): T[] => [...m].sort((a, b) => a[0] - b[0]).map((x) => x[1])
const problems = (failed: { page: number }[]): { page: number; text: string; state: 'bad' }[] => failed.map(({ page }) => ({ page, text: 'Bu sayfa okunamadı, olduğu gibi bırakıldı.', state: 'bad' }))
/** Hiçbir sayfa bitmediyse neden bitmediği söylenir. */
function none(r: { failed: { why: string }[]; stopped: boolean; done: Map<number, unknown> }): void {
  if (r.done.size) return
  if (r.stopped) throw new Cancelled()
  if (r.failed.length) throw new Error(r.failed[0].why)
}

export const scanTools: Record<string, Handler> = {
  async ocr(c) {
    const { bytes, password } = c.doc.version
    let pages = c.pages()
    if (c.on('skip')) pages = await c.work<number[]>('textless', bytes, password, pages)
    if (!pages.length) return { message: 'Bu sayfalarda seçilebilir yazı zaten var. Yine de istersen “Yazısı olan sayfaları atla” seçeneğini kapat' }
    if (!await c.allowed()) return null
    const r = await each<OcrPage>(c, pages, 'Yazılar tanınıyor', [0, 98], async (h, page, at) => ({ ...await h.call<OcrPage>('scanOcr', at, c.str('langs'), c.on('deskew')), page }))
    none(r)
    const done = sorted(r.done)
    const words = done.reduce((s, p) => s + p.words, 0)
    if (!words) return { message: 'Bu sayfalarda okunabilen bir yazı bulunamadı' }
    tell('Yazılar sayfalara ekleniyor', 100)
    const list: Edit[] = done.filter((p) => p.angle).map((p) => ({ type: 'straighten', page: p.page, angle: p.angle }))
    if (!c.on('skip')) list.push({ type: 'removeOverlay', tag: 'ocr', pages: done.map((p) => p.page), quiet: true })
    const full = done.filter((p) => p.items.length)
    const pdf = await c.work<Uint8Array>('overlay', full.map((p) => ({ w: c.sizes[p.page].width, h: c.sizes[p.page].height, items: p.items })))
    list.push({ type: 'overlay', tag: 'ocr', under: false, pdf, pages: full.map((p, source) => ({ page: p.page, source })) })
    const lines = [...problems(r.failed), ...done.filter((p) => p.words && p.confidence < 70).map((p) => ({ page: p.page, text: `Güven yüzde ${Math.round(p.confidence)}. Yazı tanıma hataları olabilir; sayfayı gözünle kontrol et.`, state: 'bad' as const }))]
    return { state: await c.doc.edit({ type: 'many', edits: list }), message: r.stopped ? `Durduruldu. ${done.length} sayfada ${words} sözcük tanındı, kalan ${pages.length - done.length} sayfa olduğu gibi` : `${words} sözcük tanındı`,
      ...(lines.length && { report: { title: 'Bazı sayfalar zor okundu', lines } }) }
  },
  async scanEdit(c) {
    const { bytes, password } = c.doc.version
    const pages = await c.work<number[]>('scannedPages', bytes, password, c.pages())
    if (!pages.length) return { message: 'Bu sayfaların yazıları zaten düzenlenebiliyor' }
    if (!await c.allowed()) return null
    const r = await each<RawPage>(c, pages, 'Sayfalar okunuyor', [0, 90], async (h, page, at) => ({ ...await h.call<RawPage>('scanLift', at, c.str('langs')), page }))
    none(r)
    // Yazı tipi bütün belgeye bakılarak seçilir; bu yüzden sayfalar ikinci bir adımda hazırlanır.
    const read = new Map([...r.done].filter(([, p]) => p.raw.length))
    if (!read.size) return { message: 'Bu sayfalarda okunabilen bir yazı bulunamadı' }
    const font = await c.work<string>('commonFont', [...read.values()].map((p) => ({ votes: p.votes, raw: { length: p.raw.length } })))
    const d = await each<LiftPage>(c, [...read.keys()].sort((a, b) => a - b), 'Sayfalar hazırlanıyor', [90, 98], async (h, page, at) => ({ ...await h.call<LiftPage>('scanDraw', { ...read.get(page)!, page: at }, font), page }))
    none(d)
    const full = sorted(d.done).filter((p) => p.words.length)
    if (!full.length) return { message: 'Bu sayfalarda okunabilen bir yazı bulunamadı' }
    tell(full.length > 200 ? 'Yazılar sayfalara yerleştiriliyor. Uzun belgede birkaç dakika sürebilir' : 'Yazılar sayfalara yerleştiriliyor', 100)
    const list = full.map((p): Edit => ({ type: 'lift', page: p.page, dpi: p.dpi, words: p.words, picture: p.picture, rules: p.rules }))
    const lines = [...problems([...r.failed, ...d.failed]), ...full.filter((p) => p.confidence < 88 || p.skipped > 8).map((p) => ({ page: p.page, text: `Yazı tanıma güveni yüzde ${Math.round(p.confidence)}.${p.skipped ? ` Okunamayan ${p.skipped} parça görüntü olarak bırakıldı.` : ''}`, state: 'bad' as const }))]
    const kept = full.reduce((n, p) => n + p.formulas, 0)
    const note = kept ? `. ${kept} formül bozulmasın diye görüntü olarak bırakıldı` : ''
    return { state: await c.doc.edit({ type: 'many', edits: list }), message: r.stopped || d.stopped ? `Durduruldu. ${full.length} sayfa düzenlenebilir oldu, kalanı olduğu gibi. İstemezsen geri al${note}` : `${full.length} sayfa düzenlenebilir oldu. Sayıları ve adları aslıyla karşılaştır${note}`,
      ...(lines.length && { report: { title: 'Bu sayfaları gözünle kontrol et', lines } }) }
  },
  cleanScan: (c) => c.edit({ type: 'cleanScan', pages: c.pages(), mode: c.str('mode') as 'color' }, 'Sayfalar temizlendi'),
  async scan(c) {
    const images: Uint8Array[] = []
    for (;;) {
      const r = await scanPage()
      if (r === null) return { message: 'Bağlı bir tarayıcı bulunamadı. Tarayıcının açık olduğunu ve sürücüsünün kurulu olduğunu denetle' }
      if (r === 'cancel') { if (!images.length) return null; break }
      images.push(r)
      const { response } = await dialog.showMessageBox(c.win, { type: 'question', message: `${images.length} sayfa tarandı. Bir sayfa daha var mı?`, buttons: ['Bir sayfa daha tara', 'Bitir'], defaultId: 0, cancelId: 1, noLink: true })
      if (response !== 0) break
    }
    return { ...await c.open('tarama.pdf', await c.work('imagesToPdf', images, 'fit')), message: `${images.length} sayfa tarandı` }
  }
}
