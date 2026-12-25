import type { UpdateState } from '../shared/types'
import { Modal } from './Modal'

export function UpdateDialog({ state, version, onClose, onCheck, onInstall }: {
  state: UpdateState; version: string; onClose(): void; onCheck(): void; onInstall(): void
}) {
  const next = 'version' in state ? state.version : null
  const title = { idle: 'Güncellemeler', checking: 'Güncelleme aranıyor', current: 'MED-PDF güncel', unsupported: 'Güncelleme kaynağı tanımlı değil',
    downloading: `MED-PDF ${next} indiriliyor`, ready: `MED-PDF ${next} hazır`, error: 'Güncelleme alınamadı' }[state.phase]
  return (
    <Modal onClose={onClose} className="update">
      <div className="update-sheets" aria-hidden="true">
        {next && <div className="sheet old">{version}</div>}
        <div className="sheet new">{next ?? version}</div>
      </div>
      <div className="update-body">
        <h2>{title}</h2>
        {state.phase === 'unsupported' && <p>Bu kopya bir GitHub deposuna bağlı değil. Yeni sürümleri elle kurman gerekir.</p>}
        {(state.phase === 'current' || state.phase === 'idle') && <p>Kurulu sürüm {version}. Yeni sürüm çıkınca kendiliğinden indirilir.</p>}
        {state.phase === 'error' && <p>{state.message}</p>}
        {state.phase === 'downloading' && (
          <><progress max={100} value={state.percent} aria-label="İndirme" /><p>Yüzde {state.percent}. İndirme sürerken çalışmaya devam edebilirsin.</p></>
        )}
        {state.phase === 'ready' && <p>Kurulum için uygulama yeniden başlar. Kaydedilmemiş belgeler önce sana sorulur.</p>}
        {'notes' in state && state.notes && <div className="notes"><h3>Bu sürümde</h3><p>{state.notes}</p></div>}
        <div className="actions">
          <button className="button quiet" onClick={onClose}>{state.phase === 'ready' ? 'Çıkarken kur' : 'Kapat'}</button>
          {state.phase === 'ready' && <button className="button primary" onClick={onInstall}>Yeniden başlat ve kur</button>}
          {(state.phase === 'current' || state.phase === 'error' || state.phase === 'idle') && <button className="button primary" onClick={onCheck}>Şimdi denetle</button>}
        </div>
      </div>
    </Modal>
  )
}
