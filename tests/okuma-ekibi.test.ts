import { expect, test } from 'vitest'
import { crewSize, remaining, runCrew, type Helper } from '../src/main/crew'

const GB = 2 ** 30
test('okuma süreci sayısı çekirdeğe, belleğe ve sayfaya göre seçilir', () => {
  const win = { platform: 'win32', cores: 28, total: 32 * GB, free: 17 * GB }
  expect(crewSize(900, 40e6, win)).toBe(16)
  expect(crewSize(3, 40e6, win)).toBe(3)
  // macOS boş belleği dosya önbelleği yüzünden çok az gösterir; bu yüzden tek sürece düşülmez.
  expect(crewSize(900, 40e6, { platform: 'darwin', cores: 8, total: 8 * GB, free: 0.1 * GB })).toBe(5)
  expect(crewSize(900, 40e6, { platform: 'darwin', cores: 10, total: 16 * GB, free: 0.2 * GB })).toBe(7)
  expect(crewSize(900, 40e6, { platform: 'win32', cores: 4, total: 8 * GB, free: 4 * GB })).toBe(3)
  // Bellek yetmiyorsa çekirdek boş dursa da süreç açılmaz; büyük belge süreç başına sınırlı yer tutar.
  expect(crewSize(900, 40e6, { platform: 'win32', cores: 16, total: 8 * GB, free: 2 * GB })).toBe(2)
  expect(crewSize(900, 2e9, win)).toBe(crewSize(900, 6e7, win))
  expect(crewSize(900, 40e6, { platform: 'win32', cores: 2, total: 4 * GB, free: 0.3 * GB })).toBe(1)
})

interface Fake extends Helper { id: number }
function office(): { hired: Fake[]; hire(): Fake } {
  const hired: Fake[] = []
  return { hired, hire() { const h = { id: hired.length, dead: false, call: async () => undefined as never, fire() { h.dead = true } }; hired.push(h); return h } }
}
const pages = Array.from({ length: 20 }, (_, i) => i)

test('okunamayan sayfa ötekileri düşürmez; bir kez temiz süreçte yeniden denenir', async () => {
  const o = office()
  const tries = new Map<number, number>()
  const ticks: number[] = []
  const r = await runCrew<string>({ pages, size: 4, batch: 3, hire: o.hire, load: async (_, p) => p.map((_, i) => i), stopped: () => false, tick: (n) => ticks.push(n),
    async read(h, page) {
      expect(h.dead).toBe(false)
      tries.set(page, (tries.get(page) ?? 0) + 1)
      if (page === 7 || (page === 11 && tries.get(page) === 1)) throw new Error('bozuk')
      return `s${page}`
    } })
  expect(r.failed).toEqual([{ page: 7, why: 'bozuk' }])
  expect([...r.done.keys()].sort((a, b) => a - b)).toEqual(pages.filter((p) => p !== 7))
  expect(tries.get(7)).toBe(2)
  expect(ticks.at(-1)).toBe(20)
  expect(o.hired.every((h) => h.dead)).toBe(true)
})
test('durdurulunca bitmiş sayfalar elde kalır, yenisine başlanmaz', async () => {
  const o = office()
  let [n, stop] = [0, false]
  const r = await runCrew<number>({ pages, size: 2, batch: 1, hire: o.hire, load: async (_, p) => p, stopped: () => stop, tick: () => undefined,
    async read(_, page) { if (++n === 6) stop = true; return page } })
  expect(r.done.size).toBeGreaterThanOrEqual(6); expect(r.done.size).toBeLessThan(9)
  expect(r.failed).toEqual([])
})
test('belge hiç açılamıyorsa iş biter ve nedeni söylenir', async () => {
  const o = office()
  const r = await runCrew<number>({ pages, size: 3, batch: 8, hire: o.hire, load: async () => { throw new Error('açılmadı') }, stopped: () => false, tick: () => undefined, read: async (_, p) => p })
  expect(r.done.size).toBe(0); expect(r.failed).toHaveLength(20)
})
test('kalan süre baştan tahmin edilmez', () => {
  expect(remaining(2, 900, 20_000)).toBe('')
  expect(remaining(100, 900, 60_000)).toContain('8 dakika')
})
