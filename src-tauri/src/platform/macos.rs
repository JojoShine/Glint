use super::{
    AudioRecordConfig, CaptureBackend, DisplayInfo, LongshotSource, MediaBackend, MenuBarBackend,
    OcrBackend, OcrResult, PasteboardSnapshot, PermissionStatus, PlatformError, ScreenRecordConfig,
    WindowRect,
};
use crate::geometry::CropRectU32;
use std::ffi::{c_char, c_void, CStr, CString};
use std::path::Path;

extern "C" {
    fn glint_free_string(ptr: *mut c_char);
    fn glint_free_bytes(ptr: *mut u8, len: usize);

    fn glint_check_permissions() -> *mut c_char;
    fn glint_request_permission(permission: *const c_char) -> *mut c_char;
    fn glint_open_permission_settings(permission: *const c_char) -> *mut c_char;
    fn glint_elevate_overlay_window(ns_window_ptr: *mut std::ffi::c_void);
    fn glint_play_shutter_sound();
    fn glint_show_user_feedback(
        title: *const c_char,
        message: *const c_char,
        is_error: bool,
        permission_to_open: *const c_char,
        reveal_path: *const c_char,
    );

    fn glint_list_displays_json() -> *mut c_char;
    fn glint_window_mask(
        display_id: u32, window_id: u32, x: f64, y: f64, w: f64, h: f64, shadow: bool,
    ) -> *mut c_char;
    fn glint_list_windows_json() -> *mut c_char;
    fn glint_capture_display_png(
        display_id: u32,
        out_data: *mut *mut u8,
        out_len: *mut usize,
    ) -> *mut c_char;

    fn glint_open_longshot(
        display_id: u32,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
        out: *mut *mut c_void,
    ) -> *mut c_char;
    fn glint_read_longshot(handle: *mut c_void, dst: *mut u8, width: u32, height: u32) -> i32;
    fn glint_close_longshot(handle: *mut c_void);

    fn glint_read_pasteboard_json() -> *mut c_char;
    fn glint_write_clipboard_png(bytes: *const u8, len: usize) -> *mut c_char;
    fn glint_write_clipboard_text(text: *const c_char) -> *mut c_char;
    fn glint_reveal_in_finder(path: *const c_char) -> *mut c_char;
    fn glint_open_external_url(url: *const c_char) -> *mut c_char;
    fn glint_vision_ocr_png(bytes: *const u8, len: usize) -> *mut c_char;
    #[cfg(test)]
    fn glint_generate_test_text_png(
        text: *const c_char,
        out_data: *mut *mut u8,
        out_len: *mut usize,
    ) -> *mut c_char;
    #[cfg(test)]
    fn glint_generate_qr_png(
        payload: *const c_char,
        out_data: *mut *mut u8,
        out_len: *mut usize,
    ) -> *mut c_char;
    fn glint_start_screen_record(config_json: *const c_char) -> *mut c_char;
    fn glint_stop_screen_record() -> *mut c_char;
    fn glint_start_audio_record(config_json: *const c_char) -> *mut c_char;
    fn glint_stop_audio_record() -> *mut c_char;
    fn glint_menubar_hider_init();
    fn glint_menubar_hider_toggle(hidden: bool) -> bool;
    fn glint_menubar_hider_state() -> bool;
    #[cfg(test)]
    fn glint_menubar_hider_has_visible_item() -> bool;
}

pub fn permission_settings_url(permission: &str) -> String {
    match permission {
        "screen_recording" => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
                .to_string()
        }
        "accessibility" => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
                .to_string()
        }
        "microphone" => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone".to_string()
        }
        _ => "x-apple.systempreferences:com.apple.preference.security".to_string(),
    }
}

pub fn map_native_error(raw: &str) -> PlatformError {
    let trimmed = raw.trim();
    if let Some(perm) = trimmed.strip_prefix("PERMISSION_DENIED:") {
        let perm = perm.trim();
        return PlatformError::PermissionDenied {
            permission: perm.to_string(),
            settings_url: permission_settings_url(perm),
        };
    }
    let msg = trimmed.strip_prefix("ERROR:").unwrap_or(trimmed).trim();
    PlatformError::Failed(msg.to_string())
}

pub fn parse_window_list_json(raw: &str) -> Result<Vec<WindowRect>, PlatformError> {
    if raw.starts_with("PERMISSION_DENIED:") || raw.starts_with("ERROR:") {
        return Err(map_native_error(raw));
    }
    serde_json::from_str(raw)
        .map_err(|e| PlatformError::Failed(format!("failed to parse window list JSON: {e}")))
}

pub fn parse_display_list_json(raw: &str) -> Result<Vec<DisplayInfo>, PlatformError> {
    if raw.starts_with("PERMISSION_DENIED:") || raw.starts_with("ERROR:") {
        return Err(map_native_error(raw));
    }
    serde_json::from_str(raw)
        .map_err(|e| PlatformError::Failed(format!("failed to parse display list JSON: {e}")))
}

/// Safely reads an owned C string returned by Swift FFI, returning an error if null.
pub fn consume_c_string<F>(ptr: *mut c_char, free_fn: F) -> Result<String, PlatformError>
where
    F: FnOnce(*mut c_char),
{
    if ptr.is_null() {
        return Err(PlatformError::Failed(
            "native bridge returned null pointer".to_string(),
        ));
    }
    let result = unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned();
    free_fn(ptr);
    Ok(result)
}

fn take_c_string(ptr: *mut c_char) -> Result<String, PlatformError> {
    consume_c_string(ptr, |p| unsafe { glint_free_string(p) })
}

#[tauri::command]
pub async fn window_mask(
    display_id: u32,
    window_id: u32,
    frame: crate::geometry::RectF64,
    shadow: bool,
) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ptr = unsafe {
            glint_window_mask(display_id, window_id, frame.x, frame.y, frame.w, frame.h, shadow)
        };
        take_c_string(ptr).ok()
    })
    .await
    .ok()
    .flatten()
}

fn check_ok_response(ptr: *mut c_char) -> Result<(), PlatformError> {
    let raw = take_c_string(ptr)?;
    if raw == "OK" {
        Ok(())
    } else {
        Err(map_native_error(&raw))
    }
}

#[derive(Default)]
pub struct MacOsBackend;

impl MacOsBackend {
    pub fn new() -> Self {
        Self
    }
}

struct MacLongshot {
    handle: std::ptr::NonNull<c_void>,
    crop: CropRectU32,
    buffer: Vec<u8>,
}

// The handle is uniquely owned here. Swift serializes frame access on its capture queue.
unsafe impl Send for MacLongshot {}

impl Drop for MacLongshot {
    fn drop(&mut self) {
        unsafe { glint_close_longshot(self.handle.as_ptr()) }
    }
}

impl LongshotSource for MacLongshot {
    fn take_frame(&mut self) -> Result<Option<image::RgbaImage>, PlatformError> {
        let CropRectU32 { width, height, .. } = self.crop;
        let len = width as usize * height as usize * 4;
        self.buffer.reserve(len);
        // Swift writes exactly width * height BGRA pixels on success, with row padding removed.
        unsafe {
            match glint_read_longshot(
                self.handle.as_ptr(),
                self.buffer.as_mut_ptr(),
                width,
                height,
            ) {
                0 => return Ok(None),
                1 => self.buffer.set_len(len),
                _ => return Err(PlatformError::Failed("滚动截图流已中断".into())),
            }
        }
        let mut pixels = std::mem::take(&mut self.buffer);
        for pixel in pixels.chunks_exact_mut(4) {
            pixel.swap(0, 2);
        }
        Ok(image::RgbaImage::from_raw(width, height, pixels))
    }
}

impl CaptureBackend for MacOsBackend {
    fn check_permissions(&self) -> Result<PermissionStatus, PlatformError> {
        let raw = take_c_string(unsafe { glint_check_permissions() })?;
        if raw.starts_with("ERROR:") || raw.starts_with("PERMISSION_DENIED:") {
            return Err(map_native_error(&raw));
        }
        serde_json::from_str(&raw)
            .map_err(|e| PlatformError::Failed(format!("failed to parse permissions JSON: {e}")))
    }

    fn request_permission(&self, permission: &str) -> Result<(), PlatformError> {
        let c_perm = CString::new(permission)
            .map_err(|_| PlatformError::Failed("invalid permission string".to_string()))?;
        check_ok_response(unsafe { glint_request_permission(c_perm.as_ptr()) })
    }

    fn open_permission_settings(&self, permission: &str) -> Result<(), PlatformError> {
        let c_perm = CString::new(permission)
            .map_err(|_| PlatformError::Failed("invalid permission string".to_string()))?;
        check_ok_response(unsafe { glint_open_permission_settings(c_perm.as_ptr()) })
    }

    fn elevate_overlay_window(&self, ns_window_ptr: *mut std::ffi::c_void) {
        if !ns_window_ptr.is_null() {
            unsafe { glint_elevate_overlay_window(ns_window_ptr) };
        }
    }

    fn play_shutter_sound(&self) {
        unsafe { glint_play_shutter_sound() };
    }

    fn list_displays(&self) -> Result<Vec<DisplayInfo>, PlatformError> {
        let raw = take_c_string(unsafe { glint_list_displays_json() })?;
        parse_display_list_json(&raw)
    }

    fn list_windows(&self) -> Result<Vec<WindowRect>, PlatformError> {
        let raw = take_c_string(unsafe { glint_list_windows_json() })?;
        parse_window_list_json(&raw)
    }

    fn capture_display_png(&self, display_id: u32) -> Result<Vec<u8>, PlatformError> {
        let mut data_ptr: *mut u8 = std::ptr::null_mut();
        let mut data_len: usize = 0;
        let err_ptr = unsafe { glint_capture_display_png(display_id, &mut data_ptr, &mut data_len) };
        if !err_ptr.is_null() {
            let err_str = take_c_string(err_ptr)?;
            if !data_ptr.is_null() {
                unsafe { glint_free_bytes(data_ptr, data_len) };
            }
            return Err(map_native_error(&err_str));
        }
        if data_ptr.is_null() || data_len == 0 {
            return Err(PlatformError::Failed(
                "native screen capture returned empty buffer".to_string(),
            ));
        }
        let slice = unsafe { std::slice::from_raw_parts(data_ptr, data_len) };
        let owned = slice.to_vec();
        unsafe { glint_free_bytes(data_ptr, data_len) };
        Ok(owned)
    }

    fn open_longshot(
        &self,
        display_id: u32,
        crop: CropRectU32,
    ) -> Result<Box<dyn LongshotSource>, PlatformError> {
        let mut handle = std::ptr::null_mut();
        let error = unsafe {
            glint_open_longshot(
                display_id,
                crop.x,
                crop.y,
                crop.width,
                crop.height,
                &mut handle,
            )
        };
        if !error.is_null() {
            return Err(map_native_error(&take_c_string(error)?));
        }
        let handle = std::ptr::NonNull::new(handle)
            .ok_or_else(|| PlatformError::Failed("未能启动滚动截图".into()))?;
        Ok(Box::new(MacLongshot {
            handle,
            crop,
            buffer: Vec::new(),
        }))
    }

    fn read_pasteboard(&self) -> Result<PasteboardSnapshot, PlatformError> {
        let raw = take_c_string(unsafe { glint_read_pasteboard_json() })?;
        if raw.starts_with("ERROR:") || raw.starts_with("PERMISSION_DENIED:") {
            return Err(map_native_error(&raw));
        }
        serde_json::from_str(&raw)
            .map_err(|e| PlatformError::Failed(format!("failed to parse pasteboard JSON: {e}")))
    }

    fn write_clipboard_png(&self, png_bytes: &[u8]) -> Result<(), PlatformError> {
        if png_bytes.is_empty() {
            return Err(PlatformError::Failed("cannot copy empty PNG".to_string()));
        }
        check_ok_response(unsafe { glint_write_clipboard_png(png_bytes.as_ptr(), png_bytes.len()) })
    }

    fn write_clipboard_text(&self, text: &str) -> Result<(), PlatformError> {
        let c_text = CString::new(text)
            .map_err(|_| PlatformError::Failed("text contains null byte".to_string()))?;
        check_ok_response(unsafe { glint_write_clipboard_text(c_text.as_ptr()) })
    }

    fn reveal_in_file_manager(&self, path: &Path) -> Result<(), PlatformError> {
        let c_path = CString::new(path.to_string_lossy().as_ref())
            .map_err(|_| PlatformError::Failed("path contains null byte".to_string()))?;
        check_ok_response(unsafe { glint_reveal_in_finder(c_path.as_ptr()) })
    }

    fn open_external_url(&self, url: &str) -> Result<(), PlatformError> {
        let safe_url = super::validate_external_http_url(url)?;
        let c_url = CString::new(safe_url)
            .map_err(|_| PlatformError::Failed("URL contains null byte".to_string()))?;
        check_ok_response(unsafe { glint_open_external_url(c_url.as_ptr()) })
    }

    fn show_user_feedback(
        &self,
        title: &str,
        message: &str,
        is_error: bool,
        permission_to_open: Option<&str>,
        reveal_path: Option<&str>,
    ) {
        let Ok(c_title) = CString::new(title.replace('\0', "")) else {
            return;
        };
        let Ok(c_message) = CString::new(message.replace('\0', "")) else {
            return;
        };
        let c_perm = permission_to_open
            .and_then(|p| CString::new(p.replace('\0', "")).ok());
        let c_reveal = reveal_path
            .and_then(|p| CString::new(p.replace('\0', "")).ok());
        unsafe {
            glint_show_user_feedback(
                c_title.as_ptr(),
                c_message.as_ptr(),
                is_error,
                c_perm.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                c_reveal.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
            );
        }
    }
}

pub fn parse_ocr_json(raw: &str) -> Result<OcrResult, PlatformError> {
    if raw.starts_with("PERMISSION_DENIED:") || raw.starts_with("ERROR:") {
        return Err(map_native_error(raw));
    }
    serde_json::from_str(raw)
        .map_err(|e| PlatformError::Failed(format!("failed to parse OCR JSON: {e}")))
}

impl OcrBackend for MacOsBackend {
    fn recognize_text(&self, png_bytes: &[u8]) -> Result<OcrResult, PlatformError> {
        if png_bytes.is_empty() {
            return Err(PlatformError::Failed(
                "cannot run OCR on empty image".to_string(),
            ));
        }
        let raw = take_c_string(unsafe {
            glint_vision_ocr_png(png_bytes.as_ptr(), png_bytes.len())
        })?;
        parse_ocr_json(&raw)
    }
}

impl MediaBackend for MacOsBackend {
    fn start_screen_recording(&self, config: &ScreenRecordConfig) -> Result<(), PlatformError> {
        let json = serde_json::to_string(config)
            .map_err(|e| PlatformError::Failed(format!("failed to serialize record config: {e}")))?;
        let c_json = CString::new(json)
            .map_err(|_| PlatformError::Failed("record config contains null byte".to_string()))?;
        check_ok_response(unsafe { glint_start_screen_record(c_json.as_ptr()) })
    }

    fn stop_screen_recording(&self) -> Result<String, PlatformError> {
        let raw = take_c_string(unsafe { glint_stop_screen_record() })?;
        if raw.starts_with("ERROR:") || raw.starts_with("PERMISSION_DENIED:") {
            return Err(map_native_error(&raw));
        }
        Ok(raw)
    }

    fn start_audio_recording(&self, config: &AudioRecordConfig) -> Result<(), PlatformError> {
        let json = serde_json::to_string(config)
            .map_err(|e| PlatformError::Failed(format!("failed to serialize audio config: {e}")))?;
        let c_json = CString::new(json)
            .map_err(|_| PlatformError::Failed("audio config contains null byte".to_string()))?;
        check_ok_response(unsafe { glint_start_audio_record(c_json.as_ptr()) })
    }

    fn stop_audio_recording(&self) -> Result<String, PlatformError> {
        let raw = take_c_string(unsafe { glint_stop_audio_record() })?;
        if raw.starts_with("ERROR:") || raw.starts_with("PERMISSION_DENIED:") {
            return Err(map_native_error(&raw));
        }
        Ok(raw)
    }
}

impl MenuBarBackend for MacOsBackend {
    fn init_menubar_hider(&self) -> Result<(), PlatformError> {
        unsafe { glint_menubar_hider_init() };
        Ok(())
    }

    fn set_menubar_hidden(&self, hidden: bool) -> Result<bool, PlatformError> {
        Ok(unsafe { glint_menubar_hider_toggle(hidden) })
    }

    fn is_menubar_hidden(&self) -> Result<bool, PlatformError> {
        Ok(unsafe { glint_menubar_hider_state() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ptr;

    #[test]
    fn parses_window_list_json_and_maps_missing_screen_permission_to_deep_link() {
        let err = map_native_error("PERMISSION_DENIED:screen_recording");
        assert!(matches!(
            err,
            PlatformError::PermissionDenied {
                ref permission,
                ref settings_url
            } if permission == "screen_recording" && settings_url.contains("Privacy_ScreenCapture")
        ));

        let mic_err = map_native_error("PERMISSION_DENIED:microphone");
        assert!(matches!(
            mic_err,
            PlatformError::PermissionDenied { ref settings_url, .. }
                if settings_url.contains("Privacy_Microphone")
        ));

        let ax_err = map_native_error("PERMISSION_DENIED:accessibility");
        assert!(matches!(
            ax_err,
            PlatformError::PermissionDenied { ref settings_url, .. }
                if settings_url.contains("Privacy_Accessibility")
        ));

        let raw = r#"[{"id":42,"title":"Glint","appName":"Finder","x":10.0,"y":20.0,"width":640.0,"height":480.0,"zIndex":3}]"#;
        let wins = parse_window_list_json(raw).unwrap();
        assert_eq!(wins.len(), 1);
        assert_eq!(wins[0].id, 42);
        assert_eq!(wins[0].app_name, "Finder");
    }

    #[test]
    fn null_pointer_ffi_response_returns_safe_error_without_ub() {
        let mut freed = false;
        let res = consume_c_string(ptr::null_mut(), |_| {
            freed = true;
        });
        assert!(res.is_err());
        assert!(!freed);
    }

    #[test]
    fn parses_display_list_json_with_negative_origins() {
        let raw = r#"[{"id":2,"x":-1440.0,"y":0.0,"width":1440.0,"height":900.0,"scaleFactor":2.0,"isPrimary":false}]"#;
        let displays = parse_display_list_json(raw).unwrap();
        assert_eq!(displays.len(), 1);
        assert_eq!(displays[0].x, -1440.0);
        assert_eq!(displays[0].scale_factor, 2.0);
    }

    #[test]
    fn parses_vision_ocr_json_response() {
        let raw = r#"{"text":"你好\nGlint","lines":[{"text":"你好","confidence":0.99},{"text":"Glint","confidence":0.98}],"qrCodes":["https://example.com/glint-qr"]}"#;
        let res = parse_ocr_json(raw).unwrap();
        assert_eq!(res.text, "你好\nGlint");
        assert_eq!(res.lines.len(), 2);
        assert_eq!(res.qr_codes, vec!["https://example.com/glint-qr".to_string()]);

        // Backward-compatible parsing when qrCodes field is omitted
        let legacy = r#"{"text":"Hello","lines":[{"text":"Hello","confidence":0.95}]}"#;
        let legacy_res = parse_ocr_json(legacy).unwrap();
        assert_eq!(legacy_res.text, "Hello");
        assert!(legacy_res.qr_codes.is_empty());
    }

    #[test]
    fn platform_error_serializes_all_variants_without_serde_failure() {
        let failed = PlatformError::Failed("vision failure".to_string());
        let failed_json = serde_json::to_string(&failed).unwrap();
        assert!(failed_json.contains(r#""kind":"failed""#));
        assert!(failed_json.contains("vision failure"));
        assert_eq!(serde_json::from_str::<PlatformError>(&failed_json).unwrap(), failed);

        let unsupported = PlatformError::Unsupported("not supported".to_string());
        let unsupported_json = serde_json::to_string(&unsupported).unwrap();
        assert!(unsupported_json.contains(r#""kind":"unsupported""#));
        assert_eq!(
            serde_json::from_str::<PlatformError>(&unsupported_json).unwrap(),
            unsupported
        );

        let denied = PlatformError::PermissionDenied {
            permission: "screen_recording".to_string(),
            settings_url: permission_settings_url("screen_recording"),
        };
        let denied_json = serde_json::to_string(&denied).unwrap();
        assert!(denied_json.contains(r#""kind":"permissionDenied""#));
        assert!(denied_json.contains(r#""permission":"screen_recording""#));
        assert_eq!(serde_json::from_str::<PlatformError>(&denied_json).unwrap(), denied);
    }

    #[test]
    fn validates_external_http_urls_and_rejects_unsafe_schemes() {
        use crate::platform::validate_external_http_url;
        assert!(validate_external_http_url("https://example.com/glint-qr").is_ok());
        assert!(validate_external_http_url("http://127.0.0.1:8080/test").is_ok());
        assert!(validate_external_http_url("javascript:alert(1)").is_err());
        assert!(validate_external_http_url("file:///etc/passwd").is_err());
        assert!(validate_external_http_url("data:text/html,<h1>x</h1>").is_err());
        assert!(validate_external_http_url("   ").is_err());
    }

    fn take_native_png(
        err_ptr: *mut c_char,
        data_ptr: *mut u8,
        data_len: usize,
    ) -> Result<Vec<u8>, PlatformError> {
        if !err_ptr.is_null() {
            let err = take_c_string(err_ptr)?;
            if !data_ptr.is_null() {
                unsafe { glint_free_bytes(data_ptr, data_len) };
            }
            return Err(map_native_error(&err));
        }
        if data_ptr.is_null() || data_len == 0 {
            return Err(PlatformError::Failed("empty PNG generated".to_string()));
        }
        let slice = unsafe { std::slice::from_raw_parts(data_ptr, data_len) };
        let owned = slice.to_vec();
        unsafe { glint_free_bytes(data_ptr, data_len) };
        Ok(owned)
    }

    #[test]
    fn real_apple_vision_ocr_recognizes_rendered_text_png() {
        use base64::Engine;
        let sample = CString::new("Glint Vision 2026").unwrap();
        let mut ptr: *mut u8 = std::ptr::null_mut();
        let mut len: usize = 0;
        let err_ptr = unsafe { glint_generate_test_text_png(sample.as_ptr(), &mut ptr, &mut len) };
        let png_bytes = take_native_png(err_ptr, ptr, len).expect("generate text PNG");
        assert!(png_bytes.len() > 100);

        // Verify end-to-end data URL -> base64 decode -> real Apple Vision FFI
        let data_url = format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&png_bytes)
        );
        let decoded = crate::commands::decode_ocr_base64_image(&data_url).unwrap();
        let backend = MacOsBackend::new();
        let res = backend
            .recognize_text(&decoded)
            .expect("Apple Vision OCR should succeed on rendered text PNG");
        assert!(
            res.text.contains("Glint") && res.text.contains("2026"),
            "expected recognized text to contain 'Glint' and '2026', got: {:?}",
            res
        );
        assert!(!res.lines.is_empty());
    }

    #[test]
    fn real_apple_vision_decodes_qr_code_png_without_text_error() {
        let target_url = "https://example.com/glint-qr";
        let c_payload = CString::new(target_url).unwrap();
        let mut ptr: *mut u8 = std::ptr::null_mut();
        let mut len: usize = 0;
        let err_ptr = unsafe { glint_generate_qr_png(c_payload.as_ptr(), &mut ptr, &mut len) };
        let qr_png = take_native_png(err_ptr, ptr, len).expect("generate QR PNG via CIQRCodeGenerator");
        assert!(qr_png.len() > 100);

        let backend = MacOsBackend::new();
        let res = backend
            .recognize_text(&qr_png)
            .expect("QR-only PNG must succeed without 'no text found' error");
        assert!(
            res.qr_codes.iter().any(|code| code == target_url),
            "expected qr_codes to contain '{}', got: {:?}",
            target_url,
            res
        );
    }

    #[test]
    fn real_apple_vision_handles_tiny_2x2_png_gracefully() {
        let img = image::RgbaImage::from_pixel(2, 2, image::Rgba([255, 255, 255, 255]));
        let mut buf = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut buf, image::ImageFormat::Png)
            .unwrap();
        let backend = MacOsBackend::new();
        let res = backend
            .recognize_text(&buf.into_inner())
            .expect("tiny 2x2 PNG should be padded and handled without Vision Code 13 error");
        assert!(res.text.is_empty());
        assert!(res.qr_codes.is_empty());
    }

    #[test]
    fn menubar_hider_default_init_leaves_zero_visible_placeholder_items() {
        let backend = MacOsBackend::new();
        backend.init_menubar_hider().unwrap();
        assert!(!backend.is_menubar_hidden().unwrap());
        assert!(
            !unsafe { glint_menubar_hider_has_visible_item() },
            "menubar hider must NOT create any visible dot/status item when hiding is disabled"
        );
    }
}
