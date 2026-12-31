//! Bilgisayarın kendi yazı tanıması. Windows 10 ve 11'de Tesseract'la aynı doğrulukta, onun altıda biri kadar işlemci süresiyle okur; harf harf güven vermez.
//! macOS'ta Tesseract okur: Vision, macOS 15'te Türkçe bilmez; 26'da bilir ama ölçümde üç kat yavaştı.
//! Dilin tanıma parçası kurulu değilse `None` döner ve sayfayı Tesseract okur.
/// Satır: sözcükler ve kutuları (x, y, en, boy; görüntü noktası).
pub type Satir = Vec<(String, [f64; 4])>;

#[cfg(windows)]
mod is {
    use super::Satir;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;
    use windows::core::{HSTRING, Result};

    pub struct Motor(OcrEngine, usize);
    impl Motor {
        pub fn new(langs: &str) -> Option<Motor> {
            // Türkçe tanıma İngilizce sözcükleri de okur; tersi Türkçe harfleri bozar.
            let l = Language::CreateLanguage(&HSTRING::from(if langs.contains("tur") { "tr" } else { "en" })).ok()?;
            if !OcrEngine::IsLanguageSupported(&l).ok()? { return None }
            Some(Motor(OcrEngine::TryCreateFromLanguage(&l).ok()?, OcrEngine::MaxImageDimension().ok()? as usize))
        }
        pub fn read(&self, gray: &[u8], w: usize, h: usize) -> Option<Vec<Satir>> { if w.max(h) > self.1 { return None } self.ask(gray, w, h).ok() }
        fn ask(&self, gray: &[u8], w: usize, h: usize) -> Result<Vec<Satir>> {
            let to = DataWriter::new()?;
            to.WriteBytes(gray)?;
            let pic = SoftwareBitmap::CreateCopyFromBuffer(&to.DetachBuffer()?, BitmapPixelFormat::Gray8, w as i32, h as i32)?;
            let r = self.0.RecognizeAsync(&pic)?.join()?;
            let mut out = vec![];
            for l in r.Lines()? {
                let mut line = vec![];
                for q in l.Words()? { let b = q.BoundingRect()?; line.push((q.Text()?.to_string_lossy(), [b.X as f64, b.Y as f64, b.Width as f64, b.Height as f64])) }
                if !line.is_empty() { out.push(line) }
            }
            Ok(out)
        }
    }
}
#[cfg(not(windows))]
mod is {
    pub struct Motor;
    impl Motor {
        pub fn new(_: &str) -> Option<Motor> { None }
        pub fn read(&self, _: &[u8], _: usize, _: usize) -> Option<Vec<super::Satir>> { None }
    }
}
pub use is::Motor;
