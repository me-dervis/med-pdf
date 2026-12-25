import { app, BrowserWindow, nativeImage, protocol, session } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Bitmap } from '../shared/types'
import type { OpenDocument } from './document'

const SCHEME = 'medpdf-print'
const DPI = 200
protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }])

/** Sayfayı motor sürecinde çizer, JPEG verir. */
async function pageJpeg(doc: OpenDocument, page: number, dpi: number): Promise<Buffer> {
  const bmp = await doc.engine.call<Bitmap>('render', page, dpi / 72, true)
  const px = Buffer.from(bmp.data.buffer, bmp.data.byteOffset, bmp.data.length)
  for (let i = 0; i < px.length; i += 4) { const r = px[i]; px[i] = px[i + 2]; px[i + 2] = r } // nativeImage BGRA bekler
  return nativeImage.createFromBitmap(px, { width: bmp.width, height: bmp.height }).toJPEG(92)
}

/** Sayfaları motor sürecinde çizip gizli bir pencereye dizer. Kâğıt boyutu her sayfanın kendi boyutudur. */
export async function preparePrint(doc: OpenDocument): Promise<BrowserWindow> {
  const ses = session.fromPartition(`print-${doc.id}`)
  let failed: unknown
  if (ses.protocol.isProtocolHandled(SCHEME)) ses.protocol.unhandle(SCHEME)
  ses.protocol.handle(SCHEME, async (req) => {
    try {
      const { pathname } = new URL(req.url)
      if (pathname === '/') {
        const pages = doc.state().info.pages
        const css = pages.map((p, i) => `@page p${i}{size:${p.width}pt ${p.height}pt;margin:0}#p${i}{page:p${i};width:${p.width}pt;height:${p.height - 0.5}pt}`).join('')
        const body = pages.map((_, i) => `<div id="p${i}"><img src="/${i}"></div>`).join('')
        return new Response(`<!doctype html><meta charset="utf-8"><style>body{margin:0}div{break-after:page;overflow:hidden}div:last-child{break-after:auto}img{width:100%;height:100%;display:block}${css}</style>${body}`,
          { headers: { 'content-type': 'text/html' } })
      }
      return new Response(new Uint8Array(await pageJpeg(doc, Number(pathname.slice(1)), DPI)), { headers: { 'content-type': 'image/jpeg' } })
    } catch (e) { failed ??= e; return new Response(null, { status: 500 }) }
  })
  const win = new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true, contextIsolation: true, javascript: false } })
  // İşleyici belgeyi bellekte tutar; pencere kapanınca bırakılır.
  win.once('closed', () => { if (ses.protocol.isProtocolHandled(SCHEME)) ses.protocol.unhandle(SCHEME) })
  try {
    await win.loadURL(`${SCHEME}://doc/`)
    if (failed) throw new Error('Bazı sayfalar yazdırmaya hazırlanamadı; boş sayfa çıkmasın diye yazdırma durduruldu.')
  } catch (e) { win.destroy(); throw e }
  return win
}

const helper = (): string => app.isPackaged ? join(process.resourcesPath, 'medpdf-yazdir.exe') : join(app.getAppPath(), 'native/bin/medpdf-yazdir.exe')

/** Windows'un yazdırma penceresini önizlemeyle açar (native/yazdir.cs). Pencere hiç açılamadıysa `false` döner. */
export function printWithPreview(doc: OpenDocument, parent?: BrowserWindow, file?: string): Promise<boolean> {
  if (process.platform !== 'win32' || !existsSync(helper())) return Promise.resolve(false)
  const { info, name } = doc.state()
  return new Promise((resolve, reject) => {
    const p = spawn(helper(), file ? ['--dosya', file] : [], { stdio: ['pipe', 'pipe', 'ignore'] })
    parent?.setEnabled(false) // yazdırma penceresi açıkken belge değişmesin; yardımcı çökse bile aşağıda açılır
    let [opened, result, buffer] = [!!file, '', '']
    const line = async (l: string): Promise<void> => {
      const ask = /^SAYFA (\d+) (\d+)$/.exec(l)
      if (!ask) { if (l === 'PENCERE') opened = true; else result = l; return }
      const jpg = await pageJpeg(doc, Number(ask[1]), Number(ask[2])).catch((e) => { console.error(e); return Buffer.alloc(0) })
      const size = Buffer.alloc(4)
      size.writeInt32LE(jpg.length)
      p.stdin.write(size)
      p.stdin.write(jpg)
    }
    p.stdin.on('error', () => undefined) // yardımcı kapanırken yazılan sayfa
    p.stdout.setEncoding('utf8').on('data', (d: string) => {
      const lines = (buffer + d).split('\n')
      buffer = lines.pop()!
      for (const l of lines) void line(l)
    })
    p.on('error', () => { parent?.setEnabled(true); resolve(false) })
    p.on('close', () => {
      if (parent && !parent.isDestroyed()) { parent.setEnabled(true); parent.focus() }
      if (result === 'TAMAM' || result === 'IPTAL') resolve(true)
      else { console.error('Yazdırma yardımcısı:', result || 'yanıt vermeden kapandı'); if (opened) reject(new Error('Yazdırılamadı. Yazıcı bağlantısını kontrol et.')); else resolve(false) }
    })
    const handle = parent ? parent.getNativeWindowHandle().readBigInt64LE() : 0n
    p.stdin.write(`${handle} ${info.pages.length}\n${name.replace(/[\r\n]/g, ' ')}\n${info.pages.map((s) => `${s.width} ${s.height}\n`).join('')}`)
  })
}

export async function printDocument(doc: OpenDocument, parent?: BrowserWindow): Promise<void> {
  if (await printWithPreview(doc, parent)) return
  const win = await preparePrint(doc)
  try {
    await new Promise<void>((resolve, reject) => win.webContents.print({ silent: false, printBackground: true, margins: { marginType: 'none' } },
      (ok, reason) => ok || /cancel/i.test(reason) ? resolve() : reject(new Error('Yazdırılamadı. Yazıcı bağlantısını kontrol et.'))))
  } finally { win.destroy() }
}
