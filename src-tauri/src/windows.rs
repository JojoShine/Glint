use crate::commands::AppState;
use crate::shortcuts::ShortcutAction;
use crate::tray::menu_ids;
use base64::Engine;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

#[derive(Debug, Clone, Copy)]
pub struct WindowSpec {
    pub label: &'static str,
    pub title: &'static str,
    pub url: &'static str,
    pub width: f64,
    pub height: f64,
    pub decorations: bool,
    pub always_on_top: bool,
    pub transparent: bool,
    pub resizable: bool,
}

pub fn singleton_window_spec(kind: &str) -> Option<WindowSpec> {
    match kind {
        "settings" => Some(WindowSpec {
            label: "settings",
            title: "Glint 偏好设置",
            url: "index.html?window=settings",
            width: 780.0,
            height: 540.0,
            decorations: true,
            always_on_top: false,
            transparent: false,
            resizable: true,
        }),
        "library" => Some(WindowSpec {
            label: "library",
            title: "贴图库 & 剪贴板",
            url: "index.html?window=library",
            width: 760.0,
            height: 520.0,
            decorations: true,
            always_on_top: false,
            transparent: false,
            resizable: true,
        }),
        "beautify" => Some(WindowSpec {
            label: "beautify",
            title: "带壳截图 — Glint",
            url: "index.html?window=beautify",
            width: 920.0,
            height: 620.0,
            decorations: true,
            always_on_top: false,
            transparent: false,
            resizable: true,
        }),
        "ocr" => Some(WindowSpec {
            label: "ocr",
            title: "文字与二维码识别 — Glint",
            url: "index.html?window=ocr",
            width: 560.0,
            height: 400.0,
            decorations: true,
            always_on_top: true,
            transparent: false,
            resizable: true,
        }),
        "countdown" => Some(WindowSpec {
            label: "countdown",
            title: "延时全屏截图",
            url: "index.html?window=countdown",
            width: 310.0,
            height: 68.0,
            decorations: false,
            always_on_top: true,
            transparent: true,
            resizable: false,
        }),
        _ => None,
    }
}

pub fn open_or_focus_singleton_window<R: Runtime>(
    app: &AppHandle<R>,
    kind: &str,
) -> Result<(), String> {
    let spec = singleton_window_spec(kind)
        .ok_or_else(|| format!("unknown singleton window kind: {kind}"))?;

    if let Some(existing) = app.get_webview_window(spec.label) {
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(());
    }

    let builder = WebviewWindowBuilder::new(app, spec.label, WebviewUrl::App(spec.url.into()))
        .title(spec.title)
        .inner_size(spec.width, spec.height)
        .decorations(spec.decorations)
        .always_on_top(spec.always_on_top)
        .transparent(spec.transparent)
        .resizable(spec.resizable)
        .center();

    #[cfg(target_os = "macos")]
    let builder = {
        let mut builder = builder;
        if spec.label == "settings" {
            builder = builder
                .min_inner_size(640.0, 420.0)
                .minimizable(false)
                .maximizable(false);
        } else if spec.decorations {
            builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay);
        }
        builder
    };

    let window = builder
        .build()
        .map_err(|e| format!("failed to open window {}: {e}", spec.label))?;
    // Creating a window from the tray doesn't activate a macOS accessory app.
    if spec.label == "settings" {
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn close_all_overlays<R: Runtime>(app: &AppHandle<R>) {
    close_overlays_except(app, None);
}

pub fn close_overlays_except<R: Runtime>(app: &AppHandle<R>, keep: Option<&str>) {
    for (label, window) in app.webview_windows() {
        if label.starts_with("overlay-") && Some(label.as_str()) != keep {
            let _ = window.hide();
            let _ = window.close();
        }
    }
}

pub fn open_overlay_window<R: Runtime>(app: &AppHandle<R>, mode: &str) -> Result<(), String> {
    close_all_overlays(app);
    let state = app.state::<AppState>();
    let displays = state
        .platform
        .list_displays()
        .unwrap_or_else(|_| {
            vec![crate::platform::DisplayInfo {
                id: 0,
                x: 0.0,
                y: 0.0,
                width: 1440.0,
                height: 900.0,
                scale_factor: 2.0,
                is_primary: true,
            }]
        });

    #[cfg(not(windows))]
    let mut primary_win = None;
    #[cfg(not(windows))]
    let mut first_win = None;

    for d in displays {
        let label = format!("overlay-{}", d.id);
        let url = format!("index.html?window=overlay&mode={mode}&displayId={}", d.id);
        let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
            .title("Glint Capture")
            .visible(!cfg!(windows))
            .content_protected(cfg!(windows))
            .position(d.x, d.y)
            .inner_size(d.width, d.height)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .resizable(false)
            .shadow(false)
            .focused(d.is_primary)
            .build()
            .map_err(|e| format!("failed to open overlay window {label}: {e}"))?;

        #[cfg(windows)]
        {
            // Logical origins on mixed-DPI desktops cannot be scaled by the primary monitor.
            let scale = d.scale_factor;
            win.set_position(tauri::PhysicalPosition::new(
                (d.x * scale).round() as i32, (d.y * scale).round() as i32,
            )).map_err(|e| e.to_string())?;
            win.set_size(tauri::PhysicalSize::new(
                (d.width * scale).round() as u32, (d.height * scale).round() as u32,
            )).map_err(|e| e.to_string())?;
        }
        #[cfg(target_os = "macos")]
        {
            if let Ok(ns_win) = win.ns_window() {
                state.platform.elevate_overlay_window(ns_win);
            }
        }

        #[cfg(not(windows))]
        if d.is_primary {
            primary_win = Some(win.clone());
        }
        #[cfg(not(windows))]
        if first_win.is_none() {
            first_win = Some(win);
        }
    }

    // Ensure the active overlay becomes macOS Key Window so keyboard shortcuts
    // and inline text input / Chinese IME work immediately after opening.
    #[cfg(not(windows))]
    if let Some(target_win) = primary_win.or(first_win) {
        let _ = target_win.set_focus();
    }
    Ok(())
}

pub fn spawn_pin_window<R: Runtime>(
    app: &AppHandle<R>,
    pin_id: &str,
    width: u32,
    height: u32,
) -> Result<(), String> {
    let label = format!("pin-{pin_id}");
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let clamped_w = (width as f64).clamp(160.0, 960.0);
    let clamped_h = (height as f64).clamp(120.0, 720.0);
    let url = format!("index.html?window=pin&id={pin_id}");

    WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title("Glint Pin")
        .inner_size(clamped_w, clamped_h)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .resizable(true)
        .center()
        .build()
        .map_err(|e| format!("failed to create pin window: {e}"))?;
    Ok(())
}

pub fn dispatch_shortcut_action<R: Runtime>(app: &AppHandle<R>, action: ShortcutAction) {
    match action {
        ShortcutAction::Capture => {
            let _ = open_overlay_window(app, "capture");
        }
        ShortcutAction::LongScreenshot => {
            let _ = open_overlay_window(app, "longshot");
        }
        ShortcutAction::DelayedCapture => {
            let _ = open_or_focus_singleton_window(app, "countdown");
        }
        ShortcutAction::Beautify => {
            let _ = open_overlay_window(app, "beautify");
        }
        ShortcutAction::Ocr => {
            let _ = open_overlay_window(app, "ocr");
        }
        ShortcutAction::PinClipboard => {
            let _ = pin_from_current_clipboard_inner(app);
        }
        ShortcutAction::OpenLibrary => {
            let _ = open_or_focus_singleton_window(app, "library");
        }
        ShortcutAction::ToggleScreenRecord => {
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = crate::commands::toggle_screen_recording(handle).await;
            });
        }
        ShortcutAction::ToggleAudioRecord => {
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = crate::commands::toggle_audio_recording(handle).await;
            });
        }
    }
}

pub fn dispatch_tray_menu_id<R: Runtime>(app: &AppHandle<R>, id: &str) {
    match id {
        menu_ids::CAPTURE => dispatch_shortcut_action(app, ShortcutAction::Capture),
        menu_ids::DELAYED_CAPTURE => dispatch_shortcut_action(app, ShortcutAction::DelayedCapture),
        menu_ids::OCR => dispatch_shortcut_action(app, ShortcutAction::Ocr),
        menu_ids::TOGGLE_SCREEN_RECORD => {
            dispatch_shortcut_action(app, ShortcutAction::ToggleScreenRecord)
        }
        menu_ids::TOGGLE_AUDIO_RECORD => {
            dispatch_shortcut_action(app, ShortcutAction::ToggleAudioRecord)
        }
        menu_ids::PIN_CLIPBOARD => dispatch_shortcut_action(app, ShortcutAction::PinClipboard),
        menu_ids::OPEN_LIBRARY => dispatch_shortcut_action(app, ShortcutAction::OpenLibrary),
        menu_ids::TOGGLE_MENUBAR_HIDER => {
            #[cfg(windows)]
            let _ = app.state::<AppState>().platform.open_permission_settings("taskbar");
            #[cfg(not(windows))]
            let _ = crate::commands::toggle_menubar_hider_inner(app, None);
        }
        menu_ids::OPEN_LAST_DIR => {
            let _ = crate::commands::open_last_saved_dir(app.state::<AppState>());
        }
        menu_ids::PREFERENCES => {
            let _ = open_or_focus_singleton_window(app, "settings");
        }
        menu_ids::QUIT => {
            #[cfg(windows)]
            {
                let state = app.state::<AppState>();
                if let Ok(rec) = state.recording.lock() {
                    if rec.is_busy() || rec.status().active {
                        drop(rec);
                        state.platform.show_user_feedback(
                            "正在录制或保存", "请先结束录制并等待文件保存，再退出 Glint。", false, None, None,
                        );
                        return;
                    }
                };
            }
            app.exit(0);
        }
        _ => {}
    }
}

pub fn pin_from_current_clipboard_inner<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let state = app.state::<AppState>();
    let snapshot = state
        .platform
        .read_pasteboard()
        .map_err(|e| e.to_string())?;
    let Some(b64) = snapshot.image_png_base64 else {
        return Err("剪贴板中暂无图片".to_string());
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&b64)
        .map_err(|e| format!("failed to decode clipboard PNG: {e}"))?;
    let (w, h) = image::load_from_memory(&bytes)
        .map(|img| (img.width() / 2, img.height() / 2))
        .unwrap_or((480, 320));
    let pin = {
        let storage = state.storage.lock().map_err(|_| "storage lock poisoned")?;
        storage.add_pin(&bytes, w.max(120), h.max(80), "剪贴板贴图")?
    };
    spawn_pin_window(app, &pin.id, pin.width, pin.height)
}
