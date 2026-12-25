import { BrowserWindow, nativeImage, protocol, session } from 'electron'
import type { Bitmap } from '../shared/types'
import type { OpenDocument } from './document'

const SCHEME = 'medpdf-print'
const DPI = 200
protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }])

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
      const bmp = await doc.engine.call<Bitmap>('render', Number(pathname.slice(1)), DPI / 72, true)
      const px = Buffer.from(bmp.data.buffer, bmp.data.byteOffset, bmp.data.length)
      for (let i = 0; i < px.length; i += 4) { const r = px[i]; px[i] = px[i + 2]; px[i + 2] = r } // nativeImage BGRA bekler
      const jpg = nativeImage.createFromBitmap(px, { width: bmp.width, height: bmp.height }).toJPEG(92)
      return new Response(new Uint8Array(jpg), { headers: { 'content-type': 'image/jpeg' } })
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

export async function printDocument(doc: OpenDocument): Promise<void> {
  const win = await preparePrint(doc)
  try {
    await new Promise<void>((resolve, reject) => win.webContents.print({ silent: false, printBackground: true, margins: { marginType: 'none' } },
      (ok, reason) => ok || /cancel/i.test(reason) ? resolve() : reject(new Error('Yazdırılamadı. Yazıcı bağlantısını kontrol et.'))))
  } finally { win.destroy() }
}
