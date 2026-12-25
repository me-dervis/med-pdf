/** İki sözcük dizisinin farkı. Sonuç, birbirinin yerine geçen aralıklardır; aralıkların dışı iki dizide aynıdır. */
export interface Hunk { a: [number, number]; b: [number, number] }
const SMALL = 4_000_000

export function diff(a: string[], b: string[]): Hunk[] {
  const out: Hunk[] = []
  const add = (a0: number, a1: number, b0: number, b1: number): void => {
    if (a0 === a1 && b0 === b1) return
    const last = out.at(-1)
    // Tek ortak sözcükle ayrılan değişiklikler birlikte daha kolay okunur.
    if (last && a0 - last.a[1] === b0 - last.b[1] && a0 - last.a[1] <= 1 && (a0 === last.a[1] || (a0 < a1 && b0 < b1 && last.a[0] < last.a[1] && last.b[0] < last.b[1]))) { last.a[1] = a1; last.b[1] = b1 } else out.push({ a: [a0, a1], b: [b0, b1] })
  }
  // Uzun belgede çağrı yığını dolmasın diye özyineleme yerine iş listesi.
  const todo: [number, number, number, number][] = [[0, a.length, 0, b.length]]
  while (todo.length) {
    let [a0, a1, b0, b1] = todo.pop()!
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) { a0++; b0++ }
    while (a1 > a0 && b1 > b0 && a[a1 - 1] === b[b1 - 1]) { a1--; b1-- }
    if (a0 === a1 || b0 === b1) { add(a0, a1, b0, b1); continue }
    const marks = (a1 - a0) * (b1 - b0) > SMALL ? anchors(a, b, a0, a1, b0, b1) : null
    if (marks?.length) {
      const parts: typeof todo = []
      let [x, y] = [a0, b0]
      for (const [i, j] of marks) { parts.push([x, i, y, j]); x = i; y = j }
      parts.push([x, a1, y, b1])
      // İlk aralık önce işlensin: liste sondan alınır. Çapa kendi aralığının başında kalır, aynı olduğu için kırpılır.
      todo.push(...parts.reverse())
    } else if (marks) add(a0, a1, b0, b1)
    else exact(a, b, a0, a1, b0, b1, add)
  }
  return out
}
/** İki yanda da bir kez geçen üç sözcüklük diziler; sırası bozulmayan en uzun seçim. */
function anchors(a: string[], b: string[], a0: number, a1: number, b0: number, b1: number): [number, number][] {
  const once = (w: string[], from: number, to: number): Map<string, number> => {
    const m = new Map<string, number>()
    for (let i = from; i + 2 < to; i++) { const k = `${w[i]} ${w[i + 1]} ${w[i + 2]}`; m.set(k, m.has(k) ? -1 : i) }
    return m
  }
  const [left, right] = [once(a, a0, a1), once(b, b0, b1)]
  const pairs = [...left].flatMap(([k, i]): [number, number][] => { const j = right.get(k) ?? -1; return i > a0 && j > b0 ? [[i, j]] : [] })
  const ends: number[] = []
  const before: number[] = []
  pairs.forEach(([, j], n) => {
    let [lo, hi] = [0, ends.length]
    while (lo < hi) { const m = (lo + hi) >> 1; if (pairs[ends[m]][1] < j) lo = m + 1; else hi = m }
    before[n] = lo ? ends[lo - 1] : -1
    ends[lo] = n
  })
  const out: [number, number][] = []
  for (let n = ends.at(-1) ?? -1; n >= 0; n = before[n]) out.push(pairs[n])
  return out.reverse()
}
function exact(a: string[], b: string[], a0: number, a1: number, b0: number, b1: number, add: (a0: number, a1: number, b0: number, b1: number) => void): void {
  const [n, m] = [a1 - a0, b1 - b0]
  const t = new Uint32Array((n + 1) * (m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    t[i * (m + 1) + j] = a[a0 + i] === b[b0 + j] ? t[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(t[(i + 1) * (m + 1) + j], t[i * (m + 1) + j + 1])
  let [i, j, x, y] = [0, 0, 0, 0]
  while (i < n && j < m) {
    if (a[a0 + i] === b[b0 + j]) { add(a0 + x, a0 + i, b0 + y, b0 + j); x = ++i; y = ++j }
    else if (t[(i + 1) * (m + 1) + j] >= t[i * (m + 1) + j + 1]) i++
    else j++
  }
  add(a0 + x, a1, b0 + y, b1)
}
