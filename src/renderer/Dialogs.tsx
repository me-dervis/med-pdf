import { useEffect, useState } from 'react'
import type { DocState, Properties, Settings, TrustedCert, Zoom } from '../shared/types'
import { Modal } from './Modal'
import { PAPERS } from './Reading'
import { setTheme, THEME_NAMES, useTheme, type ThemeChoice } from './theme'

const PT_MM = 25.4 / 72
const when = (t: number | null): string => t === null ? '' : new Date(t).toLocaleString('tr', { dateStyle: 'long', timeStyle: 'short' })
const fileSize = (n: number): string => {
  const [v, unit] = n < 1024 ? [n, 'bayt'] : n < 1024 ** 2 ? [n / 1024, 'KB'] : [n / 1024 ** 2, 'MB']
  return `${v.toLocaleString('tr', { maximumFractionDigits: v < 10 && unit !== 'bayt' ? 1 : 0 })} ${unit}`
}

export interface Question { title: string; text: string; yes: string; no?: string; danger?: boolean }
/** Uygulamanın kendi onay penceresi. İlk odak güvenli düğmededir: yazarken basılan Enter değişikliği onaylamaz. */
export function ConfirmDialog({ ask, onAnswer }: { ask: Question; onAnswer(ok: boolean): void }) {
  return (
    <Modal onClose={() => onAnswer(false)} className="confirm" alert>
      <h2>{ask.title}</h2>
      <p>{ask.text}</p>
      <div className="actions">
        <button type="button" className={ask.no ? 'button primary' : 'button quiet'} autoFocus onClick={() => onAnswer(false)}>{ask.no ?? 'Vazgeç'}</button>
        <button type="button" className={ask.danger ? 'button danger' : 'button'} onClick={() => onAnswer(true)}>{ask.yes}</button>
      </div>
    </Modal>
  )
}

export function PropertiesDialog({ doc, page, onClose }: { doc: DocState; page: number; onClose(): void }) {
  const [p, setP] = useState<(Properties & { size: number }) | null>(null)
  const [error, setError] = useState('')
  useEffect(() => { window.medpdf.properties(doc.id).then(setP, (e: Error) => setError(e.message)) }, [doc.id, doc.revision])
  const sheet = doc.info.pages[Math.min(page, doc.info.pages.length - 1)]
  const mm = (n: number): string => (n * PT_MM).toLocaleString('tr', { maximumFractionDigits: 0 })
  const may = p?.allowed && ([['yazdırma', p.allowed.print], ['değiştirme', p.allowed.change], ['kopyalama', p.allowed.copy], ['not ekleme', p.allowed.note]] as const)
  const banned = may ? may.filter(([, ok]) => !ok).map(([n]) => n) : []
  const rows: [string, string][] = p ? [
    ['Başlık', p.title], ['Yazar', p.author], ['Konu', p.subject], ['Anahtar sözcükler', p.keywords],
    ['Oluşturulma', when(p.created)], ['Değiştirilme', when(p.modified)], ['Hazırlayan uygulama', p.creator], ['PDF üreticisi', p.producer],
    ['Konum', doc.path ?? 'Henüz kaydedilmedi'], ['Dosya boyutu', fileSize(p.size)], ['PDF sürümü', p.version],
    ['Sayfa sayısı', String(doc.info.pages.length)], ['Bu sayfanın boyutu', `${mm(sheet.width)} x ${mm(sheet.height)} mm`],
    ['Ekran okuyucu etiketleri', p.tagged ? 'Var' : 'Yok'],
    ['Koruma', p.allowed ? `Şifreli.${banned.length ? ` İzin verilmeyen: ${banned.join(', ')}` : ' Bütün işlemlere izin var'}` : 'Yok'],
    ['Elektronik imza', doc.info.signatures ? String(doc.info.signatures) : 'Yok']
  ] : []
  return (
    <Modal onClose={onClose} className="properties">
      <h2>Belge özellikleri</h2>
      <p>{doc.name}</p>
      {error ? <p className="field-error" role="alert">{error}</p>
        : <dl>{rows.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
      <div className="actions"><button className="button primary" autoFocus onClick={onClose}>Kapat</button></div>
    </Modal>
  )
}

/** Sertifika listesi hemen değişir; güven kararı ana süreçteki onay penceresinde verilir. */
function TrustedCerts() {
  const [list, setList] = useState<TrustedCert[]>([])
  const [error, setError] = useState('')
  const act = (p: Promise<TrustedCert[]>): void => { setError(''); p.then(setList, (e: Error) => setError(e.message)) }
  useEffect(() => act(window.medpdf.trusted()), [])
  return (
    <>
      <h3>Güvenilen sertifikalar</h3>
      <p>Tanınan e-imza kurumları hazır gelir. Şirketinin kendi sertifikası varsa buradan tanıt.</p>
      {list.length > 0 && <ul className="trusted">{list.map((t) => <li key={t.id}><span>{t.name}<small>Veren: {t.issuer}, {new Date(t.validTo).toLocaleDateString('tr')} tarihine kadar</small></span>
        <button type="button" className="button quiet" aria-label={`${t.name}: güveni kaldır`} onClick={() => act(window.medpdf.removeTrusted(t.id))}>Kaldır</button></li>)}</ul>}
      <button type="button" className="button" onClick={() => act(window.medpdf.addTrusted())}>Sertifika ekle</button>
      {error && <p className="field-error" role="alert">{error}</p>}
    </>
  )
}

const zoomKey = (z: Zoom): string => String(z)
export function PreferencesDialog({ settings, onSave, onClearRecent, onClose }: {
  settings: Settings; onSave(s: Settings): Promise<void>; onClearRecent(): void; onClose(): void
}) {
  const [s, setS] = useState(settings)
  const theme = useTheme()
  const [look, setLook] = useState<ThemeChoice>(theme)
  const [cleared, setCleared] = useState(false)
  const set = <K extends keyof Settings>(k: K, v: Settings[K]): void => setS({ ...s, [k]: v })
  const check = (k: 'remember' | 'reopen' | 'autoUpdate' | 'spelling' | 'formMemory' | 'toolRow', label: string, hint: string) => (
    <label className="option"><input type="checkbox" checked={s[k]} onChange={(e) => set(k, e.target.checked)} /><span>{label}<small>{hint}</small></span></label>
  )
  return (
    <Modal onClose={onClose} className="preferences">
      <form onSubmit={(e) => { e.preventDefault(); setTheme(look); void onSave(s).then(onClose) }}>
        <h2>Tercihler</h2>
        <div className="preferences-body">
          <h3>Görünüm</h3>
          <label className="pick">Tema
            <select autoFocus value={look} onChange={(e) => setLook(e.target.value as ThemeChoice)}>{Object.entries(THEME_NAMES).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
          <label className="pick">Belge açılırken yakınlık
            <select value={zoomKey(s.zoom)} onChange={(e) => set('zoom', e.target.value === '1' ? 1 : e.target.value as Zoom)}>
              <option value="fit">Genişliğe sığdır</option><option value="page">Sayfaya sığdır</option><option value="1">Gerçek boyut</option></select></label>
          <label className="pick">Belge açılırken sayfa düzeni
            <select value={s.layout} onChange={(e) => set('layout', e.target.value as Settings['layout'])}>
              <option value="single">Tek sayfa</option><option value="double">İki sayfa</option><option value="cover">Kapaklı iki sayfa</option></select></label>
          <label className="pick">Belge renkleri
            <select value={s.paper} onChange={(e) => set('paper', e.target.value as Settings['paper'])}><option value="normal">Belgenin kendi renkleri</option>{(['night', 'sepia', 'contrast', 'custom'] as const).map((p) => <option key={p} value={p}>{PAPERS[p]!.name}</option>)}</select></label>
          {s.paper === 'custom' && <div className="pick"><span>Zemin ve yazı</span><span className="hues"><input type="color" aria-label="Zemin rengi" value={s.paperBack} onChange={(e) => set('paperBack', e.target.value)} /><input type="color" aria-label="Yazı rengi" value={s.paperInk} onChange={(e) => set('paperInk', e.target.value)} /></span></div>}
          {check('toolRow', 'Sık kullanılan araçları çubukta göster', 'Araçlar penceresinde yıldızladıkların sayfanın üstünde durur.')}
          <h3>Belgeler</h3>
          {check('remember', 'Son dosyaları hatırla', 'Belge, kaldığın sayfadan açılır. Kapatırsan liste silinir.')}
          {check('reopen', 'Son oturumu aç', 'Uygulama açılınca kapatırken açık olan belgeler gelir.')}
          <button type="button" className="button" disabled={cleared} onClick={() => { onClearRecent(); setCleared(true) }}>{cleared ? 'Liste temizlendi' : 'Son dosyalar listesini temizle'}</button>
          <h3>Notlar ve formlar</h3>
          <label className="pick">Notlarda görünen ad
            <input type="text" value={s.author} maxLength={80} placeholder="Boşsa yazılmaz" onChange={(e) => set('author', e.target.value)} /></label>
          {check('spelling', 'Not yazarken yazım denetimi', 'Türkçe ve İngilizce. Sözlük bir kez internetten indirilir; yazdıkların bilgisayarından çıkmaz.')}
          {check('formMemory', 'Form alanlarında önceki yazdıklarımı öner', 'Aynı adlı alanlarda. Yalnızca bu bilgisayarda saklanır; parola alanları saklanmaz. Kapatınca silinir.')}
          <TrustedCerts />
          <h3>Güncelleme</h3>
          {check('autoUpdate', 'Güncellemeleri kendiliğinden indir', 'Kapalıyken yalnızca sen denetleyince aranır.')}
        </div>
        <div className="actions">
          <button type="button" className="button quiet" onClick={onClose}>Vazgeç</button>
          <button className="button primary">Kaydet</button>
        </div>
      </form>
    </Modal>
  )
}
