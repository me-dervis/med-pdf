/** Notları, form verisini ve klasör aramasını ilgilendiren araçlar. */
import { app, clipboard, ClipboardItem } from 'electron'
import { readFile, rm } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { Bitmap, NoteItem, NoteKind } from '../../shared/types'
import type { FieldValue } from '../../worker/fdf'
import type { FolderResult } from '../../worker/folder-search'
import { png } from '../../worker/layout'
import { writeAtomic } from '../files'
import type { Context, Handler } from './context'

const NAMES: Record<NoteKind, string> = { highlight: 'Vurgu', underline: 'Altı çizili', strikeout: 'Üstü çizili', ink: 'Çizim', comment: 'Not', text: 'Metin', stamp: 'Damga', shape: 'Şekil', caret: 'Eklenecek metin', file: 'Ekli dosya', tick: 'İşaret' }
const FORMS = { fdf: 'FDF', xfdf: 'XFDF', csv: 'CSV', json: 'JSON' } as const
const indexDir = (): string => join(app.getPath('userData'), 'arama-dizini')
const day = (t: string): string => { const m = /^D:(\d{4})(\d\d)(\d\d)/.exec(t); return m ? `${m[3]}.${m[2]}.${m[1]}` : '' }

async function save(c: Context, ext: string, label: string, bytes: Uint8Array, message: string): Promise<{ message: string } | null> {
  const path = await c.saveAs(`${c.base}.${ext}`, label, ext)
  if (!path) return null
  await writeAtomic(path, bytes)
  return { message: `${message}: ${basename(path)}` }
}
export function summary(name: string, notes: NoteItem[]): string {
  const lines = [`Not özeti: ${name}`, `${notes.length} not`, '']
  const line = (n: NoteItem, deep: number): void => {
    const about = [n.author, day(n.time)].filter(Boolean).join(', ')
    lines.push(`${'    '.repeat(deep)}${deep ? 'Yanıt' : NAMES[n.kind]}${about ? ` (${about})` : ''}${n.text ? `: ${n.text.replace(/\n/g, `\n${'    '.repeat(deep + 1)}`)}` : ''}`)
    for (const r of notes) if (r.page === n.page && r.replyTo === n.index && deep < 8) line(r, deep + 1)
  }
  let page = -1
  for (const n of notes) {
    if (n.replyTo !== null) continue
    if (n.page !== page) { if (page >= 0) lines.push(''); page = n.page; lines.push(`Sayfa ${page + 1}`) }
    line(n, 0)
  }
  return lines.join('\n')
}

export const commentTools: Record<string, Handler> = {
  async exportNotes(c) {
    const kind = c.str('format') as 'fdf' | 'xfdf'
    const { bytes, count } = await c.work<{ bytes: Uint8Array; count: number }>('exportNotes', c.plain(), kind, c.doc.name)
    return save(c, kind, FORMS[kind], bytes, `${count} not kaydedildi`)
  },
  async importNotes(c) {
    const data = await readFile(c.files()[0])
    let told = ''
    const r = await c.replace(async () => {
      const r = await c.work<{ bytes: Uint8Array; added: number; skipped: number }>('importNotes', c.plain(), data)
      told = `${r.added} not eklendi${r.skipped ? `, ${r.skipped} not atlandı` : ''}`
      return r.bytes
    })
    return r && { ...r, message: told }
  },
  async noteSummary(c) {
    const notes = await c.doc.notes()
    if (!notes.length) throw new Error('Bu belgede not yok.')
    return c.open(`${c.base} notları.pdf`, await c.work('textToPdf', summary(c.doc.name, notes)))
  },
  async snapshot(c) {
    const scale = Math.min(c.num('dpi') / 72, 5000 / Math.max(c.sizes[c.page].width, c.sizes[c.page].height))
    const b = await c.doc.engine.call<Bitmap>('render', c.page, scale)
    const { rect } = c
    const [x, y] = [Math.max(0, Math.round(rect.x * scale)), Math.max(0, Math.round(rect.y * scale))]
    const [w, h] = [Math.min(b.width - x, Math.round(rect.w * scale)), Math.min(b.height - y, Math.round(rect.h * scale))]
    if (w < 2 || h < 2) throw new Error('Seçilen alan çok küçük.')
    const px = new Uint8Array(w * h * 4)
    for (let i = 0; i < h; i++) px.set(b.data.subarray(((y + i) * b.width + x) * 4, ((y + i) * b.width + x + w) * 4), i * w * 4)
    const image = png(w, h, px)
    if (c.str('to') === 'file') return save(c, 'png', 'PNG görüntüsü', image, 'Görüntü kaydedildi')
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([image as Uint8Array<ArrayBuffer>], { type: 'image/png' }) })])
    return { message: 'Görüntü panoya kopyalandı' }
  },
  async folderSearch(c) {
    const folder = await c.folder('Aranacak klasörü seç')
    if (!folder) return null
    const o = { matchCase: c.on('matchCase'), accents: c.on('accents'), word: c.on('word'), near: c.on('near') }
    const r = await c.work<FolderResult>('searchFolder', folder, c.str('query'), o, c.on('deep'), c.on('keep') ? indexDir() : null)
    const inFiles = new Set(r.hits.map((h) => h.file)).size
    return { report: { title: r.hits.length ? `“${c.str('query')}”: ${inFiles} belgede ${r.hits.length} sonuç` : `“${c.str('query')}” bulunamadı`, lines: [
      { text: `${r.files} PDF arandı${r.more ? '. Sonuç çok fazla; yalnızca ilk bölümü gösteriliyor' : ''}`, state: 'info' as const },
      ...r.hits.map((h) => ({ text: h.text, page: h.page, file: h.file, name: h.name })),
      ...(r.unread.length ? [{ text: `Açılamayan ya da parolalı ${r.unread.length} dosya aranmadı: ${r.unread.slice(0, 20).join(', ')}${r.unread.length > 20 ? '…' : ''}`, state: 'bad' as const }] : [])] } }
  },
  async clearIndex() {
    await rm(indexDir(), { recursive: true, force: true })
    return { message: 'Arama dizini silindi' }
  },
  async exportForm(c) {
    const kind = c.str('format') as keyof typeof FORMS
    const { bytes, count } = await c.work<{ bytes: Uint8Array; count: number }>('exportForm', c.plain(), kind, c.doc.name)
    return save(c, kind, FORMS[kind], bytes, `${count} alan kaydedildi`)
  },
  async importForm(c) {
    const path = c.files()[0]
    const values = await c.work<FieldValue[]>('readForm', await readFile(path), extname(path).slice(1).toLowerCase(), c.num('row'))
    const names = new Set((await c.work<FieldValue[]>('formValues', c.plain())).map((f) => f.name))
    const known = values.filter((v) => names.has(v.name)).length
    return c.edit({ type: 'formData', values }, `Dosyadaki ${values.length} değerden ${known} tanesi bu formdaki alanlarla eşleşti`)
  }
}
