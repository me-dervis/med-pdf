/** Bir kutu uzayınca altındakilerin ne kadar aşağı ineceğini hesaplar. Bütün ölçüler ekrandaki sayfaya göredir. */
import type { Rect } from '../shared/types'

export interface Thing { rect: Rect; kind: 'text' | 'image' | 'path' }
/** `down`: aşağı kayma. `grow`: üstü yerinde kalıp altı uzayan çerçeve ya da dikey çizgi. */
export interface Push { moves: { index: number; down: number }[]; grows: { index: number; by: number }[]; /** Sayfaya sığmadı. */ over: boolean }

const overlaps = (r: Rect, from: number, to: number, slack: number): boolean => r.x < to + slack && r.x + r.w > from - slack
/**
 * `old`: kutunun önceki yeri, `from`/`to`: yazının yeni sol ve sağ sınırı, `base`: önceki son satırın taban çizgisi,
 * `by`: ne kadar uzadığı, `line`: satır aralığı.
 */
export function pushDown(things: Thing[], page: { w: number; h: number }, old: Rect, from: number, to: number, base: number, by: number, line: number): Push {
  const bottom = old.y + old.h
  const back = (r: Rect): boolean => r.h > 0.8 * page.h && r.w > 0.8 * page.w
  const all = things.map((t, index) => ({ ...t, index })).filter((t) => !back(t.rect))
  const below = all.filter((t) => t.rect.y > base).sort((a, b) => a.rect.y - b.rect.y)
  // Kutunun yanında başka yazı ya da resim varsa sayfa sütunlu ya da tabloludur; yalnızca kutunun altına denk gelenler iner.
  const beside = all.some((t) => t.kind !== 'path' && t.rect.y < bottom - 0.3 * line && t.rect.y + t.rect.h > old.y + 0.3 * line && (t.rect.x >= old.x + old.w - 1 || t.rect.x + t.rect.w <= old.x + 1))
  let [left, right] = [Math.min(from, old.x), Math.max(to, old.x + old.w)]
  let moving = below
  if (beside) {
    moving = []
    for (let i = 0; i < below.length;) {
      let j = i
      while (j < below.length && below[j].rect.y - below[i].rect.y < 3) j++
      let rest = below.slice(i, j)
      for (let more = true; more;) {
        const hit = rest.filter((t) => overlaps(t.rect, left, right, t.kind === 'path' ? 2 : 0))
        more = hit.length > 0
        rest = rest.filter((t) => !hit.includes(t))
        for (const t of hit) { left = Math.min(left, t.rect.x); right = Math.max(right, t.rect.x + t.rect.w); moving.push(t) }
      }
      i = j
    }
  }
  const bands: { top: number; bottom: number; list: typeof moving; down: number }[] = []
  for (const t of moving) {
    const b = bands.at(-1)
    if (b && t.rect.y < b.bottom) { b.list.push(t); b.bottom = Math.max(b.bottom, t.rect.y + t.rect.h) } else bands.push({ top: t.rect.y, bottom: t.rect.y + t.rect.h, list: [t], down: 0 })
  }
  // Sayfa numarası ve altbilgi yerinde kalır.
  let limit = page.h - 24
  while (bands.length) {
    const b = bands.at(-1)!
    if (b.top < 0.9 * page.h || b.top - (bands.at(-2)?.bottom ?? bottom) < 1.2 * line) break
    limit = b.top - 2
    bands.pop()
  }
  let over = true
  // Aradaki boşluklar korunur; yalnızca büyük boşluklar, sayfaya sığmıyorsa küçükler de kaymayı emer.
  for (const keep of [2.5, 1.3, 0.6, 0.2]) {
    let [down, end] = [by, bottom]
    for (const b of bands) { down = Math.max(0, down - Math.max(0, b.top - end - keep * line)); b.down = down; end = b.bottom }
    over = bottom + by > limit + 4 || bands.some((b) => b.down > 0 && b.bottom + b.down > limit)
    if (!over) break
  }
  const moves = bands.flatMap((b) => b.down > 0.01 ? b.list.map((t) => ({ index: t.index, down: b.down })) : [])
  const grows = all.filter((t) => t.kind === 'path' && t.rect.y <= base && t.rect.y + t.rect.h > base + 0.1 * line && t.rect.h > 0.5 * line && overlaps(t.rect, left, right, 12))
    .map((t) => ({ index: t.index, by: bands.findLast((b) => b.top < t.rect.y + t.rect.h + 3)?.down ?? Math.max(0, bottom + by - t.rect.y - t.rect.h + 2) })).filter((t) => t.by > 0.01)
  return { moves, grows, over }
}
