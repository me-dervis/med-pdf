/** Baskı ve standart araçları ile belgenin görünmeyen içerikleri. */
import { basename } from 'node:path'
import type { Report, ToolResult } from '../../shared/tools'
import { writeAtomic } from '../files'
import type { Handler } from './context'

const MM = 72 / 25.4
export const standardTools: Record<string, Handler> = {
  async preflight(c) { return { report: await c.work<Report>('preflight', c.plain(), c.str('profile')) } },
  async pdfa(c) {
    const part = c.str('part') === '3' ? 3 : 2
    if (!await c.allowed()) return null
    const r = await c.work<{ bytes: Uint8Array | null; pictures: number[]; dropped: string[]; lines: Report['lines'] }>('toPdfA', c.plain(), part)
    const told: Report['lines'] = [
      ...(r.pictures.length ? [{ text: `${r.pictures.length} sayfa görüntüye çevrildi (gömülmemiş yazı tipi ya da CMYK renk). Yazıları aranabilir kaldı, notları ve bağlantıları kalktı.`, page: r.pictures[0], state: 'info' as const }] : []),
      ...r.dropped.map((t) => ({ text: `Çıkarıldı: ${t}`, state: 'info' as const }))]
    if (!r.bytes) return { report: { title: 'PDF/A’ya çevrilemedi; belge değişmedi', lines: [...r.lines.filter((l) => l.state === 'bad'), ...told] } }
    const next = r.bytes
    const state: ToolResult['state'] = await c.doc.replace(() => Promise.resolve({ bytes: next, password: '' }))
    return { state, message: `PDF/A-${part}b oldu`, report: { title: `PDF/A-${part}b oldu, ön denetimden geçti`, lines: [...told, ...r.lines.filter((l) => l.state === 'info'), ...r.lines.filter((l) => l.state === 'ok')] } }
  },
  pageBox: (c) => c.edit({ type: 'box', box: c.str('box') as 'trim', pages: c.pages(), inset: c.num('inset') * MM }, 'Baskı sınırı yazıldı'),
  async scripts(c) { return { report: await c.work<Report>('scripts', c.plain()) } },
  dropScripts: (c) => c.replace(() => c.work('sanitize', c.plain(), { meta: false, scripts: true, files: false, notes: false, links: false, forms: false }), 'JavaScript ve kendiliğinden çalışan işlemler silindi'),
  /** Ses ve video penceresinden çağrılır: `index` sıradaki ögeyi kaydeder. */
  async media(c) {
    const m = (await c.work<{ name: string; data?: Uint8Array }[]>('media', c.plain(), c.num('index')))[c.num('index')]
    if (!m?.data) throw new Error('İçerik bulunamadı.')
    const path = await c.saveAs(m.name, 'Ortam dosyası', m.name.split('.').pop()!)
    if (!path) return null
    await writeAtomic(path, m.data)
    return { message: `${basename(path)} kaydedildi` }
  },
  async xfa(c) {
    const whole = c.str('what') === 'all'
    const b = await c.work<Uint8Array | null>('xfa', c.plain(), whole)
    if (!b) throw new Error('Bu belgede XFA verisi yok.')
    const path = await c.saveAs(`${c.base}${whole ? ' - xfa' : ' - veri'}.xml`, 'XML', 'xml')
    if (!path) return null
    await writeAtomic(path, b)
    return { message: `${basename(path)} kaydedildi` }
  },
  async dests(c) { return { report: await c.work<Report>('dests', c.plain()) } },
  addDest: (c) => c.replace(() => c.work('addDest', c.plain(), c.str('name').trim(), c.page, c.rect.y), 'Hedef eklendi')
}
