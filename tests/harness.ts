import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import { afterEach, beforeEach } from 'vitest'
import { defaults, TOOLS, type ToolResult, type Values } from '../src/shared/tools'

export const shots = 'test-results'
export let dir: string
export let app: ElectronApplication
export let page: Page

export async function launch(...files: string[]): Promise<void> {
  // MEDPDF_EXE: kurulumla gelen gerçek program (MEDPDF_DENEME=1 ile paketlenmiş olmalı).
  // Paketlenmiş programda test kipi kapalıdır; gerçek kullanıcı klasörüne dokunmasın diye profil burada verilir.
  const exe = process.env.MEDPDF_EXE
  app = await _electron.launch({ ...(exe && { executablePath: exe }), args: exe ? [`--user-data-dir=${join(dir, 'user')}`, ...files] : [process.env.MEDPDF_APP ?? '.', ...files], env: { ...process.env, MEDPDF_TEST_DIR: join(dir, 'user') } as Record<string, string> })
  mainPid = await app.evaluate(() => process.pid)
  page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  // Testler sayfa listesiyle çalışır; yan panel varsayılan olarak araçlarla açılır.
  await page.evaluate(() => { localStorage.setItem('medpdf-yan-panel', 'pages'); [...document.querySelectorAll<HTMLElement>('.sidebar [role=tab]')].find((t) => t.textContent === 'Sayfalar')?.click() })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive())
}
let mainPid = 0
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
/** Elektrik kesintisi gibi: `app.process()` Windows'ta sarmalayıcıyı verdiği için gerçek ana süreç öldürülür. */
export async function killApp(): Promise<void> {
  if (!mainPid) return
  if (alive(mainPid)) process.kill(mainPid, 'SIGKILL')
  for (let i = 0; i < 100 && alive(mainPid); i++) await new Promise((r) => setTimeout(r, 50))
  if (alive(mainPid)) throw new Error('Uygulama süreci kapanmadı')
  mainPid = 0
}
/** Yerel pencereler otomatik testte açılamaz; yanıtları önceden verilir. */
export const answers = (o: { save?: string; open?: string; box?: number }): Promise<void> => app.evaluate(({ dialog }, a) => {
  dialog.showSaveDialog = (async () => ({ canceled: !a.save, filePath: a.save })) as never
  dialog.showOpenDialog = (async () => ({ canceled: !a.open, filePaths: a.open ? [a.open] : [] })) as never
  dialog.showMessageBox = (async () => ({ response: a.box ?? 0 })) as never
}, o)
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
