import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

class Child extends EventEmitter {
  sent: { id: number; op: string }[] = []
  dead = false
  postMessage(m: { id: number; op: string }): void { this.sent.push(m); if (m.op === 'open') queueMicrotask(() => this.emit('message', { id: m.id })) }
  kill(): void { this.exit(0) }
  exit(code: number): void { if (!this.dead) { this.dead = true; this.emit('exit', code) } }
  /** Bekleyen `op` isteğini yanıtlar. */
  reply(op: string, m: { result?: unknown; error?: unknown }): void { const i = this.sent.findIndex((x) => x.op === op); this.emit('message', { id: this.sent.splice(i, 1)[0].id, ...m }) }
}
const children: Child[] = []
vi.mock('electron', () => ({ utilityProcess: { fork: () => { const c = new Child(); children.push(c); return c } } }))
const { EngineClient } = await import('../src/main/engine-client')
beforeEach(() => { children.length = 0; vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)

test('uzun işin arkasında bekleyen çizim onu durdurmaz; süre sırası gelince başlar', async () => {
  const e = new EngineClient(() => ({ bytes: new Uint8Array(), password: '' }))
  const long = e.call('apply', { type: 'shrink' })
  await settle()
  const draw = e.call('render', 0)
  const failed = draw.catch((x: { code: string }) => x.code)
  await vi.advanceTimersByTimeAsync(90_000)
  expect(children[0].dead).toBe(false)
  children[0].reply('apply', { result: 'bitti' })
  expect(await long).toBe('bitti')
  await vi.advanceTimersByTimeAsync(61_000)
  expect(await failed).toBe('TIMEOUT')
  e.close()
})

test('boşta kalan süreç bırakılır, ilk istekte yeniden açılır', async () => {
  const e = new EngineClient(() => ({ bytes: new Uint8Array(), password: '' }))
  const reply = async (n: number): Promise<void> => { const p = e.call('info'); await settle(); children[n].reply('info', { result: 1 }); expect(await p).toBe(1) }
  await reply(0)
  await vi.advanceTimersByTimeAsync(299_000)
  expect(children[0].dead).toBe(false)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(children[0].dead).toBe(true)
  await reply(1)
  expect(children.length).toBe(2)
  e.close()
})

const client = (): InstanceType<typeof EngineClient> => new EngineClient(() => ({ bytes: new Uint8Array(), password: '' }))
const outcome = (p: Promise<unknown>): Promise<unknown> => p.catch((e: { code: string }) => e.code)

test('süreç çökerse yalnızca o sıradaki iş başarısız olur, bekleyenler yeni süreçte tamamlanır', async () => {
  const e = client()
  const [bad, good, text] = [outcome(e.call('render', 4)), outcome(e.call('render', 5)), outcome(e.call('text', 5))]
  await settle()
  children[0].exit(70)
  await settle()
  expect(await bad).toBe('CRASHED')
  expect(children.length).toBe(2)
  expect(children[1].sent.map((x) => x.op)).toEqual(['open', 'render', 'text'])
  children[1].reply('render', { result: 'sayfa' })
  children[1].reply('text', { result: 'yazı' })
  expect([await good, await text]).toEqual(['sayfa', 'yazı'])
  e.close()
})

test('bellek yetmeyince iş temiz süreçte bir kez daha denenir; yine yetmezse nedeni söylenir', async () => {
  const e = client()
  const first = e.call('info')
  await settle()
  children[0].reply('info', { result: 1 })
  await first
  const page = e.call('render', 4).catch((x: { code: string; message: string }) => x)
  await settle()
  children[0].exit(71)
  await settle()
  expect(children[1].sent.at(-1)!.op).toBe('render')
  children[1].exit(71)
  expect(await page).toMatchObject({ code: 'MEMORY', message: expect.stringContaining('bellek yetmedi') })
  expect(children.length).toBe(2)
  e.close()
})

test('süresi dolan iş durdurulur, arkasındakiler sürer', async () => {
  const e = client()
  const [slow, next] = [outcome(e.call('render', 0)), outcome(e.call('render', 1))]
  await vi.advanceTimersByTimeAsync(61_000)
  expect(await slow).toBe('TIMEOUT')
  expect(children[0].dead).toBe(true)
  children[1].reply('render', { result: 'sayfa' })
  expect(await next).toBe('sayfa')
  e.close()
})

test('yarım kalan değişiklik için süreç bırakılınca bekleyen çizimler "Belge kapatıldı" demez', async () => {
  const e = client()
  const draw = outcome(e.call('render', 0))
  await settle()
  e.kill()
  await settle()
  children[1].reply('render', { result: 'sayfa' })
  expect(await draw).toBe('sayfa')
  const late = outcome(e.call('render', 1))
  await settle()
  e.close()
  expect(await late).toBe('CLOSED')
})

test('belge hiç açılamıyorsa bekleyenlerin hepsi nedeni öğrenir ve yeniden denemeye girilmez', async () => {
  const e = client()
  const all = [outcome(e.call('info')), outcome(e.call('render', 0))]
  children[0].exit(71)
  expect(await Promise.all(all)).toEqual(['MEMORY', 'MEMORY'])
  await settle()
  expect(children.length).toBe(1)
  e.close()
})

test('çok sayfaya dokunan değişikliğin süresi sayfa sayısıyla uzar', async () => {
  const e = client()
  const many = outcome(e.call('apply', { type: 'cleanScan', pages: Array.from({ length: 925 }, (_, i) => i) }))
  await vi.advanceTimersByTimeAsync(15 * 60_000)
  expect(children[0].dead).toBe(false)
  children[0].reply('apply', { result: 'bitti' })
  expect(await many).toBe('bitti')
  e.close()
})
