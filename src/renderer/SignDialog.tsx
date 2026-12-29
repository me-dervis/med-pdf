import { useEffect, useRef, useState } from 'react'
import type { Card, CardCert, CertInfo, SignatureReport } from '../shared/types'
import { arrowKeys, Icon } from './icons'
import { Modal } from './Modal'
import type { Graphic } from './signature-image'

const api = window.medpdf
export type Method =
  | { kind: 'card'; card: Card; cert: CardCert }
  | { kind: 'file'; token: string; password: string; cert: CertInfo }
  | { kind: 'visual' }
export interface Draft { method: Method; graphic: Graphic; reason: string; tsa: string; certify: number }
interface Look { id: string; src: string }
const LOOKS = 'imza-gorunumleri'
const savedLooks = (): Look[] => { try { return (JSON.parse(localStorage.getItem(LOOKS) ?? '[]') as Look[]).filter((l) => /^data:image\/png;base64,/.test(l.src)) } catch { return [] } }
/** Görünümü küçültüp saydamlığını koruyarak saklar. */
function pictureOf(src: HTMLCanvasElement | HTMLImageElement): string {
  const [w, h] = src instanceof HTMLImageElement ? [src.naturalWidth, src.naturalHeight] : [src.width, src.height]
  const s = Math.min(1, 1000 / Math.max(w, h))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s))
  c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height)
  return c.toDataURL('image/png')
}
type Tab = Method['kind']
const TABS: [Tab, string][] = [['card', 'E-imza kartı'], ['file', 'Sertifika dosyası'], ['visual', 'Yalnızca görsel']]
const day = (t: number): string => new Date(t).toLocaleDateString('tr', { dateStyle: 'long' })

export function SignDialog({ onClose, signed, onNext }: { signed: boolean; onClose(): void; onNext(d: Draft): void }) {
  const [looks, setLooks] = useState(savedLooks)
  const [keep, setKeep] = useState(false)
  const [certify, setCertify] = useState(0)
  const servers = (JSON.parse(localStorage.getItem('zaman-damgasi-adresleri') ?? '[]') as string[])
  const [tab, setTab] = useState<Tab>('card')
  const [found, setFound] = useState<{ drivers: number; cards: Card[] } | null>(null)
  const [picked, setPicked] = useState('')
  const [file, setFile] = useState<{ token: string; name: string } | null>(null)
  const [password, setPassword] = useState('')
  const [fileCert, setFileCert] = useState<CertInfo | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [look, setLook] = useState<Graphic['kind']>('name')
  const [name, setName] = useState<string | null>(null)
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  const [inked, setInked] = useState(false)
  const pad = useRef<HTMLCanvasElement>(null)
  const [reason, setReason] = useState('')
  const [tsa, setTsa] = useState(localStorage.getItem('zaman-damgasi') ?? '')

  const scan = (): void => { setFound(null); setError(''); api.findCards().then(setFound, (e: Error) => { setFound({ drivers: 0, cards: [] }); setError(e.message) }) }
  useEffect(scan, [])

  const options = found?.cards.flatMap((card) => card.certs.map((cert) => ({ card, cert, key: `${card.library}|${card.slot}|${cert.id}` }))) ?? []
  const choice = options.find((o) => o.key === picked) ?? options.find((o) => !o.cert.problem && o.card.pin !== 'locked')
  const method: Method | null = tab === 'visual' ? { kind: 'visual' }
    : tab === 'card' ? choice && !choice.cert.problem && choice.card.pin !== 'locked' ? { kind: 'card', card: choice.card, cert: choice.cert } : null
      : file && fileCert && !fileCert.problem ? { kind: 'file', token: file.token, password, cert: fileCert } : null
  const shown = name ?? (method && method.kind !== 'visual' ? method.cert.name : '')
  const ready = method && (look === 'name' ? shown.trim() : look === 'draw' ? inked : image)

  const checkFile = async (): Promise<void> => {
    if (!file) return
    setBusy(true); setError('')
    try { setFileCert(await api.certificateInfo(file.token, password)) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const next = (): void => {
    if (!method || !ready) return
    if (tsa) localStorage.setItem('zaman-damgasi', tsa.trim()); else localStorage.removeItem('zaman-damgasi')
    const url = tsa.trim()
    if (url) localStorage.setItem('zaman-damgasi-adresleri', JSON.stringify([url, ...servers.filter((x) => x !== url)].slice(0, 6)))
    const src = look === 'draw' ? pad.current : look === 'image' ? image : null
    if (keep && src) {
      try { localStorage.setItem(LOOKS, JSON.stringify([...looks, { id: crypto.randomUUID(), src: pictureOf(src) }].slice(-6))) }
      catch { setError('Görünüm saklanamadı: yer kalmadı. Eskilerden birini sil.'); return }
    }
    onNext({ method, certify: tab === 'visual' ? 0 : certify, reason: reason.trim(), tsa: url, graphic: { kind: look, name: shown, canvas: pad.current, image } })
  }

  return (
    <Modal onClose={onClose} className="sign">
      <h2>Belgeyi imzala</h2>
      <div className="segments" role="tablist" aria-label="İmza yöntemi" onKeyDown={arrowKeys}>
        {TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => { setTab(id); setError('') }}>{label}</button>)}
      </div>
      <div className="sign-body">
        {tab === 'card' && (!found ? <p>Takılı kartlar aranıyor.</p> : options.length ? (
          <ul className="certs">{options.map((o) => (
            <li key={o.key}><label className={o.cert.problem || o.card.pin === 'locked' ? 'cert off' : 'cert'}>
              <input type="radio" name="cert" checked={choice?.key === o.key} disabled={!!o.cert.problem || o.card.pin === 'locked'} onChange={() => setPicked(o.key)} />
              <CertText cert={o.cert} problem={o.card.pin === 'locked' ? 'Kart kilitli. PUK ile açman gerekiyor.' : o.cert.problem} />
            </label></li>
          ))}</ul>
        ) : (
          <div className="hint"><p>{found.drivers ? 'Takılı bir e-imza kartı bulunamadı. Kartı takıp yeniden ara.' : 'Bu bilgisayarda e-imza kartı yazılımı kurulu değil. Sertifika sağlayıcının verdiği yazılımı kurup yeniden ara.'}</p>
            <button className="button" onClick={scan}>Yeniden ara</button></div>
        ))}
        {tab === 'file' && (
          <form onSubmit={(e) => { e.preventDefault(); void checkFile() }}>
            <div className="row"><button type="button" className="button" onClick={() => void api.pickCertificate().then((f) => { if (f) { setFile(f); setFileCert(null); setPassword(''); setError('') } }, (e: Error) => setError(e.message))}>Dosya seç</button>
              <span className="file-name">{file?.name ?? '.pfx ya da .p12'}</span></div>
            {file && !fileCert && <div className="row"><input type="password" autoFocus autoComplete="off" aria-label="Sertifika parolası" placeholder="Sertifika parolası" value={password} onChange={(e) => setPassword(e.target.value)} />
              <button className="button" disabled={busy}>Aç</button></div>}
            {fileCert && <div className="cert"><CertText cert={fileCert} problem={fileCert.problem} /></div>}
          </form>
        )}
        {tab === 'visual' && <p>Sayfaya imzanın görüntüsünü ekler. Kimliğini kanıtlamaz ve güvenli elektronik imza yerine geçmez.</p>}
        {error && <p className="field-error" role="alert">{error}</p>}

        <h3>Görünüm</h3>
        <div className="choices" role="radiogroup" aria-label="Görünüm" onKeyDown={arrowKeys}>
          {([['name', 'Adımı yaz'], ['draw', 'Elle çiz'], ['image', 'Resim seç']] as const).map(([id, label]) =>
            <button key={id} role="radio" aria-checked={look === id} onClick={() => setLook(id)}>{label}</button>)}
        </div>
        {look === 'name' && <input className="name-input" aria-label="İmzada görünecek ad" placeholder="Ad Soyad" maxLength={80} value={shown} onChange={(e) => setName(e.target.value)} />}
        <div hidden={look !== 'draw'} className="pad"><InkPad canvas={pad} onInk={setInked} /></div>
        {look === 'image' && <label className="picture">{image ? <img src={image.src} alt="Seçilen imza" /> : 'PNG ya da JPEG seç. Saydam zeminli PNG en iyi sonucu verir.'}
          <input type="file" accept="image/png,image/jpeg" onChange={(e) => {
            const f = e.target.files?.[0]
            if (!f) return
            const reader = new FileReader()
            reader.onload = () => { const i = new Image(); i.onload = () => setImage(i); i.onerror = () => setError('Bu resim açılamadı.'); i.src = reader.result as string }
            reader.readAsDataURL(f)
          }} /></label>}
        {look !== 'name' && <>
          {look === 'image' && looks.length > 0 && <ul className="looks">{looks.map((l, i) => <li key={l.id}>
            <button aria-label={`Saklanan görünüm ${i + 1}`} aria-pressed={image?.src === l.src} onClick={() => { const im = new Image(); im.onload = () => { setImage(im); setKeep(false) }; im.src = l.src }}><img src={l.src} alt="" /></button>
            <button className="button quiet" aria-label={`Saklanan görünüm ${i + 1}: sil`} onClick={() => { const next = looks.filter((x) => x !== l); setLooks(next); localStorage.setItem(LOOKS, JSON.stringify(next)) }}>Sil</button></li>)}</ul>}
          {!looks.some((l) => l.src === image?.src && look === 'image') && <label className="option"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /><span>Bu görünümü sakla<small>Sonraki imzalarda “Resim seç” altında çıkar. Yalnızca bu bilgisayarda durur.</small></span></label>}
        </>}
        {tab !== 'visual' && <details><summary>Seçenekler</summary>
          <label>İmzalama nedeni<input value={reason} maxLength={120} onChange={(e) => setReason(e.target.value)} /></label>
          <label>Belgeyi onayla<select value={certify} disabled={signed} onChange={(e) => setCertify(Number(e.target.value))}>
            <option value={0}>{signed ? 'Yalnızca ilk imzada kullanılabilir' : 'Hayır, sıradan imza'}</option><option value={1}>Bundan sonra hiçbir değişikliğe izin verme</option>
            <option value={2}>Yalnızca form doldurma ve yeni imza</option><option value={3}>Form, imza ve not</option></select></label>
          <datalist id="damga-adresleri">{servers.map((x) => <option key={x} value={x} />)}</datalist>
          <label>Zaman damgası sunucusu<input list="damga-adresleri" value={tsa} placeholder="https://" onChange={(e) => setTsa(e.target.value)} /></label>
          <p>Boş bırakırsan imza saati bilgisayarından alınır. Adres yazarsan belgeye uzun süreli doğrulama verisi de eklenir. Sunucuya belgen değil, yalnızca imzanın özeti gider.</p>
        </details>}
      </div>
      <div className="actions">
        <button className="button quiet" onClick={onClose}>Vazgeç</button>
        <button className="button primary" disabled={!ready} onClick={next}>Sayfada yerini seç</button>
      </div>
    </Modal>
  )
}

function CertText({ cert, problem }: { cert: CertInfo; problem: string | null }) {
  return <span><strong>{cert.name}</strong><small>{problem ?? `${cert.issuer}, ${day(cert.validTo)} tarihine kadar geçerli${cert.qualified ? ', nitelikli' : ''}`}</small></span>
}

function InkPad({ canvas, onInk }: { canvas: React.RefObject<HTMLCanvasElement | null>; onInk(v: boolean): void }) {
  const last = useRef<{ x: number; y: number } | null>(null)
  const at = (e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const b = e.currentTarget.getBoundingClientRect()
    return { x: ((e.clientX - b.left) / b.width) * 1200, y: ((e.clientY - b.top) / b.height) * 330 }
  }
  const line = (a: { x: number; y: number }, b: { x: number; y: number }): void => {
    const c = canvas.current!.getContext('2d')!
    c.strokeStyle = '#142c4c'; c.lineWidth = 8; c.lineCap = 'round'
    c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke()
  }
  return (
    <>
      <canvas ref={canvas} width={1200} height={330} aria-label="İmza çizim alanı"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); last.current = at(e); line(last.current, last.current); onInk(true) }}
        onPointerMove={(e) => { if (last.current) { const p = at(e); line(last.current, p); last.current = p } }}
        onPointerUp={() => { last.current = null }} onPointerCancel={() => { last.current = null }} />
      <button className="button quiet" onClick={() => { canvas.current!.getContext('2d')!.clearRect(0, 0, 1200, 330); onInk(false) }}>Temizle</button>
    </>
  )
}

export function ConfirmSign({ draft, image, onCancel, onSign }: { draft: Draft; image: Uint8Array; onCancel(): void; onSign(pin: string): Promise<string | null> }) {
  const { method } = draft
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [src] = useState(() => { let s = ''; for (let i = 0; i < image.length; i += 8192) s += String.fromCharCode(...image.subarray(i, i + 8192)); return `data:image/png;base64,${btoa(s)}` })
  const askPin = method.kind === 'card' && !method.card.pinpad
  return (
    <Modal onClose={() => { if (!busy) onCancel() }}>
      <form onSubmit={(e) => {
        e.preventDefault()
        setBusy(true); setError('')
        // PIN alanda bırakılmaz: aynı PIN'in farkında olmadan yeniden denenmesi kartı kilitleyebilir.
        const p = pin; setPin('')
        void onSign(p).then((m) => { if (m) setError(m) }).finally(() => setBusy(false))
      }}>
        <h2>{method.kind === 'visual' ? 'İmza görüntüsü eklensin mi?' : `${method.cert.name} adına imzala`}</h2>
        <div className="preview"><img src={src} alt="İmzanın görünümü" /></div>
        {askPin && <input type="password" autoFocus autoComplete="off" inputMode="numeric" aria-label="Kart PIN’i" placeholder="Kart PIN’i" value={pin} disabled={busy} onChange={(e) => setPin(e.target.value)} />}
        {method.kind === 'card' && method.card.pinpad && <p>PIN’i kart okuyucunun tuş takımından gir.</p>}
        {method.kind === 'card' && method.card.pin === 'last' && <p className="field-error">Kartta tek PIN denemesi kaldı. Yanlış girersen kart kilitlenir.</p>}
        {method.kind === 'card' && method.card.pin === 'low' && <p className="field-error">Bu karta daha önce yanlış PIN girilmiş. Az deneme hakkı kaldı.</p>}
        {error && <p className="field-error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="button quiet" disabled={busy} onClick={onCancel}>Vazgeç</button>
          <button className="button primary" disabled={busy || (askPin && !pin)}>{busy ? 'İmzalanıyor' : method.kind === 'visual' ? 'Görüntüyü ekle' : 'İmzala'}</button>
        </div>
      </form>
    </Modal>
  )
}

const good = (r: SignatureReport): boolean => r.state === 'ok' && r.certInDate && r.later !== 'other' && r.revocation !== 'revoked'
export function summary(list: SignatureReport[] | null): { text: string; bad: boolean } {
  if (!list) return { text: 'İmza denetleniyor', bad: false }
  if (list.some((r) => r.state === 'broken')) return { text: 'İmza bozuk', bad: true }
  if (list.some((r) => r.state !== 'ok' || !r.certInDate)) return { text: 'İmza doğrulanamadı', bad: true }
  if (list.some((r) => r.revocation === 'revoked')) return { text: 'Sertifika iptal edilmiş', bad: true }
  if (list.some((r) => r.later === 'other')) return { text: 'İmzadan sonra değiştirilmiş', bad: true }
  if (!list.every((r) => r.trusted)) return { text: 'İmza sağlam, kurum tanınmıyor', bad: false }
  return { text: list.every((r) => r.revocation === 'good') ? 'İmza geçerli' : 'İmza sağlam, iptal durumu bilinmiyor', bad: false }
}
const LATER: Record<SignatureReport['later'], string> = {
  none: '', validation: 'İmzadan sonra yalnızca doğrulama verisi eklenmiş.', signature: 'Bu imzadan sonra başka bir imza eklenmiş.',
  other: 'Bu imzadan sonra belge değiştirilmiş. Gördüğün içerik, imzalanan içerikten farklı olabilir.'
}
const revocation = (r: SignatureReport): string =>
  r.revocation === 'good' ? `Sertifika iptal edilmemiş.${r.longTerm ? ' Kanıtı belgenin içinde; internet olmadan da doğrulanabilir.' : ''}`
    : r.revocation === 'revoked' ? `Sertifika ${day(r.revokedAt!)} tarihinde iptal edilmiş. İmzanın bundan önce atıldığı kanıtlanamıyor.`
      : 'Sertifikanın iptal edilip edilmediği bilinmiyor.'

export function SignaturesDialog({ list, onCheck, onClose }: { list: SignatureReport[] | null; onCheck(): Promise<void>; onClose(): void }) {
  const [asking, setAsking] = useState(false)
  const [note, setNote] = useState('')
  const unknown = !!list?.some((r) => r.state === 'ok' && r.revocation === 'unknown')
  const ask = (): void => {
    setAsking(true); setNote('')
    onCheck().then(() => setNote('Soruldu.'), (e: Error) => setNote(e.message)).finally(() => setAsking(false))
  }
  return (
    <Modal onClose={onClose} className="signatures">
      <h2>{summary(list).text}</h2>
      <ul>{list?.map((r, i) => (
        <li key={i}>
          <Icon name={good(r) ? 'check' : 'warn'} />
          <div>
            <strong>{r.name || 'Bilinmeyen imzacı'}</strong>
            <p>{r.state === 'ok' ? 'İmzalanan bölüm değişmemiş.' : r.detail}</p>
            {r.state === 'ok' && r.weak && <p>İmza eski bir yöntemle (SHA-1) atılmış; bugün taklit edilebildiği için kesin kanıt sayılmaz.</p>}
            {r.state === 'ok' && LATER[r.later] && <p>{LATER[r.later]}</p>}
            {r.time !== null && <p>{new Date(r.time).toLocaleString('tr', { dateStyle: 'long', timeStyle: 'short' })}, {r.timeSource === 'timestamp' ? 'zaman damgalı' : r.timeSource === 'unknown-tsa' ? 'zaman damgası var ama veren kurum tanınmıyor' : 'imzacının bilgisayar saati'}</p>}
            {r.state === 'ok' && !r.certInDate && <p>Sertifika imza tarihinde geçerli değildi.</p>}
            {r.state === 'ok' && <p>{revocation(r)}</p>}
            {r.issuer && <p>Sertifikayı veren: {r.issuer}. {r.trusted ? 'Tanınan bir kök kuruma bağlı.' : 'MED-PDF bu kurumu tanımıyor; kimliği ayrıca doğrula.'}</p>}
            {r.reason && <p>Neden: {r.reason}</p>}
            {r.certified > 0 && <p>Belge onaylanarak imzalanmış: {['', 'hiçbir değişikliğe izin verilmiyor', 'yalnızca form doldurma ve imzaya izin veriliyor', 'form, imza ve nota izin veriliyor'][r.certified]}.</p>}
          </div>
        </li>
      ))}</ul>
      {unknown && <p>{note === 'Soruldu.' ? 'Kurumdan geçerli bir yanıt alınamadı.' : 'İptal durumunu sormak için sertifikada yazan internet adreslerine bağlanılır. Belgen gönderilmez.'}</p>}
      {note && note !== 'Soruldu.' && <p className="field-error" role="alert">{note}</p>}
      <div className="actions">
        {unknown && <button className="button" disabled={asking} onClick={ask}>{asking ? 'Soruluyor' : 'İptal durumunu sor'}</button>}
        <button className="button primary" onClick={onClose}>Kapat</button>
      </div>
    </Modal>
  )
}
