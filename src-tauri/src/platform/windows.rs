use super::*;
use crate::geometry::CropRectU32;
use ::windows::{
    core::{w, HSTRING, PWSTR},
    Win32::{
        Foundation::CloseHandle,
        Media::Audio::{PlaySoundW, SND_ALIAS, SND_ASYNC},
        System::{DataExchange::*, Threading::*},
        UI::{Shell::ShellExecuteW, WindowsAndMessaging::*},
    },
};
use std::sync::atomic::{AtomicU32, Ordering};

mod audio;
mod encoder;
mod media;
mod ocr;

use arboard::{Clipboard, ImageData};
use base64::Engine;
use std::{io::Cursor, process::Command};
use xcap::{Monitor, Window};

#[derive(Default)]
pub struct WindowsBackend {
    own_clipboard: AtomicU32,
    recording: std::sync::Mutex<Option<media::Recording>>,
}

struct Region {
    display_id: u32,
    crop: CropRectU32,
}

fn monitor(id: u32) -> Result<Monitor, PlatformError> {
    Monitor::all()
        .map_err(failed)?
        .into_iter()
        .find(|m| m.id().ok() == Some(id))
        .ok_or_else(|| failed("显示器已断开，请重新框选"))
}

impl Region {
    fn capture(&self) -> Result<image::RgbaImage, PlatformError> {
        let c = self.crop;
        monitor(self.display_id)?
            .capture_region(c.x, c.y, c.width, c.height)
            .map_err(failed)
    }
}

impl LongshotSource for Region {
    fn take_frame(&mut self) -> Result<Option<image::RgbaImage>, PlatformError> {
        self.capture().map(Some)
    }
}

pub fn clipboard_sequence() -> i64 {
    unsafe { GetClipboardSequenceNumber() as i64 }
}

fn clipboard_owner() -> Option<String> {
    unsafe {
        let mut pid = 0;
        GetWindowThreadProcessId(GetClipboardOwner().ok()?, Some(&mut pid));
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0; 1024];
        let mut len = buf.len() as u32;
        let result = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(handle);
        result.ok()?;
        Path::new(&String::from_utf16_lossy(&buf[..len as usize]))
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
    }
}

fn reveal_file(path: &Path) -> Result<(), PlatformError> {
    let mut explorer = Command::new("explorer.exe");
    if path.is_file() {
        explorer.arg("/select,");
    }
    explorer.arg(path).spawn().map_err(failed)?;
    Ok(())
}

fn shell_open(target: &str) -> Result<(), PlatformError> {
    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &HSTRING::from(target),
            None,
            None,
            SW_SHOWNORMAL,
        )
    };
    if result.0 as usize <= 32 {
        return Err(failed("无法打开系统应用"));
    }
    Ok(())
}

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
        png(monitor(display_id)?.capture_image().map_err(failed)?)
    }

    fn open_longshot(
        &self,
        display_id: u32,
        crop: CropRectU32,
    ) -> Result<Box<dyn LongshotSource>, PlatformError> {
        Ok(Box::new(Region { display_id, crop }))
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
            .map_err(failed)?;
        self.own_clipboard
            .store(clipboard_sequence() as u32, Ordering::Release);
        Ok(())
    }

    fn write_clipboard_text(&self, text: &str) -> Result<(), PlatformError> {
        Clipboard::new()
            .map_err(failed)?
            .set_text(text)
            .map_err(failed)?;
        self.own_clipboard
            .store(clipboard_sequence() as u32, Ordering::Release);
        Ok(())
    }

    fn read_pasteboard(&self) -> Result<PasteboardSnapshot, PlatformError> {
        let mut clipboard = Clipboard::new().map_err(failed)?;
        let mut snapshot = PasteboardSnapshot {
            change_count: clipboard_sequence(),
            types: vec![],
            source_bundle: clipboard_owner(),
            text: None,
            image_png_base64: None,
        };
        if snapshot.change_count == self.own_clipboard.load(Ordering::Acquire) as i64 {
            snapshot.source_bundle = Some("glint.exe".into());
        }
        // Treat history opt-out markers conservatively, even for an unknown owner.
        for name in [
            w!("ExcludeClipboardContentFromMonitorProcessing"),
            w!("CanIncludeInClipboardHistory"),
        ] {
            if unsafe { IsClipboardFormatAvailable(RegisterClipboardFormatW(name)).is_ok() } {
                snapshot.types.push("windows.history-excluded".into());
            }
        }
        if let Ok(img) = clipboard.get_image() {
            let rgba = image::RgbaImage::from_raw(
                img.width as u32,
                img.height as u32,
                img.bytes.into_owned(),
            )
            .ok_or_else(|| failed("剪贴板图像尺寸无效"))?;
            snapshot.image_png_base64 =
                Some(base64::engine::general_purpose::STANDARD.encode(png(rgba)?));
        } else {
            snapshot.text = clipboard.get_text().ok();
        }
        if snapshot.change_count != clipboard_sequence() {
            return Err(failed("读取时剪贴板已更新"));
        }
        Ok(snapshot)
    }

    fn reveal_in_file_manager(&self, path: &Path) -> Result<(), PlatformError> {
        reveal_file(path)
    }

    fn check_permissions(&self) -> Result<PermissionStatus, PlatformError> {
        Ok(PermissionStatus {
            screen_recording: true,
            accessibility: true,
            microphone: false,
        })
    }
    fn request_permission(&self, permission: &str) -> Result<(), PlatformError> {
        self.open_permission_settings(permission)
    }
    fn open_permission_settings(&self, permission: &str) -> Result<(), PlatformError> {
        match permission {
            "microphone" => shell_open("ms-settings:privacy-microphone"),
            "taskbar" => shell_open("ms-settings:taskbar"),
            _ => Err(failed("未知的系统设置")),
        }
    }
    fn open_external_url(&self, url: &str) -> Result<(), PlatformError> {
        shell_open(&validate_external_http_url(url)?)
    }
    fn elevate_overlay_window(&self, _: *mut std::ffi::c_void) {}
    fn play_shutter_sound(&self) {
        unsafe {
            let _ = PlaySoundW(w!("SystemAsterisk"), None, SND_ALIAS | SND_ASYNC);
        }
    }
    fn show_user_feedback(
        &self,
        title: &str,
        message: &str,
        is_error: bool,
        _: Option<&str>,
        reveal: Option<&str>,
    ) {
        let title = title.to_owned();
        let message = message.to_owned();
        let path = reveal.map(std::path::PathBuf::from);
        std::thread::spawn(move || unsafe {
            let (message, flags) = if path.is_some() {
                (
                    format!("{message}\n\n在资源管理器中显示文件？"),
                    MB_YESNO | MB_ICONINFORMATION,
                )
            } else {
                (
                    message,
                    MB_OK
                        | if is_error {
                            MB_ICONERROR
                        } else {
                            MB_ICONINFORMATION
                        },
                )
            };
            if MessageBoxW(
                None,
                &HSTRING::from(message),
                &HSTRING::from(title),
                flags | MB_SETFOREGROUND,
            ) == IDYES
            {
                if let Some(path) = path {
                    let _ = reveal_file(&path);
                }
            }
        });
    }
}

impl MenuBarBackend for WindowsBackend {
    fn init_menubar_hider(&self) -> Result<(), PlatformError> {
        Ok(())
    }
    fn set_menubar_hidden(&self, _: bool) -> Result<bool, PlatformError> {
        Err(PlatformError::Unsupported(
            "请在 Windows 任务栏设置中管理托盘图标".into(),
        ))
    }
    fn is_menubar_hidden(&self) -> Result<bool, PlatformError> {
        Ok(false)
    }
}
