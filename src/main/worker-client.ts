import { utilityProcess, type UtilityProcess } from 'electron'
import { join } from 'node:path'
import { wasmPath } from './engine-client'

let report: (p: { text: string; percent: number }) => void = () => undefined
export const onProgress = (fn: typeof report): void => { report = fn }
const running = new Set<() => void>()
export const cancelWork = (): void => { for (const stop of [...running]) stop() }
/** Uzun bir döngünün de “Durdur” düğmesini duyması için; dönen işlev kaydı siler. */
export const stoppable = (stop: () => void): (() => void) => { running.add(stop); return () => running.delete(stop) }
export const tell = (text: string, percent: number): void => report({ text, percent })
export class Cancelled extends Error { constructor() { super('İşlem durduruldu.') } }

/** Uzun işi ayrı bir süreçte yapar. Süreç çökerse yalnızca o iş başarısız olur. */
export function work<T>(op: string, ...args: unknown[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const child: UtilityProcess = utilityProcess.fork(join(import.meta.dirname, 'worker.js'), [wasmPath], { serviceName: 'MED-PDF iş', stdio: 'inherit' })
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
