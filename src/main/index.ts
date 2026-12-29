import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import type { FindOptions } from '../shared/match'
import type { Attachment, CertInfo, DocState, Edit, OpenResult, Properties, RevocationMode, SignRequest, TrustedCert } from '../shared/types'
import { mark, OpenDocument } from './document'
import { EngineError } from './engine-client'
import { canOpenExternally, isPdfName, looksLikePdf, safeFileName, writeAtomic } from './files'
import { offerMove } from './mac-home'
import { preparePrint, printDocument, printWithPreview } from './print'
import { RecoveryStore } from './recovery'
import { SettingsStore } from './settings'
import { Context } from './tools/context'
import { runTool } from './tools'
import { cancelWork, onProgress, work } from './worker-client'
import type { ToolCall } from '../shared/tools'
import { findCards, runSigner, trust } from './signer-client'
import { checkForUpdates, installUpdate, setupUpdater, updateState } from './updater'

const TEST = !app.isPackaged && process.env.MEDPDF_TEST_DIR
if (TEST) app.setPath('userData', TEST)

const docs = new Map<string, OpenDocument>()
const locked = new Map<string, { name: string; path: string | null; bytes: Uint8Array; recoveryId?: string }>()
let win: BrowserWindow | undefined
let quitting = false
let rendererReady = false
let queuedPaths: string[] = []
let recovery: RecoveryStore
let store: SettingsStore
let closing = false
const attachmentDir = join(app.getPath('temp'), `med-pdf-${process.pid}`)
const PDF_FILTER = [{ name: 'PDF belgesi', extensions: ['pdf'] }]

const pdfArgs = (argv: string[], cwd = process.cwd()): string[] =>
  argv.slice(1).filter((a) => !a.startsWith('-') && isPdfName(a)).map((a) => resolve(cwd, a))

function openFromSystem(paths: string[]): void {
  if (rendererReady && win) win.webContents.send('open-paths', paths)
  else queuedPaths.push(...paths)
}

if (!TEST && !app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_e, argv, cwd) => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
    openFromSystem(pdfArgs(argv, cwd))
    if (!win && recovery) createWindow()
  })
  app.on('open-file', (e, path) => {
    e.preventDefault()
    openFromSystem([path])
    if (store && app.isReady() && !win) createWindow()
  })
  void app.whenReady().then(async () => {
    // Bir belgeyi açmaya gelen kişi soruyla karşılanmasın.
    const idle = !queuedPaths.length
    store = new SettingsStore(join(app.getPath('userData'), 'tercihler.json'))
    await store.load()
    applyTrust()
    recovery = new RecoveryStore(join(app.getPath('userData'), 'kurtarma'))
    // Kurtarma kopyası bekleyen belge kendiliğinden açılmaz; aynı dosya iki sekmede kalmasın.
    const waiting = store.session.length ? (await recovery.list()).map((r) => r.path) : []
    queuedPaths.unshift(...store.session.filter((p) => !waiting.includes(p) && existsSync(p)))
    queuedPaths.push(...pdfArgs(process.argv))
    buildMenu()
    createWindow()
    if (idle) win?.webContents.once('did-finish-load', () => { if (win) void offerMove(win).catch(() => undefined) })
    if (!TEST) void sweep().catch(() => undefined)
    setupUpdater(() => win, () => store.settings.autoUpdate)
  })
}
app.on('activate', () => { if (!win && recovery) createWindow() })
app.on('window-all-closed', () => app.quit())
app.on('will-quit', () => { try { rmSync(attachmentDir, { recursive: true, force: true }) } catch { /* dosya başka programda açık: sonraki açılışta silinir */ } })
/** Önceki çalışmalardan kalan geçici kopyalar: kapanmış süreçlerin ekleri ve bir günü geçen e-posta kopyaları. */
async function sweep(): Promise<void> {
  const temp = app.getPath('temp')
  const gone = (pid: number): boolean => { try { process.kill(pid, 0); return false } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH' } }
  const mail = join(temp, 'medpdf-eposta')
  const old = [...(await readdir(temp)).filter((n) => /^med-pdf-\d+$/.test(n) && gone(Number(n.slice(8)))).map((n) => join(temp, n)),
    ...(await Promise.all((await readdir(mail).catch(() => [])).map(async (n) => { const p = join(mail, n); return (await stat(p)).mtimeMs < Date.now() - 864e5 ? p : '' }))).filter(Boolean)]
  for (const p of old) await rm(p, { recursive: true, force: true }).catch(() => undefined)
}

/** Pencere düğmelerinin ve ilk karenin rengi; son tema açılışta parlamasın diye ayrı dosyada durur. */
const FRAMES = { dark: { color: '#25292a', symbolColor: '#dde1de' }, light: { color: '#ffffff', symbolColor: '#1d2523' } }
const themeFile = (): string => join(app.getPath('userData'), 'tema.txt')
const lastTheme = (): keyof typeof FRAMES => { try { return readFileSync(themeFile(), 'utf8') === 'light' ? 'light' : 'dark' } catch { return 'dark' } }
handle('window:theme', async (t: unknown) => {
  const name = t === 'light' ? 'light' : 'dark'
  if (process.platform !== 'darwin') win?.setTitleBarOverlay({ ...FRAMES[name], height: 40 })
  win?.setBackgroundColor(FRAMES[name].color)
  await writeFile(themeFile(), name)
})

function createWindow(): void {
  if (win) return
  const frame = FRAMES[lastTheme()]
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 720, minHeight: 480, show: !TEST, backgroundColor: frame.color, title: 'MED-PDF',
    titleBarStyle: 'hidden', titleBarOverlay: { ...frame, height: 40 },
    webPreferences: { preload: join(import.meta.dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  spelling()
  // Yazı alanlarında sağ tık: yanlış sözcük için öneriler ve pano.
  win.webContents.on('context-menu', (_e, p) => {
    if (!p.isEditable) return
    const items: Electron.MenuItemConstructorOptions[] = p.misspelledWord ? [...(p.dictionarySuggestions.length ? p.dictionarySuggestions.map((s) => ({ label: s, click: () => win?.webContents.replaceMisspelling(s) })) : [{ label: 'Öneri yok', enabled: false }]),
      { label: `“${p.misspelledWord}” sözlüğe eklensin`, click: () => { win?.webContents.session.addWordToSpellCheckerDictionary(p.misspelledWord) } }, { type: 'separator' }] : []
    Menu.buildFromTemplate([...items, { role: 'cut', label: 'Kes', enabled: p.editFlags.canCut }, { role: 'copy', label: 'Kopyala', enabled: p.editFlags.canCopy }, { role: 'paste', label: 'Yapıştır', enabled: p.editFlags.canPaste }, { role: 'selectAll', label: 'Hepsini seç' }]).popup()
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('render-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') win?.reload() }) // belgeler ana süreçte durur
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    void closeAll().then((ok) => { if (ok) { quitting = true; win?.close() } })
  })
  win.on('leave-full-screen', () => win?.webContents.send('command', 'leavePresent'))
  // Yazdırma ve dönüştürme için açılmış gizli pencereler uygulamayı arka planda açık tutmasın.
  win.on('closed', () => { win = undefined; rendererReady = false; quitting = false; for (const w of BrowserWindow.getAllWindows()) w.destroy() })
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

function buildMenu(): void {
  const send = (command: string) => (): void => win?.webContents.send('command', command)
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { label: 'Dosya', submenu: [
      { label: 'Aç…', accelerator: 'CmdOrCtrl+O', click: send('open') },
      { label: 'Kaydet', accelerator: 'CmdOrCtrl+S', click: send('save') },
      { label: 'Farklı kaydet…', accelerator: 'CmdOrCtrl+Shift+S', click: send('saveAs') },
      { label: 'Yazdır…', accelerator: 'CmdOrCtrl+P', click: send('print') },
      { label: 'Sesli oku', accelerator: 'CmdOrCtrl+Shift+V', click: send('speak') }, { label: 'Düz metin görünümü', accelerator: 'CmdOrCtrl+4', click: send('reflow') }, { label: 'Görünümü döndür', accelerator: 'CmdOrCtrl+Shift+R', click: send('turnView') },
      { label: 'Araçlar…', accelerator: 'CmdOrCtrl+Shift+A', click: send('tools') },
      { label: 'Belge özellikleri…', accelerator: 'CmdOrCtrl+D', click: send('properties') },
      { label: 'Tercihler…', accelerator: 'CmdOrCtrl+K', click: send('preferences') },
      { label: 'Belgeyi kapat', accelerator: 'CmdOrCtrl+W', click: send('close') }
    ] },
    { label: 'Düzen', submenu: [
      { label: 'Geri al', accelerator: 'CmdOrCtrl+Z', registerAccelerator: false, click: send('undo') },
      { label: 'Yinele', accelerator: 'CmdOrCtrl+Y', registerAccelerator: false, click: send('redo') },
      { role: 'copy', label: 'Kopyala' }, { role: 'cut', label: 'Kes' }, { role: 'paste', label: 'Yapıştır' },
      { label: 'Araç çubuğu', accelerator: 'CmdOrCtrl+E', click: send('marks') },
      { label: 'PDF Düzenle', accelerator: 'CmdOrCtrl+Shift+E', click: send('edit') },
      { label: 'Bul…', accelerator: 'CmdOrCtrl+F', click: send('find') }
    ] },
    { label: 'Görünüm', submenu: [
      { label: 'Yakınlaştır', accelerator: 'CmdOrCtrl+Plus', click: send('zoomIn') },
      { label: 'Uzaklaştır', accelerator: 'CmdOrCtrl+-', click: send('zoomOut') },
      { label: 'Genişliğe sığdır', accelerator: 'CmdOrCtrl+0', click: send('fit') },
      { label: 'Gerçek boyut', accelerator: 'CmdOrCtrl+1', click: send('actual') },
      { label: 'Sayfaya sığdır', accelerator: 'CmdOrCtrl+2', click: send('fitPage') },
      { label: 'Okuma modu', accelerator: 'CmdOrCtrl+H', click: send('read') },
      { label: 'Tam ekran', accelerator: 'CmdOrCtrl+L', click: send('present') },
      { label: 'Sayfaya git…', accelerator: 'CmdOrCtrl+Shift+N', click: send('goPage') },
      ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }])
    ] }
  ]))
}

// --- belge açma ve kapama

const message = (e: unknown): string => {
  if (e instanceof EngineError) return e.message
  switch ((e as NodeJS.ErrnoException).code) {
    case 'ENOENT': return 'Dosya bulunamadı. Taşınmış ya da silinmiş olabilir.'
    case 'EACCES': case 'EPERM': return 'Bu konuma erişim izni yok ya da dosya başka bir programda açık.'
    case 'EBUSY': return 'Dosya başka bir programda açık. Kapatıp yeniden dene.'
    case 'ENOSPC': return 'Diskte yer kalmadı.'
    case undefined: return (e as Error).message
    default: return 'Dosya işlemi tamamlanamadı.'
  }
}

async function openBytes(src: { name: string; path: string | null; bytes: Uint8Array; recoveryId?: string; dirty?: boolean; disk?: string }, password = '', token = randomUUID() as string): Promise<OpenResult> {
  try {
    const doc = await OpenDocument.open({ ...src, password, dirty: !!src.recoveryId || src.dirty }, recovery)
    docs.set(doc.id, doc)
    locked.delete(token)
    if (src.recoveryId) await recovery.remove(src.recoveryId)
    const page = src.path ? store.pageOf(src.path) : 0
    if (src.path) { store.opened(src.path, src.name); tellRecent() }
    return { status: 'ok', doc: doc.state(), page }
  } catch (e) {
    if (e instanceof EngineError && e.code === 'PASSWORD') {
      locked.set(token, src)
      return { status: 'password', token, name: src.name, wrong: password !== '' }
    }
    return { status: 'error', name: src.name, message: message(e) }
  }
}

/** Aynı dosyanın iki yazılışı (büyük-küçük harf) tek dosya sayılır. */
const same = (path: string): string => process.platform === 'linux' ? resolve(path) : resolve(path).toLowerCase()
const taken = (path: string, except?: OpenDocument): boolean => [...docs.values()].some((d) => d !== except && d.path && same(d.path) === same(path))
const opening = new Map<string, Promise<OpenResult>>()
/** Dosya henüz açılırken ikinci kez istenirse aynı belge döner; iki sekme birbirinin kaydını ezemez. */
function openPath(path: string): Promise<OpenResult> {
  const key = same(path)
  const now = opening.get(key) ?? readPath(path).finally(() => opening.delete(key))
  opening.set(key, now)
  return now
}
async function readPath(path: string): Promise<OpenResult> {
  const full = resolve(path)
  const name = basename(full)
  const already = [...docs.values()].find((d) => d.path && same(d.path) === same(full))
  if (already) return { status: 'ok', doc: already.state() }
  if (!isPdfName(name)) return { status: 'error', name, message: 'MED-PDF yalnızca PDF dosyalarını açar.' }
  try { const disk = await mark(full); return await openBytes({ name, path: full, bytes: await readFile(full), disk }) }
  catch (e) { return { status: 'error', name, message: message(e) } }
}

/** Son dosyalar listesi ve açık belgeler değişince tercih dosyası ile arayüz güncellenir. */
function tellRecent(): void {
  if (!closing) store.setSession([...docs.values()].flatMap((d) => d.path ?? []))
  win?.webContents.send('recent', store.recent)
}

const need = (id: string): OpenDocument => {
  const d = docs.get(id)
  if (!d) throw new Error('Belge artık açık değil.')
  return d
}

async function save(doc: OpenDocument, as: boolean, suggested = doc.path ?? safeFileName(doc.name)): Promise<DocState | null> {
  let path = as ? null : doc.path
  if (path && await doc.touched()) {
    const { response } = await dialog.showMessageBox(win!, { type: 'warning', message: `“${doc.name}” dışarıda değişmiş`, detail: 'Dosya sen açtıktan sonra başka bir program ya da kişi tarafından değiştirildi. Üzerine yazarsan o değişiklikler kaybolur.',
      buttons: ['Farklı kaydet', 'Üzerine yaz', 'Vazgeç'], defaultId: 0, cancelId: 2, noLink: true })
    if (response === 2) return null
    if (response === 0) path = null
  }
  if (!path) {
    const r = await dialog.showSaveDialog(win!, { defaultPath: suggested, filters: PDF_FILTER })
    if (r.canceled || !r.filePath) return null
    path = extname(r.filePath) ? r.filePath : `${r.filePath}.pdf`
    if (taken(path, doc)) throw new Error('Bu dosya başka bir sekmede açık. Farklı bir ad seç.')
  }
  const state = await doc.save(path, basename(path))
  store.opened(path, state.name)
  tellRecent()
  return state
}

/** Kaydedilmemiş değişiklik için sorar; false, vazgeçildi demektir. */
async function settle(doc: OpenDocument): Promise<boolean> {
  if (doc.isDirty) {
    const { response } = await dialog.showMessageBox(win!, {
      type: 'question', message: `“${doc.name}” kaydedilsin mi?`, detail: 'Kaydetmezsen yaptığın değişiklikler silinir.',
      buttons: ['Kaydet', 'Kaydetme', 'Vazgeç'], defaultId: 0, cancelId: 2, noLink: true
    })
    if (response === 2) return false
    if (response === 0) {
      try { if (!await save(doc, false)) return false }
      catch (e) { dialog.showErrorBox('Kaydedilemedi', message(e)); return false }
    }
  }
  return true
}
async function drop(doc: OpenDocument): Promise<void> {
  docs.delete(doc.id)
  tellRecent()
  await doc.close()
}
async function closeDoc(doc: OpenDocument): Promise<boolean> {
  if (!await settle(doc)) return false
  await drop(doc)
  return true
}

let leaving: Promise<boolean> | undefined
const closeAll = (): Promise<boolean> => leaving ??= leave().finally(() => { leaving = undefined })
async function leave(): Promise<boolean> {
  // İmleç hâlâ bir form alanındaysa yazılan son değer de belgeye geçsin.
  await win?.webContents.executeJavaScript('document.activeElement?.blur(); new Promise((r) => setTimeout(r, 60))').catch(() => undefined)
  await Promise.all([...docs.values()].map((d) => d.settled()))
  // Kapanışta son oturum olduğu gibi kalır; vazgeçilirse açık kalanlara göre yenilenir.
  closing = true
  try {
    // Önce hepsi sorulur, sonra kapatılır: birinde vazgeçilirse hiçbir sekme kapanmaz.
    const all = [...docs.values()]
    for (const d of all) if (!await settle(d)) { closing = false; tellRecent(); return false }
    for (const d of all) await drop(d)
    await store.flush()
    return true
  } finally { closing = false }
}

// --- ekler

async function findAttachment(doc: OpenDocument, key: string): Promise<Attachment> {
  const list = key.startsWith('d:') ? doc.state().info.attachments : await doc.pageAttachments()
  const a = list.find((x) => x.key === key)
  if (!a) throw new Error('Ek bulunamadı.')
  return a
}

async function openAttachment(id: string, key: string): Promise<OpenResult | null> {
  const doc = need(id)
  const a = await findAttachment(doc, key)
  const bytes = await doc.engine.call<Uint8Array>('attachment', key)
  if (isPdfName(a.name) || looksLikePdf(bytes)) return openBytes({ name: safeFileName(a.name), path: null, bytes })
  const name = safeFileName(a.name)
  if (!canOpenExternally(name)) {
    await dialog.showMessageBox(win!, { type: 'warning', message: `“${name}” buradan açılamaz`, buttons: ['Tamam'],
      detail: 'Bu dosya türü bilgisayarında kod çalıştırabilir. Gönderene güveniyorsan ek menüsünden kaydedip kendin aç.' })
    return null
  }
  const { response } = await dialog.showMessageBox(win!, { type: 'question', message: `“${name}” başka bir uygulamada açılsın mı?`,
    detail: 'Bu dosya PDF’in içinden geliyor. Yalnızca gönderene güveniyorsan aç.', buttons: ['Aç', 'Vazgeç'], defaultId: 1, cancelId: 1, noLink: true })
  if (response !== 0) return null
  const dir = join(attachmentDir, randomUUID())
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, name)
  await writeFile(file, bytes, { mode: 0o600 })
  const err = await shell.openPath(file)
  if (err) throw new Error('Bu dosyayı açacak bir uygulama bulunamadı. Eki kaydetmeyi dene.')
  return null
}

// --- arayüz köprüsü. Yalnızca kendi penceremizin ana çerçevesinden gelen çağrılar kabul edilir.

function handle<A extends unknown[]>(channel: string, fn: (...args: A) => unknown): void {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!win || e.senderFrame !== win.webContents.mainFrame) return { error: 'İzin verilmedi.' }
    try { return { value: await fn(...(args as A)) } }
    catch (err) { return { error: message(err) } }
  })
}

handle('ready', async () => {
  rendererReady = true
  const paths = queuedPaths
  queuedPaths = []
  return { version: app.getVersion(), platform: process.platform, docs: [...docs.values()].map((d) => ({ status: 'ok' as const, doc: d.state(), page: d.path ? store.pageOf(d.path) : 0 })), paths,
    settings: store.settings, recent: store.recent,
    recovery: (await recovery.list()).filter((r) => !docs.has(r.id)), update: updateState() }
})
handle('open:dialog', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'], filters: PDF_FILTER })
  return Promise.all(r.filePaths.map(openPath))
})
handle('open:paths', (paths: string[]) => Promise.all(paths.map(openPath)))
handle('open:password', (token: string, password: string) => {
  const src = locked.get(token)
  if (!src) throw new Error('Dosyayı yeniden açman gerekiyor.')
  return openBytes(src, password, token)
})
handle('open:cancel', (token: string) => { locked.delete(token) })
handle('recovery:open', async (id: string) => {
  const item = (await recovery.list()).find((r) => r.id === id)
  if (!item) throw new Error('Kurtarma kopyası bulunamadı.')
  return openBytes({ name: item.name, path: item.path, bytes: await recovery.read(id), recoveryId: id })
})
handle('recovery:discard', (id: string) => recovery.remove(id))
handle('doc:close', (id: string) => closeDoc(need(id)))
handle('doc:save', (id: string, as: boolean) => save(need(id), as))
handle('doc:undo', (id: string) => need(id).undo())
handle('doc:redo', (id: string) => need(id).redo())
handle('doc:properties', async (id: string) => { const d = need(id); return { ...await d.engine.call<Properties>('properties'), size: d.size } })
handle('doc:page', (id: string, page: number) => { const p = docs.get(id)?.path; if (p) store.setPage(p, page) })
/** Kapalıyken sözlük de indirilmez. */
function spelling(): void {
  const s = win!.webContents.session
  s.setSpellCheckerEnabled(store.settings.spelling)
  s.setSpellCheckerLanguages(store.settings.spelling ? ['tr', 'en-US'].filter((l) => s.availableSpellCheckerLanguages.includes(l)) : [])
}
handle('settings:set', (v: unknown) => { const s = store.set(v); tellRecent(); spelling(); return s })
handle('recent:clear', () => { store.clearRecent(); tellRecent() })
handle('window:fullScreen', (on: boolean) => { if (!TEST) win!.setFullScreen(on === true) })
handle('window:quit', () => win!.close())
handle('doc:print', (id: string) => printDocument(need(id), win))
handle('doc:render', (id: string, page: number, scale: number, crisp: boolean) => need(id).engine.call('render', page, scale, false, crisp === true))
handle('doc:text', (id: string, page: number) => need(id).engine.call('text', page))
handle('doc:marks', (id: string, page: number) => need(id).engine.call('marks', page))
handle('doc:search', (id: string, q: string, o: FindOptions) => need(id).search(q, o))
handle('doc:notes', (id: string) => need(id).notes())
handle('doc:pageAttachments', (id: string) => need(id).pageAttachments())
handle('doc:edit', async (id: string, e: Edit) => {
  if (!['rotate', 'delete', 'move', 'detach', 'stamp', 'notes', 'reply', 'noteText', 'noteMove', 'noteDelete', 'erase', 'attachNote', 'field', 'bookmark', 'block', 'addText'].includes(e.type)) throw new Error('Geçersiz işlem.')
  const doc = need(id)
  const { author } = store.settings
  if (e.type === 'notes' || e.type === 'reply') return doc.edit({ ...e, author })
  if (e.type !== 'attachNote') return doc.edit(e)
  const file = await chooseFile('Sayfaya iliştirilecek dosyayı seç')
  return file && doc.edit({ ...e, file, author })
})
handle('doc:insert', async (id: string, at: number) => {
  const doc = need(id)
  const r = await dialog.showOpenDialog(win!, { title: 'Eklenecek PDF’i seç', properties: ['openFile'], filters: PDF_FILTER })
  if (r.canceled) return null
  try { return await doc.edit({ type: 'insert', bytes: await work<Uint8Array>('loosen', await readFile(r.filePaths[0])), at }) }
  catch (e) {
    if (e instanceof EngineError && e.code === 'PASSWORD') throw new Error('Parolalı bir PDF doğrudan eklenemez.')
    throw e
  }
})
async function chooseFile(title: string): Promise<{ name: string; bytes: Uint8Array } | null> {
  const r = await dialog.showOpenDialog(win!, { title, properties: ['openFile'] })
  return r.canceled ? null : { name: basename(r.filePaths[0]), bytes: await readFile(r.filePaths[0]) }
}
handle('attachment:add', async (id: string) => {
  const doc = need(id)
  const file = await chooseFile('PDF’e eklenecek dosyayı seç')
  return file && doc.edit({ type: 'attach', ...file })
})
// --- araçlar

onProgress((p) => win?.webContents.send('tool:progress', p))
handle('tool:run', (id: string, doc: string | null, call: ToolCall) =>
  runTool(id, new Context(win!, doc ? need(doc) : null, call, (name, bytes) => openBytes({ name, path: null, bytes, dirty: true }), taken)))
handle('tool:cancel', cancelWork)
handle('tool:files', async (types: string[], many: boolean) => {
  const r = await dialog.showOpenDialog(win!, { properties: many ? ['openFile', 'multiSelections'] : ['openFile'], filters: [{ name: 'Uygun dosyalar', extensions: types }] })
  return r.filePaths
})
handle('doc:links', (id: string, page: number) => need(id).engine.call('links', page))
handle('doc:media', (id: string, take?: number) => { const d = need(id); if (d.state().info.encrypted) throw new Error('Bu belge korumalı. Önce “Parolayı kaldır” aracını kullan.'); return work('media', d.version.bytes, take ?? -1) })
/** Şifreli belgede katman ve ölçek okunmaz; boş döner. */
handle('doc:drawing', async (id: string) => { const d = need(id); return d.state().info.encrypted ? { layers: [], pages: [] } : work('drawing', d.version.bytes) })
handle('doc:editPage', (id: string, page: number) => need(id).engine.call('editPage', page))
handle('doc:lineAt', (id: string, page: number, x: number, y: number) => need(id).engine.call('lineAt', page, x, y))
handle('doc:reading', (id: string, page: number) => need(id).engine.call('reading', page))
handle('link:open', async (uri: string) => {
  if (!/^(https?|mailto):/i.test(uri)) throw new Error('Bu bağlantı türü güvenlik nedeniyle açılmaz.')
  const { response } = await dialog.showMessageBox(win!, { type: 'question', message: 'Bu adres tarayıcıda açılsın mı?', detail: uri.slice(0, 500), buttons: ['Aç', 'Vazgeç'], defaultId: 1, cancelId: 1, noLink: true })
  if (response === 0) await shell.openExternal(uri)
})
handle('attachment:open', openAttachment)
handle('attachment:save', async (id: string, key: string) => {
  const doc = need(id)
  const a = await findAttachment(doc, key)
  const r = await dialog.showSaveDialog(win!, { defaultPath: safeFileName(a.name) })
  if (r.canceled || !r.filePath) return false
  await writeAtomic(r.filePath, await doc.engine.call<Uint8Array>('attachment', key))
  return true
})

// --- imza. PIN ve parolalar yalnızca imza sürecine iletilir; saklanmaz ve günlüğe yazılmaz.

const certFiles = new Map<string, Uint8Array>()
handle('sign:cards', findCards)
handle('sign:pickFile', async () => {
  const r = await dialog.showOpenDialog(win!, { title: 'Sertifika dosyasını seç', properties: ['openFile'], filters: [{ name: 'Sertifika (PFX, P12)', extensions: ['pfx', 'p12'] }] })
  if (r.canceled) return null
  const token = randomUUID()
  certFiles.clear()
  certFiles.set(token, await readFile(r.filePaths[0]))
  return { token, name: basename(r.filePaths[0]) }
})
handle('sign:fileInfo', (token: string, password: string) => {
  const bytes = certFiles.get(token)
  if (!bytes) throw new Error('Sertifika dosyasını yeniden seç.')
  return runSigner<CertInfo>('fileInfo', [bytes, password])
})
const applyTrust = (): void => { trust.certs = store.trusted.map((t) => Buffer.from(t.der, 'base64')) }
const trustedList = (): TrustedCert[] => store.trusted.map(({ id, name, issuer, validTo }) => ({ id, name, issuer, validTo }))
handle('trust:list', trustedList)
handle('trust:remove', (id: string) => { store.setTrusted(store.trusted.filter((t) => t.id !== id)); applyTrust(); return trustedList() })
handle('trust:add', async () => {
  const r = await dialog.showOpenDialog(win!, { title: 'Güvenilecek sertifikayı seç', properties: ['openFile'], filters: [{ name: 'Sertifika (CER, CRT, PEM)', extensions: ['cer', 'crt', 'pem', 'der'] }] })
  if (r.canceled) return trustedList()
  const c = await runSigner<TrustedCert & { der: Uint8Array }>('certificate', [await readFile(r.filePaths[0])])
  const { response } = await dialog.showMessageBox(win!, { type: 'warning', message: `“${c.name}” sertifikasına güvenilsin mi?`, buttons: ['Güven', 'Vazgeç'], defaultId: 1, cancelId: 1, noLink: true,
    detail: `Bu sertifikayla ya da onun verdiği sertifikalarla atılan imzalar bundan sonra tanınan kurum olarak görünür.\n\nVeren: ${c.issuer}\nParmak izi (SHA-256): ${c.id}\n\nParmak izini sertifika sahibinden ayrı bir yolla doğrula.` })
  if (response === 0) { store.setTrusted([...store.trusted.filter((t) => t.id !== c.id), { id: c.id, name: c.name, issuer: c.issuer, validTo: c.validTo, der: Buffer.from(c.der).toString('base64') }]); applyTrust() }
  return trustedList()
})
handle('doc:signatures', (id: string, mode: RevocationMode) => {
  if (!['offline', 'auto', 'force'].includes(mode)) throw new Error('Geçersiz işlem.')
  return need(id).signatures(mode)
})
handle('doc:sign', async (id: string, r: SignRequest) => {
  const file = r.source.kind === 'file' ? certFiles.get(r.source.token) : null
  if (file === undefined) throw new Error('Sertifika dosyasını yeniden seç.')
  const state = await need(id).sign(r, file)
  certFiles.clear()
  return state
})
handle('doc:saveSigned', (id: string) => {
  const doc = need(id)
  const from = doc.path ?? safeFileName(doc.name)
  return save(doc, true, `${from.replace(/\.pdf$/i, '')}-imzali.pdf`)
})
handle('update:check', checkForUpdates)
handle('update:install', async () => {
  if (!await closeAll()) return false
  quitting = true
  if (await installUpdate()) return true
  quitting = false
  throw new Error('Kurulum dosyası açılamadı. Güncellemeyi yeniden denetle.')
})

if (TEST) Object.assign(globalThis, { medpdfTest: { docs, preparePrint, printWithPreview } })
