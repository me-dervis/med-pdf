/** Windows'un tarayıcı arayüzünden (WIA) sayfa alır. */
import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { powershell } from './office'

/** Tarayıcı yoksa null, kullanıcı vazgeçerse 'cancel'. */
export async function scanPage(): Promise<Uint8Array | null | 'cancel'> {
  if (process.platform !== 'win32') throw new Error('Tarayıcıdan alma şimdilik yalnızca Windows’ta var. Tarayıcının kendi uygulamasıyla resim kaydedip “Resimlerden PDF” aracını kullan.')
  const file = join(tmpdir(), `medpdf-tarama-${randomUUID()}.jpg`)
  try {
    const r = await powershell(`$m=New-Object -ComObject WIA.DeviceManager;$n=0;foreach($d in $m.DeviceInfos){if($d.Type -eq 1){$n++}}
if($n -eq 0){'yok'}else{$c=New-Object -ComObject WIA.CommonDialog;$i=$c.ShowAcquireImage(1,0,131072,'{B96B3CAE-0728-11D3-9D7B-0000F81EF32E}',$false,$true,$false)
if($i -eq $null){'vazgec'}else{$i.SaveFile($env:M_OUT);'tamam'}}`, { M_OUT: file }, 600_000).catch((e: Error) => { console.error('Tarama', e.message); throw new Error('Tarayıcı yanıt vermedi. Açık ve bağlı olduğunu denetle.') })
    if (r.trim() === 'yok') return null
    return r.trim() === 'tamam' ? await readFile(file) : 'cancel'
  } finally { await rm(file, { force: true }) }
}
