/** Belge süreci: her açık PDF için bir tane çalışır. Çökerse yalnızca o belge yeniden yüklenir. */
import { readFileSync } from 'node:fs'
import { loadPdfium, PdfDocument, PdfError } from './pdf-document'

interface Request { id: number; op: string; args: unknown[] }
type Ops = Pick<PdfDocument, 'info' | 'render' | 'text' | 'search' | 'attachment' | 'pageAttachments' | 'edit' | 'save' | 'signatures' | 'marks' | 'notes' | 'properties' | 'links' | 'webLinks' | 'protect' | 'charBoxes' | 'isOwner' | 'reading' | 'lineAt' | 'editPage'>
const OPS = new Set<string>(['info', 'render', 'text', 'search', 'attachment', 'pageAttachments', 'edit', 'save', 'signatures', 'marks', 'notes', 'properties', 'links', 'webLinks', 'protect', 'charBoxes', 'isOwner', 'reading', 'lineAt', 'editPage'])

const port = process.parentPort
const pdfium = loadPdfium(readFileSync(process.argv[2]))
let doc: PdfDocument | undefined

async function handle({ op, args }: Request): Promise<unknown> {
  const m = await pdfium
  if (op === 'open') {
    const next = PdfDocument.open(m, args[0] as Uint8Array, args[1] as string)
    if (next.pageCount < 1) { next.close(); throw new PdfError('INVALID', 'Bu PDF hiç sayfa içermiyor.') }
    doc?.close()
    doc = next
    return
  }
  if (op === 'verify') {
    const d = PdfDocument.open(m, args[0] as Uint8Array, args[1] as string)
    try { return d.pageCount } finally { d.close() }
  }
  if (!doc || !OPS.has(op)) throw new Error(`Geçersiz işlem: ${op}`)
  return (doc[op as keyof Ops] as (...a: unknown[]) => unknown)(...args)
}

/** İstekler sırayla işlenir; yarım kalmış bir düzenlemenin arasına başka istek girmez. */
let last: Promise<void> = Promise.resolve()
port.on('message', ({ data }: { data: Request }) => { last = last.then(() => answer(data)) })

async function answer(data: Request): Promise<void> {
  try {
    port.postMessage({ id: data.id, result: await handle(data) })
  } catch (e) {
    if (e instanceof PdfError) {
      port.postMessage({ id: data.id, error: { code: e.code, message: e.message } })
      return
    }
    // PDFium içinde beklenmeyen hata: bellek durumu artık güvenilir değil, temiz bir süreçle devam edilmeli.
    console.error(e)
    process.exit(70)
  }
}
