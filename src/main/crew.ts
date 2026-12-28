/** Uzun taramayı yürütür: sayfalar tek bir iş sürecinde, birçok iş parçacığında okunur. */

export interface Machine { platform: string; cores: number; total: number; free: number }
const MB = 2 ** 20
/** Bir iş parçacığının dil verisi ve sayfa görüntüleri için kullandığı bellek. */
const EACH = 260 * MB

/** Kaç sayfa birlikte okunur: çekirdeklerin çoğu, belleğin de yettiği kadar. `bytes` belgenin boyudur. */
export function crewSize(pages: number, bytes: number, m: Machine): number {
  // macOS dosya önbelleğini dolu bellek sayar; “boş” değeri çoğu zaman birkaç yüz MB görünür. Orada toplam belleğin yarısı kullanılabilir kabul edilir.
  const room = (m.platform === 'darwin' ? Math.max(m.free, m.total * 0.5) : m.free) - 1024 * MB - 2 * bytes
  // 16 iş parçacığından sonrası hızlandırmıyor, yalnızca bellek harcıyor (28 çekirdekte ölçüldü).
  const cores = m.cores <= 4 ? m.cores - 1 : Math.floor(m.cores * 0.7)
  return Math.max(1, Math.min(pages, 16, cores, Math.floor(room / EACH)))
}

/** `state`: 0 başladı, 1 bitti, 2 olmadı (`data` nedeni). */
export interface Answer { page: number; state: number; data: Uint8Array; picture: Uint8Array }
/** Açık bir iş süreci. Süreç kapanırsa `call` hata verir ve `dead` doğru olur. */
export interface Helper { call<T>(op: string, ...args: unknown[]): Promise<T>; onReply(fn: (a: Answer) => void): void; fire(): void; readonly dead: boolean }
export interface CrewJob {
  /** Belgeyi açık tutan süreci verir; `solo` ise sayfalar tek tek okunur. */
  open(solo: boolean): Promise<Helper>
  run(h: Helper, pages: number[]): Promise<void>
  tick(done: number): void
  stopped(): boolean
}
export interface CrewResult { done: Map<number, Answer>; failed: { page: number; why: string }[] }

/** Bir sayfanın hatası diğerlerini düşürmez. Yarım kalan ya da okunamayan sayfa temiz bir süreçte, tek başına bir kez daha denenir. */
export async function runCrew(pages: number[], o: CrewJob): Promise<CrewResult> {
  const done = new Map<number, Answer>()
  const failed: CrewResult['failed'] = []
  let [queue, again]: number[][] = [[...pages], []]
  let shut = 0
  while (!o.stopped() && (queue.length || again.length)) {
    const solo = !queue.length
    const now = solo ? again : queue
    if (solo) again = []; else queue = []
    const [left, busy] = [new Set(now), new Set<number>()]
    const bad = (page: number, why: string): void => { left.delete(page); if (solo) failed.push({ page, why }); else again.push(page) }
    let why = 'Bu sayfa okunamadı.'
    let h: Helper | undefined
    try {
      h = await o.open(solo)
      shut = 0
      h.onReply((a) => {
        if (a.state === 0) { busy.add(a.page); return }
        busy.delete(a.page)
        if (a.state === 1) { left.delete(a.page); done.set(a.page, a) } else bad(a.page, Buffer.from(a.data).toString() || why)
        o.tick(done.size + failed.length)
      })
      await o.run(h, now)
    } catch (e) {
      why = (e as Error).message
      h?.fire()
      if (o.stopped()) break
      // Belge iki kez açılamadıysa sorun sayfalarda değildir.
      if (!h && ++shut > 1) { for (const page of [...left, ...queue, ...again]) failed.push({ page, why }); break }
    }
    if (o.stopped()) break
    for (const p of busy) if (left.has(p)) bad(p, why)
    // Süreç hiçbir sayfaya başlamadan kapandıysa sayfalar tek tek denenir; sonsuza dek dönülmez.
    if (h && left.size === now.length) for (const p of [...left]) bad(p, why)
    if (left.size) (solo ? again : queue).push(...left)
  }
  return { done, failed }
}
/** Kalan süre, son sayfaların hızından; başta tahmin yapılmaz. */
export function remaining(done: number, total: number, ms: number): string {
  if (done < 5 || ms < 8000) return ''
  const s = ((ms / done) * (total - done)) / 1000
  return s < 50 ? ' · bir dakikadan az kaldı' : ` · yaklaşık ${Math.round(s / 60) || 1} dakika kaldı`
}
