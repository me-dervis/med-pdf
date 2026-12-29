import type { UpdateState } from '../shared/types'
import { Modal } from './Modal'

export function UpdateDialog({ state, version, automatic, onClose, onCheck, onInstall, onPage }: {
  state: UpdateState; version: string; automatic: boolean; onClose(): void; onCheck(): void; onInstall(): void; onPage(): void
}) {
  const next = 'version' in state ? state.version : null
  const title = { idle: 'Güncellemeler', checking: 'Güncelleme aranıyor', current: 'MED-PDF güncel', unsupported: 'Güncelleme kaynağı tanımlı değil',
    downloading: `MED-PDF ${next} indiriliyor`, ready: `MED-PDF ${next} hazır`, installing: `MED-PDF ${next} kuruluyor`, available: `MED-PDF ${next} çıktı`, error: 'Güncelleme alınamadı' }[state.phase]
  return (
    <Modal onClose={onClose} className="update">
      <div className="update-sheets" aria-hidden="true">
        {next && <div className="sheet old">{version}</div>}
        <div className="sheet new">{next ?? version}</div>
      </div>
      <div className="update-body">
        <h2>{title}</h2>
        {state.phase === 'unsupported' && <p>Bu kopya bir GitHub deposuna bağlı değil. Yeni sürümleri elle kurman gerekir.</p>}
        {(state.phase === 'current' || state.phase === 'idle') && <p>Kurulu sürüm {version}. {automatic ? 'Yeni sürüm çıkınca kendiliğinden indirilir.' : 'Kendiliğinden güncelleme kapalı; yeni sürümü görmek için şimdi denetle.'}</p>}
        {state.phase === 'error' && <p>{state.message}</p>}
        {state.phase === 'downloading' && (
          <><progress max={100} value={state.percent} aria-label="İndirme" /><p>Yüzde {state.percent}. İndirme sürerken çalışmaya devam edebilirsin.</p></>
        )}
        {state.phase === 'ready' && !state.manual && <p>MED-PDF kapanır, yenilenir ve kendiliğinden yeniden açılır. Kaydedilmemiş belgeler önce sana sorulur.</p>}
        {state.phase === 'available' && <p>Bu bilgisayarda MED-PDF paket olarak kurulu ve kendini yenileyemez. İndirme sayfasından yeni .deb dosyasını indirip kur; ayarların yerinde kalır.</p>}
        {state.phase === 'installing' && <p>Bir şey yapman gerekmiyor. MED-PDF birazdan kendiliğinden yeniden açılır.</p>}
        {state.phase === 'ready' && state.manual && (
          <><p>MED-PDF kapanır ve kurulum penceresi açılır. Kaydedilmemiş belgeler önce sana sorulur.</p>
            <ol><li>MED-PDF simgesini Uygulamalar klasörüne sürükle.</li><li>Sorarsa “Değiştir” de.</li><li>MED-PDF’i Uygulamalar’dan yeniden aç.</li></ol></>
        )}
        {'notes' in state && state.notes && <div className="notes"><h3>Bu sürümde</h3><p>{state.notes}</p></div>}
        <div className="actions">
          {state.phase !== 'installing' && <button className="button quiet" onClick={onClose}>{state.phase === 'ready' ? state.manual || !automatic ? 'Sonra' : 'Çıkarken kur' : 'Kapat'}</button>}
          {state.phase === 'error' && <button className="button" onClick={onPage}>İndirme sayfasını aç</button>}
          {state.phase === 'available' && <button className="button primary" onClick={onPage}>İndirme sayfasını aç</button>}
          {state.phase === 'ready' && <button className="button primary" onClick={onInstall}>{state.manual ? 'Kapat ve kur' : 'Şimdi güncelle'}</button>}
          {(state.phase === 'current' || state.phase === 'error' || state.phase === 'idle') && <button className="button primary" onClick={onCheck}>Şimdi denetle</button>}
        </div>
      </div>
    </Modal>
  )
}
