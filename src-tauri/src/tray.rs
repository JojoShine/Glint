use crate::services::media::{RecordingKind, RecordingStateMachine};
use crate::shortcuts::{default_shortcut_map, ShortcutAction};
use std::collections::BTreeMap;
use std::sync::Mutex;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Runtime,
};

pub const TRAY_ID: &str = "glint-main-tray";

pub mod menu_ids {
    pub const CAPTURE: &str = "tray_capture";
    pub const DELAYED_CAPTURE: &str = "tray_delayed_capture";
    pub const OCR: &str = "tray_ocr";
    pub const TOGGLE_SCREEN_RECORD: &str = "tray_toggle_screen_record";
    pub const TOGGLE_AUDIO_RECORD: &str = "tray_toggle_audio_record";
    pub const PIN_CLIPBOARD: &str = "tray_pin_clipboard";
    pub const OPEN_LIBRARY: &str = "tray_open_library";
    pub const TOGGLE_MENUBAR_HIDER: &str = "tray_toggle_menubar_hider";
    pub const OPEN_LAST_DIR: &str = "tray_open_last_dir";
    pub const PREFERENCES: &str = "tray_preferences";
    pub const QUIT: &str = "tray_quit";
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TrayState {
    pub screen_recording: bool,
    pub audio_recording: bool,
    pub recording_elapsed_secs: Option<u64>,
    pub menubar_hidden: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrayMenuEntry {
    Item {
        id: &'static str,
        label: String,
        accelerator: Option<String>,
    },
    Separator,
}

pub struct TrayMenuHandles<R: Runtime> {
    screen_rec_item: Mutex<Option<MenuItem<R>>>,
    audio_rec_item: Mutex<Option<MenuItem<R>>>,
}

impl<R: Runtime> Default for TrayMenuHandles<R> {
    fn default() -> Self {
        Self {
            screen_rec_item: Mutex::new(None),
            audio_rec_item: Mutex::new(None),
        }
    }
}

pub fn format_recording_menu_label(
    kind: RecordingKind,
    active: bool,
    elapsed_secs: Option<u64>,
) -> String {
    match (kind, active) {
        (RecordingKind::Screen, false) => "开始录屏".to_string(),
        (RecordingKind::Screen, true) => match elapsed_secs {
            Some(secs) => format!("停止录屏 ({})", RecordingStateMachine::format_elapsed(secs)),
            None => "停止录屏".to_string(),
        },
        (RecordingKind::Audio, false) => "开始录音".to_string(),
        (RecordingKind::Audio, true) => match elapsed_secs {
            Some(secs) => format!("停止录音 ({})", RecordingStateMachine::format_elapsed(secs)),
            None => "停止录音".to_string(),
        },
    }
}

fn accel(
    shortcuts: &BTreeMap<ShortcutAction, String>,
    action: ShortcutAction,
    fallback: &str,
) -> Option<String> {
    Some(
        shortcuts
            .get(&action)
            .map(String::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(fallback)
            .to_string(),
    )
}

/// Builds the canonical streamlined top menu bar dropdown layout.
/// Longshot (滚动长截图) and Beautify (带壳截图) live in the capture selection toolbar
/// instead of cluttering the top menu bar.
pub fn build_tray_menu_entries(
    state: TrayState,
    shortcuts: &BTreeMap<ShortcutAction, String>,
) -> Vec<TrayMenuEntry> {
    let screen_rec_label = format_recording_menu_label(
        RecordingKind::Screen,
        state.screen_recording,
        if state.screen_recording {
            state.recording_elapsed_secs
        } else {
            None
        },
    );
    let audio_rec_label = format_recording_menu_label(
        RecordingKind::Audio,
        state.audio_recording,
        if state.audio_recording {
            state.recording_elapsed_secs
        } else {
            None
        },
    );
    let hider_label = if cfg!(windows) {
        "管理系统托盘图标…".to_string()
    } else if state.menubar_hidden {
        "显示已隐藏菜单栏图标".to_string()
    } else {
        "隐藏菜单栏".to_string()
    };

    vec![
        TrayMenuEntry::Item {
            id: menu_ids::CAPTURE,
            label: "区域 / 窗口截图".to_string(),
            accelerator: accel(shortcuts, ShortcutAction::Capture, "Alt+A"),
        },
        TrayMenuEntry::Item {
            id: menu_ids::DELAYED_CAPTURE,
            label: "延时全屏截图".to_string(),
            accelerator: accel(shortcuts, ShortcutAction::DelayedCapture, "Alt+D"),
        },
        TrayMenuEntry::Item {
            id: menu_ids::OCR,
            label: "截图 OCR".to_string(),
            accelerator: accel(shortcuts, ShortcutAction::Ocr, "Alt+O"),
        },
        TrayMenuEntry::Separator,
        TrayMenuEntry::Item {
            id: menu_ids::TOGGLE_SCREEN_RECORD,
            label: screen_rec_label,
            accelerator: accel(shortcuts, ShortcutAction::ToggleScreenRecord, "Alt+W"),
        },
        TrayMenuEntry::Item {
            id: menu_ids::TOGGLE_AUDIO_RECORD,
            label: audio_rec_label,
            accelerator: accel(shortcuts, ShortcutAction::ToggleAudioRecord, "Alt+E"),
        },
        TrayMenuEntry::Separator,
        TrayMenuEntry::Item {
            id: menu_ids::PIN_CLIPBOARD,
            label: "从剪贴板贴图".to_string(),
            accelerator: accel(shortcuts, ShortcutAction::PinClipboard, "Alt+S"),
        },
        TrayMenuEntry::Item {
            id: menu_ids::OPEN_LIBRARY,
            label: "打开贴图库 & 剪贴板".to_string(),
            accelerator: accel(shortcuts, ShortcutAction::OpenLibrary, "Alt+F"),
        },
        TrayMenuEntry::Item {
            id: menu_ids::TOGGLE_MENUBAR_HIDER,
            label: hider_label,
            accelerator: None,
        },
        TrayMenuEntry::Item {
            id: menu_ids::OPEN_LAST_DIR,
            label: "打开最后保存目录".to_string(),
            accelerator: None,
        },
        TrayMenuEntry::Separator,
        TrayMenuEntry::Item {
            id: menu_ids::PREFERENCES,
            label: "偏好设置...".to_string(),
            accelerator: Some("CmdOrCtrl+,".to_string()),
        },
        TrayMenuEntry::Item {
            id: menu_ids::QUIT,
            label: "退出 Glint".to_string(),
            accelerator: Some("CmdOrCtrl+Q".to_string()),
        },
    ]
}

fn build_tray_menu_with_handles<R: Runtime>(
    app: &AppHandle<R>,
    state: TrayState,
    shortcuts: &BTreeMap<ShortcutAction, String>,
) -> tauri::Result<(Menu<R>, Option<MenuItem<R>>, Option<MenuItem<R>>)> {
    let menu = Menu::new(app)?;
    let mut screen_rec_item = None;
    let mut audio_rec_item = None;

    for entry in build_tray_menu_entries(state, shortcuts) {
        match entry {
            TrayMenuEntry::Separator => {
                let sep = PredefinedMenuItem::separator(app)?;
                menu.append(&sep)?;
            }
            TrayMenuEntry::Item {
                id,
                label,
                accelerator,
            } => {
                let item = MenuItem::with_id(app, id, &label, true, accelerator.as_deref())?;
                if id == menu_ids::TOGGLE_SCREEN_RECORD {
                    screen_rec_item = Some(item.clone());
                } else if id == menu_ids::TOGGLE_AUDIO_RECORD {
                    audio_rec_item = Some(item.clone());
                }
                menu.append(&item)?;
            }
        }
    }

    Ok((menu, screen_rec_item, audio_rec_item))
}

pub fn build_tray_menu<R: Runtime>(
    app: &AppHandle<R>,
    state: TrayState,
    shortcuts: &BTreeMap<ShortcutAction, String>,
) -> tauri::Result<Menu<R>> {
    let (menu, _, _) = build_tray_menu_with_handles(app, state, shortcuts)?;
    Ok(menu)
}

fn store_menu_handles<R: Runtime>(
    app: &AppHandle<R>,
    screen_item: Option<MenuItem<R>>,
    audio_item: Option<MenuItem<R>>,
) {
    if let Some(handles) = app.try_state::<TrayMenuHandles<R>>() {
        if let Ok(mut slot) = handles.screen_rec_item.lock() {
            *slot = screen_item;
        }
        if let Ok(mut slot) = handles.audio_rec_item.lock() {
            *slot = audio_item;
        }
    }
}

pub fn build_tray<R: Runtime>(
    app: &AppHandle<R>,
    initial_state: TrayState,
    shortcuts: &BTreeMap<ShortcutAction, String>,
) -> tauri::Result<()> {
    if app.try_state::<TrayMenuHandles<R>>().is_none() {
        app.manage(TrayMenuHandles::<R>::default());
    }
    let (menu, screen_item, audio_item) =
        build_tray_menu_with_handles(app, initial_state, shortcuts)?;
    store_menu_handles(app, screen_item, audio_item);

    #[cfg(windows)]
    let icon_bytes = include_bytes!("../icons/32x32.png");
    #[cfg(not(windows))]
    let icon_bytes = include_bytes!("../icons/tray-template.png");
    let icon = Image::from_bytes(icon_bytes)?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Glint")
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            crate::windows::dispatch_tray_menu_id(app, id);
            let _ = app.emit("glint://tray-action", id);
        })
        .on_tray_icon_event(|_tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                // Menu opens automatically via show_menu_on_left_click(true)
            }
        });

    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_templated(icon);
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}

pub fn set_tray_recording_state<R: Runtime>(
    app: &AppHandle<R>,
    active: bool,
    label: Option<&str>,
) -> tauri::Result<()> {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let icon_bytes: &[u8] = if active {
            include_bytes!("../icons/tray-recording.png")
        } else if cfg!(windows) {
            include_bytes!("../icons/32x32.png")
        } else {
            include_bytes!("../icons/tray-template.png")
        };
        let icon = Image::from_bytes(icon_bytes)?;
        #[cfg(target_os = "macos")]
        {
            if active {
                tray.set_icon(Some(icon))?;
            } else {
                tray.set_icon_templated(Some(icon))?;
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            tray.set_icon(Some(icon))?;
        }
        #[cfg(windows)]
        tray.set_tooltip(Some(label.unwrap_or("Glint")))?;
        #[cfg(not(windows))]
        tray.set_title(label)?;
    }
    Ok(())
}

pub fn set_tray_title_only<R: Runtime>(
    app: &AppHandle<R>,
    label: Option<&str>,
) -> tauri::Result<()> {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        #[cfg(windows)]
        tray.set_tooltip(Some(label.unwrap_or("Glint")))?;
        #[cfg(not(windows))]
        tray.set_title(label)?;
    }
    Ok(())
}

/// Updates the active recording menu item's label in-place (e.g. "停止录屏 (00:05)")
/// without replacing the entire NSMenu so open dropdowns never flicker or close.
pub fn update_recording_menu_item_text<R: Runtime>(
    app: &AppHandle<R>,
    kind: RecordingKind,
    active: bool,
    elapsed_secs: Option<u64>,
) -> tauri::Result<()> {
    if let Some(handles) = app.try_state::<TrayMenuHandles<R>>() {
        let label = format_recording_menu_label(kind, active, elapsed_secs);
        let item = match kind {
            RecordingKind::Screen => handles.screen_rec_item.lock().ok().and_then(|s| s.clone()),
            RecordingKind::Audio => handles.audio_rec_item.lock().ok().and_then(|s| s.clone()),
        };
        if let Some(menu_item) = item {
            menu_item.set_text(label)?;
        }
    }
    Ok(())
}

pub fn refresh_tray_menu<R: Runtime>(
    app: &AppHandle<R>,
    state: TrayState,
    shortcuts: Option<&BTreeMap<ShortcutAction, String>>,
) -> tauri::Result<()> {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let fallback = default_shortcut_map();
        let map = shortcuts.unwrap_or(&fallback);
        let (menu, screen_item, audio_item) = build_tray_menu_with_handles(app, state, map)?;
        store_menu_handles(app, screen_item, audio_item);
        tray.set_menu(Some(menu))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item_ids_and_labels(entries: &[TrayMenuEntry]) -> Vec<(&'static str, String)> {
        entries
            .iter()
            .filter_map(|e| match e {
                TrayMenuEntry::Item { id, label, .. } => Some((*id, label.clone())),
                TrayMenuEntry::Separator => None,
            })
            .collect()
    }

    #[test]
    fn tray_menu_omits_longshot_and_beautify_and_preserves_core_items() {
        let shortcuts = default_shortcut_map();
        let entries = build_tray_menu_entries(TrayState::default(), &shortcuts);
        let items = item_ids_and_labels(&entries);

        // Must NOT include longshot or beautify in the top menu bar dropdown
        assert!(!items
            .iter()
            .any(|(_, label)| label.contains("滚动长截图") || label.contains("长截图")));
        assert!(!items
            .iter()
            .any(|(_, label)| label.contains("带壳截图") || label.contains("带壳")));
        assert!(!items
            .iter()
            .any(|(id, _)| *id == "tray_long_screenshot" || *id == "tray_beautify"));

        // Must retain core items in order
        let expected_ids = vec![
            menu_ids::CAPTURE,
            menu_ids::DELAYED_CAPTURE,
            menu_ids::OCR,
            menu_ids::TOGGLE_SCREEN_RECORD,
            menu_ids::TOGGLE_AUDIO_RECORD,
            menu_ids::PIN_CLIPBOARD,
            menu_ids::OPEN_LIBRARY,
            menu_ids::TOGGLE_MENUBAR_HIDER,
            menu_ids::OPEN_LAST_DIR,
            menu_ids::PREFERENCES,
            menu_ids::QUIT,
        ];
        let actual_ids: Vec<&'static str> = items.iter().map(|(id, _)| *id).collect();
        assert_eq!(actual_ids, expected_ids);
    }

    #[test]
    fn tray_menu_formats_live_recording_elapsed_labels_for_screen_and_audio() {
        let shortcuts = default_shortcut_map();

        let screen_state = TrayState {
            screen_recording: true,
            audio_recording: false,
            recording_elapsed_secs: Some(65),
            menubar_hidden: false,
        };
        let screen_items = item_ids_and_labels(&build_tray_menu_entries(screen_state, &shortcuts));
        assert!(screen_items.iter().any(
            |(id, label)| *id == menu_ids::TOGGLE_SCREEN_RECORD && label == "停止录屏 (01:05)"
        ));
        assert!(screen_items
            .iter()
            .any(|(id, label)| *id == menu_ids::TOGGLE_AUDIO_RECORD && label == "开始录音"));

        let audio_state = TrayState {
            screen_recording: false,
            audio_recording: true,
            recording_elapsed_secs: Some(9),
            menubar_hidden: true,
        };
        let audio_items = item_ids_and_labels(&build_tray_menu_entries(audio_state, &shortcuts));
        assert!(
            audio_items
                .iter()
                .any(|(id, label)| *id == menu_ids::TOGGLE_AUDIO_RECORD
                    && label == "停止录音 (00:09)")
        );
        assert!(audio_items
            .iter()
            .any(|(id, label)| *id == menu_ids::TOGGLE_SCREEN_RECORD && label == "开始录屏"));
        let expected = if cfg!(windows) { "管理系统托盘图标…" } else { "显示已隐藏菜单栏图标" };
        assert!(audio_items
            .iter()
            .any(|(id, label)| *id == menu_ids::TOGGLE_MENUBAR_HIDER && label == expected));
    }
}
