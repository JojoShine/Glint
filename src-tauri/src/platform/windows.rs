use super::*;
use arboard::{Clipboard, ImageData};
use base64::Engine;
use std::{io::Cursor, process::Command};
use xcap::{Monitor, Window};

pub struct WindowsBackend;

fn failed(e: impl std::fmt::Display) -> PlatformError {
    PlatformError::Failed(e.to_string())
}

fn png(image: image::RgbaImage) -> Result<Vec<u8>, PlatformError> {
    let mut bytes = Cursor::new(Vec::new());
    image
        .write_to(&mut bytes, image::ImageFormat::Png)
        .map_err(failed)?;
    Ok(bytes.into_inner())
}

impl CaptureBackend for WindowsBackend {
    fn list_displays(&self) -> Result<Vec<DisplayInfo>, PlatformError> {
        Monitor::all()
            .map_err(failed)?
            .iter()
            .map(|m| {
                let scale = f64::from(m.scale_factor().map_err(failed)?);
                Ok(DisplayInfo {
                    id: m.id().map_err(failed)?,
                    x: f64::from(m.x().map_err(failed)?) / scale,
                    y: f64::from(m.y().map_err(failed)?) / scale,
                    width: f64::from(m.width().map_err(failed)?) / scale,
                    height: f64::from(m.height().map_err(failed)?) / scale,
                    scale_factor: scale,
                    is_primary: m.is_primary().map_err(failed)?,
                })
            })
            .collect()
    }

    fn list_windows(&self) -> Result<Vec<WindowRect>, PlatformError> {
        // Physical bounds are converted using the target display's DPI in start_capture_session.
        Ok(Window::all()
            .map_err(failed)?
            .iter()
            .enumerate()
            .filter_map(|(i, w)| {
                if w.pid().ok()? == std::process::id() || w.is_minimized().ok()? {
                    return None;
                }
                Some(WindowRect {
                    id: w.id().ok()?,
                    title: w.title().unwrap_or_default(),
                    app_name: String::new(),
                    x: f64::from(w.x().ok()?),
                    y: f64::from(w.y().ok()?),
                    width: f64::from(w.width().ok()?),
                    height: f64::from(w.height().ok()?),
                    z_index: -(i as i32),
                })
            })
            .collect())
    }

    fn capture_display_png(&self, display_id: u32) -> Result<Vec<u8>, PlatformError> {
        let monitor = Monitor::all()
            .map_err(failed)?
            .into_iter()
            .find(|m| m.id().ok() == Some(display_id))
            .ok_or_else(|| failed("显示器已断开，请重新截图"))?;
        png(monitor.capture_image().map_err(failed)?)
    }

    fn write_clipboard_png(&self, bytes: &[u8]) -> Result<(), PlatformError> {
        let img = image::load_from_memory(bytes).map_err(failed)?.into_rgba8();
        Clipboard::new()
            .map_err(failed)?
            .set_image(ImageData {
                width: img.width() as usize,
                height: img.height() as usize,
                bytes: img.into_raw().into(),
            })
            .map_err(failed)
    }

    fn write_clipboard_text(&self, text: &str) -> Result<(), PlatformError> {
        Clipboard::new()
            .map_err(failed)?
            .set_text(text)
            .map_err(failed)
    }

    fn read_pasteboard(&self) -> Result<PasteboardSnapshot, PlatformError> {
        let mut clipboard = Clipboard::new().map_err(failed)?;
        let mut snapshot = PasteboardSnapshot {
            change_count: 0,
            types: vec![],
            source_bundle: None,
            text: None,
            image_png_base64: None,
        };
        if let Ok(img) = clipboard.get_image() {
            let rgba = image::RgbaImage::from_raw(
                img.width as u32,
                img.height as u32,
                img.bytes.into_owned(),
            )
            .ok_or_else(|| failed("剪贴板图像尺寸无效"))?;
            snapshot.image_png_base64 =
                Some(base64::engine::general_purpose::STANDARD.encode(png(rgba)?));
        }
        Ok(snapshot)
    }

    fn reveal_in_file_manager(&self, path: &Path) -> Result<(), PlatformError> {
        Command::new("explorer.exe")
            .arg(path)
            .spawn()
            .map_err(failed)?;
        Ok(())
    }

    fn check_permissions(&self) -> Result<PermissionStatus, PlatformError> {
        Ok(PermissionStatus {
            screen_recording: true,
            accessibility: true,
            microphone: false,
        })
    }
    fn request_permission(&self, _: &str) -> Result<(), PlatformError> {
        Ok(())
    }
    fn open_permission_settings(&self, _: &str) -> Result<(), PlatformError> {
        Err(unsupported())
    }
    fn open_external_url(&self, _: &str) -> Result<(), PlatformError> {
        Err(unsupported())
    }
    fn elevate_overlay_window(&self, _: *mut std::ffi::c_void) {}
    fn play_shutter_sound(&self) {}
    fn show_user_feedback(&self, _: &str, _: &str, _: bool, _: Option<&str>, _: Option<&str>) {}
}

fn unsupported() -> PlatformError {
    PlatformError::Unsupported("Windows 版暂不支持此功能".into())
}

impl OcrBackend for WindowsBackend {
    fn recognize_text(&self, _: &[u8]) -> Result<OcrResult, PlatformError> {
        Err(unsupported())
    }
}
impl MediaBackend for WindowsBackend {
    fn start_screen_recording(&self, _: &ScreenRecordConfig) -> Result<(), PlatformError> {
        Err(unsupported())
    }
    fn stop_screen_recording(&self) -> Result<String, PlatformError> {
        Err(unsupported())
    }
    fn start_audio_recording(&self, _: &AudioRecordConfig) -> Result<(), PlatformError> {
        Err(unsupported())
    }
    fn stop_audio_recording(&self) -> Result<String, PlatformError> {
        Err(unsupported())
    }
}
impl MenuBarBackend for WindowsBackend {
    fn init_menubar_hider(&self) -> Result<(), PlatformError> {
        Ok(())
    }
    fn set_menubar_hidden(&self, _: bool) -> Result<bool, PlatformError> {
        Err(unsupported())
    }
    fn is_menubar_hidden(&self) -> Result<bool, PlatformError> {
        Ok(false)
    }
}
