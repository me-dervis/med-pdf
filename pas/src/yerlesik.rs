//! Bilgisayarın kendi yazı tanıması. Windows 10 ve 11'de Tesseract'la aynı doğrulukta, onun altıda biri kadar işlemci süresiyle okur; harf harf güven vermez.
//! macOS'ta Vision kullanılır; Türkçeyi bilmeyen eski sürümlerde yine Tesseract okur.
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
#[cfg(target_os = "macos")]
mod is {
    use super::Satir;
    use objc2::AnyThread;
    use objc2::rc::autoreleasepool;
    use objc2_foundation::{NSArray, NSData, NSDictionary, NSRange, NSString};
    use objc2_vision::{VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel};

    pub struct Motor(&'static str);
    /// Gri görüntünün BMP dosyası; Vision dosya baytlarını doğrudan okur.
    fn bmp(gray: &[u8], w: usize, h: usize) -> Vec<u8> {
        let row = w.div_ceil(4) * 4;
        let mut o = Vec::with_capacity(1078 + row * h);
        o.extend(b"BM"); for n in [(1078 + row * h) as u32, 0, 1078, 40, w as u32, h as u32, 1 | 8 << 16, 0, (row * h) as u32, 11811, 11811, 256, 0] { o.extend(n.to_le_bytes()) }
        for i in 0..=255u8 { o.extend([i, i, i, 0]) }
        for y in (0..h).rev() { o.extend(&gray[y * w..(y + 1) * w]); o.resize(o.len() + row - w, 0) }
        o
    }
    impl Motor {
        pub fn new(langs: &str) -> Option<Motor> {
            let want = if langs.contains("tur") { "tr-TR" } else { "en-US" };
            autoreleasepool(|_| unsafe {
                let r = VNRecognizeTextRequest::new();
                r.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
                r.supportedRecognitionLanguagesAndReturnError().ok()?.iter().any(|l| l.to_string() == want).then_some(Motor(want))
            })
        }
        pub fn read(&self, gray: &[u8], w: usize, h: usize) -> Option<Vec<Satir>> {
            autoreleasepool(|_| unsafe {
                let r = VNRecognizeTextRequest::new();
                r.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
                r.setUsesLanguageCorrection(true);
                let langs: Vec<_> = [self.0, "en-US"].iter().take(if self.0 == "en-US" { 1 } else { 2 }).map(|l| NSString::from_str(l)).collect();
                r.setRecognitionLanguages(&NSArray::from_retained_slice(&langs));
                let from = VNImageRequestHandler::initWithData_options(VNImageRequestHandler::alloc(), &NSData::from_vec(bmp(gray, w, h)), &NSDictionary::new());
                let ask: &VNRequest = &r;
                from.performRequests_error(&NSArray::from_slice(&[ask])).ok()?;
                let mut out = vec![];
                for o in r.results()? {
                    let Some(t) = o.topCandidates(1).firstObject() else { continue };
                    let whole = t.string().to_string();
                    let mut line = vec![];
                    // Sözcüklerin yeri UTF-16 aralığıyla sorulur.
                    let mut from = 0usize;
                    for part in whole.split_inclusive(char::is_whitespace) {
                        let word = part.trim_end();
                        if !word.is_empty() && let Ok(b) = t.boundingBoxForRange_error(NSRange::new(from, word.encode_utf16().count())) {
                            let b = b.boundingBox();
                            // Vision'da y aşağıdan yukarı, ölçüler görüntünün oranıdır.
                            line.push((word.to_string(), [b.origin.x * w as f64, (1.0 - b.origin.y - b.size.height) * h as f64, b.size.width * w as f64, b.size.height * h as f64]));
                        }
                        from += part.encode_utf16().count();
                    }
                    if !line.is_empty() { out.push(line) }
                }
                Some(out)
            })
        }
    }
}
#[cfg(not(any(windows, target_os = "macos")))]
mod is {
    pub struct Motor;
    impl Motor {
        pub fn new(_: &str) -> Option<Motor> { None }
        pub fn read(&self, _: &[u8], _: usize, _: usize) -> Option<Vec<super::Satir>> { None }
    }
}
pub use is::Motor;
