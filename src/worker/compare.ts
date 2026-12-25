/** İki sürümü karşılaştırır: metin sözcük sözcük, metni aynı kalan sayfalar görünüş olarak. */
import type { PdfDocument } from '../engine/pdf-document'
import { diff } from '../shared/diff'
import type { Report } from '../shared/tools'
import type { NewNote, Rect } from '../shared/types'
import { using, type Env } from './jobs'

interface Word { text: string; page: number; rect: Rect }
export function words(d: PdfDocument): Word[] {
  const out: Word[] = []
  for (let page = 0; page < d.pageCount; page++) {
    let now: Word | null = null
    for (const c of d.charBoxes(page)) {
      const r = c
      const apart: boolean | null = now && (r.y > now.rect.y + now.rect.h * 0.9 || r.y + r.h < now.rect.y || (r.w > 0 && (r.x > now.rect.x + now.rect.w + now.rect.h || r.x < now.rect.x)))
      if (!now || c.gap || apart) { now = { text: '', page, rect: { x: r.x, y: r.y, w: r.w, h: r.h } }; out.push(now) }
      now.text += c.c
      const [x, y] = [Math.min(now.rect.x, r.x), Math.min(now.rect.y, r.y)]
      now.rect = { x, y, w: Math.max(now.rect.x + now.rect.w, r.x + r.w) - x, h: Math.max(now.rect.y + now.rect.h, r.y + r.h) - y }
    }
  }
  return out.map((w) => ({ ...w, text: w.text.normalize('NFKC') }))
}
const short = (w: Word[]): string => { const t = w.map((x) => x.text).join(' '); return t.length > 160 ? `${t.slice(0, 157)}…` : t }
/** Aynı satırdaki sözcükler tek dikdörtgen olur. */
function rows(w: Word[]): { page: number; rects: Rect[] }[] {
  const out: { page: number; rects: Rect[] }[] = []
  for (const { page, rect: r } of w) {
    if (out.at(-1)?.page !== page) out.push({ page, rects: [] })
    const list = out.at(-1)!.rects
    const l = list.at(-1)
    if (l && Math.abs(l.y + l.h / 2 - r.y - r.h / 2) < Math.max(l.h, r.h) * 0.6 && r.x >= l.x) { const [y, b] = [Math.min(l.y, r.y), Math.max(l.y + l.h, r.y + r.h)]; list[list.length - 1] = { x: l.x, y, w: r.x + r.w - l.x, h: b - y } } else list.push({ ...r })
  }
  return out
}
const LIMIT = 1000

export function compare({ m, progress }: Env, older: { bytes: Uint8Array; password: string; name: string }, newer: { bytes: Uint8Array; password: string; name: string }, look: boolean, mark: boolean): Promise<{ report: Report; marked: Uint8Array | null }> {
  return using(m, older.bytes, older.password, (a) => using(m, newer.bytes, newer.password, async (b) => {
    progress('Metin karşılaştırılıyor', 10)
    const [wa, wb] = [words(a), words(b)]
    const hunks = diff(wa.map((w) => w.text), wb.map((w) => w.text))
    const lines: (Report['lines'][number] & { order: number })[] = []
    const notes: NewNote[] = []
    const count = { add: 0, cut: 0, swap: 0, look: 0 }
    const unseen: number[] = []
    const touched = { a: new Set<number>(), b: new Set<number>() }
    for (const h of hunks) {
      const [old, now] = [wa.slice(...h.a), wb.slice(...h.b)]
      old.forEach((w) => touched.a.add(w.page)); now.forEach((w) => touched.b.add(w.page))
      const near = now[0] ?? wb[h.b[0]] ?? wb[h.b[0] - 1]
      const page = near?.page ?? Math.min(old[0]?.page ?? 0, b.pageCount - 1)
      const text = !old.length ? `Eklendi: “${short(now)}”` : !now.length ? `Silindi: “${short(old)}”` : `“${short(old)}” yerine “${short(now)}”`
      count[!old.length ? 'add' : !now.length ? 'cut' : 'swap']++
      lines.push({ text, page, order: page, state: !old.length ? 'ok' : !now.length ? 'bad' : 'info' })
      if (!mark || notes.length > LIMIT * 2) continue
      for (const r of rows(now)) notes.push({ kind: 'highlight', color: old.length ? [255, 214, 90] : [150, 220, 150], ...r })
      if (old.length) notes.push({ kind: 'caret', color: [200, 40, 30], page, x: near ? (now.length || h.b[0] < wb.length ? near.rect.x : near.rect.x + near.rect.w) : 20, y: near?.rect.y ?? 20, h: near?.rect.h ?? 12, text: `${now.length ? 'Eskisi' : 'Silindi'}: ${old.map((w) => w.text).join(' ').slice(0, 2000)}` })
    }
    // Sayfa eşleri, aynı kalan sözcüklerin çoğunluğundan bulunur; metin yoksa sıra numarası kullanılır.
    if (look) {
      const votes = new Map<number, Map<number, number>>()
      let [i, j] = [0, 0]
      for (const h of [...hunks, { a: [wa.length, 0], b: [0, 0] }]) {
        for (; i < h.a[0]; i++, j++) { const v = votes.get(wb[j].page) ?? new Map<number, number>(); votes.set(wb[j].page, v.set(wa[i].page, (v.get(wa[i].page) ?? 0) + 1)) }
        i = h.a[1]; j = h.b[1]
      }
      const text = { a: new Set(wa.map((w) => w.page)), b: new Set(wb.map((w) => w.page)) }
      // Yazısız sayfalar: sayıları aynıysa sırayla, değilse sayfa numarasıyla eşlenir.
      const mute = { a: Array.from({ length: a.pageCount }, (_, i) => i).filter((i) => !text.a.has(i)), b: Array.from({ length: b.pageCount }, (_, i) => i).filter((i) => !text.b.has(i)) }
      const twin = (p: number): number => mute.a.length === mute.b.length ? mute.a[mute.b.indexOf(p)] ?? -1 : mute.a.includes(p) ? p : -1
      const met = new Set<number>()
      for (let p = 0; p < b.pageCount; p++) {
        if (p % 10 === 0) progress(`${p + 1}. sayfanın görünüşü`, 20 + 75 * p / b.pageCount)
        const pair = [...votes.get(p) ?? []].sort((x, y) => y[1] - x[1])[0]?.[0] ?? (text.b.has(p) ? -1 : twin(p))
        met.add(pair)
        if (pair < 0) { if (!text.b.has(p)) { lines.push({ text: 'Yazısız sayfanın eski sürümde karşılığı yok', page: p, order: p }); count.look++ } continue }
        if (touched.a.has(pair) || touched.b.has(p)) { unseen.push(p + 1); continue }
        const [x, y] = [a.render(pair, 0.75), b.render(p, 0.75)]
        if (Math.abs(x.width - y.width) > 2 || Math.abs(x.height - y.height) > 2) { lines.push({ text: 'Sayfa boyutu değişmiş', page: p, order: p }); count.look++; continue }
        const spot = changed(x, y)
        if (!spot) continue
        count.look++
        const r = { x: spot.x / 0.75, y: spot.y / 0.75, w: spot.w / 0.75, h: spot.h / 0.75 }
        lines.push({ text: 'Görünüşü değişmiş (resim, çizim, renk ya da yazı biçimi)', page: p, order: p })
        if (mark) notes.push({ kind: 'rect', color: [200, 40, 30], page: p, width: 1.5, ...r })
      }
      for (const q of mute.a) if (!met.has(q)) { const page = Math.min(q, b.pageCount - 1); lines.push({ text: `Eski sürümün yazısız ${q + 1}. sayfası yeni belgede yok`, page, order: page, state: 'bad' }); count.look++ }
    }
    lines.sort((x, y) => x.order - y.order)
    const n = lines.length
    const head: Report['lines'] = [{ text: `Eski: ${older.name}, ${a.pageCount} sayfa. Yeni: ${newer.name}, ${b.pageCount} sayfa.` }]
    if (!wa.length || !wb.length) head.push({ text: `${!wa.length && !wb.length ? 'İki belgede de' : !wa.length ? 'Eski belgede' : 'Yeni belgede'} seçilebilir yazı yok; önce yazıları tanıtırsan metin de karşılaştırılır.`, state: 'bad' })
    if (n) head.push({ text: `${count.swap} değişen, ${count.add} eklenen, ${count.cut} silinen yer${look ? `; ${count.look} sayfada görünüş farkı` : ''}` })
    if (unseen.length) head.push({ text: `Yazısı değişen sayfalarda resim ve çizimler karşılaştırılmadı, gözle bak: ${unseen.slice(0, 40).join(', ')}${unseen.length > 40 ? '…' : ''}` })
    if (n > LIMIT) head.push({ text: `İlk ${LIMIT} fark gösteriliyor` })
    let marked: Uint8Array | null = null
    if (mark && notes.length) { progress('İşaretli kopya hazırlanıyor', 96); await b.edit({ type: 'notes', notes }); marked = b.save(false) }
    return { report: { title: n ? `${n} fark bulundu` : 'Fark bulunamadı', lines: [...head, ...lines.slice(0, LIMIT).map(({ order: _, ...l }) => l)] }, marked }
  }))
}
/** Belirgin biçimde farklı noktaları saran alan. Kenar yumuşatmasından doğan tek tük noktalar sayılmaz. */
function changed(x: { width: number; height: number; data: Uint8Array }, y: typeof x): Rect | null {
  const [w, h] = [Math.min(x.width, y.width), Math.min(x.height, y.height)]
  const S = 4
  let [l, t, r, b] = [Infinity, Infinity, -1, -1]
  for (let v = 0; v + S <= h; v += S) for (let u = 0; u + S <= w; u += S) {
    let n = 0
    for (let q = v; q < v + S; q++) for (let p = u; p < u + S; p++) {
      const [i, j] = [(q * x.width + p) * 4, (q * y.width + p) * 4]
      if (Math.max(Math.abs(x.data[i] - y.data[j]), Math.abs(x.data[i + 1] - y.data[j + 1]), Math.abs(x.data[i + 2] - y.data[j + 2])) > 48) n++
    }
    if (n >= 4) { l = Math.min(l, u); t = Math.min(t, v); r = Math.max(r, u + S); b = Math.max(b, v + S) }
  }
  return r < 0 ? null : { x: l, y: t, w: r - l, h: b - t }
}
