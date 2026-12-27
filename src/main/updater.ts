import { app, net, shell, type BrowserWindow } from 'electron'
import updaterPkg from 'electron-updater'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UpdateState } from '../shared/types'
import { dmgUrl, fetchDmg, pickDmg, repository } from './mac-update'

const { autoUpdater } = updaterPkg
const EVERY_MS = 6 * 60 * 60 * 1000
const MAC = process.platform === 'darwin'
let state: UpdateState = { phase: 'idle' }
/** Mac'te inmiş kurulum dosyası. */
let dmg = ''
let set = (s: UpdateState): void => { state = s }

/** GitHub Releases notları HTML gelir; arayüze yalnızca düz metin gider. */
const plainNotes = (n: unknown): string => {
  const raw = Array.isArray(n) ? n.map((x: { note?: string | null }) => x.note ?? '').join('\n') : typeof n === 'string' ? n : ''
  return raw.replace(/<li>/gi, '• ').replace(/<br\s*\/?>|<\/(p|li|h\d|ul)>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{2,}/g, '\n').trim().slice(0, 4000)
}

export function setupUpdater(getWindow: () => BrowserWindow | undefined, automatic: () => boolean): void {
  set = (s) => { state = s; getWindow()?.webContents.send('update:state', s) }
  // app-update.yml yalnızca güncelleme kaynağı tanımlı sürümlerde pakete girer.
  if (!app.isPackaged || !existsSync(join(process.resourcesPath, 'app-update.yml'))) { state = { phase: 'unsupported' }; return }
  autoUpdater.autoDownload = !MAC // kullanıcı elle denetlediğinde de bulunan sürüm iner
  autoUpdater.autoInstallOnAppQuit = !MAC
  let version = ''
  let notes = ''
  autoUpdater.on('checking-for-update', () => { if (state.phase !== 'ready') set({ phase: 'checking' }) })
  autoUpdater.on('update-not-available', () => set({ phase: 'current' }))
  autoUpdater.on('update-available', (i) => {
    version = i.version; notes = plainNotes(i.releaseNotes)
    if (state.phase !== 'ready') set({ phase: 'downloading', version, notes, percent: 0 })
    if (MAC && state.phase === 'downloading') void (async () => {
      const repo = repository(readFileSync(join(process.resourcesPath, 'app-update.yml'), 'utf8'))
      const file = pickDmg(i.files, process.arch === 'arm64' || app.runningUnderARM64Translation)
      if (!repo || !file) throw new Error('Bu Mac için kurulum dosyası yok')
      dmg = await fetchDmg({ dir: join(app.getPath('userData'), 'guncelleme'), file, url: dmgUrl(repo, i.version, file.url), fetch: (u) => net.fetch(u), percent: (percent) => set({ phase: 'downloading', version, notes, percent }) })
      set({ phase: 'ready', version, notes, manual: true })
    })().catch(failed)
  })
  autoUpdater.on('download-progress', (p) => set({ phase: 'downloading', version, notes, percent: Math.round(p.percent) }))
  autoUpdater.on('update-downloaded', () => set({ phase: 'ready', version, notes }))
  const failed = (e: unknown): void => {
    console.error(e)
    set({ phase: 'error', message: /\b404\b/.test(String(e)) ? 'Güncelleme kaynağında yayımlanmış bir sürüm bulunamadı.' : 'Güncelleme alınamadı. İnternet bağlantını kontrol edip yeniden dene.' })
  }
  autoUpdater.on('error', failed)
  const look = (): void => { if (automatic()) void checkForUpdates() }
  look()
  setInterval(look, EVERY_MS)
}

export const updateState = (): UpdateState => state
export async function checkForUpdates(): Promise<UpdateState> {
  if (state.phase !== 'unsupported' && state.phase !== 'ready' && state.phase !== 'downloading')
    await autoUpdater.checkForUpdates().catch(() => undefined) // hata, 'error' olayıyla arayüze ulaşır
  return state
}
/** Mac'te kurulum penceresini açıp kapanır: açık uygulamanın yerine yenisi konamaz. Açılamazsa false döner. */
export async function installUpdate(): Promise<boolean> {
  if (state.phase !== 'ready') return false
  if (!MAC) { autoUpdater.quitAndInstall(false, true); return true }
  if (await shell.openPath(dmg)) { set({ phase: 'error', message: 'Kurulum dosyası açılamadı. Yeniden denetleyince baştan indirilir.' }); return false }
  app.quit()
  return true
}
