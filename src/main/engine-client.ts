import { utilityProcess, type UtilityProcess } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'

export const wasmPath = createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm').replace('app.asar' + '\\', 'app.asar.unpacked\\').replace('app.asar/', 'app.asar.unpacked/')
const TIMEOUT_MS = 60_000
/** Bu süre boyunca kullanılmayan belgenin süreci bırakılır; belge ana süreçte durduğu için ilk istekte yeniden açılır. */
const IDLE_MS = 5 * 60_000

export class EngineError extends Error {
  constructor(public code: string, message: string) { super(message) }
}

interface Pending { resolve(v: unknown): void; reject(e: Error): void; ms: number; timer?: NodeJS.Timeout }

/** Belge süreciyle konuşur; süreç ölürse bekleyen istekleri reddeder ve bir sonraki istekte yeniden başlatır. */
export class EngineClient {
  private child: UtilityProcess | undefined
  private starting: Promise<void> | undefined
  private pending = new Map<number, Pending>()
  private nextId = 1
  private closed = false
  private idle: NodeJS.Timeout | undefined

  /** `source`, yeniden başlatmada yüklenecek en güncel baytları verir. */
  constructor(private source: () => { bytes: Uint8Array; password: string }) {}

  async call<T>(op: string, ...args: unknown[]): Promise<T> {
    if (this.closed) throw new EngineError('CLOSED', 'Belge kapatıldı.')
    if (!this.child) await (this.starting ??= this.start().finally(() => { this.starting = undefined }))
    return this.send<T>(op, args)
  }

  private async start(): Promise<void> {
    const child = utilityProcess.fork(join(import.meta.dirname, 'engine.js'), [wasmPath], { serviceName: 'MED-PDF belge', stdio: 'inherit' })
    this.child = child
    child.on('message', (msg: { id: number; result?: unknown; error?: { code: string; message: string } }) => {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error) p.reject(new EngineError(msg.error.code, msg.error.message))
      else p.resolve(msg.result)
      this.watch(child)
    })
    child.on('exit', () => {
      if (this.child !== child) return
      this.child = undefined
      this.rejectAll(new EngineError('CRASHED', 'PDF motoru bu işlemde durdu ve yeniden başlatıldı. Değişikliklerin duruyor.'))
    })
    const { bytes, password } = this.source()
    try { await this.send('open', [bytes, password]) }
    catch (e) { this.kill(); throw e }
  }

  private send<T>(op: string, args: unknown[]): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const child = this.child
      if (!child) return reject(new EngineError('CRASHED', 'PDF motoru durdu. Yeniden dene.'))
      const id = this.nextId++
      const slow = op === 'edit' && ['shrink', 'redact', 'many', 'overlay'].includes((args[0] as { type: string }).type)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, ms: slow ? TIMEOUT_MS * 15 : TIMEOUT_MS })
      child.postMessage({ id, op, args })
      this.watch(child)
    })
  }

  /** Süreç istekleri sırayla işler; süre, isteğin sırası gelince başlar. Uzun bir işin arkasında bekleyen istek onu durdurmaz. */
  private watch(child: UtilityProcess): void {
    clearTimeout(this.idle)
    const [id, p] = this.pending.entries().next().value ?? []
    if (id === undefined || !p) { this.idle = setTimeout(() => { if (!this.pending.size && this.child === child) this.kill() }, IDLE_MS); return }
    p.timer ??= setTimeout(() => {
      this.pending.delete(id)
      p.reject(new EngineError('TIMEOUT', 'Bu işlem çok uzun sürdüğü için durduruldu.'))
      child.kill()
    }, p.ms)
  }

  private rejectAll(e: Error): void {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(e) }
    this.pending.clear()
  }

  get pid(): number | undefined { return this.child?.pid }

  /** Süreci bırakır; sonraki istek `source` ile temiz bir süreç açar. */
  kill(): void {
    clearTimeout(this.idle)
    const c = this.child
    this.child = undefined
    c?.kill()
    this.rejectAll(new EngineError('CLOSED', 'Belge kapatıldı.'))
  }
  close(): void { this.closed = true; this.kill() }
}
