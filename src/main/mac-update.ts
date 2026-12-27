/** Mac'te kendiliğinden kurulum Apple sertifikası ister. Sertifikasız sürümde kurulum dosyası indirilir, denetlenir ve açılır; kullanıcı simgeyi Uygulamalar'a sürükler. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readdir, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'

export interface Offered { url: string; sha512: string; size?: number }

/** Bu işlemcinin kurulum dosyası. Dosya adı adres ya da klasör içeremez. */
export function pickDmg(files: Offered[], arm: boolean): Offered | null {
  const list = files.filter((f) => /^[\w.-]+\.dmg$/i.test(f.url) && f.sha512)
  return list.find((f) => /arm64/i.test(f.url) === arm) ?? null
}
/** app-update.yml içindeki GitHub deposu. */
export function repository(yml: string): string | null {
  const read = (key: string): string | undefined => new RegExp(`^${key}:\\s*['"]?([\\w.-]+)['"]?\\s*$`, 'm').exec(yml)?.[1]
  const [owner, repo] = [read('owner'), read('repo')]
  return owner && repo ? `${owner}/${repo}` : null
}
export const dmgUrl = (repo: string, version: string, file: string): string => `https://github.com/${repo}/releases/download/v${encodeURIComponent(version)}/${encodeURIComponent(file)}`

async function sum(path: string): Promise<string> {
  const h = createHash('sha512')
  for await (const part of createReadStream(path)) h.update(part as Buffer)
  return h.digest('base64')
}
/** Dosyayı indirir; özeti yayımlananla aynı değilse atar. Daha önce inmiş sağlam dosya yeniden indirilmez, eski sürümlerinki silinir. */
export async function fetchDmg(o: { dir: string; file: Offered; url: string; fetch(url: string): Promise<Response>; percent(n: number): void }): Promise<string> {
  await mkdir(o.dir, { recursive: true })
  const target = join(o.dir, basename(o.file.url))
  for (const name of await readdir(o.dir)) if (name !== basename(target)) await rm(join(o.dir, name), { force: true, recursive: true }).catch(() => undefined)
  if (await sum(target).catch(() => '') === o.file.sha512) return target
  const r = await o.fetch(o.url)
  if (!r.ok || !r.body) throw new Error(`İndirme yanıtı ${r.status}`)
  const size = o.file.size ?? Number(r.headers.get('content-length'))
  const part = `${target}.part`
  const h = createHash('sha512')
  const out = await open(part, 'w')
  let [done, shown] = [0, -1]
  try {
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      h.update(chunk)
      await out.writeFile(chunk)
      done += chunk.length
      if (o.file.size && done > o.file.size) break
      const n = size ? Math.min(100, Math.floor((done / size) * 100)) : 0
      if (n !== shown) o.percent(shown = n)
    }
  } catch (e) { await out.close(); await rm(part, { force: true }); throw e }
  await out.close()
  if (h.digest('base64') !== o.file.sha512) { await rm(part, { force: true }); throw new Error('İnen dosya bozuk') }
  await rename(part, target)
  return target
}
