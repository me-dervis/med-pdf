/** Kurulu Microsoft Office ya da LibreOffice ile belgeyi PDF'e çevirir, Outlook'ta taslak açar. Dosyadaki makrolar çalıştırılmaz. */
import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'

export const OFFICE = { word: ['docx', 'doc', 'rtf', 'odt'], excel: ['xlsx', 'xls', 'csv', 'ods'], powerpoint: ['pptx', 'ppt', 'odp'] }
const kindOf = (ext: string): keyof typeof OFFICE | undefined => (Object.keys(OFFICE) as (keyof typeof OFFICE)[]).find((k) => OFFICE[k].includes(ext))

/** Betik metni sabittir; dosya adları ortam değişkeniyle geçer, komutun parçası olamaz. */
export function powershell(script: string, env: Record<string, string>, timeout = 180_000): Promise<string> {
  return new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Sta', '-EncodedCommand', Buffer.from(`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8\n${script}`, 'utf16le').toString('base64')],
    { env: { ...process.env, ...env }, timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (e, out, err) => e ? reject(Object.assign(new Error(err || e.message), { killed: e.killed })) : resolve(out)))
}
const SCRIPTS = {
  // 3: makrolar kapalı. Parola sorusu pencerede kalmasın diye boşa bir parola verilir; korumalı dosya hata döner.
  word: `$a=New-Object -ComObject Word.Application;try{$a.Visible=$false;$a.DisplayAlerts=0;$a.AutomationSecurity=3
$d=$a.Documents.Open($env:M_IN,$false,$true,$false,'-');$d.ExportAsFixedFormat($env:M_OUT,17);$d.Close([ref]0)}finally{$a.Quit([ref]0)}`,
  excel: `$a=New-Object -ComObject Excel.Application;try{$a.Visible=$false;$a.DisplayAlerts=$false;$a.AutomationSecurity=3;$a.AskToUpdateLinks=$false
$b=$a.Workbooks.Open($env:M_IN,0,$true,5,'-');$b.ExportAsFixedFormat(0,$env:M_OUT);$b.Close($false)}finally{$a.Quit()}`,
  // PowerPoint tek süreçtir; kullanıcının açık sunusu varsa kapatılmaz.
  powerpoint: `$a=New-Object -ComObject PowerPoint.Application;try{$a.AutomationSecurity=3
$p=$a.Presentations.Open($env:M_IN,-1,0,0);$p.SaveAs($env:M_OUT,32);$p.Close()}finally{if($a.Presentations.Count -eq 0){$a.Quit()}}`
}
const PROG = { word: 'Word.Application', excel: 'Excel.Application', powerpoint: 'PowerPoint.Application' }

async function libreOffice(): Promise<string | null> {
  for (const p of [process.env.ProgramFiles && join(process.env.ProgramFiles, 'LibreOffice/program/soffice.exe'), '/Applications/LibreOffice.app/Contents/MacOS/soffice', '/usr/bin/soffice', '/usr/local/bin/soffice'])
    if (p) try { await access(p); return p } catch { /* sıradaki */ }
  return null
}

export async function officeToPdf(path: string): Promise<Uint8Array> {
  const kind = kindOf(extname(path).slice(1).toLowerCase())
  if (!kind) throw new Error('Bu dosya türü çevrilemiyor.')
  const dir = await mkdtemp(join(tmpdir(), 'medpdf-ofis-'))
  const out = join(dir, 'cikti.pdf')
  try {
    let failure = ''
    if (process.platform === 'win32') {
      const has = await powershell(`if([type]::GetTypeFromProgID('${PROG[kind]}')){'1'}`, {}).catch(() => '')
      if (has.trim() === '1') {
        try { await powershell(SCRIPTS[kind], { M_IN: path, M_OUT: out }); return await readFile(out) }
        catch (e) { console.error('Office çevirisi', (e as Error).message); failure = 'Office bu dosyayı çeviremedi. Dosya parolalı, bozuk ya da başka bir programda açık olabilir.' }
      }
    }
    const lo = await libreOffice()
    if (lo) {
      await new Promise<void>((ok, no) => execFile(lo, [`-env:UserInstallation=file:///${join(dir, 'profil').replaceAll('\\', '/')}`, '--headless', '--convert-to', 'pdf', '--outdir', dir, path], { timeout: 180_000, windowsHide: true }, (e) => e ? no(new Error('LibreOffice bu dosyayı çeviremedi.')) : ok()))
      return await readFile(join(dir, basename(path).replace(/\.[^.]+$/, '.pdf')))
    }
    throw new Error(failure || 'Bu dosyayı çevirmek için bilgisayarda Microsoft Office ya da LibreOffice kurulu olmalı.')
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined) }
}

/** Taslağı ekranda açar; göndermek kullanıcıya kalır. Outlook yoksa false döner. */
export async function outlookDraft(file: string, subject: string): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const out = await powershell(`if([type]::GetTypeFromProgID('Outlook.Application')){$a=New-Object -ComObject Outlook.Application;$m=$a.CreateItem(0);$m.Subject=$env:M_KONU;[void]$m.Attachments.Add($env:M_IN);$m.Display($false);'1'}`, { M_IN: file, M_KONU: subject }, 60_000).catch(() => '')
  return out.trim() === '1'
}
