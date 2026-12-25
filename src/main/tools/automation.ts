/** Belge karşılaştırma ve toplu işlem. */
import { access, readFile } from 'node:fs/promises'
import { basename, dirname, join, parse, resolve } from 'node:path'
import { cleanSteps, TOOLS, type Report, type ToolResult, type Values } from '../../shared/tools'
import { OpenDocument } from '../document'
import { EngineError } from '../engine-client'
import type { RecoveryStore } from '../recovery'
import { Cancelled, stoppable, tell } from '../worker-client'
import { Context, type Handler } from './context'

export const automationTools: Record<string, Handler> = {
  async compare(c) {
    const path = c.files()[0]
    const now = c.doc.version
    const make = (): Promise<{ report: Report; marked: Uint8Array | null }> => readFile(path).then((bytes) => c.work('compare', { bytes, password: c.str('password'), name: basename(path) }, { ...now, name: c.doc.name }, c.on('look'), c.on('mark')))
    const { report, marked } = await make().catch((e: Error) => { throw /parolayla korunuyor/.test(e.message) ? new Error('Eski belge parolalı. Parolasını yaz.') : e })
    return { report, ...(marked && await c.open(`${c.base} - farklar.pdf`, marked)) }
  }
}

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false)
async function freePath(folder: string, name: string): Promise<string> {
  const { name: base, ext } = parse(name)
  for (let i = 1; ; i++) { const p = join(folder, i === 1 ? name : `${base} (${i})${ext}`); if (!await exists(p)) return p }
}
/** Toplu işlemde pencere açılmaz: dosyalar seçilen klasöre yazılır, imzalı belge değiştirilmez. */
class Quiet extends Context {
  wrote = 0
  constructor(win: ConstructorParameters<typeof Context>[0], doc: OpenDocument, values: Values, private readonly target: string) {
    super(win, doc, { values, page: 0 }, () => Promise.reject(new Error('Bu araç toplu işlemde kullanılamaz.')), () => false)
  }
  override allowed(): Promise<boolean> {
    if (this.doc.state().info.signatures) return Promise.reject(new Error('Belge imzalı; imza bozulmasın diye değiştirilmedi.'))
    return Promise.resolve(true)
  }
  override confirm(): Promise<boolean> { return Promise.resolve(true) }
  override async saveAs(name: string, _: string, ext: string): Promise<string> { this.wrote++; return freePath(this.target, name.toLowerCase().endsWith(`.${ext}`) ? name : `${name}.${ext}`) }
}
const NO_RECOVERY = { write: () => Promise.resolve(), remove: () => Promise.resolve() } as unknown as RecoveryStore

/** Adımları her dosyaya sırayla uygular. Bir dosyadaki hata ötekileri durdurmaz. */
export async function batch(c: Context, run: (id: string, c: Context) => Promise<ToolResult | null>): Promise<ToolResult | null> {
  const steps = cleanSteps(JSON.parse(c.str('steps')))
  const files = [...new Set(c.files().map((f) => resolve(f)))]
  if (!steps.length) throw new Error('En az bir adım ekle.')
  if (!files.length) throw new Error('En az bir dosya ekle.')
  const folder = await c.folder('Sonuçlar nereye kaydedilsin?')
  if (!folder) return null
  const lines: Report['lines'] = []
  let good = 0
  let stop = false
  const release = stoppable(() => { stop = true })
  try {
    for (const [i, path] of files.entries()) {
      const name = basename(path)
      tell(`${i + 1} / ${files.length}: ${name}`, (100 * i) / files.length)
      let doc: OpenDocument | null = null
      try {
        doc = await OpenDocument.open({ name, path, bytes: await readFile(path), password: c.str('password') }, NO_RECOVERY)
        const told: string[] = []
        let wrote = 0
        for (const s of steps) {
          if (stop) throw new Cancelled()
          const q = new Quiet(c.win, doc, s.values, folder)
          const r = await run(s.tool, q)
          wrote += q.wrote
          if (r?.message) told.push(r.message)
        }
        if (stop) throw new Cancelled()
        let out = ''
        if (doc.isDirty) { const to = await freePath(folder, name); await doc.save(to, basename(to)); out = basename(to) }
        lines.push({ text: `${name}${out && out !== name ? ` (${out} adıyla)` : ''}: ${told.join('. ') || 'tamam'}${!out && !wrote ? '. Değişiklik olmadığı için kopya yazılmadı' : ''}`, state: 'ok' })
        good++
      } catch (e) {
        if (stop || e instanceof Cancelled) { lines.push({ text: `${name} ve sonrası durduruldu`, state: 'bad' }); break }
        lines.push({ text: `${name}: ${e instanceof EngineError && e.code === 'PASSWORD' ? 'Parolası bilinmiyor.' : (e as Error).message}`, state: 'bad' })
      } finally { await doc?.close().catch(() => undefined) }
    }
  } finally { release() }
  return { report: { title: `${good} / ${files.length} dosya tamamlandı`, lines: [{ text: `Klasör: ${folder}${files.some((f) => dirname(f) === resolve(folder)) ? ' (özgün dosyalara dokunulmadı)' : ''}` }, ...lines] } }
}
export const batchable = (id: string): boolean => TOOLS.some((t) => t.id === id && t.batch)
