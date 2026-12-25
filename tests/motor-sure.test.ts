import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

class Child extends EventEmitter {
  sent: { id: number; op: string }[] = []
  dead = false
  postMessage(m: { id: number; op: string }): void { this.sent.push(m); if (m.op === 'open') queueMicrotask(() => this.emit('message', { id: m.id })) }
  kill(): void { if (!this.dead) { this.dead = true; this.emit('exit') } }
}
const children: Child[] = []
vi.mock('electron', () => ({ utilityProcess: { fork: () => { const c = new Child(); children.push(c); return c } } }))
const { EngineClient } = await import('../src/main/engine-client')
beforeEach(() => { children.length = 0; vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)

test('uzun işin arkasında bekleyen çizim onu durdurmaz; süre sırası gelince başlar', async () => {
  const e = new EngineClient(() => ({ bytes: new Uint8Array(), password: '' }))
  const long = e.call('edit', { type: 'shrink' })
  await settle()
  const draw = e.call('render', 0)
  const failed = draw.catch((x: { code: string }) => x.code)
  await vi.advanceTimersByTimeAsync(90_000)
  expect(children[0].dead).toBe(false)
  children[0].emit('message', { id: children[0].sent[1].id, result: 'bitti' })
  expect(await long).toBe('bitti')
  await vi.advanceTimersByTimeAsync(61_000)
  expect(await failed).toBe('TIMEOUT')
  e.close()
})

test('boşta kalan süreç bırakılır, ilk istekte yeniden açılır', async () => {
  const e = new EngineClient(() => ({ bytes: new Uint8Array(), password: '' }))
  const reply = async (n: number): Promise<void> => { const p = e.call('info'); await settle(); const c = children[n]; c.emit('message', { id: c.sent.at(-1)!.id, result: 1 }); expect(await p).toBe(1) }
  await reply(0)
  await vi.advanceTimersByTimeAsync(299_000)
  expect(children[0].dead).toBe(false)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(children[0].dead).toBe(true)
  await reply(1)
  expect(children.length).toBe(2)
  e.close()
})
