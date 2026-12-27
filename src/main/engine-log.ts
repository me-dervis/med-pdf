import { app } from 'electron'
import { appendFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Motorun durma nedeni bu bilgisayardaki bir dosyaya yazılır: belge adı ve içeriği yazılmaz, hiçbir yere gönderilmez. */
export async function logEngine(entry: { why: string; exit: number | null; op: string; documentMB: number }): Promise<void> {
  try {
    const file = join(app.getPath('userData'), 'motor-gunlugu.txt')
    const line = `${JSON.stringify({ time: new Date().toISOString(), version: app.getVersion(), platform: `${process.platform} ${process.arch}`, ...entry })}\n`
    const size = await stat(file).then((s) => s.size, () => 0)
    await (size > 100_000 ? writeFile(file, line) : appendFile(file, line))
  } catch { /* günlük yazılamaması işi durdurmaz */ }
}
