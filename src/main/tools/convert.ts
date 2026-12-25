/** Dışa aktarma, başka dosyalardan PDF ve e-posta. */
import { app, shell } from 'electron'
import { marked } from 'marked'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { basename, dirname, extname, join } from 'node:path'
import type { OutFile } from '../../worker/export'
import { safeFileName, writeAtomic } from '../files'
import { officeToPdf, outlookDraft } from '../office'
import { webToPdf } from '../web-pdf'
import type { Context, Handler } from './context'

const LABELS: Record<string, string> = { docx: 'Word belgesi', xlsx: 'Excel tablosu', pptx: 'PowerPoint sunusu', html: 'Web sayfası', rtf: 'Zengin metin', txt: 'Düz yazı', csv: 'CSV tablosu', md: 'Markdown', xml: 'XML' }
/** Aynı adda dosya varsa üstüne yazmaz, numara ekler. */
export async function writeAll(dir: string, files: OutFile[]): Promise<void> {
  for (const f of files) {
    let path = join(dir, safeFileName(f.name))
    for (let i = 2; await readFile(path).then(() => true, () => false); i++) path = join(dir, safeFileName(f.name).replace(/(\.[^.]+)$/, ` (${i})$1`))
    await writeAtomic(path, f.bytes)
  }
}
/** PDF olmayan dosyayı PDF'e çevirir. */
export async function anyToPdf(c: Context, path: string): Promise<Uint8Array> {
  const ext = extname(path).slice(1).toLowerCase()
  if (ext === 'html' || ext === 'htm') return webToPdf({ file: path }, { landscape: false, background: true, whole: false })
  if (ext === 'txt' || ext === 'md') {
    const b = await readFile(path)
    const text = b[0] === 0xff && b[1] === 0xfe ? new TextDecoder('utf-16le').decode(b) : (() => { try { return new TextDecoder('utf-8', { fatal: true }).decode(b) } catch { return new TextDecoder('windows-1254').decode(b) } })()
    if (ext === 'txt') return c.work('textToPdf', text)
    // Markdown, betik ve internet erişimi kapalı pencerede dizilir; resimler belgenin kendi klasöründen gelir.
    const dir = await mkdtemp(join(app.getPath('temp'), 'medpdf-md-'))
    try {
      const page = join(dir, 'belge.html')
      const title = basename(path).replace(/[<>&"]/g, '')
      await writeFile(page, `<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>${title}</title><base href="${pathToFileURL(join(dirname(path), '/')).href}"><style>body{font:11pt/1.55 "Segoe UI",Arial,sans-serif;color:#1a1a1a}h1,h2,h3{line-height:1.25;break-after:avoid}code,pre{font-family:Consolas,monospace;font-size:9.5pt}pre{background:#f3f3f3;padding:10px;white-space:pre-wrap}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:5px 9px;text-align:left}img{max-width:100%}blockquote{margin:0;padding-left:14px;color:#555;border-left:1px solid #bbb}</style></head><body>${await marked.parse(text, { gfm: true })}</body></html>`)
      return await webToPdf({ file: page }, { landscape: false, background: true, whole: false })
    } finally { await rm(dir, { recursive: true, force: true }) }
  }
  return officeToPdf(path)
}

export const convertTools: Record<string, Handler> = {
  async export(c) {
    const format = c.str('format')
    const pages = c.pages()
    const path = await c.saveAs(`${c.base}.${format}`, LABELS[format], format)
    if (!path) return null
    await writeAtomic(path, await c.work('exportText', c.doc.version.bytes, c.doc.version.password, pages, format, { title: c.doc.state().info.title || c.base, comma: c.str('comma') !== 'dot' }))
    return { message: `${basename(path)} kaydedildi` }
  },
  async exportImages(c) {
    const pages = c.pages()
    const dir = await c.folder('Görüntülerin kaydedileceği klasörü seç')
    if (!dir) return null
    const files = await c.work<OutFile[]>('exportImages', c.doc.version.bytes, c.doc.version.password, pages, c.str('format'), c.num('dpi'), c.base)
    await writeAll(dir, files)
    return { message: `${files.length} dosya kaydedildi` }
  },
  async extractImages(c) {
    const files = await c.work<OutFile[]>('extractImages', c.doc.version.bytes, c.doc.version.password, c.base)
    if (!files.length) return { message: 'Bu belgede resim yok' }
    const dir = await c.folder(`${files.length} resim bulundu. Klasör seç`)
    if (!dir) return null
    await writeAll(dir, files)
    return { message: `${files.length} resim kaydedildi` }
  },
  async fromFile(c) {
    const open = []
    for (const f of c.files()) open.push(...(await c.open(`${basename(f).replace(/\.[^.]+$/, '')}.pdf`, await anyToPdf(c, f))).open!)
    return { open }
  },
  async fromWeb(c) {
    let url = c.str('url').trim()
    if (!/^\w+:/.test(url)) url = `https://${url}`
    if (!URL.canParse(url)) throw new Error('Bu adres geçerli değil.')
    const bytes = await webToPdf({ url }, { landscape: c.on('landscape'), background: c.on('background'), whole: c.on('whole') })
    return c.open(`${new URL(url).hostname}.pdf`, bytes)
  },
  async mail(c) {
    // Testler kullanıcının gerçek e-posta uygulamasını açmasın.
    if (process.env.MEDPDF_TEST_DIR) return { message: 'Deneme sırasında e-posta açılmaz' }
    const dir = join(app.getPath('temp'), 'medpdf-eposta', randomUUID())
    await mkdir(dir, { recursive: true })
    const file = join(dir, safeFileName(c.doc.name))
    await writeAtomic(file, await c.doc.copy())
    if (await outlookDraft(file, c.base)) return { message: 'Outlook’ta taslak açıldı. Göndermek sana kalıyor' }
    shell.showItemInFolder(file)
    await shell.openExternal(`mailto:?subject=${encodeURIComponent(c.base)}`)
    return { message: 'E-posta uygulaman açıldı. Belgeyi, açılan klasörden iletiye sürükle' }
  }
}
