/** Süreçte açık olan belge ve ona gelen istekler. */
import type { WrappedPdfiumModule } from '@embedpdf/pdfium'
import { SEAM, type Applied } from '../shared/engine-wire'
import type { Edit } from '../shared/types'
import { PdfDocument, PdfError } from './pdf-document'

type Ops = Pick<PdfDocument, 'info' | 'render' | 'text' | 'search' | 'attachment' | 'pageAttachments' | 'save' | 'signatures' | 'marks' | 'notes' | 'properties' | 'links' | 'webLinks' | 'protect' | 'charBoxes' | 'isOwner' | 'reading' | 'lineAt' | 'editPage'>
const OPS = new Set<string>(['info', 'render', 'text', 'search', 'attachment', 'pageAttachments', 'save', 'signatures', 'marks', 'notes', 'properties', 'links', 'webLinks', 'protect', 'charBoxes', 'isOwner', 'reading', 'lineAt', 'editPage'])
/** Açılan nesneler (sayfa görüntüleri) bu kadar yer tutunca belge kapatılıp yeniden açılır. */
const LIMIT = 256 * 2 ** 20
/** PDFium artımlı kayda yalnızca değişeni değil, açılmış bütün nesneleri yazar; bu yüzden çok gezilmiş belge, değişiklikten önce yenilenir. */
const BEFORE_EDIT = 8 * 2 ** 20

export class Session {
  private doc: PdfDocument | undefined
  private password = ''
  /** Ana süreçteki sürüm, belgenin açıldığı baytlar ile bu ektir. */
  private tail: Uint8Array = new Uint8Array()
  /** Belge, ana süreçte olmayan bir ara kayıttan açıldı. */
  private apart = false
  /** Belgede henüz kaydı alınmamış değişiklik var. */
  private changed = false
  constructor(private m: WrappedPdfiumModule, private limit = LIMIT) {}
  get document(): PdfDocument | undefined { return this.doc }

  private open(bytes: Uint8Array, password: string): void {
    const next = PdfDocument.open(this.m, bytes, password)
    if (next.pageCount < 1) { next.close(); throw new PdfError('INVALID', 'Bu PDF hiç sayfa içermiyor.') }
    this.doc?.close()
    this.doc = next
    this.password = password
    this.tail = new Uint8Array()
    this.apart = this.changed = false
  }
  private get signed(): boolean { return this.m.FPDF_GetSignatureCount(this.doc!.doc) > 0 }
  private lighten(limit = this.limit): void {
    if (!this.doc || this.doc.held <= limit) return
    const { changed, password } = this
    const apart = this.apart || changed
    this.open(changed ? this.doc.save(this.signed) : this.tail.length ? Buffer.concat([this.doc.source, this.tail]) : this.doc.source, password)
    this.apart = apart
  }

  async handle(op: string, args: unknown[]): Promise<unknown> {
    if (op === 'open') return this.open(args[0] as Uint8Array, args[1] as string)
    if (op === 'verify') {
      const d = PdfDocument.open(this.m, args[0] as Uint8Array, args[1] as string)
      try { return d.pageCount } finally { d.close() }
    }
    if (!this.doc || (op !== 'apply' && !OPS.has(op))) throw new Error(`Geçersiz işlem: ${op}`)
    this.lighten()
    if (op === 'apply') return this.apply(args[0] as Edit, args[1] === true)
    return (this.doc[op as keyof Ops] as (...a: unknown[]) => unknown)(...args)
  }

  /** Değişikliği uygular ve yeni sürümü verir. Tek istektir: arada süreç yenilenirse yapılmamış değişiklik yapılmış sanılmaz. */
  private async apply(e: Edit, full: boolean): Promise<Applied> {
    this.lighten(Math.min(this.limit, BEFORE_EDIT))
    // İçerik değişikliğinde PDFium ortak kaynakları bulmak için bütün belgeyi açar; sınır ona göre geniş tutulur ki her sayfada baştan başlanmasın.
    const room = (): number => Math.max(this.limit, Math.min(1.5 * this.doc!.source.length, 5 * this.limit))
    for (const x of e.type === 'many' ? e.edits : [e]) { this.lighten(room()); this.changed = true; await this.doc!.edit(x) }
    const { source, held } = this.doc!
    // Belgenin çoğu açıldıysa artımlı kayıt dosyayı ikiye katlar; baştan yazılır. İmzalı belgenin özgün baytlarına dokunulmaz.
    const whole = full || (!this.signed && (this.apart || held > Math.max(BEFORE_EDIT, source.length / 2)))
    const tail = whole || this.apart ? null : this.doc!.saveTail()
    if (tail) {
      this.tail = tail
      this.changed = false
      return { info: this.doc!.info(), base: source.length, seam: source.slice(-SEAM), tail }
    }
    const bytes = this.doc!.save(!whole)
    this.open(bytes, this.password)
    return { info: this.doc!.info(), bytes }
  }
}
