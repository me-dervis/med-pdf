import { useEffect, useMemo, useRef, useState } from 'react'
import { defaults, TOOLS, visible, type FieldSpec, type Recipe, type Report, type Step, type ToolSpec, type Value, type Values } from '../shared/tools'
import type { DocState } from '../shared/types'
import { Icon, Tool } from './icons'
import { Modal } from './Modal'
import { findTools, ToolGrid, ToolIcon } from './ToolGrid'

export function ToolsDialog({ favourites, onFavourite, onPick, onClose }: { favourites: string[]; onFavourite(id: string): void; onPick(t: ToolSpec): void; onClose(): void }) {
  const [q, setQ] = useState('')
  const found = useMemo(() => findTools(q), [q])
  return (
    <Modal onClose={onClose} className="tools">
      <div className="tools-head"><h2>Araçlar</h2>
        <input type="search" autoFocus placeholder="Araç ara" aria-label="Araç ara" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && q && found[0]) onPick(found[0]) }} />
        <Tool icon="close" label="Kapat" onClick={onClose} /></div>
      <div className="tools-body">
        <ToolGrid list={found} favourites={favourites} onPick={onPick} onFavourite={onFavourite} hints />
        {!found.length && <p className="empty">Bu adla bir araç yok.</p>}
      </div>
    </Modal>
  )
}

export function ToolForm({ tool, start, doc, onRun, onClose }: { tool: ToolSpec; start: Values; doc: DocState | null; onRun(v: Values): Promise<string | null>; onClose(): void }) {
  const [v, setV] = useState<Values>(() => ({ ...defaults(tool), ...start }))
  const [wait, setWait] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<{ text: string; percent: number } | null>(null)
  const form = useRef<HTMLFormElement>(null)
  /** Hata iletisi alanın adını tırnak içinde söyler. */
  const wrong = error.match(/“(.+?)”/)?.[1]
  useEffect(() => { if (error && !wait) form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus() }, [error, wait])
  useEffect(() => window.medpdf.onProgress(setProgress), [])
  const set = (k: string, x: Value): void => setV((o) => ({ ...o, [k]: x }))
  const submit = (): void => {
    setWait(true); setError(''); setProgress(null)
    void onRun(v).then((e) => { if (e) setError(e) }).finally(() => setWait(false))
  }
  return (
    <Modal onClose={() => { if (!wait) onClose() }} className="tool-form">
      <form ref={form} noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <h2 className="tool-title"><ToolIcon tool={tool} />{tool.name}</h2>
        <p>{tool.hint}</p>
        <fieldset disabled={wait}>{(tool.fields ?? []).filter((f) => visible(f, v)).map((f) => <Field key={f.key} f={f} v={v[f.key]} set={(x) => set(f.key, x)} count={doc?.info.pages.length} bad={f.label === wrong} />)}</fieldset>
        {tool.warn && <p className="tool-warn"><Icon name="warn" />{tool.warn}</p>}
        {error && <p id="arac-hatasi" className="field-error" role="alert">{error}</p>}
        {wait && <div className="working" role="status"><progress max={100} value={progress?.percent} />{progress?.text ?? 'Çalışıyor'}</div>}
        <div className="actions">
          <button type="button" className="button quiet" onClick={() => { if (wait) void window.medpdf.cancelTool(); else onClose() }}>{wait ? 'Durdur' : 'Vazgeç'}</button>
          <button className={/sil|kaldır|temizle|karart/i.test(tool.action) ? 'button danger' : 'button primary'} disabled={wait}>{tool.action}</button>
        </div>
      </form>
    </Modal>
  )
}

function Field({ f, v, set, count, bad }: { f: FieldSpec; v: Value; set(x: Value): void; count?: number; bad?: boolean }) {
  const flag = { 'aria-invalid': bad || undefined, 'aria-describedby': bad ? 'arac-hatasi' : undefined }
  const hint = f.hint && <small>{f.hint}{f.kind === 'pages' && count ? ` Belgede ${count} sayfa var.` : ''}</small>
  if (f.kind === 'check') return <label className="option"><input type="checkbox" checked={v === true} onChange={(e) => set(e.target.checked)} /><span>{f.label}{hint}</span></label>
  if (f.kind === 'files') {
    const list = Array.isArray(v) ? v : []
    const swap = (i: number, k: number): void => { const l = [...list]; [l[i], l[k]] = [l[k], l[i]]; set(l) }
    return (
      <div className="files"><div className="files-head"><span>{f.label}{hint}</span>
        <button type="button" className="button" onClick={() => void window.medpdf.pickFiles(f.types ?? [], !f.one).then((p) => { if (p.length) set(f.one ? p : [...list, ...p]) })}>{f.one ? 'Dosya seç' : 'Dosya ekle'}</button></div>
        {list.length > 0 && <ol>{list.map((p, i) => (
          <li key={`${i}-${p}`}><span title={p}>{p.split(/[\\/]/).pop()}</span>
            {!f.one && <><Tool icon="up" label="Yukarı taşı" disabled={i === 0} onClick={() => swap(i, i - 1)} /><Tool icon="down" label="Aşağı taşı" disabled={i + 1 === list.length} onClick={() => swap(i, i + 1)} /></>}
            <Tool icon="close" label="Listeden çıkar" onClick={() => set(list.filter((_, k) => k !== i))} /></li>
        ))}</ol>}
      </div>
    )
  }
  const text = String(v ?? '')
  return (
    <label className={f.kind === 'area' ? 'pick tall' : 'pick'}><span>{f.label}{hint}</span>
      {f.kind === 'select' ? <select {...flag} value={text} onChange={(e) => set(e.target.value)}>{f.options!.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
        : f.kind === 'area' ? <textarea {...flag} rows={5} value={text} onChange={(e) => set(e.target.value)} />
        : f.kind === 'number' ? <input {...flag} type="number" value={text} min={f.min} max={f.max} step="any" onChange={(e) => set(e.target.value)} />
        : f.kind === 'color' ? <input type="color" value={text} onChange={(e) => set(e.target.value)} />
        : <input {...flag} type={f.kind === 'password' ? 'password' : 'text'} autoComplete="off" value={text} placeholder={f.kind === 'pages' ? 'Hepsi' : ''} onChange={(e) => set(e.target.value)} />}
    </label>
  )
}

const BATCH = TOOLS.filter((t) => t.batch)
const PDFS: FieldSpec = { key: 'files', label: 'Dosyalar', kind: 'files', types: ['pdf'], hint: 'Özgün dosyalar değişmez; sonuçlar seçeceğin klasöre yazılır.' }
export function BatchDialog({ recipes, onRecipes, onRun, onClose }: { recipes: Recipe[]; onRecipes(r: Recipe[]): void; onRun(v: Values): Promise<string | null>; onClose(): void }) {
  const [files, setFiles] = useState<Value>([])
  const [steps, setSteps] = useState<(Step & { key: number })[]>([])
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [wait, setWait] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<{ text: string; percent: number } | null>(null)
  const next = useRef(0)
  useEffect(() => window.medpdf.onProgress(setProgress), [])
  const keyed = (s: Step): Step & { key: number } => ({ tool: s.tool, values: { ...s.values }, key: next.current++ })
  const swap = (i: number, k: number): void => setSteps((l) => { const n = [...l]; [n[i], n[k]] = [n[k], n[i]]; return n })
  const submit = (): void => {
    setWait(true); setError(''); setProgress(null)
    void onRun({ files, password, steps: JSON.stringify(steps.map(({ tool, values }) => ({ tool, values }))) }).then((e) => { if (e) setError(e) }).finally(() => setWait(false))
  }
  return (
    <Modal onClose={() => { if (!wait) onClose() }} className="tool-form batch">
      <form noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <h2>Toplu işlem</h2>
        <p>Eklediğin adımlar her dosyaya yukarıdan aşağıya uygulanır.</p>
        <fieldset disabled={wait}>
          {recipes.length > 0 && <div className="recipes"><span>Sakladıkların</span>{recipes.map((r) => <span key={r.name}><button type="button" className="button" onClick={() => { setSteps(r.steps.map(keyed)); setName(r.name) }}>{r.name}</button><Tool icon="close" label={`${r.name}: sil`} onClick={() => onRecipes(recipes.filter((x) => x !== r))} /></span>)}</div>}
          <Field f={PDFS} v={files} set={setFiles} />
          {steps.map((s, i) => {
            const t = BATCH.find((q) => q.id === s.tool)!
            return (
              <section key={s.key} className="batch-step" aria-label={`${i + 1}. adım`}>
                <header><h3>{i + 1}. {t.name}</h3>
                  <Tool icon="up" label="Yukarı taşı" disabled={i === 0} onClick={() => swap(i, i - 1)} /><Tool icon="down" label="Aşağı taşı" disabled={i + 1 === steps.length} onClick={() => swap(i, i + 1)} />
                  <Tool icon="close" label="Adımı çıkar" onClick={() => setSteps(steps.filter((x) => x !== s))} /></header>
                {(t.fields ?? []).filter((f) => visible(f, s.values)).map((f) => <Field key={f.key} f={f} v={s.values[f.key]} set={(x) => setSteps((l) => l.map((q) => q.key === s.key ? { ...q, values: { ...q.values, [f.key]: x } } : q))} />)}
              </section>
            )
          })}
          <label className="pick"><span>Adım ekle</span><select value="" onChange={(e) => { const t = BATCH.find((q) => q.id === e.target.value); if (t) setSteps([...steps, keyed({ tool: t.id, values: defaults(t) })]) }}>
            <option value="">Araç seç</option>{BATCH.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label className="pick"><span>Dosyaların parolası (varsa)</span><input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          {steps.length > 0 && <div className="pick"><span>Adımları sakla<small>Parolalar saklanmaz.</small></span><span className="keep"><input type="text" aria-label="Saklanacak ad" placeholder="Ad" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
            <button type="button" className="button" disabled={!name.trim()} onClick={() => onRecipes([...recipes.filter((r) => r.name !== name.trim()), { name: name.trim(), steps: steps.map(({ tool, values }) => ({ tool, values })) }])}>Sakla</button></span></div>}
        </fieldset>
        {error && <p className="field-error" role="alert">{error}</p>}
        {wait && <div className="working" role="status"><progress max={100} value={progress?.percent} />{progress?.text ?? 'Çalışıyor'}</div>}
        <div className="actions">
          <button type="button" className="button quiet" onClick={() => { if (wait) void window.medpdf.cancelTool(); else onClose() }}>{wait ? 'Durdur' : 'Vazgeç'}</button>
          <button className="button primary" disabled={wait || !steps.length || !(files as string[]).length}>Klasör seç ve çalıştır</button>
        </div>
      </form>
    </Modal>
  )
}

export function ReportDialog({ report, onGo, onClose }: { report: Report; onGo(l: Report['lines'][number]): void; onClose(): void }) {
  return (
    <Modal onClose={onClose} className="report">
      <h2>{report.title}</h2>
      <ul>{report.lines.map((l, i) => <li key={i} className={l.state ?? 'info'}>{l.page === undefined ? <span>{l.text}</span> : <button onClick={() => onGo(l)}><small>{l.name && `${l.name}, `}{l.name ? 'sayfa' : 'Sayfa'} {l.page + 1}</small>{l.text}</button>}</li>)}</ul>
      {report.text !== undefined && report.text.trim() !== report.lines.map((l) => l.text).join('\n').trim() && <textarea readOnly rows={12} value={report.text} aria-label="Ayrıntı" />}
      <div className="actions">
        {report.text !== undefined && <button className="button" onClick={() => void navigator.clipboard.writeText(report.text!)}>Kopyala</button>}
        <button className="button primary" onClick={onClose}>Kapat</button></div>
    </Modal>
  )
}

export function PromptDialog({ title, label, value, action, onSubmit, onClose }: { title: string; label: string; value: string; action: string; onSubmit(v: string): void; onClose(): void }) {
  const [v, setV] = useState(value)
  return (
    <Modal onClose={onClose}><form onSubmit={(e) => { e.preventDefault(); if (v.trim()) onSubmit(v.trim()) }}>
      <h2>{title}</h2><input type="text" autoFocus aria-label={label} placeholder={label} value={v} maxLength={2000} onFocus={(e) => e.target.select()} onChange={(e) => setV(e.target.value)} />
      <div className="actions"><button type="button" className="button quiet" onClick={onClose}>Vazgeç</button><button className="button primary" disabled={!v.trim()}>{action}</button></div>
    </form></Modal>
  )
}
