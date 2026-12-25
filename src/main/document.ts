import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { MAX_HITS, type FindOptions } from '../shared/match'
import type { Attachment, DocInfo, DocState, Edit, NoteItem, RawSignature, RevocationMode, SearchHit, SignatureReport, SignRequest } from '../shared/types'
import { EngineClient } from './engine-client'
import { writeAtomic } from './files'
import type { RecoveryStore } from './recovery'
import { runSigner, trust } from './signer-client'

interface Signed { pdf: Uint8Array; longTerm: boolean }
/** Parola da sürümün parçasıdır; parola koymak ve kaldırmak geri alınabilir. */
interface Version { bytes: Uint8Array; password: string }
/** Dosyanın boyu ve değişme anı; okunamıyorsa boş. */
export const mark = (path: string): Promise<string> => stat(path).then((s) => `${s.size}:${s.mtimeMs}`, () => '')
const UNDO_STEPS = 20
const UNDO_BYTES = 300 * 1024 * 1024

/** Açık bir belge. En güncel baytlar burada durur; motor süreci her an bunlardan yeniden kurulabilir. */
export class OpenDocument {
  readonly id = randomUUID()
  readonly engine: EngineClient
  private undoStack: Version[] = []
  private redoStack: Version[] = []
  private info!: DocInfo
  private revision = 0
  private dirty = false
  private disk = ''
  private queue: Promise<unknown> = Promise.resolve()

  private constructor(public name: string, public path: string | null, private bytes: Uint8Array,
    private password: string, private recovery: RecoveryStore) {
    this.engine = new EngineClient(() => ({ bytes: this.bytes, password: this.password }))
  }

  static async open(o: { name: string; path: string | null; bytes: Uint8Array; password?: string; dirty?: boolean; disk?: string },
    recovery: RecoveryStore): Promise<OpenDocument> {
    const d = new OpenDocument(o.name, o.path, o.bytes, o.password ?? '', recovery)
    try { d.info = await d.engine.call<DocInfo>('info') } catch (e) { d.engine.close(); throw e }
    if (o.path) d.disk = o.disk ?? ''
    if (o.dirty) { d.dirty = true; await d.writeRecovery() }
    return d
  }

  get isDirty(): boolean { return this.dirty }
  get size(): number { return this.bytes.length }
  get pageCount(): number { return this.info.pages.length }

  state(): DocState {
    return { id: this.id, name: this.name, path: this.path, dirty: this.dirty, canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0,
      revision: this.revision, info: this.info }
  }

  /** Düzenleme ve kayıt sırayla çalışır; aynı anda iki değişiklik birbirini ezemez. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  get version(): Version { return { bytes: this.bytes, password: this.password } }
  get protectedBy(): string { return this.password }
  /** Belgeyi bütünüyle yeni baytlarla değiştirir; geri alınabilir. */
  replace(make: () => Promise<Version>): Promise<DocState> {
    return this.exclusive(async () => {
      const before = this.version
      const next = await make()
      await this.goTo(next)
      this.redoStack = []
      this.remember(before)
      return this.changed()
    })
  }

  /** `full`: silinen içerik ara sürümlerde de kalmaz; imzalı belgede imzaları bozar. */
  edit(e: Edit, full = false): Promise<DocState> {
    return this.exclusive(async () => {
      const before = this.version
      try {
        await this.engine.call('edit', e)
        this.bytes = await this.engine.call<Uint8Array>('save', !full)
        if (full) await this.engine.call('open', this.bytes, this.password)
        this.info = await this.engine.call<DocInfo>('info')
      } catch (err) {
        // Yarım kalmış değişiklik motorda kalmasın.
        this.bytes = before.bytes
        this.engine.kill()
        throw err
      }
      this.redoStack = []
      this.remember(before)
      return this.changed()
    })
  }

  private remember(before: Version): void {
    this.undoStack.push(before)
    let total = this.undoStack.reduce((n, b) => n + b.bytes.length, 0)
    while (this.undoStack.length > 1 && (this.undoStack.length > UNDO_STEPS || total > UNDO_BYTES))
      total -= this.undoStack.shift()!.bytes.length
  }

  sign(r: SignRequest, file: Uint8Array | null): Promise<{ state: DocState; longTerm: boolean }> {
    return this.exclusive(async () => {
      if (this.info.encrypted) throw new Error('Parolalı belgeler henüz imzalanamıyor. Belgenin parolasız bir kopyasını imzala.')
      const before = this.bytes
      const full = (): Promise<Uint8Array> => this.engine.call<Uint8Array>('save', false)
      const run = (pdf: Uint8Array): Promise<Signed> => runSigner<Signed>('sign', [pdf, r, file], 120_000)
      // Silinmiş içerik imzalı dosyada kalmasın: henüz imzası olmayan değişmiş belge önce tam kaydedilir.
      const unsigned = !this.info.signatures
      let done: Signed
      try { done = await run(unsigned && this.dirty ? await full() : before) } catch (e) {
        if ((e as Error).message !== 'REBUILD') throw e
        if (!unsigned) throw new Error('Bu belgenin yapısı hasarlı; eski imzaları bozmadan yeni imza eklenemiyor.')
        done = await run(await full())
      }
      const signed = done.pdf
      try {
        this.bytes = signed
        await this.engine.call('open', signed, this.password)
        const info = await this.engine.call<DocInfo>('info')
        const reports = await this.report(signed, await this.engine.call<RawSignature[]>('signatures'), 'offline')
        if (info.pages.length !== this.info.pages.length || reports.length !== this.info.signatures + 1 || !reports.some((x) => x.state === 'ok' && (x.later === 'none' || x.later === 'validation')))
          throw new Error('Atılan imza doğrulanamadı; belge değiştirilmedi.')
        this.info = info
      } catch (e) { this.bytes = before; this.engine.kill(); throw e }
      this.redoStack = []
      this.remember({ bytes: before, password: this.password })
      return { state: await this.changed(), longTerm: done.longTerm }
    })
  }

  /** Oturum boyunca alınan iptal bilgisi; her düzenlemede kuruma yeniden sorulmaz. */
  private evidence: unknown = { certs: [], ocsps: [], crls: [] }
  private async report(pdf: Uint8Array, raw: RawSignature[], mode: RevocationMode): Promise<SignatureReport[]> {
    if (!raw.length) return []
    const r = await runSigner<{ reports: SignatureReport[]; evidence: unknown }>('verify', [pdf, raw, mode, this.evidence, trust.certs], 120_000)
    if (mode !== 'offline') this.evidence = r.evidence
    return r.reports
  }
  /** Ağ yanıtı beklenirken düzenleme ve kayıt durmasın diye denetim sıranın dışında yapılır. */
  async signatures(mode: RevocationMode): Promise<SignatureReport[]> {
    const [pdf, raw] = await this.exclusive(async () => [this.bytes, await this.engine.call<RawSignature[]>('signatures')] as const)
    return this.report(pdf, raw, mode)
  }

  undo(): Promise<DocState> {
    return this.exclusive(async () => {
      const prev = this.undoStack.at(-1)
      if (!prev) return this.state()
      const now = this.version
      await this.goTo(prev)
      this.undoStack.pop()
      this.redoStack.push(now)
      return this.changed()
    })
  }
  redo(): Promise<DocState> {
    return this.exclusive(async () => {
      const next = this.redoStack.at(-1)
      if (!next) return this.state()
      const now = this.version
      await this.goTo(next)
      this.redoStack.pop()
      this.remember(now)
      return this.changed()
    })
  }
  private async goTo(v: Version): Promise<void> {
    const before = this.version
    try {
      this.bytes = v.bytes
      this.password = v.password
      await this.engine.call('open', v.bytes, v.password)
      this.info = await this.engine.call<DocInfo>('info')
    } catch (e) { this.bytes = before.bytes; this.password = before.password; this.engine.kill(); throw e }
  }

  private async changed(): Promise<DocState> {
    this.dirty = true
    this.revision++
    await this.writeRecovery()
    return this.state()
  }

  private async writeRecovery(): Promise<void> {
    // Kurtarma kopyası yazılamasa bile (disk dolu gibi) düzenleme geçerlidir.
    await this.recovery.write({ id: this.id, name: this.name, path: this.path, savedAt: Date.now() }, this.bytes)
      .catch((e) => console.error('Kurtarma kopyası yazılamadı', e))
  }

  /** Uygulama dışına verilecek baytlar: silinmiş içerik ara sürümlerde kalmaz. İmzalı belgede özgün baytlar korunur. */
  private async outgoing(): Promise<Uint8Array> { return this.dirty && !this.info.signatures ? this.engine.call<Uint8Array>('save', false) : this.bytes }
  copy(): Promise<Uint8Array> { return this.exclusive(() => this.outgoing()) }

  /** Dosyanın diskteki hâli, açıldığından ya da son kayıttan beri başka biri tarafından değiştirildi mi. */
  async touched(): Promise<boolean> {
    if (!this.path || !this.disk) return false
    const now = await mark(this.path)
    return now !== '' && now !== this.disk
  }

  save(path: string, name: string): Promise<DocState> {
    return this.exclusive(async () => {
      // İmzalı belgede özgün baytlar korunur. Diğerlerinde tam kayıt, silinen içeriği dosyadan atar.
      const out = await this.outgoing()
      const pages = await this.engine.call<number>('verify', out, this.password)
      if (pages !== this.info.pages.length) throw new Error('Kayıt doğrulanamadı; özgün dosyaya dokunulmadı.')
      await writeAtomic(path, out)
      this.disk = await mark(path)
      this.path = path
      this.name = name
      this.dirty = false
      await this.recovery.remove(this.id)
      return this.state()
    })
  }

  pageAttachments(): Promise<Attachment[]> { return this.scan('pageAttachments') }
  notes(): Promise<NoteItem[]> { return this.scan('notes') }
  /** Bütün sayfaları parça parça tarar; arada belge değişirse durur. */
  private async scan<T>(op: string): Promise<T[]> {
    const all: T[] = []
    const rev = this.revision
    for (let i = 0; i < this.pageCount && rev === this.revision; i += 25) all.push(...await this.engine.call<T[]>(op, i, 25))
    return all
  }
  async search(q: string, o: FindOptions): Promise<SearchHit[]> {
    const all: SearchHit[] = []
    const rev = this.revision
    for (let i = 0; i < this.pageCount && all.length < MAX_HITS && rev === this.revision; i += 25) all.push(...await this.engine.call<SearchHit[]>('search', q, o, MAX_HITS - all.length, i, 25))
    return all
  }
  /** Sıradaki değişikliklerin bitmesini bekler. */
  settled(): Promise<void> { return this.exclusive(async () => undefined) }

  async close(): Promise<void> {
    this.engine.close()
    await this.queue
    await this.recovery.remove(this.id)
  }
}
