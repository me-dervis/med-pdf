// Hazır klasörden kurulum paketi. Paketleyici, 0.21 ile aynıdır: kayıt anahtarları, kurulum yeri ve güncelleme dosyaları değişmez.
const { version } = require('../pencere/tauri.conf.json')
const name = process.env.MEDPDF_AD ?? 'MED-PDF-RUST'
const real = name === 'MED-PDF'
const [owner, repo] = real ? (process.env.GITHUB_REPOSITORY ?? '').split('/') : []
// Windows kaydı kurulum betiğindedir: hazır kurulum, Acrobat'ın .pdf kaydının üstüne yazıyor.
const fileAssociations = [{ ext: 'pdf', name: 'PDF belgesi', role: 'Editor', mimeType: 'application/pdf' }]
/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: real ? 'org.medpdf.app' : 'org.medpdf.rust', productName: name, extraMetadata: { version, productName: name, name: name.toLowerCase() }, electronVersion: '45.0.0',
  directories: { output: 'dist', buildResources: 'build' },
  publish: owner && repo ? { provider: 'github', owner, repo } : null,
  win: { target: [{ target: 'nsis', arch: ['x64'] }], artifactName: `${name}-Kurulum-\${version}.\${ext}` },
  nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, installerLanguages: ['tr_TR', 'en_US'], include: real ? 'build/installer-asil.nsh' : 'build/installer.nsh',
    installerSidebar: 'build/installerSidebar.bmp', uninstallerSidebar: 'build/installerSidebar.bmp', installerHeader: 'build/installerHeader.bmp', createDesktopShortcut: true, shortcutName: name, deleteAppDataOnUninstall: false, packElevateHelper: false },
  mac: { identity: null, target: ['dmg', 'zip'], artifactName: `${name}-\${version}-\${arch}.\${ext}` },
  dmg: { background: 'build/background.png', window: { width: 600, height: 400 }, contents: [{ x: 150, y: 225 }, { x: 450, y: 225, type: 'link', path: '/Applications' }] },
  linux: { fileAssociations, target: ['AppImage', 'deb'], category: 'Office', maintainer: 'MED-PDF', executableName: name.toLowerCase(), artifactName: `${name}-\${version}-\${arch}.\${ext}` },
  // Varsayılan bağımlılıklar ve kurulum betikleri Electron içindir.
  deb: { depends: ['libwebkit2gtk-4.1-0', 'libgtk-3-0', 'xdg-utils'], recommends: ['gstreamer1.0-plugins-good'], afterInstall: 'uyg/betik/deb-kur.sh', afterRemove: 'uyg/betik/deb-kaldir.sh' }
}
