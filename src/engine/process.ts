/** Belge süreci: her açık PDF için bir tane çalışır. Çökerse yalnızca o belge yeniden yüklenir. */
import { readFileSync } from 'node:fs'
import { EXIT_BROKEN, EXIT_MEMORY } from '../shared/engine-wire'
import { loadPdfium, outOfMemory, PdfError } from './pdf-document'
import { Session } from './session'

const port = process.parentPort
const session = loadPdfium(readFileSync(process.argv[2])).then((m) => new Session(m))

interface Request { id: number; op: string; args: unknown[] }
/** İstekler sırayla işlenir; yarım kalmış bir düzenlemenin arasına başka istek girmez. */
let last: Promise<void> = Promise.resolve()
port.on('message', ({ data }: { data: Request }) => { last = last.then(() => answer(data)) })

async function answer(data: Request): Promise<void> {
  try {
    port.postMessage({ id: data.id, result: await (await session).handle(data.op, data.args) })
  } catch (e) {
    if (e instanceof PdfError) {
      port.postMessage({ id: data.id, error: { code: e.code, message: e.message } })
      return
    }
    // PDFium içinde beklenmeyen hata: bellek durumu artık güvenilir değil, temiz bir süreçle devam edilmeli.
    console.error(e)
    process.exit(outOfMemory() || (e instanceof RangeError && /alloc/i.test(e.message)) ? EXIT_MEMORY : EXIT_BROKEN)
  }
}
