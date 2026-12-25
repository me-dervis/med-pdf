/** Bir klasördeki bütün PDF'lerin içinde arar. İstenirse belgelerin yazısı saklanır ve sonraki aramalar hızlanır. */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { findAll, snippet, type FindOptions } from '../shared/match'
import { using, type Env } from './jobs'

const MAX_FILES = 5000
const MAX_HITS = 1000
const MAX_SIZE = 500 * 1024 * 1024
export interface FolderHit { file: string; name: string; page: number; text: string }
export interface FolderResult { hits: FolderHit[]; files: number; unread: string[]; more: boolean }
interface Kept { time: number; size: number; pages: string[] }

export async function pdfsIn(folder: string, deep: boolean): Promise<string[]> {
  const out: string[] = []
  const go = async (dir: string, depth: number): Promise<void> => {
    let list
    try { list = await readdir(dir, { withFileTypes: true }) } catch { return }
    list.sort((a, b) => a.name.localeCompare(b.name, 'tr', { numeric: true }))
    for (const e of list) {
      if (out.length >= MAX_FILES) return
      if (e.isFile() && /\.pdf$/i.test(e.name)) out.push(join(dir, e.name))
      else if (e.isDirectory() && deep && depth < 20) await go(join(dir, e.name), depth + 1)
    }
  }
  await go(folder, 0)
  return out
}

async function textsOf({ m }: Env, file: string, cache: string | null): Promise<string[]> {
  const s = await stat(file)
  if (s.size > MAX_SIZE) throw new Error('Dosya çok büyük.')
  const kept = cache && join(cache, `${createHash('sha256').update(file).digest('hex')}.json.gz`)
  if (kept) {
    try {
      const k = JSON.parse(gunzipSync(await readFile(kept)).toString()) as Kept
      if (k.time === s.mtimeMs && k.size === s.size) return k.pages
    } catch { /* yok ya da bozuk: yeniden okunur */ }
  }
  const pages = await using(m, await readFile(file), '', (d) => Array.from({ length: d.pageCount }, (_, i) => { try { return d.pageText(i) } catch { return '' } }))
  if (kept) { await mkdir(cache, { recursive: true }); await writeFile(kept, gzipSync(JSON.stringify({ time: s.mtimeMs, size: s.size, pages } satisfies Kept))) }
  return pages
}

export async function searchFolder(env: Env, folder: string, query: string, o: FindOptions, deep: boolean, cache: string | null): Promise<FolderResult> {
  const files = await pdfsIn(folder, deep)
  const r: FolderResult = { hits: [], files: files.length, unread: [], more: files.length >= MAX_FILES }
  for (const [i, file] of files.entries()) {
    const name = relative(folder, file)
    env.progress(name, (100 * i) / files.length)
    let pages: string[]
    try { pages = await textsOf(env, file, cache) } catch { r.unread.push(name); continue }
    for (const [page, text] of pages.entries()) for (const h of findAll(text, query, o, 20)) {
      if (r.hits.length >= MAX_HITS) { r.more = true; return r }
      r.hits.push({ file, name, page, text: snippet(text, h) })
    }
  }
  return r
}
