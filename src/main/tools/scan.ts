/** Tarama ve yazı tanıma. */
import { dialog } from 'electron'
import { availableParallelism, freemem, totalmem } from 'node:os'
import type { Edit } from '../../shared/types'
import { commonFont, DRAW, LAYER, liftPage, ocrPage, READ, wordCount, type Task } from '../../worker/okunan'
import { crewSize, remaining, runCrew, type Answer, type CrewResult, type Helper, type Machine } from '../crew'
import { scanPage } from '../scanner'
import { Cancelled, helper, stoppable, tell } from '../worker-client'
import type { Context, Handler } from './context'

const machine = (): Machine => ({ platform: process.platform, cores: availableParallelism(), total: totalmem(), free: freemem() })

type Result = CrewResult & { stopped: boolean }
/** Okuma süreci: belge bir kez açılır, sayfalar birlikte okunur. “Durdur”, bitmiş sayfaları atmaz. */
class Reading {
  private h?: Helper
  private solo = false
  private stopped = false
  private release = stoppable(() => { this.stopped = true; this.h?.fire() })
  /** `bare`: notlar ve form kutuları okunmaz. */
  constructor(private c: Context, private count: number, private bare: boolean) {}
  async run(kind: number, tasks: Task[], title: string, [low, high]: [number, number]): Promise<Result> {
    const by = new Map(tasks.map((t) => [t.page, t]))
    const from = Date.now()
    const tick = (n: number): void => tell(`${title}: ${n} / ${tasks.length} sayfa${remaining(n, tasks.length, Date.now() - from)}`, low + ((high - low) * n) / tasks.length)
    tick(0)
    const r = await runCrew([...by.keys()], {
      open: (solo) => this.open(solo), run: (h, list) => h.call('scanRun', kind, list.map((p) => by.get(p))), tick, stopped: () => this.stopped
    })
    return { ...r, stopped: this.stopped }
  }
  private async open(solo: boolean): Promise<Helper> {
    if (this.h && !this.h.dead && this.solo === solo) return this.h
    this.h?.fire()
    const { bytes, password } = this.c.doc.version
    const h = this.h = helper()
    this.solo = solo
    await h.call('scanOpen', bytes, password, this.c.str('langs'), this.bare, solo ? 1 : crewSize(this.count, bytes.length, machine()))
    return h
  }
  close(): void { this.release(); this.h?.fire() }
}
const sorted = (m: Map<number, Answer>): Answer[] => [...m.values()].sort((a, b) => a.page - b.page)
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
    const reading = new Reading(c, pages.length, false)
    const r = await reading.run(LAYER, pages.map((page) => ({ page, deskew: c.on('deskew') })), 'Yazılar tanınıyor', [0, 98]).finally(() => reading.close())
    none(r)
    const done = sorted(r.done).map(ocrPage)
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
    const empty = { message: 'Bu sayfalarda okunabilen bir yazı bulunamadı' }
    let reading = new Reading(c, pages.length, true)
    let [r, d]: Result[] = []
    try {
      r = await reading.run(READ, pages.map((page) => ({ page })), 'Sayfalar okunuyor', [0, 90])
      none(r)
      // Yazı tipi bütün belgeye bakılarak seçilir; bu yüzden sayfalar ikinci bir adımda hazırlanır.
      const read = sorted(r.done).filter((p) => wordCount(p.data))
      if (!read.length) return empty
      const font = commonFont(read.map((p) => p.data))
      // Okuma durdurulduysa biten sayfalar yeni bir süreçte hazırlanır.
      if (r.stopped) { reading.close(); reading = new Reading(c, read.length, true) }
      d = await reading.run(DRAW, read.map((p) => ({ page: p.page, raw: p.data, font })), 'Sayfalar hazırlanıyor', [90, 98])
      none(d)
    } finally { reading.close() }
    const full = sorted(d.done).map(liftPage).filter((p) => p.words.length)
    if (!full.length) return empty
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
