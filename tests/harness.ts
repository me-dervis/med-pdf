import { readFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type ChildProcess, spawn } from 'node:child_process'
import { createServer, type Server } from 'node:net'
import { type Browser, type BrowserContext, chromium, type Page, webkit } from 'playwright'
import { afterEach, beforeEach } from 'vitest'
import { defaults, TOOLS, type ToolResult, type Values } from '../src/shared/tools'

export const shots = 'test-results'
export let dir: string
export let page: Page
let browser: Browser | null = null, proc: ChildProcess | null = null, asker: Server | null = null
/** Sorulan sorular ve açılan dosyalar; yanıtları `answers` ile önceden verilir. */
export let asked: { kind: string; args: Record<string, unknown> }[] = []
type Reply = { save?: string; open?: string; box?: number | ((n: number) => number) }
let reply: Reply = {}, boxes = 0

/** Mac ve Linux'ta uygulamanın kendi web görünümüne test aracı bağlanamaz: arayüz Playwright'ın WebKit'inde, geri kalan her şey uygulamanın kendi sürecinde çalışır (uyg/pencere/src/deneme.rs). */
export const BRIDGE = process.platform !== 'win32' || !!process.env.MEDPDF_KOPRU
let context: BrowserContext | null = null
/** Aynı dosyadaki açılışlar aynı noktayı kullanır; tarayıcı deposu adrese bağlıdır. */
let port = '0'
const REL = 'MED-PDF-DENEME/kaynak/hedef-pencere/x86_64-pc-windows-gnullvm/release'
/** MEDPDF_EXE: `sinama` özelliğiyle derlenmiş pencere; motoru ve kitaplığı ortam değişkeniyle verilir. */
const EXE = process.env.MEDPDF_EXE ?? join(process.cwd(), '..', REL, 'med-pdf.exe')

export async function launch(...files: string[]): Promise<void> {
  asked = []; reply = {}; boxes = 0
  asker = createServer((c) => {
    let text = ''
    c.on('error', () => {})
    c.on('data', (d) => {
      text += d
      if (!text.includes('\n')) return
      const q = JSON.parse(text) as (typeof asked)[number]
      asked.push(q)
      const a = q.kind === 'box' ? typeof reply.box === 'function' ? reply.box(++boxes) : reply.box ?? 0 : q.kind === 'save' ? [reply.save].filter(Boolean) : q.kind === 'open' ? [reply.open].filter(Boolean) : q.kind === 'clipboard' ? '' : true
      c.end(`${JSON.stringify(a)}\n`)
    })
  }).listen(0, '127.0.0.1')
  await new Promise((r) => asker!.once('listening', r))
  const errors: string[] = []
  const start = (env: Record<string, string>): void => {
    proc = spawn(EXE, files, { env: { ...process.env, MEDPDF_TEST_DIR: join(dir, 'user'), MEDPDF_TEST_SORU: String((asker!.address() as { port: number }).port), ...env }, stdio: ['ignore', 'ignore', 'pipe'] })
    proc.stderr!.on('data', (d) => errors.push(String(d)))
  }
  const waiting = async (i: number): Promise<void> => {
    if (i > 150 || proc!.exitCode !== null || proc!.signalCode) throw new Error(`Pencere açılmadı (${proc!.exitCode ?? proc!.signalCode}): ${errors.join('')}`)
    await new Promise((r) => setTimeout(r, 100))
  }
  if (BRIDGE) {
    const told = join(dir, 'kopru.txt')
    await rm(told, { force: true })
    start({ MEDPDF_TEST_KOPRU: told, MEDPDF_TEST_YUZ: '1', MEDPDF_TEST_PORT: port })
    for (let i = 0; ; i++) { port = await readFile(told, 'utf8').catch(() => '') || port; if (port !== '0' && await fetch(`http://127.0.0.1:${port}/betik`).then((r) => r.ok, () => false)) break; await waiting(i) }
    const root = `http://127.0.0.1:${port}`
    context = await webkit.launchPersistentContext(join(dir, 'user', 'test-tarayici'), { viewport: { width: 1280, height: 860 }, locale: 'tr-TR' })
    await context.addInitScript(`if (window.top === window && location.origin === ${JSON.stringify(root)}) {
      window.__TAURI_INTERNALS__ = { invoke: async (c, body, o) => (await fetch('/cagir', { method: 'POST', body, headers: o.headers })).arrayBuffer() };
      ${await (await fetch(`${root}/betik`)).text()}
      new EventSource('/olay').onmessage = (e) => { const [k, v] = JSON.parse(e.data); k === 'deneme:blur' ? document.activeElement?.blur() : window.__medpdfOlay(k, v) }
    }`)
    page = context.pages()[0] ?? await context.newPage()
    // Mac'te bu kısayollar sistem menüsünden komut olarak gelir; yazı kutusunda da Control yerine Command kullanılır.
    if (process.platform === 'darwin') {
      const menu: Record<string, string> = { o: 'open', w: 'close', f: 'find', k: 'preferences' }, press = page.keyboard.press.bind(page.keyboard)
      page.keyboard.press = async (key, o) => { const c = /^Control\+(.+)$/.exec(key)?.[1]; if (c && menu[c]) await host('send', 'command', menu[c]); else await press(c === 'End' ? 'Meta+ArrowDown' : c ? `Meta+${c}` : key, o) }
    }
    await page.goto(root)
  } else {
    // Boş noktayı WebView2 seçer ve bu dosyaya yazar; önceden seçilen nokta aynı anda koşan başka bir teste gidebilir.
    const chosen = join(dir, 'user', 'webview', 'EBWebView', 'DevToolsActivePort')
    await rm(chosen, { force: true })
    start({ MEDPDF_TEST_PORT: '0' })
    for (let i = 0; ; i++) {
      try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${(await readFile(chosen, 'utf8')).split('\n')[0].trim()}`); if (browser.contexts()[0]?.pages().length) break; await browser.close() } catch { /* henüz açılmadı */ }
      await waiting(i)
    }
    page = browser.contexts()[0].pages()[0]
  }
  page.setDefaultTimeout(8000)
  await page.locator('.app').waitFor()
  // Testler sayfa listesiyle çalışır; yan panel varsayılan olarak araçlarla açılır.
  await page.evaluate(() => { localStorage.setItem('medpdf-yan-panel', 'pages'); [...document.querySelectorAll<HTMLElement>('.sidebar [role=tab]')].find((t) => t.textContent === 'Sayfalar')?.click() })
}
/** Uygulamayı kendi web görünümüyle açar (test tarayıcısı yok) ve onun içinde betik çalıştıran işlevi verir. */
export async function launchOwn(...files: string[]): Promise<(js: string) => Promise<unknown>> {
  const told = join(dir, 'kopru.txt'), errors: string[] = []
  proc = spawn(EXE, files, { env: { ...process.env, MEDPDF_TEST_DIR: join(dir, 'user'), MEDPDF_TEST_KOPRU: told, MEDPDF_TEST_PORT: '0' }, stdio: ['ignore', 'ignore', 'pipe'] })
  proc.stderr!.on('data', (d) => errors.push(String(d)))
  const run = async (js: string): Promise<unknown> => {
    const text = Buffer.from(JSON.stringify([js])), body = Buffer.concat([Buffer.alloc(8), text])
    body.writeUInt32LE(text.length, 0)
    const b = Buffer.from(await (await fetch(`http://127.0.0.1:${await readFile(told, 'utf8')}/cagir`, { method: 'POST', body, headers: { kanal: 'deneme:calistir' } })).arrayBuffer())
    const out = JSON.parse(b.subarray(8, 8 + b.readUInt32LE(0)).toString())
    if (out.error) throw new Error(out.error)
    const r = JSON.parse(out.value)
    if (r.error) throw new Error(r.error)
    return r.value
  }
  for (let i = 0; ; i++) {
    if (await run('!!document.querySelector(".app")').catch(() => false)) return run
    if (i > 60 || proc.exitCode !== null) throw new Error(`Pencere açılmadı (${proc.exitCode}): ${errors.join('')}`)
    await new Promise((r) => setTimeout(r, 250))
  }
}
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
/** Elektrik kesintisi gibi: ana süreç bir anda öldürülür. */
export async function killApp(): Promise<void> {
  const pid = proc?.pid
  if (pid) {
    if (alive(pid)) process.kill(pid, 'SIGKILL')
    for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50))
    if (alive(pid)) throw new Error('Uygulama süreci kapanmadı')
  }
  proc = null
  await browser?.close().catch(() => {})
  browser = null
  await context?.close().catch(() => {})
  context = null
  asker?.close()
}
/** Pencerenin test tutamağı (uyg/pencere/src/deneme.rs). */
export const host = async <T = unknown>(op: string, ...args: unknown[]): Promise<T> => BRIDGE && op === 'size' ? await page.setViewportSize({ width: args[0] as number, height: args[1] as number }) as T : page.evaluate(([op, args]) => (window as never as { __medpdfCagir(c: string, ...a: unknown[]): Promise<unknown> }).__medpdfCagir(`deneme:${op}`, ...args as unknown[]), [op, args] as const) as Promise<T>
export const pages = (): Page[] => (context ? [context] : browser!.contexts()).flatMap((c) => c.pages())
/** Yerel pencereler otomatik testte açılamaz; yanıtları önceden verilir. */
export const answers = async (o: Reply): Promise<void> => { reply = o; boxes = 0 }
export const file = async (name: string, bytes: Uint8Array): Promise<string> => { const p = join(dir, name); await writeFile(p, bytes); return p }
export const button = (name: string | RegExp, exact = false) => page.getByRole('button', { name, exact })
export const drawn = (n: number): Promise<unknown> => page.waitForFunction((i) => {
  const c = document.querySelector<HTMLCanvasElement>(`[data-page="${i}"] canvas`)
  if (!c || c.width <= 300) return false
  return c.getContext('2d')!.getImageData(0, 0, c.width, c.height / 4).data.some((v, k) => k % 4 === 0 && v < 90)
}, n)

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'medpdf-test-')); await mkdir(shots, { recursive: true }) })
afterEach(async () => {
  await killApp()
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})
/** Aracı, penceresini atlayıp gerçek süreçlerle çalıştırır. Dönen belge sekmeye eklenmez; durumu sonuçtan okunur. */
export async function tool(id: string, doc: string | null, values: Record<string, unknown> = {}, rect?: { x: number; y: number; w: number; h: number }, at = 0) {
  return page.evaluate(([id, doc, values, rect, at]) => (window as never as { medpdf: { tool(...a: unknown[]): Promise<unknown> } }).medpdf.tool(id, doc, { values, page: at, rect }),
    [id, doc, values, rect, at] as const) as Promise<ToolResult | null>
}
/** Dosyayı açar ve kimliğini verir. */
export const openDoc = (path: string): Promise<string> => page.evaluate(async (p) => ((await (window as never as { medpdf: { openPaths(p: string[]): Promise<{ doc: { id: string } }[]> } }).medpdf.openPaths([p]))[0].doc.id), path)
export const values = (id: string, over: Values = {}): Values => ({ ...defaults(TOOLS.find((t) => t.id === id)!), ...over })
