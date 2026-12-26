use super::*;
use ::windows::{
    Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap},
    Media::Ocr::OcrEngine,
    Storage::Streams::DataWriter,
    Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
};

fn recognize(gray: &image::GrayImage) -> Result<Vec<OcrLine>, PlatformError> {
    let engine = OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| {
        failed("未找到 OCR 语言包，请在 Windows「时间和语言」中安装对应语言的文字识别组件")
    })?;
    let max = OcrEngine::MaxImageDimension().map_err(failed)?;
    let resized;
    let gray = if gray.width().max(gray.height()) > max {
        let scale = max as f64 / gray.width().max(gray.height()) as f64;
        resized = image::imageops::thumbnail(
            gray,
            (gray.width() as f64 * scale).round().max(1.) as u32,
            (gray.height() as f64 * scale).round().max(1.) as u32,
        );
        &resized
    } else {
        gray
    };
    let writer = DataWriter::new().map_err(failed)?;
    writer.WriteBytes(gray.as_raw()).map_err(failed)?;
    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
        &writer.DetachBuffer().map_err(failed)?,
        BitmapPixelFormat::Gray8,
        gray.width() as i32,
        gray.height() as i32,
    )
    .map_err(failed)?;
    let result = engine
        .RecognizeAsync(&bitmap)
        .map_err(failed)?
        .join()
        .map_err(failed)?;
    let mut lines = Vec::new();
    for line in result.Lines().map_err(failed)? {
        lines.push(OcrLine {
            text: line.Text().map_err(failed)?.to_string(),
            confidence: 0.0,
        });
    }
    Ok(lines)
}

impl OcrBackend for WindowsBackend {
    fn recognize_text(&self, bytes: &[u8]) -> Result<OcrResult, PlatformError> {
        let gray = image::load_from_memory(bytes).map_err(failed)?.into_luma8();
        let mut qr_codes = Vec::new();
        let mut decoder = quircs::Quirc::default();
        for code in decoder
            .identify(gray.width() as usize, gray.height() as usize, &gray)
            .flatten()
        {
            if let Some(text) = code
                .decode()
                .ok()
                .and_then(|d| String::from_utf8(d.payload).ok())
            {
                if !text.is_empty() && !qr_codes.contains(&text) {
                    qr_codes.push(text);
                }
            }
        }
        let result = unsafe { RoInitialize(RO_INIT_MULTITHREADED) }
            .map_err(failed)
            .and_then(|_| {
                let lines = recognize(&gray);
                unsafe { RoUninitialize() };
                lines
            });
        let lines = if qr_codes.is_empty() {
            result?
        } else {
            result.unwrap_or_default()
        };
        let text = lines
            .iter()
            .map(|line| line.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        Ok(OcrResult {
            text,
            lines,
            qr_codes,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_qr_even_without_an_ocr_language_pack() {
        let result = WindowsBackend::default()
            .recognize_text(include_bytes!("ocr-test.png"))
            .unwrap();
        assert_eq!(result.qr_codes, ["https://example.com/glint"]);
        if unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.is_ok() {
            let available = OcrEngine::TryCreateFromUserProfileLanguages().is_ok();
            unsafe { RoUninitialize() };
            if available {
                assert!(
                    result.text.contains("123"),
                    "OCR text was {:?}",
                    result.text
                );
            }
        }
    }
}
