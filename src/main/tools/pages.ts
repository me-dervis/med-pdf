/** Sayfa, içerik, koruma ve dosya araçları. */
import { clipboard } from 'electron'
import { join } from 'node:path'
import { FIND } from '../../shared/match'
import { TOOLS } from '../../shared/tools'
import type { Bitmap, OutlineItem, PageSize, Rect } from '../../shared/types'
import type { Item, Sheet } from '../../worker/overlay'
import { writeAtomic } from '../files'
import type { Context, Handler } from './context'

const MM = 72 / 25.4
export const name = (id: string): string => TOOLS.find((t) => t.id === id)!.name
const size = (n: number): string => n < 1024 ** 2 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 ** 2).toLocaleString('tr', { maximumFractionDigits: 1 })} MB`
const today = (): string => new Date().toLocaleDateString('tr')

/** Her sayfa için katman hazırlar; aynı görünen sayfalar tek katmanı paylaşır. */
export async function decorate(c: Context, tag: string, pages: number[], under: boolean, items: (p: PageSize, page: number, order: number) => Item[]) {
  const sheets: Sheet[] = []
  const seen = new Map<string, number>()
  const ids = new Map<Uint8Array, number>()
  const map = pages.map((page, order) => {
    const { width: w, height: h } = c.sizes[page]
    const list = items(c.sizes[page], page, order)
    const key = JSON.stringify([w, h, list], (_, v) => v instanceof Uint8Array ? (ids.has(v) || ids.set(v, ids.size), ids.get(v)) : v)
    if (!seen.has(key)) { seen.set(key, sheets.length); sheets.push({ w, h, items: list }) }
    return { page, source: seen.get(key)! }
  })
  return { type: 'overlay' as const, tag, under, pages: map, pdf: await c.work<Uint8Array>('overlay', sheets) }
}
function corner(place: string, p: PageSize, margin: number, text: number): { x: number; y: number; align: 'left' | 'center' | 'right' } {
  const align = ({ l: 'left', c: 'center', r: 'right' } as const)[place[1] as 'l' | 'c' | 'r']
  return { align, x: align === 'left' ? margin : align === 'right' ? p.width - margin : p.width / 2, y: place[0] === 't' ? margin + text * 0.75 : p.height - margin }
}
const inside = (r: Rect, w: number, h: number): Rect => { const s = Math.min(r.w / w, r.h / h); return { x: r.x + (r.w - w * s) / 2, y: r.y + (r.h - h * s) / 2, w: w * s, h: h * s } }
export function pixels(b: Uint8Array): { w: number; h: number } {
  const v = new DataView(b.buffer, b.byteOffset, b.length)
  if (b[0] === 0x89) return { w: v.getUint32(16), h: v.getUint32(20) }
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) { i++; continue }
    const k = b[i + 1]
    if (k >= 0xc0 && k <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(k)) return { h: v.getUint16(i + 5), w: v.getUint16(i + 7) }
    i += k === 0xff ? 1 : k === 1 || (k >= 0xd0 && k <= 0xd9) ? 2 : 2 + v.getUint16(i + 2)
  }
  throw new Error('Resim okunamadı.')
}
const one = async (c: Context): Promise<Uint8Array> => { const [f] = c.files(); if (!f) throw new Error('Bir resim seç.'); return c.image(f) }

export const pageTools: Record<string, Handler> = {
  async blank(c) {
    const here = c.sizes[c.page]
    const [w, h] = ({ a4: [595.28, 841.89], a4y: [841.89, 595.28], a3: [841.89, 1190.55], letter: [612, 792] } as Record<string, number[]>)[c.str('size')] ?? [here.width, here.height]
    const at = c.str('where') === 'before' ? c.page : c.str('where') === 'end' ? c.sizes.length : c.page + 1
    return c.edit({ type: 'many', edits: Array.from({ length: Math.min(500, Math.max(1, c.num('count'))) }, () => ({ type: 'blank' as const, at, w, h })) }, 'Boş sayfa eklendi')
  },
  async extract(c) {
    const pages = c.pages()
    const { bytes, password } = c.doc.version
    if (c.on('remove') && pages.length === c.sizes.length) throw new Error('Belgede en az bir sayfa kalmalı. Silme seçeneğini kapat.')
    const [out] = await c.work<Uint8Array[]>('split', bytes, password, [pages])
    const state = c.on('remove') ? await c.edit({ type: 'delete', pages }) : null
    return { ...await c.open(`${c.base}-ayrilan.pdf`, out), ...state, message: `${pages.length} sayfa ayrıldı` }
  },
  async split(c) {
    const n = c.sizes.length
    const { bytes, password } = c.doc.version
    let starts: number[] = []
    if (c.str('by') === 'count') { const k = Math.max(1, Math.floor(c.num('count'))); for (let i = 0; i < n; i += k) starts.push(i) }
    if (c.str('by') === 'outline') {
      const list: OutlineItem[] = c.doc.state().info.outline
      starts = [...new Set([0, ...list.flatMap((o) => o.page ?? [])])].sort((a, b) => a - b)
      if (starts.length < 2) throw new Error('Bu belgede bölmeye yarayacak ana yer imi yok.')
    }
    let blank: number[] = []
    if (c.str('by') === 'blank') {
      blank = await c.work<number[]>('blankPages', bytes, password, false)
      starts = c.sizes.flatMap((_, i) => !blank.includes(i) && (i === 0 || blank.includes(i - 1)) ? [i] : [])
      if (starts.length < 2) throw new Error('Belgeyi bölecek boş ayırıcı sayfa bulunamadı.')
    }
    const dir = await c.folder('Parçaların kaydedileceği klasörü seç')
    if (!dir) return null
    const parts = c.str('by') === 'size' ? await c.work<Uint8Array[]>('splitBySize', bytes, password, c.num('mb') * 1024 ** 2)
      : await c.work<Uint8Array[]>('split', bytes, password, starts.map((s, i) => Array.from({ length: (starts[i + 1] ?? n) - s }, (_, k) => s + k).filter((p) => !blank.includes(p))))
    const digits = String(parts.length).length
    for (const [i, b] of parts.entries()) await writeAtomic(join(dir, `${c.base}-${String(i + 1).padStart(digits, '0')}.pdf`), b)
    return { message: `${parts.length} dosyaya bölündü` }
  },
  async merge(c) {
    if (!c.files().length) throw new Error('Birleştirilecek dosyaları seç.')
    const files = []
    for (const f of c.files()) files.push(await c.source(f))
    return { ...await c.open('birlesik.pdf', await c.work('merge', files, c.on('marks'))), message: `${files.length} dosya birleştirildi` }
  },
  cropRect: (c) => c.edit({ type: 'crop', rect: c.rect, pages: c.str('which') === 'all' ? c.sizes.map((_, i) => i) : [c.page] }, 'Sayfa kırpıldı'),
  cropMargins: (c) => c.edit({ type: 'crop', pages: c.pages(), ...(!c.on('reset') && { margins: { left: c.num('left') * MM, top: c.num('top') * MM, right: c.num('right') * MM, bottom: c.num('bottom') * MM } }) }, c.on('reset') ? 'Kırpma kaldırıldı' : 'Sayfalar kırpıldı'),
  async nup(c) {
    const [x, y] = c.str('grid').split('x').map(Number)
    const wide = c.sizes[0].width > c.sizes[0].height
    return c.open(`${c.base}-yaprak.pdf`, await c.work('nup', c.doc.version.bytes, c.doc.version.password, ...(x !== y && wide ? [y, x] : [x, y])))
  },

  async headfoot(c) {
    const s = c.num('size')
    return c.edit(await decorate(c, 'headfoot', c.pages(), false, (p, _, i) => [{ kind: 'text', size: s, color: c.color(), ...corner(c.str('place'), p, c.num('margin') * MM, s),
      text: c.str('text').replaceAll('{sayfa}', String(c.num('start') + i)).replaceAll('{toplam}', String(c.pages().length + c.num('start') - 1)).replaceAll('{tarih}', today()).replaceAll('{dosya}', c.base) }]), 'Üstbilgi/altbilgi eklendi')
  },
  async bates(c) {
    const s = c.num('size')
    return c.edit(await decorate(c, 'bates', c.pages(), false, (p, _, i) => [{ kind: 'text', size: s, ...corner(c.str('place'), p, 8 * MM, s),
      text: `${c.str('prefix')}${String(c.num('start') + i).padStart(c.num('digits'), '0')}${c.str('suffix')}` }]), 'Numaralar eklendi')
  },
  async watermark(c) {
    const opacity = c.num('opacity') / 100
    const angle = c.num('angle')
    const share = c.num('scale') / 100
    const image = c.str('kind') === 'image' ? await one(c) : null
    const px = image && pixels(image)
    if (!image && !c.str('text').trim()) throw new Error('Filigran yazısını yaz.')
    return c.edit(await decorate(c, 'watermark', c.pages(), c.on('under'), (p) => {
      const w = p.width * share
      if (image && px) { const h = (w * px.h) / px.w; return [{ kind: 'image', bytes: image, opacity, turn: angle, rect: { x: (p.width - w) / 2, y: (p.height - h) / 2, w, h } }] }
      const text = c.str('text')
      const size = Math.min(200, w / Math.max(1, [...text].length * 0.62))
      const a = (angle * Math.PI) / 180
      return [{ kind: 'text', text, size, bold: true, color: c.color(), opacity, angle, align: 'center', x: p.width / 2 + Math.sin(a) * size * 0.35, y: p.height / 2 + Math.cos(a) * size * 0.35 }]
    }), 'Filigran eklendi')
  },
  async background(c) {
    const image = c.str('kind') === 'image' ? await one(c) : null
    return c.edit(await decorate(c, 'background', c.pages(), true, (p) => {
      const rect = { x: 0, y: 0, w: p.width, h: p.height }
      return [image ? { kind: 'image', bytes: image, rect } : { kind: 'box', rect, color: c.color() }]
    }), 'Arka plan eklendi')
  },
  removeDecor: (c) => c.edit({ type: 'removeOverlay', tag: c.str('what'), pages: c.pages() }, 'Kaldırıldı'),
  async image(c) {
    const bytes = await one(c)
    const px = pixels(bytes)
    return c.edit(await decorate(c, 'image', [c.page], false, () => [{ kind: 'image', bytes, rect: inside(c.rect, px.w, px.h) }]), 'Resim eklendi')
  },
  async link(c) {
    if (c.str('kind') === 'page') {
      const target = c.num('target') - 1
      if (!c.sizes[target]) throw new Error(`Belgede ${c.sizes.length} sayfa var.`)
      return c.edit({ type: 'links', items: [{ page: c.page, rect: c.rect, target }] }, 'Bağlantı eklendi')
    }
    let uri = c.str('uri').trim()
    if (/^[^\s:/]+\.[^\s:/]+/.test(uri) && !/^\w+:/.test(uri)) uri = `https://${uri}`
    if (!/^(https?:\/\/[^\s/]+|mailto:\S+@\S+)/i.test(uri)) throw new Error('Adres https:// ya da mailto: ile başlamalı.')
    return c.edit({ type: 'links', items: [{ page: c.page, rect: c.rect, uri: encodeURI(decodeURI(uri)) }] }, 'Bağlantı eklendi')
  },
  async autoLinks(c) {
    const items: { page: number; rect: Rect; uri: string }[] = []
    for (let i = 0; i < c.sizes.length; i += 25) items.push(...await c.doc.engine.call<typeof items>('webLinks', i, 25))
    return items.length ? c.edit({ type: 'links', items }, `${items.length} bağlantı eklendi`) : { message: 'Metinde yeni bir internet adresi bulunamadı' }
  },
  unlink: (c) => c.edit({ type: 'unlink', pages: c.pages() }, 'Bağlantılar kaldırıldı'),

  async protect(c) {
    const [user, owner] = [c.str('user'), c.str('owner')]
    if (!owner) throw new Error('Yetki parolası yaz.')
    if (user === owner) throw new Error('İki parola farklı olmalı; aynı olursa izin kısıtlaması işe yaramaz.')
    if (!await c.allowed()) return null
    // PDF izin bitleri: yazdırma 3 ve 12, değiştirme 4 ve 11, kopyalama 5, not ve form 6 ve 9, erişilebilirlik 10.
    const bits = [[c.on('print'), 4 | 2048], [c.on('change'), 8 | 1024], [c.on('copy'), 16], [c.on('note'), 32 | 256], [true, 512]] as [boolean, number][]
    const allowed = bits.reduce((n, [ok, b]) => ok ? n | b : n, 0xfffff0c0 | 0)
    return { state: await c.doc.replace(async () => ({ bytes: await c.doc.engine.call<Uint8Array>('protect', user, owner, allowed), password: user || owner })), message: 'Koruma eklendi. Kaydedince geçerli olur' }
  },
  async unprotect(c) {
    if (!c.doc.state().info.encrypted) return { message: 'Bu belgede parola yok' }
    const { bytes, password } = c.doc.version
    const state = await c.doc.replace(async () => {
      await c.doc.engine.call('open', bytes, c.str('owner') || password)
      if (!await c.doc.engine.call<boolean>('isOwner')) { c.doc.engine.kill(); throw new Error('Bu parola yetki vermiyor. Yetki parolasını yaz.') }
      return { bytes: await c.doc.engine.call<Uint8Array>('protect', '', '', 0), password: '' }
    })
    return { state, message: 'Parola kaldırıldı. Kaydedince geçerli olur' }
  },
  redactRect: (c) => c.edit({ type: 'redact', items: [{ page: c.page, rect: c.rect }] }, 'Alan kalıcı olarak karartıldı', true),
  async redactText(c) {
    const items: { page: number; rect: Rect }[] = []
    for (const w of c.str('words').split('\n').map((s) => s.trim()).filter(Boolean))
      for (const h of await c.doc.engine.call<{ page: number; rects: Rect[] }[]>('search', w, { ...FIND, accents: true }, 1_000_000)) items.push(...h.rects.map((r) => ({ page: h.page, rect: { x: r.x - 0.5, y: r.y - 0.5, w: r.w + 1, h: r.h + 1 } })))
    return items.length ? c.edit({ type: 'redact', items }, `${items.length} yer karartıldı`, true) : { message: 'Aranan yazı bulunamadı' }
  },
  sanitize: (c) => c.replace(() => c.work('sanitize', c.plain(), c.v), 'Gizli bilgiler temizlendi'),

  async shrink(c) {
    const before = c.doc.size
    const dpi = c.num('level')
    if (!await c.allowed()) return null
    const state = await c.doc.edit({ type: 'shrink', dpi, quality: dpi > 200 ? 85 : dpi > 100 ? 75 : 60 }, true)
    if (c.doc.size < before * 0.98) return { state, message: `${size(before)} yerine ${size(c.doc.size)}` }
    return { state: await c.doc.undo(), message: 'Bu belge zaten küçük; değişiklik yapılmadı' }
  },
  meta: (c) => c.edit({ type: 'meta', values: { Title: c.str('Title'), Author: c.str('Author'), Subject: c.str('Subject'), Keywords: c.str('Keywords') } }, 'Belge bilgileri değişti'),
  flatten: (c) => c.edit({ type: 'flatten', pages: c.pages() }, 'Sayfalar düzleştirildi'),

  async imagesToPdf(c) {
    if (!c.files().length) throw new Error('Resimleri seç.')
    const images = []
    for (const f of c.files()) images.push(await c.image(f))
    return c.open('resimler.pdf', await c.work('imagesToPdf', images, c.str('size')))
  },
  async clipboard(c) {
    for (const it of await clipboard.read()) {
      const type = it.types.find((t) => t === 'image/png') ?? it.types.find((t) => t.startsWith('image/'))
      if (type) { const b = Buffer.from(await (await it.getType(type) as Blob).arrayBuffer()); return c.open('pano.pdf', await c.work('imagesToPdf', [type === 'image/png' ? b : await c.decode(b.toString('base64'))], 'fit')) }
    }
    const text = (await clipboard.readText()).replace(/\r\n?/g, '\n').trim()
    if (!text) throw new Error('Panoda resim ya da yazı yok.')
    return c.open('pano.pdf', await c.work('textToPdf', text))
  }
}
export type { Bitmap }
