import { useMemo, useState } from 'react'
import { GROUPS, type ToolSpec } from '../shared/tools'
import type { RecentFile, RecoveryItem } from '../shared/types'
import { Icon, type IconName } from './icons'
import { findTools, ToolGrid } from './ToolGrid'

export type HomeView = 'tools' | 'recent' | 'favourites'
const NAV: [HomeView, IconName, string][] = [['tools', 'tools', 'Araçlar'], ['recent', 'clock', 'Son dosyalar'], ['favourites', 'star', 'Sık kullanılanlar']]

export function Home({ view, onView, recent, recovery, favourites, onOpen, onRecent, onPick, onFavourite, onPreferences, onRecover, onDiscard }: {
  view: HomeView; onView(v: HomeView): void; recent: RecentFile[]; recovery: RecoveryItem[]; favourites: string[]
  onOpen(): void; onRecent(r: RecentFile): void; onPick(t: ToolSpec): void; onFavourite(id: string): void; onPreferences(): void
  onRecover(r: RecoveryItem): void; onDiscard(r: RecoveryItem): void
}) {
  const [q, setQ] = useState('')
  const [group, setGroup] = useState('')
  const found = useMemo(() => findTools(q).filter((t) => !group || t.group === group), [q, group])
  const mine = useMemo(() => findTools('').filter((t) => favourites.includes(t.id)), [favourites])
  const files = (list: RecentFile[]) => <ul>{list.map((r) => <li key={r.path}><button title={r.path} onClick={() => onRecent(r)}><Icon name="open" /><span>{r.name}<small>{r.path}</small></span></button></li>)}</ul>
  return (
    <main className="desk home">
      <nav className="home-nav" aria-label="Başlangıç">
        {NAV.map(([id, icon, name]) => <button key={id} aria-current={view === id ? 'page' : undefined} onClick={() => onView(id)}><Icon name={icon} />{name}</button>)}
        <button onClick={onPreferences}><Icon name="sliders" />Tercihler</button>
      </nav>
      <div className="home-body">
        <header className="home-head">
          {view === 'tools' ? <label className="home-search"><Icon name="search" /><input type="search" placeholder="Araç ara" aria-label="Araç ara" value={q} onChange={(e) => { setQ(e.target.value); setGroup('') }}
            onKeyDown={(e) => { if (e.key === 'Enter' && q && found[0]) onPick(found[0]) }} /></label>
            : <h1>{view === 'recent' ? 'Son dosyalar' : 'Sık kullanılanlar'}</h1>}
          <button className="button primary" onClick={onOpen}>PDF aç</button>
        </header>
        {recovery.length > 0 && (
          <section className="recovery">
            <h2>Kaydedilmemiş belgeler</h2>
            <p>MED-PDF son kez beklenmedik şekilde kapandı. Değişikliklerin burada.</p>
            <ul>{recovery.map((r) => (
              <li key={r.id}>
                <span><strong>{r.name}</strong><small>{new Date(r.savedAt).toLocaleString('tr', { dateStyle: 'medium', timeStyle: 'short' })}</small></span>
                <button className="button" onClick={() => onRecover(r)}>Kurtar</button>
                <button className="button quiet" onClick={() => onDiscard(r)}>Sil</button>
              </li>
            ))}</ul>
          </section>
        )}
        {view === 'tools' && <>
          {!q && !group && recent.length > 0 && <section className="recent recent-row"><h2>Son dosyalar</h2>{files(recent.slice(0, 3))}</section>}
          <div className="chips" role="group" aria-label="Araç grupları">{['', ...GROUPS].map((g) => <button key={g} aria-pressed={group === g} onClick={() => { setGroup(g); setQ('') }}>{g || 'Tümü'}</button>)}</div>
          <ToolGrid list={found} favourites={favourites} onPick={onPick} onFavourite={onFavourite} mine={!group && !q} />
          <p className="unseen" role="status">{q && found.length ? `${found.length} araç bulundu` : ''}</p>
          {!found.length && <p className="empty" role="status">Bu adla bir araç yok.</p>}
        </>}
        {view === 'recent' && <section className="recent">{recent.length ? files(recent) : <p className="empty">Açtığın PDF’ler burada görünür. İlkini “PDF aç” ile seç ya da pencereye sürükle.</p>}</section>}
        {view === 'favourites' && (mine.length ? <ToolGrid list={mine} favourites={favourites} onPick={onPick} onFavourite={onFavourite} mine={false} hints />
          : <p className="empty">Bir aracın yanındaki yıldıza basınca araç buraya eklenir.</p>)}
      </div>
    </main>
  )
}
