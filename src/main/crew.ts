/** Uzun taramada sayfaları birkaç iş sürecine paylaştırır. */

export interface Machine { platform: string; cores: number; total: number; free: number }
const MB = 2 ** 20
/** Bir okuyucunun PDF motoru, dil verisi ve sayfa görüntüsü için kullandığı bellek. */
const EACH = 560 * MB
/** Belge bundan büyükse süreçlere bütünü değil, sıradaki sayfaları gider. */
export const WHOLE = 48 * MB
/** Büyük belgeden bir kerede kesilen sayfa sayısı. */
export const SLICE = 8

/** Kaç süreç: her çekirdeğin hepsi değil, belleğin de yettiği kadar. `bytes` belgenin boyudur. */
export function crewSize(pages: number, bytes: number, m: Machine): number {
  // macOS dosya önbelleğini dolu bellek sayar; “boş” değeri çoğu zaman birkaç yüz MB görünür. Orada toplam belleğin yarısı kullanılabilir kabul edilir.
  const room = (m.platform === 'darwin' ? Math.max(m.free, m.total * 0.5) : m.free) - 0.75 * 1024 * MB
  const each = EACH + 2 * Math.min(bytes, WHOLE)
  const cores = m.cores <= 4 ? m.cores - 1 : Math.floor(m.cores * 0.7)
  return Math.max(1, Math.min(pages, 16, cores, Math.floor(room / each)))
}

/** Sürekli açık bir iş süreci. Süreç kapanırsa `call` hata verir ve `dead` doğru olur. */
export interface Helper { call<T>(op: string, ...args: unknown[]): Promise<T>; fire(): void; readonly dead: boolean }
export interface CrewJob<T> {
  pages: number[]
  size: number
  /** Bir süreç bir kerede kaç sayfa alır. */
  batch: number
  hire(): Helper
  /** Süreci sıradaki sayfalara hazırlar; sayfaların o süreçteki numaralarını verir. */
  load(h: Helper, pages: number[]): Promise<number[]>
  read(h: Helper, page: number, at: number): Promise<T>
  tick(done: number): void
  stopped(): boolean
}
export interface CrewResult<T> { done: Map<number, T>; failed: { page: number; why: string }[] }

/** Bir sayfanın hatası diğerlerini düşürmez. Okunamayan sayfa temiz bir süreçte bir kez daha denenir. */
export async function runCrew<T>(o: CrewJob<T>): Promise<CrewResult<T>> {
  const queue = [...o.pages]
  const done = new Map<number, T>()
  const failed: CrewResult<T>['failed'] = []
  const tried = new Set<number>()
  const again = (page: number, why: string): void => { if (tried.has(page)) failed.push({ page, why }); else { tried.add(page); queue.push(page) } }
  const one = async (): Promise<void> => {
    let h: Helper | undefined
    try {
      while (queue.length && !o.stopped()) {
        const pages = queue.splice(0, tried.size && tried.has(queue[0]) ? 1 : o.batch)
        if (!h || h.dead) h = o.hire()
        let at: number[]
        try { at = await o.load(h, pages) } catch (e) {
          if (o.stopped()) return
          for (const p of pages) again(p, (e as Error).message)
          h.fire(); h = undefined
          continue
        }
        for (const [i, page] of pages.entries()) {
          if (o.stopped()) return
          try { done.set(page, await o.read(h, page, at[i])) } catch (e) {
            if (o.stopped()) return
            // Hatadan sonra sürecin belleğine güvenilmez.
            h.fire()
            again(page, (e as Error).message); queue.unshift(...pages.slice(i + 1))
            break
          }
          o.tick(done.size + failed.length)
        }
      }
    } finally { h?.fire() }
  }
  await Promise.all(Array.from({ length: Math.min(o.size, o.pages.length) }, one))
  return { done, failed }
}
/** Kalan süre, son sayfaların hızından; başta tahmin yapılmaz. */
export function remaining(done: number, total: number, ms: number): string {
  if (done < 5 || ms < 8000) return ''
  const s = ((ms / done) * (total - done)) / 1000
  return s < 50 ? ' · bir dakikadan az kaldı' : ` · yaklaşık ${Math.round(s / 60) || 1} dakika kaldı`
}
