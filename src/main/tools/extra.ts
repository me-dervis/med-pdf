/** Sayfa düzeni, topluca temizleme, onarma ve renk araçları. */
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { Report } from '../../shared/tools'
import { writeAtomic } from '../files'
import { writeAll } from './convert'
import type { Context, Handler } from './context'
import type { OutFile } from '../../worker/export'

const MM = 72 / 25.4
/** Değişen öge yoksa belgeye dokunmaz. */
async function bulk(c: Context, job: string, none: string, some: (n: number) => string): ReturnType<Handler> {
  if (!await c.allowed()) return null
  const r = await c.work<{ bytes: Uint8Array; count: number }>(job, c.plain())
  if (!r.count) return { message: none }
  return { state: await c.doc.replace(() => Promise.resolve({ bytes: r.bytes, password: '' })), message: some(r.count) }
}
export const extraTools: Record<string, Handler> = {
  resize: (c) => c.replace(() => c.work('resize', c.plain(), c.pages(), c.str('paper'), c.num('margin') * MM), 'Sayfa boyutu değişti'),
  async onePage(c) { return c.open(`${c.base}-tek-sayfa.pdf`, await c.work('onePage', c.plain(), c.num('gap') * MM)) },
  async booklet(c) { return { ...await c.open(`${c.base}-kitapcik.pdf`, await c.work('booklet', c.plain(), c.str('paper'))), message: 'Arkalı önlü, kısa kenardan çevirerek yazdır' } },
  async dropBlank(c) {
    const { bytes, password } = c.doc.version
    const pages = await c.work<number[]>('blankPages', bytes, password, c.str('level') === 'strict')
    if (!pages.length) return { message: 'Boş sayfa bulunamadı' }
    if (pages.length === c.sizes.length) throw new Error('Bütün sayfalar boş görünüyor. Belge değiştirilmedi.')
    const list = pages.slice(0, 30).map((p) => p + 1).join(', ')
    if (!await c.confirm(`${pages.length} boş sayfa silinsin mi?`, `Boş görünen sayfalar: ${list}${pages.length > 30 ? '…' : ''}. Silinen sayfalar geri alınabilir.`, 'Sil')) return null
    return c.edit({ type: 'delete', pages }, `${pages.length} boş sayfa silindi`)
  },
  async recolor(c) {
    const pages = c.pages()
    const sizes = pages.map((p) => c.sizes[p])
    // Aynı ölçüdeki sayfalar tek katmanı paylaşır.
    const keys = [...new Set(sizes.map((s) => `${s.width}x${s.height}`))]
    const map = pages.map((page, i) => ({ page, source: keys.indexOf(`${sizes[i].width}x${sizes[i].height}`) }))
    const r = await c.work<{ over: Uint8Array; under: Uint8Array }>('wash', keys.map((k) => { const [width, height] = k.split('x').map(Number); return { width, height } }), c.str('look'))
    return c.edit({ type: 'many', edits: [{ type: 'overlay', tag: 'renk', under: true, pages: map, pdf: r.under }, { type: 'overlay', tag: 'renk', under: false, pages: map, pdf: r.over }] }, 'Renkler değişti')
  },
  async overlayPdf(c) {
    const [f] = c.files()
    if (!f) throw new Error('Üstüne konacak PDF’yi seç.')
    const pages = c.pages()
    const pdf = await c.work<Uint8Array>('layerFrom', await readFile(f), pages.map((p) => c.sizes[p]))
    return c.edit({ type: 'overlay', tag: 'belge', under: c.on('under'), pages: pages.map((page, source) => ({ page, source })), pdf }, 'Belge üst üste kondu')
  },
  dropNotes: (c) => c.replace(() => c.work('dropNotes', c.plain()), 'Notlar silindi'),
  async dropSignatures(c) {
    if (!c.doc.state().info.signatures) return { message: 'Bu belgede imza yok' }
    return c.replace(() => c.work('dropSignatures', c.plain()), 'İmzalar kaldırıldı')
  },
  dropImages: (c) => bulk(c, 'dropImages', 'Bu belgede resim yok', (n) => `${n} resim silindi`),
  unlockForm: (c) => bulk(c, 'unlockForm', 'Kilitli form alanı yok', (n) => `${n} alanın kilidi açıldı`),
  async fullInfo(c) { return { report: await c.work<Report>('fullInfo', c.plain()) } },
  async repair(c) {
    const open = []
    const lines: Report['lines'] = []
    for (const f of c.files()) {
      const name = basename(f)
      try {
        const r = await c.work<{ bytes: Uint8Array; pages: number; way: string }>('repair', await readFile(f))
        open.push(...(await c.open(name.replace(/(\.pdf)?$/i, '-onarilan.pdf'), r.bytes)).open!)
        lines.push({ text: `${name}: ${r.pages} sayfa kurtarıldı. ${r.way}`, state: 'ok' })
      } catch (e) { lines.push({ text: `${name}: ${(e as Error).message}`, state: 'bad' }) }
    }
    return { open, report: { title: `${open.length} / ${c.files().length} dosya onarıldı`, lines: [...lines, { text: 'Özgün dosyalar değişmedi. Onarılan belgeyi kontrol edip kaydet.', state: 'info' }] } }
  },
  async autoName(c) {
    const { bytes, password } = c.doc.version
    const name = await c.work<string>('headline', bytes, password) || c.doc.state().info.title || c.base
    const path = await c.saveAs(`${name.replace(/[.\s]+$/, '')}.pdf`, 'PDF belgesi', 'pdf')
    if (!path) return null
    await writeAtomic(path, await c.doc.copy())
    return { message: `${basename(path)} kaydedildi` }
  },
  async splitPhotos(c) {
    const files = await c.work<OutFile[]>('splitPhotos', c.doc.version.bytes, c.doc.version.password, c.pages(), c.base)
    if (!files.length) return { message: 'Ayrı duran fotoğraf bulunamadı' }
    const dir = await c.folder(`${files.length} fotoğraf bulundu. Klasör seç`)
    if (!dir) return null
    await writeAll(dir, files)
    return { message: `${files.length} fotoğraf kaydedildi` }
  }
}
