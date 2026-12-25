/** Sayfa çizimlerinin sırası. Motora belge başına tek çizim gönderilir; düzenleme en çok bir çizim bekler, vazgeçilen çizim hiç gönderilmez. */
import type { Bitmap } from '../shared/types'

interface Job { rank(): number; run(): Promise<void> }
const lines = new Map<string, { busy: boolean; jobs: Job[] }>()

function next(id: string): void {
  const line = lines.get(id)
  if (!line || line.busy) return
  if (!line.jobs.length) { lines.delete(id); return }
  // Öncelik, sıra gelince hesaplanır: bu arada kaydırılmış olabilir.
  const ranks = line.jobs.map((j) => j.rank())
  const [job] = line.jobs.splice(ranks.indexOf(Math.min(...ranks)), 1)
  line.busy = true
  void job.run().finally(() => { line.busy = false; next(id) })
}

/** Küçük `rank` önce çizilir: 0 ekrandaki sayfa, 1 komşusu, 2 küçük resim. Dönen işlev çizimden vazgeçer. */
export function draw(id: string, page: number, scale: number, rank: () => number, done: (b: Bitmap) => void, failed: (e: Error) => void = () => undefined, crisp = false): () => void {
  let live = true
  const job: Job = { rank, run: () => window.medpdf.render(id, page, scale, crisp).then((b) => { if (live) done(b) }, (e: Error) => { if (live) failed(e) }) }
  const line = lines.get(id) ?? { busy: false, jobs: [] }
  lines.set(id, line)
  line.jobs.push(job)
  next(id)
  return () => { live = false; const i = line.jobs.indexOf(job); if (i >= 0) line.jobs.splice(i, 1) }
}
export const onScreen = (el: HTMLElement | null): number => { const r = el?.getBoundingClientRect(); return r && r.bottom > 0 && r.top < innerHeight ? 0 : 1 }
