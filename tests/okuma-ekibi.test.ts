import { expect, test } from 'vitest'
import { crewSize, remaining, runCrew, type Answer, type Helper } from '../src/main/crew'

const GB = 2 ** 30
test('birlikte okunan sayfa sayısı çekirdeğe, belleğe ve belgeye göre seçilir', () => {
  const win = { platform: 'win32', cores: 28, total: 32 * GB, free: 17 * GB }
  expect(crewSize(900, 40e6, win)).toBe(16)
  expect(crewSize(3, 40e6, win)).toBe(3)
  // macOS boş belleği dosya önbelleği yüzünden çok az gösterir; bu yüzden tek sayfaya düşülmez.
  expect(crewSize(900, 40e6, { platform: 'darwin', cores: 8, total: 8 * GB, free: 0.1 * GB })).toBe(5)
  expect(crewSize(900, 40e6, { platform: 'win32', cores: 4, total: 8 * GB, free: 4 * GB })).toBe(3)
  // Bellek yetmiyorsa çekirdek boş dursa da sayfa eklenmez; büyük belge de yer tutar.
  expect(crewSize(900, 40e6, { platform: 'win32', cores: 16, total: 8 * GB, free: 2 * GB })).toBe(3)
  expect(crewSize(900, 2e9, win)).toBeGreaterThan(4)
  expect(crewSize(900, 40e6, { platform: 'win32', cores: 2, total: 4 * GB, free: 0.3 * GB })).toBe(1)
})

type Fake = Omit<Helper, 'dead'> & { dead: boolean; say(a: Answer): void; solo: boolean }
const none = new Uint8Array()
/** Sahte süreç: `read` sayfayı okur, hata verir ya da süreci çökertir. */
function office(read: (page: number, solo: boolean) => 'ok' | 'bad' | 'crash', stopped = (): boolean => false) {
  const hired: Fake[] = []
  const ticks: number[] = []
  const tries = new Map<number, number>()
  return { hired, ticks, tries, job: {
    stopped, tick: (n: number) => { ticks.push(n) },
    async open(solo: boolean): Promise<Helper> {
      const old = hired.at(-1)
      if (old && !old.dead && old.solo === solo) return old
      const h: Fake = { solo, dead: false, say: () => undefined, call: async () => undefined as never, onReply(fn) { h.say = fn }, fire() { h.dead = true } }
      hired.push(h); return h
    },
    async run(helper: Helper, pages: number[]) {
      const h = helper as unknown as Fake
      expect(h.dead).toBe(false)
      const team = h.solo ? 1 : 4
      for (let i = 0; i < pages.length; i += team) {
        const now = pages.slice(i, i + team)
        for (const p of now) { tries.set(p, (tries.get(p) ?? 0) + 1); h.say({ page: p, state: 0, data: none, picture: none }) }
        for (const p of now) {
          if (stopped()) throw new Error('durdu')
          const r = read(p, h.solo)
          if (r === 'crash') { h.dead = true; throw new Error('çöktü') }
          h.say({ page: p, state: r === 'ok' ? 1 : 2, data: r === 'ok' ? none : Buffer.from('bozuk'), picture: none })
        }
      }
    }
  } }
}
const pages = Array.from({ length: 20 }, (_, i) => i)
const sorted = (m: Map<number, unknown>): number[] => [...m.keys()].sort((a, b) => a - b)

test('okunamayan sayfa ötekileri düşürmez; bir kez temiz süreçte yeniden denenir', async () => {
  const o = office((p, solo) => p === 7 || (p === 11 && !solo) ? 'bad' : 'ok')
  const r = await runCrew(pages, o.job)
  expect(r.failed).toEqual([{ page: 7, why: 'bozuk' }])
  expect(sorted(r.done)).toEqual(pages.filter((p) => p !== 7))
  expect(o.tries.get(7)).toBe(2); expect(o.tries.get(3)).toBe(1)
  expect(o.ticks.at(-1)).toBe(20)
})
test('süreç çökerse biten sayfalar kalır; yalnızca çökerten sayfa okunamadı sayılır', async () => {
  const o = office((p) => p === 9 ? 'crash' : 'ok')
  const r = await runCrew(pages, o.job)
  expect(r.failed).toEqual([{ page: 9, why: 'çöktü' }])
  expect(sorted(r.done)).toEqual(pages.filter((p) => p !== 9))
  expect(o.tries.get(8)).toBe(1); expect(o.tries.get(10)).toBe(2); expect(o.tries.get(15)).toBe(1)
})
test('durdurulunca bitmiş sayfalar elde kalır, yenisine başlanmaz', async () => {
  let n = 0
  const o = office(() => { n++; return 'ok' }, () => n >= 6)
  const r = await runCrew(pages, o.job)
  expect(r.done.size).toBeGreaterThanOrEqual(6); expect(r.done.size).toBeLessThan(9)
  expect(r.failed).toEqual([])
})
test('belge hiç açılamıyorsa iş biter ve nedeni söylenir', async () => {
  let n = 0
  const r = await runCrew(pages, { stopped: () => false, tick: () => undefined, run: async () => undefined, open: async () => { n++; throw new Error('açılmadı') } })
  expect(n).toBe(2); expect(r.done.size).toBe(0); expect(r.failed).toHaveLength(20); expect(r.failed[0].why).toBe('açılmadı')
})
test('kalan süre baştan tahmin edilmez', () => {
  expect(remaining(2, 900, 20_000)).toBe('')
  expect(remaining(100, 900, 60_000)).toContain('8 dakika')
})
