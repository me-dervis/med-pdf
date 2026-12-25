import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { RecoveryItem } from '../shared/types'
import { writeAtomic } from './files'

const ID = /^[0-9a-f-]{36}$/

/** Kaydedilmemiş değişikliklerin diskteki kopyaları. Belge kaydedilince ya da kapatılınca silinir. */
export class RecoveryStore {
  constructor(private dir: string) {}

  private file(id: string, ext: string): string {
    if (!ID.test(id)) throw new Error('Geçersiz kurtarma kimliği')
    return join(this.dir, `${id}.${ext}`)
  }

  async write(item: RecoveryItem, bytes: Uint8Array): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    await writeAtomic(this.file(item.id, 'pdf'), bytes)
    await writeAtomic(this.file(item.id, 'json'), Buffer.from(JSON.stringify(item)))
  }

  async list(): Promise<RecoveryItem[]> {
    const names = await readdir(this.dir).catch(() => [] as string[])
    const items: RecoveryItem[] = []
    for (const n of names.filter((f) => f.endsWith('.json'))) {
      try {
        const item = JSON.parse(await readFile(join(this.dir, n), 'utf8')) as RecoveryItem
        if (ID.test(item.id) && names.includes(`${item.id}.pdf`)) items.push(item)
      } catch { /* yarım kalmış kayıt: yok say */ }
    }
    return items.sort((a, b) => b.savedAt - a.savedAt)
  }

  read(id: string): Promise<Uint8Array> { return readFile(this.file(id, 'pdf')) }

  async remove(id: string): Promise<void> {
    await rm(this.file(id, 'json'), { force: true })
    await rm(this.file(id, 'pdf'), { force: true })
  }
}
