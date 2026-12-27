/** Mac'te her sürüm elle indiği için eski kopyalar birikir ve hepsi "Birlikte Aç" listesinde görünür. */
import { app, type BrowserWindow, dialog } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

/** Uygulama paketinin içindeki bilgi dosyasından sürüm; okunamazsa null. */
export const plistVersion = (text: string): string | null => /<key>CFBundleShortVersionString<\/key>\s*<string>(\d+(?:\.\d+)*)<\/string>/.exec(text)?.[1] ?? null

export type Installed = { exists: false } | { exists: true; version: string | null }
/** Yalnızca yeni kopya eskinin yerine geçer. Kurulu sürüm aynı, daha yeni ya da bilinmiyorsa dokunulmaz. */
export function canReplace(mine: string, there: Installed): boolean {
  if (!there.exists) return true
  if (!there.version) return false
  const [a, b] = [mine, there.version].map((v) => v.split('.').map(Number))
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  return false
}

async function installed(root: string): Promise<Installed> {
  try { return { exists: true, version: plistVersion(await readFile(join(root, 'MED-PDF.app/Contents/Info.plist'), 'utf8')) } }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { exists: false } : { exists: true, version: null } }
}

/** Uygulama kurulum diskinden ya da İndirilenler'den açıldıysa Uygulamalar klasörüne taşımayı önerir. */
export async function offerMove(win: BrowserWindow): Promise<void> {
  if (process.platform !== 'darwin' || !app.isPackaged || app.isInApplicationsFolder()) return
  const memory = join(app.getPath('userData'), 'tasima.txt')
  const version = app.getVersion()
  if (await readFile(memory, 'utf8').catch(() => '') === version) return
  const all = await Promise.all(['/Applications', join(homedir(), 'Applications')].map(installed))
  if (!all.every((x) => canReplace(version, x)) || win.isDestroyed()) return
  const old = all.some((x) => x.exists)
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', message: 'MED-PDF Uygulamalar klasörüne taşınsın mı?',
    detail: old ? 'Uygulamalar klasöründe eski bir sürüm var. Taşırsan eskisi Çöp Sepeti’ne gider ve yerine bu sürüm gelir. MED-PDF yeniden açılır.' : 'Şu an başka bir klasörden çalışıyor. Taşırsan MED-PDF yeniden açılır.',
    buttons: ['Taşı', 'Şimdi değil'], defaultId: 0, cancelId: 1, noLink: true
  })
  // Aynı sürüm için bir daha sorulmaz.
  if (response !== 0) return void await writeFile(memory, version).catch(() => undefined)
  let problem = ''
  try {
    app.moveToApplicationsFolder({ conflictHandler: (kind) => {
      if (kind === 'exists') return true
      problem = 'Uygulamalar klasöründeki MED-PDF açık. Onu kapatıp yeniden dene.'
      return false
    } })
  } catch (e) { problem = e instanceof Error && e.message ? e.message : 'Bilinmeyen bir hata oluştu.' }
  if (problem) {
    if (!win.isDestroyed()) await dialog.showMessageBox(win, { type: 'warning', message: 'MED-PDF taşınamadı', detail: `${problem}\nMED-PDF’i Finder’da Uygulamalar klasörüne sürükleyerek de taşıyabilirsin.`, buttons: ['Tamam'], noLink: true })
  }
}
