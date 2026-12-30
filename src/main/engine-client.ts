import { utilityProcess, type UtilityProcess } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { EXIT_MEMORY } from '../shared/engine-wire'
import type { Edit } from '../shared/types'
import { logEngine } from './engine-log'

export const wasmPath = createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm').replace('app.asar' + '\\', 'app.asar.unpacked\\').replace('app.asar/', 'app.asar.unpacked/')
const TIMEOUT_MS = 60_000
/** Bu süre boyunca kullanılmayan belgenin süreci bırakılır; belge ana süreçte durduğu için ilk istekte yeniden açılır. */
const IDLE_MS = 5 * 60_000

export class EngineError extends Error {
  constructor(public code: string, message: string) { super(message) }
}

const SAFE = 'Belgen ve önceki değişikliklerin duruyor.'
const lost = {
  MEMORY: (op: string): EngineError => new EngineError('MEMORY', op === 'render' ? 'Bu sayfanın görüntüsü çok büyük, bellek yetmedi. Diğer sayfaları kullanabilirsin.' : op === 'open' ? 'Bu belgeyi açmaya bellek yetmedi.' : `Bu işlem için bellek yetmedi. ${SAFE}`),
  CRASHED: (op: string): EngineError => new EngineError('CRASHED', op === 'open' ? 'PDF motoru bu belgeyi açarken beklenmedik şekilde kapandı.' : `PDF motoru bu işlemde beklenmedik şekilde kapandı. ${SAFE}`),
  TIMEOUT: (op: string): EngineError => new EngineError('TIMEOUT', op === 'open' ? 'Belgenin açılması çok uzun sürdüğü için durduruldu.' : `Bu işlem çok uzun sürdüğü için durduruldu. ${SAFE}`)
}
const OPENING = 0

interface Job { op: string; args: unknown[]; ms: number; timer?: NodeJS.Timeout; /** Bellek yetmediği için temiz süreçte ikinci kez deneniyor. */ again?: boolean; resolve(v: unknown): void; reject(e: Error): void }

function timeFor(op: string, args: unknown[]): number {
  if (op !== 'apply') return TIMEOUT_MS
  const e = args[0] as Edit
  // Her sayfanın yazılışı belge büyüdükçe uzar; uzun taramada saatler süren okuma, son adımda sınıra takılıp boşa gitmesin.
  if (e.type === 'many') return Math.max(TIMEOUT_MS * 15, e.edits.length * 5_000)
  if (['shrink', 'redact', 'overlay'].includes(e.type)) return TIMEOUT_MS * 15
  return TIMEOUT_MS + ('pages' in e && Array.isArray(e.pages) ? e.pages.length * 5_000 : 0)
}

/** Belge süreciyle konuşur. Süreç ölürse yalnızca o sırada işlenen istek başarısız olur; bekleyenler yeni süreçte sürer. */
export class EngineClient {
  private child: UtilityProcess | undefined
  /** Belge süreçte açıldı; istekler gönderilebilir. */
  private ready = false
  /** Süreç açılıştan beri bir iş bitirdi; belleği artık temiz sayılmaz. */
  private used = false
  /** Yanıt bekleyenler, gönderildikleri sırayla. */
  private jobs = new Map<number, Job>()
  private nextId = 1
  private closed = false
  private idle: NodeJS.Timeout | undefined
  private opening: NodeJS.Timeout | undefined
  private size = 0

  /** `source`, yeniden başlatmada yüklenecek en güncel baytları verir. */
  constructor(private source: () => { bytes: Uint8Array; password: string }) {}

  call<T>(op: string, ...args: unknown[]): Promise<T> {
    if (this.closed) return Promise.reject(new EngineError('CLOSED', 'Belge kapatıldı.'))
    return new Promise<T>((resolve, reject) => {
      const id = this.nextId++
      const job: Job = { op, args, ms: timeFor(op, args), resolve: resolve as (v: unknown) => void, reject }
      this.jobs.set(id, job)
      if (!this.child) this.start()
      else if (this.ready) { this.child.postMessage({ id, op, args }); this.watch() }
    })
  }

  private start(): void {
    clearTimeout(this.idle)
    const child = utilityProcess.fork(join(import.meta.dirname, 'engine.js'), [wasmPath], { serviceName: 'MED-PDF belge', stdio: 'inherit' })
    this.child = child
    this.ready = this.used = false
    child.on('message', (msg: { id: number; result?: unknown; error?: { code: string; message: string } }) => {
      if (this.child !== child) return
      if (msg.id === OPENING) {
        clearTimeout(this.opening)
        if (msg.error) { this.drop(); this.rejectAll(new EngineError(msg.error.code, msg.error.message)); return }
        this.ready = true
        for (const [id, { op, args }] of this.jobs) child.postMessage({ id, op, args })
      } else {
        this.used = true
        const job = this.take(msg.id)
        if (msg.error) job?.reject(new EngineError(msg.error.code, msg.error.message))
        else job?.resolve(msg.result)
      }
      this.watch()
    })
    child.on('exit', (code) => { if (this.child === child) this.fail(code === EXIT_MEMORY ? 'MEMORY' : 'CRASHED', code) })
    const { bytes, password } = this.source()
    this.size = bytes.length
    child.postMessage({ id: OPENING, op: 'open', args: [bytes, password] })
    this.opening = setTimeout(() => this.fail('TIMEOUT', null), TIMEOUT_MS)
  }

  /** Süreç durdu ya da durdurulacak: istekler sırayla işlendiği için sorumlusu baştaki istektir. */
  private fail(why: keyof typeof lost, exit: number | null): void {
    const { ready, used } = this
    const [id, job] = this.jobs.entries().next().value ?? []
    this.drop()
    void logEngine({ why, exit, op: ready ? job?.op ?? '' : 'open', documentMB: Math.round(this.size / 2 ** 20) })
    if (!ready) { this.rejectAll(lost[why]('open')); return }
    if (id === undefined || !job) return
    clearTimeout(job.timer)
    job.timer = undefined
    // Önceki işlerden kalan bellek yer tutmuş olabilir; temiz süreçte yetebilir.
    if (why === 'MEMORY' && used && !job.again) job.again = true
    else { this.jobs.delete(id); job.reject(lost[why](job.op)) }
    if (this.jobs.size) this.start()
  }

  /** İstekler sırayla işlenir; süre, isteğin sırası gelince başlar. Uzun bir işin arkasında bekleyen istek onu durdurmaz. */
  private watch(): void {
    clearTimeout(this.idle)
    const [job] = this.jobs.values()
    if (job) job.timer ??= setTimeout(() => this.fail('TIMEOUT', null), job.ms)
    else if (this.child) this.idle = setTimeout(() => this.drop(), IDLE_MS)
  }

  private take(id: number): Job | undefined {
    const job = this.jobs.get(id)
    clearTimeout(job?.timer)
    this.jobs.delete(id)
    return job
  }
  private rejectAll(e: Error): void {
    for (const id of [...this.jobs.keys()]) this.take(id)!.reject(e)
  }
  private drop(): void {
    clearTimeout(this.idle)
    clearTimeout(this.opening)
    const c = this.child
    this.child = undefined
    this.ready = false
    c?.kill()
  }

  get pid(): number | undefined { return this.child?.pid }

  /** Süreci bırakır; bekleyen ve sonraki istekler `source` ile açılan temiz bir süreçte yapılır. */
  kill(): void {
    this.drop()
    for (const job of this.jobs.values()) { clearTimeout(job.timer); job.timer = undefined }
    if (this.jobs.size) this.start()
  }
  close(): void { this.closed = true; this.drop(); this.rejectAll(new EngineError('CLOSED', 'Belge kapatıldı.')) }
}
