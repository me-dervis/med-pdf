/** Tarama ve yazı tanıma. */
import { dialog } from 'electron'
import { availableParallelism, freemem } from 'node:os'
import type { Edit } from '../../shared/types'
import type { OcrPage } from '../../worker/ocr'
import type { LiftPage } from '../../worker/scan-edit'
import { scanPage } from '../scanner'
import type { Handler } from './context'

export const scanTools: Record<string, Handler> = {
  async ocr(c) {
    const { bytes, password } = c.doc.version
    let pages = c.pages()
    if (c.on('skip')) pages = await c.work<number[]>('textless', bytes, password, pages)
    if (!pages.length) return { message: 'Bu sayfalarda seçilebilir yazı zaten var. Yine de istersen “Yazısı olan sayfaları atla” seçeneğini kapat' }
    if (!await c.allowed()) return null
    // Sayfalar birkaç sürece dağıtılır; her süreç yaklaşık 400 MB bellek ister.
    const n = Math.max(1, Math.min(4, pages.length, Math.floor(availableParallelism() / 2), Math.floor(freemem() / 1e9)))
    const parts = Array.from({ length: n }, (_, i) => pages.filter((_, k) => k % n === i))
    const done = (await Promise.all(parts.map((p) => c.work<OcrPage[]>('ocr', bytes, password, p, c.str('langs'), c.on('deskew'))))).flat().sort((a, b) => a.page - b.page)
    const words = done.reduce((s, p) => s + p.words, 0)
    if (!words) return { message: 'Bu sayfalarda okunabilen bir yazı bulunamadı' }
    const list: Edit[] = done.filter((p) => p.angle).map((p) => ({ type: 'straighten', page: p.page, angle: p.angle }))
    if (!c.on('skip')) list.push({ type: 'removeOverlay', tag: 'ocr', pages: done.map((p) => p.page), quiet: true })
    const full = done.filter((p) => p.items.length)
    const pdf = await c.work<Uint8Array>('overlay', full.map((p) => ({ w: c.sizes[p.page].width, h: c.sizes[p.page].height, items: p.items })))
    list.push({ type: 'overlay', tag: 'ocr', under: false, pdf, pages: full.map((p, source) => ({ page: p.page, source })) })
    const weak = done.filter((p) => p.words && p.confidence < 70)
    return { state: await c.doc.edit({ type: 'many', edits: list }), message: `${words} sözcük tanındı`,
      ...(weak.length && { report: { title: 'Bazı sayfalar zor okundu', lines: weak.map((p) => ({ page: p.page, text: `Güven yüzde ${Math.round(p.confidence)}. Yazı tanıma hataları olabilir; sayfayı gözünle kontrol et.`, state: 'bad' as const })) } }) }
  },
  async scanEdit(c) {
    const { bytes, password } = c.doc.version
    const pages = await c.work<number[]>('scannedPages', bytes, password, c.pages())
    if (!pages.length) return { message: 'Bu sayfaların yazıları zaten düzenlenebiliyor' }
    if (!await c.allowed()) return null
    const n = Math.max(1, Math.min(6, pages.length, Math.floor(availableParallelism() / 2), Math.floor(freemem() / 1e9)))
    const parts = Array.from({ length: n }, (_, i) => pages.filter((_, k) => k % n === i))
    const done = (await Promise.all(parts.map((p) => c.work<LiftPage[]>('readScan', bytes, password, p, c.str('langs'))))).flat().sort((a, b) => a.page - b.page)
    const full = done.filter((p) => p.words.length)
    if (!full.length) return { message: 'Bu sayfalarda okunabilen bir yazı bulunamadı' }
    const list: Edit[] = full.flatMap((p): Edit[] => [...(p.angle ? [{ type: 'straighten' as const, page: p.page, angle: p.angle }] : []), { type: 'lift', page: p.page, dpi: p.dpi, words: p.words }])
    const weak = full.filter((p) => p.confidence < 88 || p.skipped > 8)
    return { state: await c.doc.edit({ type: 'many', edits: list }), message: `${full.length} sayfa düzenlenebilir oldu. Sayıları ve adları aslıyla karşılaştır`,
      ...(weak.length && { report: { title: 'Bu sayfaları gözünle kontrol et', lines: weak.map((p) => ({ page: p.page, text: `Yazı tanıma güveni yüzde ${Math.round(p.confidence)}.${p.skipped ? ` Okunamayan ${p.skipped} parça görüntü olarak bırakıldı.` : ''}`, state: 'bad' as const })) } }) }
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
