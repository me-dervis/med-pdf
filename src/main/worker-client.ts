import { utilityProcess, type UtilityProcess } from 'electron'
import { constants, setPriority } from 'node:os'
import { join } from 'node:path'
import { Motor } from '../shared/motor'
import type { Answer, Helper } from './crew'

const rust = process.env.MEDPDF_MOTOR?.split('|')
const start = (name: string): UtilityProcess => rust ? new Motor(rust[0], ['is', rust[1]]) as unknown as UtilityProcess : utilityProcess.fork(join(import.meta.dirname, 'worker.js'), [], { serviceName: name, stdio: 'inherit' })

let report: (p: { text: string; percent: number }) => void = () => undefined
export const onProgress = (fn: typeof report): void => { report = fn }
const running = new Set<() => void>()
export const cancelWork = (): void => { for (const stop of [...running]) stop() }
/** Uzun bir döngünün de “Durdur” düğmesini duyması için; dönen işlev kaydı siler. */
export const stoppable = (stop: () => void): (() => void) => { running.add(stop); return () => running.delete(stop) }
export const tell = (text: string, percent: number): void => report({ text, percent })
export class Cancelled extends Error { constructor() { super('İşlem durduruldu.') } }

/** Art arda iş gönderilen süreç; dil verisi ve açık belge iki iş arasında kalır. Bilgisayar kullanılabilir kalsın diye düşük öncelikle çalışır. */
export function helper(): Helper {
  const child = start('MED-PDF okuma')
  let dead = false
  let take: (a: Answer) => void = () => undefined
  let waiting: { resolve(v: never): void; reject(e: Error): void } | undefined
  const answer = (fn: (w: NonNullable<typeof waiting>) => void): void => { const w = waiting; waiting = undefined; if (w) fn(w) }
  const gone = (): void => { dead = true; answer((w) => w.reject(new Error('Bu sayfada okuma beklenmedik şekilde durdu.'))) }
  child.once('spawn', () => { try { if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL) } catch { /* öncelik değişmese de iş sürer */ } })
  child.on('message', (m: { result?: never; error?: string; progress?: unknown; reply?: Answer }) => { if (m.reply) take(m.reply); else if (!m.progress) answer((w) => m.error ? w.reject(new Error(m.error)) : w.resolve(m.result as never)) })
  child.once('exit', gone)
  return {
    get dead() { return dead },
    call: <T>(op: string, ...args: unknown[]) => new Promise<T>((resolve, reject) => {
      if (dead) return reject(new Error('Okuma süreci kapalı.'))
      waiting = { resolve, reject }
      child.postMessage({ op, args })
    }),
    onReply(fn) { take = fn },
    fire() { gone(); child.kill() }
  }
}

/** Uzun işi ayrı bir süreçte yapar. Süreç çökerse yalnızca o iş başarısız olur. */
export function work<T>(op: string, ...args: unknown[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const child = start('MED-PDF iş')
    let done = false
    const finish = (fn: () => void): void => { if (done) return; done = true; running.delete(stop); child.kill(); fn() }
    const stop = (): void => finish(() => reject(new Cancelled()))
    running.add(stop)
    child.on('message', (m: { result?: T; error?: string; progress?: { text: string; percent: number } }) => {
      if (m.progress) return report(m.progress)
      finish(() => m.error ? reject(new Error(m.error)) : resolve(m.result as T))
    })
    child.once('exit', () => finish(() => reject(new Error('İşlem beklenmedik şekilde durdu. Belgen değişmedi.'))))
    child.postMessage({ op, args })
  })
}
