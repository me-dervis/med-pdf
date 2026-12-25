/** Yazı arama: aksan, büyük harf, tam sözcük ve yakınlık seçenekleri. Belgede ve klasörde aynı kural çalışır. */
export interface FindOptions { matchCase: boolean; accents: boolean; word: boolean; near: boolean }
export const FIND: FindOptions = { matchCase: false, accents: false, word: false, near: false }
/** Belgede aramada gösterilen en çok sonuç. */
export const MAX_HITS = 2000
/** "Yakın" sayılan en büyük sözcük aralığı. */
export const NEAR = 10
export type Range = [number, number]

/** Karşılaştırılacak yazı; `map` her harfin özgün yazıdaki yerini tutar. */
function fold(text: string, o: FindOptions): { t: string; map: number[] } {
  let t = ''
  const map: number[] = []
  for (let i = 0; i < text.length;) {
    let c = String.fromCodePoint(text.codePointAt(i)!)
    const at = i
    i += c.length
    if (c === '\u00ad' || c === '\0') continue
    // Satır sonunda bölünmüş sözcük tek sözcük sayılır.
    if (c === '\u0002' || c === '\ufffe') { while (/\s/.test(text[i] ?? '')) i++; continue }
    if (/\s/.test(c)) { if (!t || t.endsWith(' ')) continue; c = ' ' }
    c = c.normalize('NFKC')
    if (!o.matchCase) c = /[Iıİ]/.test(c) ? 'i' : c.toLowerCase()
    if (!o.accents) c = c.normalize('NFD').replace(/\p{M}/gu, '').replace('ı', 'i')
    for (const x of c) for (let k = 0; k < x.length; k++) map.push(at)
    t += c
  }
  return { t, map }
}
const letter = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c)

/** Bulunan yerler. Yakınlık aramasında bir sonuç birden çok parçadan oluşur. */
export function findAll(text: string, query: string, o: FindOptions, max = 2000): Range[][] {
  const q = fold(query.trim(), o).t.trim()
  if (!q) return []
  const { t, map } = fold(text, o)
  const range = (a: number, b: number): Range => [map[a], map[b - 1] + 1]
  const spots = (w: string): number[] => {
    const out: number[] = []
    for (let i = t.indexOf(w); i >= 0 && out.length < 20_000; i = t.indexOf(w, i + 1)) if (!o.word || (!letter(t[i - 1]) && !letter(t[i + w.length]))) out.push(i)
    return out
  }
  const words = q.split(' ')
  if (!o.near || words.length < 2) return spots(q).slice(0, max).map((i) => [range(i, i + q.length)])
  // Her yerin kaçıncı sözcükte olduğu.
  const nth = new Uint32Array(t.length + 1)
  for (let i = 0, n = 0; i < t.length; i++) { if (t[i] === ' ') n++; nth[i] = n }
  const lists = words.map(spots)
  const out: Range[][] = []
  let end = -1
  for (const first of lists[0]) {
    if (first <= end || out.length >= max) continue
    const used = [first]
    const ok = lists.slice(1).every((l) => {
      let best = -1
      for (const p of l) if (!used.includes(p) && Math.abs(nth[p] - nth[first]) <= NEAR && (best < 0 || Math.abs(p - first) < Math.abs(best - first))) best = p
      if (best >= 0) used.push(best)
      return best >= 0
    })
    if (!ok) continue
    end = Math.max(...used)
    out.push(used.map((p, i): Range => range(p, p + words[i].length)).sort((a, b) => a[0] - b[0]))
  }
  return out
}
/** Sonucun çevresindeki yazı. */
export function snippet(text: string, [[a], ...rest]: Range[], b = (rest.at(-1) ?? [0, a])[1]): string {
  const from = Math.max(0, a - 50)
  const to = Math.min(text.length, Math.max(b, a) + 70)
  return `${from ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`
}
