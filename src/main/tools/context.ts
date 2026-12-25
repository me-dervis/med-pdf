import { dialog, type BrowserWindow } from 'electron'
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import UTIF from 'utif2'
import { parsePages, type ToolCall, type ToolResult, type Values } from '../../shared/tools'
import type { DocState, Edit, OpenResult, PageSize, Rect } from '../../shared/types'
import type { OpenDocument } from '../document'
import { safeFileName } from '../files'
import { work } from '../worker-client'

export type Handler = (c: Context) => Promise<ToolResult | null>

/** Bir aracın çalışırken kullandığı her şey. Dönen null, kullanıcının bir pencerede vazgeçtiğini gösterir. */
export class Context {
  constructor(readonly win: BrowserWindow, private readonly maybe: OpenDocument | null, readonly call: ToolCall,
    private readonly opener: (name: string, bytes: Uint8Array) => Promise<OpenResult>, private readonly taken: (path: string) => boolean) {}

  get v(): Values { return this.call.values }
  str(k: string): string { return String(this.v[k] ?? '') }
  num(k: string): number { const n = Number(this.v[k]); if (!Number.isFinite(n)) throw new Error('Sayı bekleniyor.'); return n }
  on(k: string): boolean { return this.v[k] === true }
  files(k = 'files'): string[] { const f = this.v[k]; return Array.isArray(f) ? f : [] }
  color(k = 'color'): [number, number, number] {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(this.str(k))
    if (!m) throw new Error('Renk anlaşılamadı.')
    return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]
  }

  get doc(): OpenDocument { if (!this.maybe) throw new Error('Önce bir belge aç.'); return this.maybe }
  get hasDoc(): boolean { return this.maybe !== null }
  get sizes(): PageSize[] { return this.doc.state().info.pages }
  get page(): number { return Math.min(Math.max(0, this.call.page), this.sizes.length - 1) }
  get rect(): Rect { if (!this.call.rect) throw new Error('Sayfada bir alan çizmen gerekiyor.'); return this.call.rect }
  pages(k = 'pages'): number[] { return parsePages(this.str(k), this.sizes.length) }
  get base(): string { return this.doc.name.replace(/\.pdf$/i, '') }

  /** İmzalı belgede içerik değiştirmek imzayı bozar; önce sorulur. */
  async allowed(): Promise<boolean> {
    if (!this.doc.state().info.signatures) return true
    const { response } = await dialog.showMessageBox(this.win, { type: 'warning', message: 'Bu belge imzalı. Devam edilsin mi?', detail: 'Bu işlem belgedeki imzaları geçersiz kılar. İstersen önce bir kopyasını kaydet.',
      buttons: ['Devam et', 'Vazgeç'], defaultId: 1, cancelId: 1, noLink: true })
    return response === 0
  }
  /** Toplu işlemde sorulmaz; kullanıcı işi baştan onaylamıştır. */
  async confirm(message: string, detail: string, action: string): Promise<boolean> {
    const { response } = await dialog.showMessageBox(this.win, { type: 'question', message, detail, buttons: [action, 'Vazgeç'], defaultId: 0, cancelId: 1, noLink: true })
    return response === 0
  }
  async edit(e: Edit, message?: string, full = false): Promise<ToolResult | null> {
    if (!await this.allowed()) return null
    return { state: await this.doc.edit(e, full), message }
  }
  async replace(make: () => Promise<Uint8Array>, message?: string): Promise<ToolResult | null> {
    if (!await this.allowed()) return null
    return { state: await this.doc.replace(async () => ({ bytes: await make(), password: this.doc.version.password })), message }
  }
  /** Şifresiz baytlar gerektiren işler için. */
  plain(): Uint8Array {
    if (this.doc.state().info.encrypted) throw new Error('Bu belge korumalı. Önce “Parolayı kaldır” aracını kullan.')
    return this.doc.version.bytes
  }

  async open(name: string, bytes: Uint8Array): Promise<ToolResult> {
    const r = await this.opener(safeFileName(name), bytes)
    if (r.status === 'error') throw new Error(r.message)
    return { open: [r] }
  }
  async folder(title: string): Promise<string | null> {
    const r = await dialog.showOpenDialog(this.win, { title, properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  }
  async saveAs(name: string, label: string, ext: string): Promise<string | null> {
    const r = await dialog.showSaveDialog(this.win, { defaultPath: safeFileName(name), filters: [{ name: label, extensions: [ext] }] })
    if (r.canceled || !r.filePath) return null
    const path = extname(r.filePath) ? r.filePath : `${r.filePath}.${ext}`
    if (this.taken(path)) throw new Error('Bu dosya bir sekmede açık. Farklı bir ad seç.')
    return path
  }
  async source(path: string): Promise<{ name: string; bytes: Uint8Array }> {
    return { name: basename(path), bytes: extname(path).toLowerCase() === '.pdf' ? await readFile(path) : await this.image(path) }
  }

  /** Resmi PNG ya da JPEG olarak verir. Diğer türler ve yan çekilmiş fotoğraflar pencerede çözülür. */
  async image(path: string): Promise<Uint8Array> {
    const bytes = await readFile(path)
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return bytes
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && orientation(bytes) <= 1) return bytes
    let rgba: { w: number; h: number; data: string } | null = null
    if (/^(II\*\0|MM\0\*)/.test(bytes.subarray(0, 4).toString('latin1'))) {
      const [first] = UTIF.decode(bytes)
      UTIF.decodeImage(bytes, first)
      rgba = { w: first.width, h: first.height, data: Buffer.from(UTIF.toRGBA8(first)).toString('base64') }
    }
    return this.decode(rgba ? rgba.data : bytes.toString('base64'), rgba)
  }
  async decode(base64: string, raw: { w: number; h: number } | null = null): Promise<Uint8Array> {
    const out = await this.win.webContents.executeJavaScript(`(async () => {
      const b = Uint8Array.from(atob(${JSON.stringify(base64)}), (c) => c.charCodeAt(0));
      try {
        const img = ${raw ? `new ImageData(new Uint8ClampedArray(b.buffer), ${raw.w}, ${raw.h})` : 'await createImageBitmap(new Blob([b]))'};
        const c = new OffscreenCanvas(img.width, img.height);
        const g = c.getContext('2d');
        ${raw ? 'g.putImageData(img, 0, 0)' : 'g.drawImage(img, 0, 0)'};
        return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
      } catch { return null }
    })()`) as Uint8Array | null
    if (!out) throw new Error('Resim okunamadı.')
    return out
  }
  work = work
}
export const done = (state: DocState, message: string): ToolResult => ({ state, message })

/** JPEG içindeki EXIF yön bilgisi; yoksa 1. */
export function orientation(b: Buffer): number {
  const at = b.subarray(0, 65_536).indexOf('Exif\0\0', 0, 'latin1')
  if (at < 0) return 1
  const t = at + 6
  const little = b.toString('latin1', t, t + 2) === 'II'
  const u16 = (o: number): number => o + 2 > b.length ? 0 : little ? b.readUInt16LE(o) : b.readUInt16BE(o)
  const u32 = (o: number): number => o + 4 > b.length ? 0 : little ? b.readUInt32LE(o) : b.readUInt32BE(o)
  const dir = t + u32(t + 4)
  for (let i = 0; i < u16(dir) && i < 100; i++) if (u16(dir + 2 + i * 12) === 0x0112) return u16(dir + 10 + i * 12) || 1
  return 1
}
