import { open, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

/** Windows'ta virüs tarayıcı ya da eşitleme programı hedefi bir anlığına açık tutabilir; 2 saniye kadar yeniden denenir. */
async function replace(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try { return await rename(from, to) } catch (e) {
      if (i >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
      await new Promise((r) => setTimeout(r, 100))
    }
  }
}

/** Önce aynı klasöre yazar, diske işletir, sonra yerine koyar. Yarıda kesilirse eski dosya olduğu gibi kalır. */
export async function writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
  const mode = await stat(path).then((s) => s.mode, () => undefined)
  const tmp = join(dirname(path), `.${basename(path)}.${randomUUID().slice(0, 8)}.tmp`)
  try {
    const f = await open(tmp, 'wx', mode)
    try { await f.writeFile(bytes); await f.sync() } finally { await f.close() }
    await replace(tmp, path)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
}

/** Eklerin adı belgeyi hazırlayandan gelir: klasör yolu, denetim ve yön değiştirme karakterleri temizlenir. */
export function safeFileName(name: string): string {
  const whole = name
    .split(/[\\/]/).pop()!
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
  // Uzun ad sondan kısaltılır; uzantı korunur.
  const ext = /\.[^. ]{1,10}$/.exec(whole)?.[0] ?? ''
  const clean = whole.length > 150 ? whole.slice(0, 150 - ext.length).trimEnd() + ext : whole
  if (!clean) return 'ek'
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? `_${clean}` : clean
}

/** Uygulamadan doğrudan açılabilen türler. Listede olmayan her şey yalnızca kaydedilebilir. */
const OPENABLE = new Set(['.txt', '.csv', '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.tif', '.tiff', '.webp',
  '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp', '.mp3', '.wav', '.mp4', '.mov', '.json'])
export const canOpenExternally = (name: string): boolean => OPENABLE.has(extname(safeFileName(name)).toLowerCase())
export const isPdfName = (name: string): boolean => extname(name).toLowerCase() === '.pdf'
export const looksLikePdf = (b: Uint8Array): boolean => Buffer.from(b.buffer, b.byteOffset, Math.min(b.length, 1024)).includes('%PDF-')
