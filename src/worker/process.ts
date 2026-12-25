/** İş süreci: tek bir işi yapar, sonucu yollar. Ana süreç işi bitince ya da vazgeçilince kapatır. */
import { readFileSync } from 'node:fs'
import { TextError } from '../engine/appearance'
import { loadPdfium } from '../engine/pdf-document'
import { JOBS } from './jobs'

const port = process.parentPort
port.once('message', ({ data }: { data: { op: string; args: unknown[] } }) => void (async () => {
  try {
    const m = await loadPdfium(readFileSync(process.argv[2]))
    if (!Object.hasOwn(JOBS, data.op)) throw new Error(`Geçersiz iş: ${data.op}`)
    const env = { m, progress: (text: string, percent: number) => port.postMessage({ progress: { text, percent } }) }
    port.postMessage({ result: await (JOBS[data.op] as (...a: unknown[]) => unknown)(env, ...data.args) })
  } catch (e) {
    if (!(e instanceof TextError)) console.error(e)
    port.postMessage({ error: (e as Error).message || 'İşlem tamamlanamadı.' })
  }
})())
