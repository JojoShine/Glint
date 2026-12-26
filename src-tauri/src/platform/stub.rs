use super::{
    AudioRecordConfig, CaptureBackend, DisplayInfo, MediaBackend, MenuBarBackend, OcrBackend,
    OcrResult, PasteboardSnapshot, PermissionStatus, PlatformError, ScreenRecordConfig, WindowRect,
};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

/// Cross-platform fallback stub backend used on non-macOS targets (e.g., future Windows bring-up)
/// and headless unit tests.
#[derive(Default)]
pub struct StubPlatformBackend {
    menubar_hidden: AtomicBool,
}

impl StubPlatformBackend {
    pub fn new() -> Self {
        Self::default()
    }
}

impl CaptureBackend for StubPlatformBackend {
    fn check_permissions(&self) -> Result<PermissionStatus, PlatformError> {
        Ok(PermissionStatus {
            screen_recording: false,
            accessibility: false,
            microphone: false,
        })
    }

    fn request_permission(&self, permission: &str) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported(format!(
            "request_permission({permission}) is not implemented on this OS"
        )))
    }

    fn open_permission_settings(&self, permission: &str) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported(format!(
            "open_permission_settings({permission}) is not implemented on this OS"
        )))
    }

    fn elevate_overlay_window(&self, _ns_window_ptr: *mut std::ffi::c_void) {}

    fn play_shutter_sound(&self) {}

    fn list_displays(&self) -> Result<Vec<DisplayInfo>, PlatformError> {
        Ok(vec![DisplayInfo {
            id: 1,
            x: 0.0,
            y: 0.0,
            width: 1440.0,
            height: 900.0,
            scale_factor: 2.0,
            is_primary: true,
        }])
    }

    fn list_windows(&self) -> Result<Vec<WindowRect>, PlatformError> {
        Ok(vec![])
    }

    fn capture_display_png(&self, _display_id: u32) -> Result<Vec<u8>, PlatformError> {
        Err(PlatformError::Unsupported(
            "capture_display_png requires a native platform backend".to_string(),
        ))
    }

    fn read_pasteboard(&self) -> Result<PasteboardSnapshot, PlatformError> {
        Ok(PasteboardSnapshot {
            change_count: 0,
            types: vec![],
            source_bundle: None,
            text: None,
            image_png_base64: None,
        })
    }

    fn write_clipboard_png(&self, _png_bytes: &[u8]) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported(
            "write_clipboard_png requires a native platform backend".to_string(),
        ))
    }

    fn write_clipboard_text(&self, _text: &str) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported(
            "write_clipboard_text requires a native platform backend".to_string(),
        ))
    }

    fn reveal_in_file_manager(&self, _path: &Path) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported(
            "reveal_in_file_manager requires a native platform backend".to_string(),
        ))
    }

    fn open_external_url(&self, url: &str) -> Result<(), PlatformError> {
        let _ = super::validate_external_http_url(url)?;
        Err(PlatformError::Unsupported(
            "open_external_url requires a native platform backend".to_string(),
        ))
    }

    fn show_user_feedback(
        &self,
        _title: &str,
        _message: &str,
        _is_error: bool,
        _permission_to_open: Option<&str>,
        _reveal_path: Option<&str>,
    ) {
    }
}

impl OcrBackend for StubPlatformBackend {
    fn recognize_text(&self, _png_bytes: &[u8]) -> Result<OcrResult, PlatformError> {
        Err(PlatformError::Unsupported(
            "recognize_text requires macOS Vision or Windows OCR backend".to_string(),
        ))
    }
}

impl MediaBackend for StubPlatformBackend {
    fn start_screen_recording(&self, _config: &ScreenRecordConfig) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported(
            "screen recording is not implemented on this OS".to_string(),
        ))
    }

    fn stop_screen_recording(&self) -> Result<String, PlatformError> {
        Err(PlatformError::Unsupported(
            "screen recording is not implemented on this OS".to_string(),
        ))
    }

    fn start_audio_recording(&self, _config: &AudioRecordConfig) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported(
            "audio recording is not implemented on this OS".to_string(),
        ))
    }

    fn stop_audio_recording(&self) -> Result<String, PlatformError> {
        Err(PlatformError::Unsupported(
            "audio recording is not implemented on this OS".to_string(),
        ))
    }
}

impl MenuBarBackend for StubPlatformBackend {
    fn init_menubar_hider(&self) -> Result<(), PlatformError> {
        Ok(())
    }

    fn set_menubar_hidden(&self, hidden: bool) -> Result<bool, PlatformError> {
        self.menubar_hidden.store(hidden, Ordering::SeqCst);
        Ok(hidden)
    }

    fn is_menubar_hidden(&self) -> Result<bool, PlatformError> {
        Ok(self.menubar_hidden.load(Ordering::SeqCst))
    }
}
