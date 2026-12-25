/** İnternet sayfasını ya da yerel HTML dosyasını PDF'e çevirir. Sayfa; oturumu, izinleri ve uygulamaya erişimi olmayan gizli bir pencerede açılır. */
import { BrowserWindow, session } from 'electron'
import { pathToFileURL } from 'node:url'

export interface WebOptions { landscape: boolean; background: boolean; whole: boolean }
export async function webToPdf(target: { url: string } | { file: string }, o: WebOptions): Promise<Uint8Array> {
  const local = 'file' in target
  const url = local ? pathToFileURL(target.file).href : target.url
  if (!local && !/^https?:\/\//i.test(url)) throw new Error('Adres http:// ya da https:// ile başlamalı.')
  const s = session.fromPartition(`web-pdf-${Date.now()}`, { cache: false })
  s.setPermissionRequestHandler((_, __, ok) => ok(false))
  s.on('will-download', (e) => e.preventDefault())
  // İnternetteki sayfa yerel dosya okuyamaz; yerel dosya da internete bilgi gönderemez.
  // Yerel dosya başka bir bilgisayarın paylaşımına da bağlanamaz; bağlantı kurmak bile oturum bilgisini sızdırabilir.
  const home = local ? new URL(url).hostname : ''
  const near = (u: string): boolean => { if (/^(data|blob):/i.test(u)) return true; const f = URL.canParse(u) ? new URL(u) : null; return f?.protocol === 'file:' && f.hostname === home && !/^\/(\/|%2f|%5c|\\)/i.test(f.pathname) }
  s.webRequest.onBeforeRequest((d, ok) => ok({ cancel: local ? !near(d.url) : !/^(https?|wss?|data|blob):/i.test(d.url) }))
  const w = new BrowserWindow({ show: false, width: 1100, height: 1500, webPreferences: { session: s, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: !local, webSecurity: true } })
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.setAudioMuted(true)
  try {
    await Promise.race([
      w.loadURL(url, { userAgent: w.webContents.userAgent.replace(/\s(medpdf|MED-PDF|Electron)\/\S+/gi, '') }),
      new Promise((_, no) => setTimeout(() => no(new Error('Sayfa 45 saniyede açılmadı.')), 45_000))
    ]).catch((e: Error & { code?: string }) => { throw e.code ? new Error(`Sayfa açılamadı (${e.code}). Adresi ve bağlantını denetle.`) : e })
    if (!local) {
      // Aşağı indikçe yüklenen resimler de gelsin.
      await w.webContents.executeJavaScript(`(async () => { const end = Date.now() + 6000; for (let y = 0; y < document.documentElement.scrollHeight && Date.now() < end; y += 900) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 90)) } scrollTo(0, 0) })()`).catch(() => undefined)
      await new Promise((r) => setTimeout(r, 500))
    }
    const tall = o.whole ? await w.webContents.executeJavaScript('document.documentElement.scrollHeight').catch(() => 0) as number : 0
    return await w.webContents.printToPDF({ landscape: o.landscape, printBackground: o.background, margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 }, generateDocumentOutline: true, generateTaggedPDF: true,
      ...(tall > 0 && { pageSize: { width: 11.46, height: Math.min(200, tall / 96 + 1) } }) , ...(!tall && { pageSize: 'A4' as const }) })
  } finally { w.destroy(); void s.clearStorageData() }
}
