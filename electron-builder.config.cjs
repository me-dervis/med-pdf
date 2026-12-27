// Güncelleme kaynağı: GitHub Actions'ta otomatik gelir, yerelde GITHUB_REPOSITORY=sahip/depo ile verilir.
const [owner, repo] = (process.env.GITHUB_REPOSITORY ?? '').split('/')

// Windows kaydı build/installer.nsh içinde: hazır kurulum, Acrobat'ın .pdf kaydının üstüne yazıyor.
const fileAssociations = [{ ext: 'pdf', name: 'PDF belgesi', role: 'Editor', mimeType: 'application/pdf' }]

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'org.medpdf.app',
  productName: 'MED-PDF',
  directories: { output: 'dist', buildResources: 'build' },
  files: ['out/**', 'package.json', 'src/engine/fonts/OFL.txt', '!**/*.map', '!node_modules/@embedpdf/pdfium/dist/index.browser.js', '!node_modules/@fontsource-variable/**', '!node_modules/tesseract.js-core/tesseract-core{,-lstm,-simd,-relaxedsimd,-relaxedsimd-lstm}.*', '!node_modules/tesseract.js-core/*.wasm.js', '!node_modules/@tesseract.js-data/*/4.0.0/**', '!node_modules/react/**', '!node_modules/react-dom/**'],
  beforePack: ({ electronPlatformName }) => { if (electronPlatformName === 'win32') require('./native/derle.cjs')() },
  asarUnpack: ['node_modules/@embedpdf/pdfium/dist/pdfium.wasm', 'node_modules/@koromix/**'],
  // Başka bir program MED-PDF.exe'yi kendi kodunu çalıştırmak için kullanamasın. Otomatik testler hata ayıklama kapısını ister.
  electronFuses: { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: process.env.MEDPDF_DENEME === '1', enableEmbeddedAsarIntegrityValidation: true, onlyLoadAppFromAsar: true },
  electronLanguages: ['tr', 'en-US'],
  publish: owner && repo ? { provider: 'github', owner, repo } : null,
  win: { extraResources: [{ from: 'native/bin/medpdf-yazdir.exe', to: 'medpdf-yazdir.exe' }], target: [{ target: 'nsis', arch: ['x64'] }], artifactName: 'MED-PDF-Kurulum-${version}.${ext}' },
  nsis: {
    oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, installerLanguages: ['tr_TR', 'en_US'],
    include: 'build/installer.nsh', installerSidebar: 'build/installerSidebar.bmp', uninstallerSidebar: 'build/installerSidebar.bmp',
    installerHeader: 'build/installerHeader.bmp', createDesktopShortcut: true, shortcutName: 'MED-PDF', deleteAppDataOnUninstall: false
  },
  // Apple sertifikası olmadan yerel (ad-hoc) imza: hiç imzasız paketi macOS "hasar görmüş" diye tümden reddediyor.
  mac: { identity: '-', hardenedRuntime: false, fileAssociations, target: ['dmg', 'zip'].map((target) => ({ target, arch: ['x64', 'arm64'] })), category: 'public.app-category.productivity', artifactName: 'MED-PDF-${version}-${arch}.${ext}' },
  dmg: { background: 'build/background.png', window: { width: 600, height: 400 }, contents: [{ x: 150, y: 225 }, { x: 450, y: 225, type: 'link', path: '/Applications' }] },
  linux: { fileAssociations, target: ['AppImage', 'deb'], category: 'Office', maintainer: 'MED-PDF', artifactName: 'MED-PDF-${version}-${arch}.${ext}' }
}
