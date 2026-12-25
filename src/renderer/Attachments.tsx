import type { Attachment } from '../shared/types'
import { Icon, Tool } from './icons'

const size = (n: number): string =>
  n < 1024 ? `${n} bayt` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toLocaleString('tr', { maximumFractionDigits: 1 })} MB`

export function Attachments({ items, busy, onOpen, onSave, onRemove, onAdd }: {
  items: Attachment[]; busy: boolean
  onOpen(a: Attachment): void; onSave(a: Attachment): void; onRemove(a: Attachment): void; onAdd(): void
}) {
  return (
    <aside className="attachments" aria-label="Ekler">
      <h2>Ekler</h2>
      {items.length === 0 && <p className="empty">Bu belgeye iliştirilmiş dosya yok.</p>}
      <ul>
        {items.map((a) => (
          <li key={a.key} className="slip">
            <button className="slip-main" onClick={() => onOpen(a)} title={a.name}
              aria-label={`${a.name} ekini aç, ${size(a.size)}`}>
              <Icon name="clip" />
              <span className="slip-name">{a.name}</span>
              <span className="slip-meta">{size(a.size)}{a.page !== null && `, sayfa ${a.page + 1}`}</span>
            </button>
            <Tool icon="download" label={`${a.name} ekini kaydet`} onClick={() => onSave(a)} />
            {a.page === null && <Tool icon="trash" label={`${a.name} ekini belgeden sil`} disabled={busy} onClick={() => onRemove(a)} />}
          </li>
        ))}
      </ul>
      <button className="button" disabled={busy} onClick={onAdd}>Dosya iliştir</button>
    </aside>
  )
}
