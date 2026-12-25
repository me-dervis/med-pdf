import { useContext, useEffect, useState } from 'react'
import type { Align, BlockChange, Edit } from '../shared/types'
import { TOOLS, type ToolSpec } from '../shared/tools'
import { EditContext, type Patch } from './Editing'
import { Icon, Tool, type IconName } from './icons'
import { ToolIcon } from './ToolGrid'

const ALIGNS: [Align, IconName, string][] = [['left', 'alignLeft', 'Sola yasla'], ['center', 'alignCenter', 'Ortala'], ['right', 'alignRight', 'Sağa yasla'], ['justify', 'alignBoth', 'İki yana yasla']]
const ADD = ['image', 'link', 'headfoot', 'watermark', 'background', 'barcode', 'addField']
const PAGE = ['blank', 'cropRect', 'extract']

/** Düzenleme kipinin sol paneli: ekle, yazıyı biçimle, resmi düzenle, sayfayı düzenle. */
export function EditPanel({ page, count, busy, onClose, onTool, onEdit, onReplace }: { page: number; count: number; busy: boolean; onClose(): void; onTool(t: ToolSpec): void; onEdit(e: Edit): void; onReplace(): void }) {
  const s = useContext(EditContext)!
  const { look, picked, writer } = s
  const style = (p: Patch): void => writer.current?.style(p)
  const object = picked && (picked.block.kind === 'image' || picked.block.angle !== 0) ? picked : null
  const act = (change: BlockChange): void => { if (object) void s.send({ type: 'block', page: object.page, block: object.block.index, guard: object.block.guard, change }) }
  const rows = (ids: string[]): React.ReactNode => ids.map((id) => TOOLS.find((t) => t.id === id)!).map((t) => <li key={t.id}><button type="button" title={t.hint} onClick={() => onTool(t)}><ToolIcon tool={t} />{t.name}</button></li>)
  const families = [...new Set([...s.families, ...(look?.family ? [look.family] : [])])]
  return (
    <aside className="sidebar edit-panel" aria-label="Düzenleme paneli">
      <header><h2>Düzenle</h2><button type="button" className="button primary" onClick={onClose}>Bitti</button></header>
      <div className="edit-scroll">
        <section><h3>İçerik ekle</h3><ul className="tool-rows">
          <li><button type="button" aria-pressed={s.adding} onClick={() => { void (writer.current?.commit() ?? Promise.resolve(true)).then((ok) => { if (ok) { s.pick(null); s.setAdding(!s.adding) } }) }}><span className="tool-icon violet"><Icon name="textBox" /></span>Metin</button></li>
          {rows(ADD)}</ul>
        {s.adding && <p className="hint" role="status">Sayfada yazmak istediğin yere tıkla</p>}</section>
        <section aria-label="Yazı biçimi"><h3>Yazı biçimi</h3>
          <fieldset disabled={!look} className="edit-format">
            <select aria-label="Yazı tipi" value={look?.family ?? ''} onChange={(e) => style({ family: e.target.value })}>
              <option value="">{picked?.block.fonts[0] ? `Belgedeki (${clean(picked.block.fonts[0])})` : 'Belgedeki yazı tipi'}</option>
              {families.map((f) => <option key={f} style={{ fontFamily: `"${f}"` }}>{f}</option>)}
            </select>
            <div className="edit-row"><NumberBox label="Yazı boyutu" value={look?.size ?? 12} min={2} max={400} step={1} onChange={(size) => style({ size })} />
              <input type="color" aria-label="Yazı rengi" title="Yazı rengi" value={look?.color ?? '#000000'} onChange={(e) => style({ color: e.target.value })} />
              <Tool icon="bold" label="Kalın (Ctrl+B)" active={!!look?.bold} disabled={!look} onClick={() => style({ bold: !look?.bold })} />
              <Tool icon="italic" label="Eğik (Ctrl+I)" active={!!look?.italic} disabled={!look} onClick={() => style({ italic: !look?.italic })} /></div>
            <div className="edit-row">{ALIGNS.map(([a, icon, name]) => <Tool key={a} icon={icon} label={name} active={look?.align === a} disabled={!look} onClick={() => writer.current?.align(a)} />)}</div>
            <label className="edit-row spread">Satır aralığı<NumberBox label="Satır aralığı çarpanı" value={look?.spread ?? 1} min={0.5} max={4} step={0.1} onChange={(n) => writer.current?.spread(n)} /></label>
          </fieldset>
          {!look && !object && <p className="hint">Biçimlemek için sayfada bir yazıya tıkla</p>}
        </section>
        {object && <section><h3>{object.block.kind === 'image' ? 'Resim' : 'Eğik yazı'}</h3><div className="edit-row wrap">
          <Tool icon="rotateLeft" label="Sola döndür" onClick={() => act({ do: 'turn', by: -90 })} /><Tool icon="rotateRight" label="Sağa döndür" onClick={() => act({ do: 'turn', by: 90 })} />
          <Tool icon="flipX" label="Yatay çevir" onClick={() => act({ do: 'flip', axis: 'x' })} /><Tool icon="flipY" label="Dikey çevir" onClick={() => act({ do: 'flip', axis: 'y' })} />
          <Tool icon="toFront" label="Öne getir" disabled={object.block.nested} onClick={() => act({ do: 'order', to: 'front' })} /><Tool icon="toBack" label="Arkaya gönder" disabled={object.block.nested} onClick={() => act({ do: 'order', to: 'back' })} />
          {object.block.kind === 'image' && <Tool icon="replace" label="Başka resimle değiştir" onClick={onReplace} />}<Tool icon="trash" label="Sil" onClick={() => act({ do: 'delete' })} /></div></section>}
        <section><h3>{page + 1}. sayfa</h3><div className="edit-row">
          <Tool icon="rotateLeft" label="Sayfayı sola döndür" disabled={busy} onClick={() => onEdit({ type: 'rotate', pages: [page], by: -90 })} /><Tool icon="rotateRight" label="Sayfayı sağa döndür" disabled={busy} onClick={() => onEdit({ type: 'rotate', pages: [page], by: 90 })} />
          <Tool icon="trash" label="Sayfayı sil" disabled={busy || count < 2} onClick={() => onEdit({ type: 'delete', pages: [page] })} /></div>
        <ul className="tool-rows">{rows(PAGE)}</ul></section>
      </div>
    </aside>
  )
}
const clean = (f: string): string => f.replace(/[-_ ]\d+$/, '').replace(/(PS)?[- ]?(Regular|MT|PSMT)$/i, '').replace(/[,-]/g, ' ').slice(0, 28)

/** Yazarken ara değerler uygulanmaz; Enter ya da alandan çıkınca geçer. */
function NumberBox({ label, value, min, max, step, onChange }: { label: string; value: number; min: number; max: number; step: number; onChange(n: number): void }) {
  const [draft, setDraft] = useState<string | null>(null)
  useEffect(() => setDraft(null), [value])
  const set = (n: number): void => { const v = Math.round(Math.min(max, Math.max(min, n)) * 100) / 100; if (Number.isFinite(v) && v !== value) onChange(v); setDraft(null) }
  return (
    <span className="number-box"><button type="button" aria-label={`${label}: azalt`} onClick={() => set(value - step)}><Icon name="minus" /></button>
      <input inputMode="decimal" aria-label={label} value={draft ?? String(value).replace('.', ',')} onFocus={(e) => e.target.select()} onChange={(e) => setDraft(e.target.value)}
        onBlur={() => { if (draft !== null) set(Number(draft.replace(',', '.'))) }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (draft !== null) set(Number(draft.replace(',', '.'))) } }} />
      <button type="button" aria-label={`${label}: artır`} onClick={() => set(value + step)}><Icon name="add" /></button></span>
  )
}
