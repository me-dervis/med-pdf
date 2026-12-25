import { useState } from 'react'
import { TOOLS, type ToolSpec } from '../shared/tools'
import { Icon } from './icons'
import { findTools, ToolIcon } from './ToolGrid'

/** Belge açıkken en çok kullanılan araçlar; gerisi aramayla ya da "Bütün araçlar" ile bulunur. */
const COMMON = ['edit', 'sign', 'export', 'merge', 'split', 'extract', 'ocr', 'protect', 'redactRect', 'shrink', 'headfoot', 'watermark', 'addField', 'compare', 'measure', 'imagesToPdf']

export function ToolList({ favourites, onPick, onAll }: { favourites: string[]; onPick(t: ToolSpec): void; onAll(): void }) {
  const [q, setQ] = useState('')
  const by = (ids: string[]): ToolSpec[] => ids.map((id) => TOOLS.find((t) => t.id === id)).filter((t) => !!t)
  const rows = (list: ToolSpec[]): React.ReactNode => <ul className="tool-rows">{list.map((t) => <li key={t.id}><button type="button" title={t.hint} onClick={() => onPick(t)}><ToolIcon tool={t} />{t.name}</button></li>)}</ul>
  const mine = favourites.filter((id) => !COMMON.slice(0, 2).includes(id))
  const found = q.trim() ? findTools(q) : null
  return (
    <div className="tool-side">
      <label className="tool-find"><Icon name="search" /><input type="search" placeholder="Araç ara" aria-label="Araç ara" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      <div className="edit-scroll">
        {found ? found.length ? rows(found) : <p className="empty">Bu adla bir araç yok.</p> : <>
          {mine.length > 0 && <><h3>Sık kullanılanlar</h3>{rows(by(mine))}<h3>Araçlar</h3></>}
          {rows(by(COMMON.filter((id) => !mine.includes(id))))}
          <button type="button" className="all-tools" onClick={onAll}>Bütün araçlar</button></>}
      </div>
    </div>
  )
}
