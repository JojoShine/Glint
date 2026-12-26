use serde::{Deserialize, Serialize};
use std::path::Path;
use thiserror::Error;

#[cfg(target_os = "macos")]
pub mod macos;
pub mod stub;
#[cfg(windows)]
pub(crate) mod windows;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub id: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale_factor: f64,
    #[serde(default)]
    pub is_primary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WindowRect {
    pub id: u32,
    pub title: String,
    pub app_name: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub z_index: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PermissionStatus {
    pub screen_recording: bool,
    pub accessibility: bool,
    pub microphone: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrLine {
    pub text: String,
    pub confidence: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrResult {
    pub text: String,
    pub lines: Vec<OcrLine>,
    #[serde(default)]
    pub qr_codes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PasteboardSnapshot {
    pub change_count: i64,
    pub types: Vec<String>,
    pub source_bundle: Option<String>,
    pub text: Option<String>,
    pub image_png_base64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScreenRecordConfig {
    pub display_id: u32,
    pub crop_x: Option<u32>,
    pub crop_y: Option<u32>,
    pub crop_width: Option<u32>,
    pub crop_height: Option<u32>,
    pub fps: u32,
    pub capture_system_audio: bool,
    pub capture_microphone: bool,
    #[serde(default)]
    pub export_gif: bool,
    pub output_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioRecordConfig {
    pub capture_system_audio: bool,
    pub capture_microphone: bool,
    pub output_path: String,
}

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum PlatformError {
    #[error("permission denied: {permission} (open {settings_url})")]
    PermissionDenied {
        permission: String,
        settings_url: String,
    },
    #[error("unsupported on current platform: {0}")]
    Unsupported(String),
    #[error("platform error: {0}")]
    Failed(String),
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum PlatformErrorWire {
    #[serde(rename_all = "camelCase")]
    PermissionDenied {
        permission: String,
        settings_url: String,
        #[serde(default)]
        message: String,
    },
    Unsupported {
        message: String,
    },
    Failed {
        message: String,
    },
}

impl Serialize for PlatformError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let wire = match self {
            PlatformError::PermissionDenied {
                permission,
                settings_url,
            } => PlatformErrorWire::PermissionDenied {
                permission: permission.clone(),
                settings_url: settings_url.clone(),
                message: self.to_string(),
            },
            PlatformError::Unsupported(message) => PlatformErrorWire::Unsupported {
                message: message.clone(),
            },
            PlatformError::Failed(message) => PlatformErrorWire::Failed {
                message: message.clone(),
            },
        };
        wire.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for PlatformError {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        match PlatformErrorWire::deserialize(deserializer)? {
            PlatformErrorWire::PermissionDenied {
                permission,
                settings_url,
                ..
            } => Ok(PlatformError::PermissionDenied {
                permission,
                settings_url,
            }),
            PlatformErrorWire::Unsupported { message } => Ok(PlatformError::Unsupported(message)),
            PlatformErrorWire::Failed { message } => Ok(PlatformError::Failed(message)),
        }
    }
}

/// Validates that a URL uses an explicit `http://` or `https://` scheme with a non-empty host.
pub fn validate_external_http_url(raw: &str) -> Result<String, PlatformError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(PlatformError::Failed("URL cannot be empty".to_string()));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(PlatformError::Failed(
            "URL contains invalid whitespace or control characters".to_string(),
        ));
    }
    let parsed = tauri::Url::parse(trimmed)
        .map_err(|e| PlatformError::Failed(format!("invalid URL: {e}")))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => {
            return Err(PlatformError::Failed(format!(
                "blocked unsafe URL scheme: {other}"
            )));
        }
    }
    if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return Err(PlatformError::Failed(
            "URL must include a valid host".to_string(),
        ));
    }
    Ok(parsed.to_string())
}

pub trait LongshotSource: Send {
    fn take_frame(&mut self) -> Result<Option<image::RgbaImage>, PlatformError>;
}

pub trait CaptureBackend: Send + Sync {
    fn check_permissions(&self) -> Result<PermissionStatus, PlatformError>;
    fn request_permission(&self, permission: &str) -> Result<(), PlatformError>;
    fn open_permission_settings(&self, permission: &str) -> Result<(), PlatformError>;
    fn elevate_overlay_window(&self, ns_window_ptr: *mut std::ffi::c_void);
    fn play_shutter_sound(&self);
    fn list_displays(&self) -> Result<Vec<DisplayInfo>, PlatformError>;
    fn list_windows(&self) -> Result<Vec<WindowRect>, PlatformError>;
    fn capture_display_png(&self, display_id: u32) -> Result<Vec<u8>, PlatformError>;
    fn open_longshot(
        &self,
        _display_id: u32,
        _crop: crate::geometry::CropRectU32,
    ) -> Result<Box<dyn LongshotSource>, PlatformError> {
        Err(PlatformError::Unsupported("当前系统不支持滚动截图".into()))
    }
    fn read_pasteboard(&self) -> Result<PasteboardSnapshot, PlatformError>;
    fn write_clipboard_png(&self, png_bytes: &[u8]) -> Result<(), PlatformError>;
    fn write_clipboard_text(&self, text: &str) -> Result<(), PlatformError>;
    fn reveal_in_file_manager(&self, path: &Path) -> Result<(), PlatformError>;
    fn open_external_url(&self, url: &str) -> Result<(), PlatformError>;
    fn show_user_feedback(
        &self,
        title: &str,
        message: &str,
        is_error: bool,
        permission_to_open: Option<&str>,
        reveal_path: Option<&str>,
    );
}

pub trait OcrBackend: Send + Sync {
    fn recognize_text(&self, png_bytes: &[u8]) -> Result<OcrResult, PlatformError>;
}

pub trait MediaBackend: Send + Sync {
    fn take_recording_error(&self) -> Option<PlatformError> {
        None
    }
    fn start_screen_recording(&self, config: &ScreenRecordConfig) -> Result<(), PlatformError>;
    fn stop_screen_recording(&self) -> Result<String, PlatformError>;
    fn start_audio_recording(&self, config: &AudioRecordConfig) -> Result<(), PlatformError>;
    fn stop_audio_recording(&self) -> Result<String, PlatformError>;
}

pub trait MenuBarBackend: Send + Sync {
    fn init_menubar_hider(&self) -> Result<(), PlatformError>;
    fn set_menubar_hidden(&self, hidden: bool) -> Result<bool, PlatformError>;
    fn is_menubar_hidden(&self) -> Result<bool, PlatformError>;
}

pub trait PlatformBackend:
    CaptureBackend + OcrBackend + MediaBackend + MenuBarBackend + Send + Sync
{
}

impl<T> PlatformBackend for T where
    T: CaptureBackend + OcrBackend + MediaBackend + MenuBarBackend + Send + Sync
{
}

pub fn create_platform_backend() -> std::sync::Arc<dyn PlatformBackend> {
    #[cfg(target_os = "macos")]
    {
        std::sync::Arc::new(macos::MacOsBackend::new())
    }
    #[cfg(windows)]
    {
        std::sync::Arc::new(windows::WindowsBackend::default())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        std::sync::Arc::new(stub::StubPlatformBackend::new())
    }
}
