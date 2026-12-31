/** Okuma kolaylıkları: sesli okuma, düz metin görünümü, kendiliğinden kaydırma ve belge renkleri. */
import { useEffect, useRef, useState } from 'react'
import type { DocState, ReadBlock, Rect, Settings } from '../shared/types'
import { Tool } from './icons'

const api = window.medpdf
export const PAPERS: Record<Settings['paper'], { name: string; back: string; ink: string } | null> = {
  normal: null, night: { name: 'Gece', back: '#161a18', ink: '#e6e8e3' }, sepia: { name: 'Sepya', back: '#f3e7cf', ink: '#3d2c17' }, contrast: { name: 'Siyah üstüne sarı', back: '#000000', ink: '#ffff00' }, custom: { name: 'Kendi renklerim', back: '', ink: '' }
}
/** Sayfanın açıklığını iki renk arasına yayan süzgeç; belge değişmez. */
export function PaperFilter({ settings }: { settings: Settings | null }) {
  if (!settings || settings.paper === 'normal') return null
  const p = settings.paper === 'custom' ? { back: settings.paperBack, ink: settings.paperInk } : PAPERS[settings.paper]!
  const ch = (c: string, i: number): number => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16) / 255
  const f = (i: number) => ({ type: 'table', tableValues: `${ch(p.ink, i)} ${ch(p.back, i)}` })
  return <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true"><filter id="kagit" colorInterpolationFilters="sRGB"><feColorMatrix type="matrix" values=".3 .59 .11 0 0 .3 .59 .11 0 0 .3 .59 .11 0 0 0 0 0 1 0" />
    <feComponentTransfer><feFuncR {...f(0)} /><feFuncG {...f(1)} /><feFuncB {...f(2)} /></feComponentTransfer></filter></svg>
}

export interface Speaking { page: number; rect: Rect }
/** Paragraf paragraf okur; okunan yer sayfada işaretlenir. Ses, işletim sisteminin yüklü sesidir. */
export function SpeechBar({ doc, from, onAt, onClose }: { doc: DocState; from: number; onAt(s: Speaking | null): void; onClose(): void }) {
  const [playing, setPlaying] = useState(true)
  const [rate, setRate] = useState(() => Number(localStorage.getItem('okuma-hizi')) || 1)
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [voice, setVoice] = useState(() => localStorage.getItem('okuma-sesi') ?? '')
  const [spot, setSpot] = useState({ page: from, n: 0 })
  const [note, setNote] = useState('')
  const pages = useRef(new Map<number, ReadBlock[]>())
  useEffect(() => {
    // Linux'ta web görünümü ses motoru olmadan derlenmiş olabilir.
    if (!window.speechSynthesis) return () => onAt(null)
    const load = (): void => setVoices([...speechSynthesis.getVoices()].sort((a, b) => Number(b.lang.startsWith('tr')) - Number(a.lang.startsWith('tr'))))
    load()
    speechSynthesis.addEventListener('voiceschanged', load)
    return () => { speechSynthesis.removeEventListener('voiceschanged', load); speechSynthesis.cancel(); onAt(null) }
  }, [])
  useEffect(() => { pages.current.clear() }, [doc.revision])
  const chosen = voices.find((v) => v.voiceURI === voice) ?? voices[0]
  useEffect(() => {
    if (!playing || !chosen) return
    let live = true
    void (async () => {
      let { page, n } = spot
      for (; page < doc.info.pages.length; page++, n = 0) {
        const list = pages.current.get(page) ?? await api.reading(doc.id, page)
        pages.current.set(page, list)
        if (!live) return
        if (n < list.length) {
          if (page !== spot.page) return setSpot({ page, n })
          const b = list[n]
          onAt({ page, rect: b.rect })
          const u = new SpeechSynthesisUtterance(b.text)
          u.voice = chosen; u.lang = chosen.lang; u.rate = rate
          u.onend = () => { if (live) setSpot({ page, n: n + 1 }) }
          u.onerror = (e) => { if (live && e.error !== 'interrupted' && e.error !== 'canceled') { setNote('Ses çalınamadı.'); setPlaying(false) } }
          speechSynthesis.cancel()
          speechSynthesis.speak(u)
          return
        }
      }
      setNote('Belgenin sonu'); setPlaying(false); onAt(null)
    })().catch((e: Error) => { setNote(e.message); setPlaying(false) })
    return () => { live = false; window.speechSynthesis?.cancel() }
  }, [playing, spot, rate, chosen, doc.revision])
  const move = (d: 1 | -1): void => { setNote(''); setSpot((s) => s.n + d >= 0 ? { page: s.page, n: s.n + d } : { page: Math.max(0, s.page - 1), n: 0 }) }
  return (
    <div className="speech" role="group" aria-label="Sesli okuma">
      <Tool icon="up" label="Önceki paragraf" onClick={() => move(-1)} />
      <button className="button primary" onClick={() => { setNote(''); setPlaying(!playing) }}>{playing ? 'Duraklat' : 'Oku'}</button>
      <Tool icon="down" label="Sonraki paragraf" onClick={() => move(1)} />
      <label>Hız<input type="range" min={0.5} max={2} step={0.1} value={rate} onChange={(e) => { setRate(Number(e.target.value)); localStorage.setItem('okuma-hizi', e.target.value) }} /></label>
      {voices.length > 0 ? <select aria-label="Ses" value={chosen?.voiceURI} onChange={(e) => { setVoice(e.target.value); localStorage.setItem('okuma-sesi', e.target.value) }}>{voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name.replace(/^Microsoft /, '')}</option>)}</select>
        : <span>Bilgisayarda yüklü ses yok. Bilgisayarının ayarlarından Türkçe ses ekle.</span>}
      {voices.length > 0 && !chosen?.lang.startsWith('tr') && <span className="speech-note">Türkçe ses yüklü değil</span>}
      {note && <span className="speech-note">{note}</span>}
      <Tool icon="close" label="Sesli okumayı kapat" onClick={onClose} />
    </div>
  )
}

/** Sütunları tek sıraya indirir, satırları pencereye göre yeniden böler. Ekran okuyucular için de düz bir metindir. */
export function ReflowView({ doc, page, onPage, onClose }: { doc: DocState; page: number; onPage(p: number): void; onClose(): void }) {
  const [size, setSize] = useState(() => Number(localStorage.getItem('metin-boyu')) || 20)
  const [blocks, setBlocks] = useState<ReadBlock[] | null>(null)
  const [error, setError] = useState('')
  const top = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    setBlocks(null); setError('')
    api.reading(doc.id, page).then((b) => { if (live) { setBlocks(b); top.current?.scrollTo(0, 0) } }, (e: Error) => { if (live) setError(e.message) })
    return () => { live = false }
  }, [doc.id, doc.revision, page])
  const zoom = (d: number): void => { const s = Math.min(48, Math.max(12, size + d)); setSize(s); localStorage.setItem('metin-boyu', String(s)) }
  const last = doc.info.pages.length - 1
  return (
    <section className="reflow" aria-label="Düz metin görünümü">
      <div className="reflow-bar">
        <Tool icon="minus" label="Yazıyı küçült" onClick={() => zoom(-2)} /><Tool icon="add" label="Yazıyı büyüt" onClick={() => zoom(2)} />
        <span className="fill" /><Tool icon="up" label="Önceki sayfa" disabled={page === 0} onClick={() => onPage(page - 1)} /><span>Sayfa {page + 1}</span><Tool icon="down" label="Sonraki sayfa" disabled={page === last} onClick={() => onPage(page + 1)} />
        <span className="fill" /><button className="button" onClick={onClose}>Sayfa görünümüne dön</button>
      </div>
      <div className="reflow-text" ref={top} tabIndex={0} style={{ fontSize: size }}>
        <article>
          {error && <p role="alert">{error}</p>}
          {blocks && !blocks.length && <p>Bu sayfada yazı yok. Sayfa taranmışsa “Yazıları tanı (OCR)” aracını kullan.</p>}
          {blocks?.map((b, i) => b.rows ? <table key={i}><tbody>{b.rows.map((r, y) => <tr key={y}>{r.map((c, x) => <td key={x}>{c}</td>)}</tr>)}</tbody></table>
            : b.level ? <h2 key={i} style={{ fontSize: `${1.7 - b.level * 0.2}em` }}>{b.text}</h2> : <p key={i}>{b.text}</p>)}
        </article>
      </div>
    </section>
  )
}

/** Belgeyi sabit hızla kaydırır; sona gelince durur. */
export function AutoScroll({ onClose }: { onClose(): void }) {
  const [speed, setSpeed] = useState(() => Number(localStorage.getItem('kaydirma-hizi')) || 40)
  const now = useRef(speed)
  now.current = speed
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const el = document.querySelector<HTMLElement>('.viewer')
    let id = 0
    let last = performance.now()
    let y = el?.scrollTop ?? 0
    const tick = (t: number): void => {
      if (!el?.isConnected) return
      // Kullanıcı kendisi kaydırdıysa oradan sürer.
      if (Math.abs(el.scrollTop - y) > 3) y = el.scrollTop
      y += (now.current * Math.min(100, t - last)) / 1000
      last = t
      if (y >= el.scrollHeight - el.clientHeight) { close.current(); return }
      el.scrollTop = y
      id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [])
  return <div className="speech" role="group" aria-label="Kendiliğinden kaydırma"><label>Kaydırma hızı<input type="range" autoFocus min={10} max={300} step={10} value={speed} onChange={(e) => { setSpeed(Number(e.target.value)); localStorage.setItem('kaydirma-hizi', e.target.value) }} /></label>
    <button className="button" onClick={onClose}>Durdur</button></div>
}
