use crate::geometry::{logical_to_physical_crop, RectF64};
use crate::platform::{
    AudioRecordConfig, DisplayInfo, OcrResult, PermissionStatus, PlatformBackend, PlatformError,
    ScreenRecordConfig, WindowRect,
};
use crate::services::clipboard::{ClipboardContent, ClipboardEntry, ClipboardHistory};
use crate::services::longshot::{
    LongshotSession, LongshotStatus, DEFAULT_MAX_HEIGHT_PX, MAX_LONGSHOT_BYTES,
};
use crate::services::media::{
    feedback_for_error, feedback_for_saved, normalize_screen_record_config, resolve_save_dir,
    RecordingAction, RecordingFeedback, RecordingKind, RecordingStateMachine, RecordingStatus,
};
use crate::services::storage::{AppSettings, PinItem, StorageService};
use crate::shortcuts::{default_shortcut_map, rebind_shortcuts, ShortcutAction, DEFAULT_SHORTCUTS};
use crate::tray::{
    refresh_tray_menu, set_tray_recording_state, set_tray_title_only,
    update_recording_menu_item_text, TrayState,
};
use crate::windows::{close_all_overlays, open_or_focus_singleton_window, spawn_pin_window};
use base64::Engine;
use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingImagePayload {
    pub id: u64,
    pub mode: String,
    pub image_png_base64: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PinPayload {
    pub id: String,
    pub image_png_base64: String,
    pub width: u32,
    pub height: u32,
    pub note: String,
}

pub struct ActiveLongshot {
    id: uuid::Uuid,
    session: LongshotSession,
    source: Option<Box<dyn crate::platform::LongshotSource>>,
}

pub struct AppState {
    pub platform: Arc<dyn PlatformBackend>,
    pub storage: Arc<Mutex<StorageService>>,
    pub clipboard: Arc<Mutex<ClipboardHistory>>,
    pub pending_image: Arc<Mutex<Option<PendingImagePayload>>>,
    pub pending_image_seq: Arc<AtomicU64>,
    pub longshot: Arc<Mutex<Option<ActiveLongshot>>>,
    pub recording: Arc<Mutex<RecordingStateMachine>>,
    pub recording_ticker_gen: Arc<AtomicU64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSessionPayload {
    pub display: DisplayInfo,
    pub displays: Vec<DisplayInfo>,
    pub capture_appearance: crate::services::storage::CaptureAppearance,
    pub include_window_shadow: bool,
    pub windows: Vec<WindowRect>,
    pub image_png_base64: String,
}

#[tauri::command]
pub fn get_default_shortcuts() -> BTreeMap<ShortcutAction, String> {
    default_shortcut_map()
}

#[tauri::command]
pub fn get_permissions(state: State<'_, AppState>) -> Result<PermissionStatus, PlatformError> {
    state.platform.check_permissions()
}

#[tauri::command]
pub fn request_permission(
    state: State<'_, AppState>,
    permission: String,
) -> Result<(), PlatformError> {
    state.platform.request_permission(&permission)
}

#[tauri::command]
pub fn open_permission_settings(
    state: State<'_, AppState>,
    permission: String,
) -> Result<(), PlatformError> {
    state.platform.open_permission_settings(&permission)
}

#[tauri::command]
pub fn close_overlay_windows<R: Runtime>(app: AppHandle<R>) {
    close_all_overlays(&app);
}

#[tauri::command]
pub fn start_capture_session(
    state: State<'_, AppState>,
    display_id: Option<u32>,
) -> Result<CaptureSessionPayload, PlatformError> {
    let displays = state.platform.list_displays()?;
    let target = display_id
        .and_then(|id| displays.iter().find(|d| d.id == id).cloned())
        .or_else(|| displays.iter().find(|d| d.is_primary).cloned())
        .or_else(|| displays.first().cloned())
        .ok_or_else(|| PlatformError::Failed("no active display found".to_string()))?;

    let png_bytes = state.platform.capture_display_png(target.id)?;
    let windows = state.platform.list_windows().unwrap_or_default();
    #[cfg(windows)]
    let windows = windows.into_iter().map(|mut w| {
        w.x /= target.scale_factor;
        w.y /= target.scale_factor;
        w.width /= target.scale_factor;
        w.height /= target.scale_factor;
        w
    }).collect();
    let image_png_base64 = base64::engine::general_purpose::STANDARD.encode(&png_bytes);

    let settings = get_settings(state).unwrap_or_default();
    Ok(CaptureSessionPayload {
        capture_appearance: settings.capture_appearance,
        include_window_shadow: settings.include_window_shadow,
        display: target,
        displays,
        windows,
        image_png_base64,
    })
}

#[tauri::command]
pub async fn capture_delayed_fullscreen(
    state: State<'_, AppState>,
    delay_seconds: u32,
    display_id: Option<u32>,
) -> Result<String, PlatformError> {
    if delay_seconds > 0 {
        tokio::time::sleep(std::time::Duration::from_secs(delay_seconds.min(30) as u64)).await;
    }
    let displays = state.platform.list_displays()?;
    let target_id = display_id
        .or_else(|| displays.iter().find(|d| d.is_primary).map(|d| d.id))
        .or_else(|| displays.first().map(|d| d.id))
        .unwrap_or(0);

    let png_bytes = state.platform.capture_display_png(target_id)?;
    let _ = state.platform.write_clipboard_png(&png_bytes);
    let storage = state
        .storage
        .lock()
        .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
    let path = storage
        .save_capture_png(&png_bytes, None, "glint-delayed")
        .map_err(PlatformError::Failed)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn save_captured_image(
    state: State<'_, AppState>,
    image_png_base64: String,
    custom_dir: Option<String>,
    prefix: Option<String>,
) -> Result<String, PlatformError> {
    let raw = strip_data_url_prefix(&image_png_base64);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|e| PlatformError::Failed(format!("invalid base64 image: {e}")))?;
    let saved = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
        let play_sound = storage
            .load_settings()
            .map(|s| s.play_capture_sound)
            .unwrap_or(false);
        let path = storage
            .save_capture_png(
                &bytes,
                custom_dir.as_deref(),
                prefix.as_deref().unwrap_or("glint"),
            )
            .map_err(PlatformError::Failed)?;
        (path, play_sound)
    };
    if saved.1 {
        state.platform.play_shutter_sound();
    }
    Ok(saved.0.to_string_lossy().to_string())
}

#[tauri::command]
pub fn copy_image_to_clipboard(
    state: State<'_, AppState>,
    image_png_base64: String,
) -> Result<(), PlatformError> {
    let raw = strip_data_url_prefix(&image_png_base64);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|e| PlatformError::Failed(format!("invalid base64 image: {e}")))?;
    state.platform.write_clipboard_png(&bytes)?;
    let play_sound = state
        .storage
        .lock()
        .ok()
        .and_then(|s| s.load_settings().ok())
        .map(|cfg| cfg.play_capture_sound)
        .unwrap_or(false);
    if play_sound {
        state.platform.play_shutter_sound();
    }
    Ok(())
}

#[tauri::command]
pub fn open_last_saved_dir(state: State<'_, AppState>) -> Result<(), PlatformError> {
    let settings = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
        storage.load_settings().map_err(PlatformError::Failed)?
    };
    let dir = resolve_save_dir(&settings.last_saved_dir);
    if !dir.exists() {
        std::fs::create_dir_all(&dir)
            .map_err(|e| PlatformError::Failed(format!("failed to create dir: {e}")))?;
    }
    state.platform.reveal_in_file_manager(&dir)
}

#[tauri::command]
pub async fn check_update<R: Runtime>(
    app: AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    install_version: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_updater::UpdaterExt;

    if window.label() != "settings" {
        return Err("请在偏好设置中检查更新".into());
    }
    let updater = app.updater_builder()
        .timeout(std::time::Duration::from_secs(90))
        .build().map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|_| "无法检查更新，请稍后重试")? else {
        return Ok(None);
    };
    if install_version.as_ref() != Some(&update.version) {
        return Ok(Some(update.version));
    }
    if update.download_url.scheme() != "https" {
        return Err("更新地址必须使用 HTTPS".into());
    }
    let bytes = update.download(|_, _| {}, || {}).await
        .map_err(|_| "下载或签名验证失败，未安装更新")?;
    let state = app.state::<AppState>();
    let recording = state.recording.lock().map_err(|_| "无法检查录制状态")?;
    if recording.is_busy() || recording.status().active
        || app.webview_windows().keys().any(|label| label.starts_with("overlay-"))
    {
        return Err("请先结束截图或录制，再安装更新".into());
    }
    update.install(bytes).map_err(|_| "安装失败，请检查应用目录权限")?;
    app.restart()
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, PlatformError> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
    storage.load_settings().map_err(PlatformError::Failed)
}

#[tauri::command]
pub fn update_settings(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, PlatformError> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
    storage
        .save_settings(&settings)
        .map_err(PlatformError::Failed)?;
    Ok(settings)
}

#[tauri::command]
pub fn list_pin_library(
    state: State<'_, AppState>,
    query: Option<String>,
) -> Result<Vec<PinItem>, PlatformError> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
    storage
        .list_pins(query.as_deref())
        .map_err(PlatformError::Failed)
}

#[tauri::command]
pub fn delete_pin_item(
    state: State<'_, AppState>,
    pin_id: String,
) -> Result<bool, PlatformError> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
    storage.delete_pin(&pin_id).map_err(PlatformError::Failed)
}

#[tauri::command]
pub fn copy_pin_image(state: State<'_, AppState>, pin_id: String) -> Result<(), PlatformError> {
    let pin = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
        storage
            .get_pin(&pin_id)
            .map_err(PlatformError::Failed)?
            .ok_or_else(|| PlatformError::Failed("pin item not found".to_string()))?
    };
    let bytes = std::fs::read(&pin.file_path)
        .map_err(|e| PlatformError::Failed(format!("failed to read pin image: {e}")))?;
    state.platform.write_clipboard_png(&bytes)
}

#[tauri::command]
pub fn reveal_pin_file(state: State<'_, AppState>, pin_id: String) -> Result<(), PlatformError> {
    let pin = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
        storage
            .get_pin(&pin_id)
            .map_err(PlatformError::Failed)?
            .ok_or_else(|| PlatformError::Failed("pin item not found".to_string()))?
    };
    state
        .platform
        .reveal_in_file_manager(std::path::Path::new(&pin.file_path))
}

#[tauri::command]
pub fn list_clipboard_history(
    state: State<'_, AppState>,
    query: Option<String>,
) -> Result<Vec<ClipboardEntry>, PlatformError> {
    let clip = state
        .clipboard
        .lock()
        .map_err(|_| PlatformError::Failed("clipboard lock poisoned".to_string()))?;
    Ok(clip.list(query.as_deref()))
}

#[tauri::command]
pub fn clear_clipboard_history(state: State<'_, AppState>) -> Result<(), PlatformError> {
    let mut clip = state
        .clipboard
        .lock()
        .map_err(|_| PlatformError::Failed("clipboard lock poisoned".to_string()))?;
    clip.clear().map_err(PlatformError::Failed)
}

#[tauri::command]
pub fn copy_clipboard_item(
    state: State<'_, AppState>,
    entry_id: String,
) -> Result<(), PlatformError> {
    let entry = {
        let clip = state
            .clipboard
            .lock()
            .map_err(|_| PlatformError::Failed("clipboard lock poisoned".to_string()))?;
        clip.get(&entry_id)
            .ok_or_else(|| PlatformError::Failed("clipboard entry not found".to_string()))?
    };
    match entry.content {
        ClipboardContent::Text { text } => state.platform.write_clipboard_text(&text),
        ClipboardContent::Image { image_path, .. } => {
            let bytes = std::fs::read(&image_path)
                .map_err(|e| PlatformError::Failed(format!("failed to read image: {e}")))?;
            state.platform.write_clipboard_png(&bytes)
        }
    }
}

#[tauri::command]
pub fn pin_from_clipboard_item<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    entry_id: String,
) -> Result<PinItem, PlatformError> {
    let entry = {
        let clip = state
            .clipboard
            .lock()
            .map_err(|_| PlatformError::Failed("clipboard lock poisoned".to_string()))?;
        clip.get(&entry_id)
            .ok_or_else(|| PlatformError::Failed("clipboard entry not found".to_string()))?
    };
    let ClipboardContent::Image {
        image_path,
        width,
        height,
        ..
    } = entry.content
    else {
        return Err(PlatformError::Failed(
            "selected clipboard item is not an image".to_string(),
        ));
    };
    let bytes = std::fs::read(&image_path)
        .map_err(|e| PlatformError::Failed(format!("failed to read clipboard image: {e}")))?;
    let pin = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
        storage
            .add_pin(&bytes, width.max(120), height.max(80), "剪贴板贴图")
            .map_err(PlatformError::Failed)?
    };
    let _ = spawn_pin_window(&app, &pin.id, pin.width, pin.height);
    Ok(pin)
}

#[tauri::command]
pub fn update_shortcuts<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    shortcuts: BTreeMap<ShortcutAction, String>,
) -> Result<AppSettings, PlatformError> {
    for &(action, _) in DEFAULT_SHORTCUTS {
        if !shortcuts.contains_key(&action) {
            return Err(PlatformError::Failed(format!(
                "missing shortcut binding for action {action:?}"
            )));
        }
    }

    let mut settings = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
        storage.load_settings().map_err(PlatformError::Failed)?
    };
    let old_map = settings.shortcuts.clone();

    rebind_shortcuts(
        &old_map,
        &shortcuts,
        |key| {
            if app.global_shortcut().is_registered(key) {
                app.global_shortcut()
                    .unregister(key)
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        },
        |action, key| {
            let handle = app.clone();
            app.global_shortcut()
                .on_shortcut(key, move |_app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        crate::windows::dispatch_shortcut_action(&handle, action);
                    }
                })
                .map_err(|e| e.to_string())
        },
    )
    .map_err(|e| PlatformError::Failed(e.to_string()))?;

    settings.shortcuts = shortcuts;
    {
        let storage = state
            .storage
            .lock()
            .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
        storage
            .save_settings(&settings)
            .map_err(PlatformError::Failed)?;
    }
    sync_tray_state(&app);
    Ok(settings)
}

#[tauri::command]
pub async fn finish_overlay_action<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    action: String,
    image_png_base64: String,
    width: u32,
    height: u32,
) -> Result<(), PlatformError> {
    let clean_b64 = strip_data_url_prefix(&image_png_base64).to_string();
    match action.as_str() {
        "pin" => {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(&clean_b64)
                .map_err(|e| PlatformError::Failed(format!("invalid base64 image: {e}")))?;
            let pin = {
                let storage = state
                    .storage
                    .lock()
                    .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
                storage
                    .add_pin(&bytes, width, height, "截图贴图")
                    .map_err(PlatformError::Failed)?
            };
            spawn_pin_window(&app, &pin.id, pin.width, pin.height)
                .map_err(PlatformError::Failed)?;
            Ok(())
        }
        "beautify" => {
            let next_id = state.pending_image_seq.fetch_add(1, Ordering::SeqCst) + 1;
            if let Ok(mut slot) = state.pending_image.lock() {
                *slot = Some(PendingImagePayload {
                    id: next_id,
                    mode: "beautify".to_string(),
                    image_png_base64: clean_b64,
                    width,
                    height,
                });
            }
            open_or_focus_singleton_window(&app, "beautify").map_err(PlatformError::Failed)?;
            let _ = app.emit("glint://pending-image-updated", next_id);
            Ok(())
        }
        "ocr" => {
            let next_id = state.pending_image_seq.fetch_add(1, Ordering::SeqCst) + 1;
            if let Ok(mut slot) = state.pending_image.lock() {
                *slot = Some(PendingImagePayload {
                    id: next_id,
                    mode: action.clone(),
                    image_png_base64: clean_b64,
                    width,
                    height,
                });
            }
            open_or_focus_singleton_window(&app, "ocr").map_err(PlatformError::Failed)?;
            let _ = app.emit("glint://pending-image-updated", next_id);
            Ok(())
        }
        other => Err(PlatformError::Failed(format!(
            "unsupported overlay action: {other}"
        ))),
    }
}

#[tauri::command]
pub fn get_pending_image(
    state: State<'_, AppState>,
) -> Result<Option<PendingImagePayload>, PlatformError> {
    let slot = state
        .pending_image
        .lock()
        .map_err(|_| PlatformError::Failed("pending image lock poisoned".to_string()))?;
    Ok(slot.clone())
}

#[tauri::command]
pub fn get_pin_payload(
    state: State<'_, AppState>,
    pin_id: String,
) -> Result<PinPayload, PlatformError> {
    let pin = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
        storage
            .get_pin(&pin_id)
            .map_err(PlatformError::Failed)?
            .ok_or_else(|| PlatformError::Failed("pin not found".to_string()))?
    };
    let bytes = std::fs::read(&pin.file_path)
        .map_err(|e| PlatformError::Failed(format!("failed to read pin image: {e}")))?;
    Ok(PinPayload {
        id: pin.id,
        image_png_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        width: pin.width,
        height: pin.height,
        note: pin.note,
    })
}

#[tauri::command]
pub fn reopen_pin_window<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    pin_id: String,
) -> Result<(), PlatformError> {
    let pin = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
        storage
            .get_pin(&pin_id)
            .map_err(PlatformError::Failed)?
            .ok_or_else(|| PlatformError::Failed("pin not found".to_string()))?
    };
    spawn_pin_window(&app, &pin.id, pin.width, pin.height).map_err(PlatformError::Failed)
}

#[tauri::command]
pub async fn ocr_pin_item<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    pin_id: String,
) -> Result<(), PlatformError> {
    let payload = get_pin_payload(state.clone(), pin_id)?;
    finish_overlay_action(
        app,
        state,
        "ocr".to_string(),
        payload.image_png_base64,
        payload.width,
        payload.height,
    )
    .await
}

#[tauri::command]
pub async fn beautify_pin_item<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    pin_id: String,
) -> Result<(), PlatformError> {
    let payload = get_pin_payload(state.clone(), pin_id)?;
    finish_overlay_action(
        app,
        state,
        "beautify".to_string(),
        payload.image_png_base64,
        payload.width,
        payload.height,
    )
    .await
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingFeedbackEvent {
    kind: RecordingKind,
    title: String,
    message: String,
    is_error: bool,
    path: Option<String>,
}

fn emit_and_present_recording_feedback<R: Runtime>(
    app: &AppHandle<R>,
    kind: RecordingKind,
    feedback: &RecordingFeedback,
) {
    eprintln!("[glint][media] {}: {}", feedback.title, feedback.message);
    let state = app.state::<AppState>();
    state.platform.show_user_feedback(
        &feedback.title,
        &feedback.message,
        feedback.is_error,
        feedback.permission_to_open.as_deref(),
        feedback.reveal_path.as_deref(),
    );
    let _ = app.emit(
        "glint://recording-feedback",
        RecordingFeedbackEvent {
            kind,
            title: feedback.title.clone(),
            message: feedback.message.clone(),
            is_error: feedback.is_error,
            path: feedback.reveal_path.clone(),
        },
    );
}

fn spawn_recording_tray_ticker<R: Runtime>(app: AppHandle<R>, generation: u64) {
    let current = Arc::clone(&app.state::<AppState>().recording_ticker_gen);
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(1));
        if current.load(Ordering::SeqCst) != generation {
            break;
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            // The menu may have been open while this tick was waiting on AppKit.
            let state = handle.state::<AppState>();
            if state.recording_ticker_gen.load(Ordering::SeqCst) != generation {
                return;
            }
            let Ok(mut rec) = state.recording.lock() else { return };
            let status = rec.status();
            if let Some(kind) = status.kind {
                if let Some(err) = state.platform.take_recording_error() {
                    rec.finish_stop();
                    drop(rec);
                    state.recording_ticker_gen.fetch_add(1, Ordering::SeqCst);
                    sync_tray_state(&handle);
                    emit_and_present_recording_feedback(&handle, kind, &feedback_for_error(kind, true, &err));
                    return;
                }
                drop(rec);
                let label = format!(" {}", RecordingStateMachine::format_elapsed(status.elapsed_secs));
                let _ = set_tray_title_only(&handle, Some(&label));
                let _ = update_recording_menu_item_text(&handle, kind, true, Some(status.elapsed_secs));
            }
        });
    });
}

fn sync_tray_state<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<AppState>();
    let rec = state
        .recording
        .lock()
        .ok()
        .map(|r| r.status())
        .unwrap_or(RecordingStatus {
            active: false,
            kind: None,
            elapsed_secs: 0,
            output_path: None,
        });
    let shortcuts = state
        .storage
        .lock()
        .ok()
        .and_then(|s| s.load_settings().ok())
        .map(|cfg| cfg.shortcuts);
    let menubar_hidden = state.platform.is_menubar_hidden().unwrap_or(false);
    let tray_state = TrayState {
        screen_recording: rec.kind == Some(RecordingKind::Screen),
        audio_recording: rec.kind == Some(RecordingKind::Audio),
        recording_elapsed_secs: if rec.active {
            Some(rec.elapsed_secs)
        } else {
            None
        },
        menubar_hidden,
    };
    let _ = refresh_tray_menu(app, tray_state, shortcuts.as_ref());
    if rec.active {
        let label = format!(" {}", RecordingStateMachine::format_elapsed(rec.elapsed_secs));
        let _ = set_tray_recording_state(app, true, Some(&label));
    } else {
        let _ = set_tray_recording_state(app, false, None);
    }
}

fn start_recording(
    state: &AppState,
    kind: RecordingKind,
    region: Option<(u32, RectF64)>,
) -> Result<String, PlatformError> {
    let settings = state
        .storage
        .lock()
        .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?
        .load_settings()
        .map_err(PlatformError::Failed)?;
    let output_path = RecordingStateMachine::build_output_path(&settings.save_dir, kind)
        .to_string_lossy()
        .into_owned();
    match kind {
        RecordingKind::Screen => {
            let (display_id, selection) = region
                .ok_or_else(|| PlatformError::Failed("请先框选录屏区域".into()))?;
            let display = state
                .platform
                .list_displays()?
                .into_iter()
                .find(|d| d.id == display_id)
                .ok_or_else(|| PlatformError::Failed("所选显示器已断开，请重新框选".into()))?;
            let crop = logical_to_physical_crop(
                selection,
                &display,
                (display.width * display.scale_factor).round() as u32,
                (display.height * display.scale_factor).round() as u32,
            )
            .map_err(PlatformError::Failed)?;
            if crop.width < 2 || crop.height < 2 {
                return Err(PlatformError::Failed("录屏区域太小，请重新框选".into()));
            }
            let config = normalize_screen_record_config(&ScreenRecordConfig {
                display_id,
                crop_x: Some(crop.x),
                crop_y: Some(crop.y),
                crop_width: Some(crop.width),
                crop_height: Some(crop.height),
                fps: settings.record_fps,
                capture_system_audio: settings.record_system_audio,
                capture_microphone: settings.record_microphone,
                export_gif: settings.record_export_gif,
                output_path: output_path.clone(),
            });
            state.platform.start_screen_recording(&config)?;
        }
        RecordingKind::Audio => state.platform.start_audio_recording(&AudioRecordConfig {
            capture_system_audio: settings.record_system_audio,
            capture_microphone: true,
            output_path: output_path.clone(),
        })?,
    }
    Ok(output_path)
}

async fn toggle_recording<R: Runtime>(
    app: AppHandle<R>,
    kind: RecordingKind,
    region: Option<(u32, RectF64)>,
) -> Result<String, PlatformError> {
    let state = app.state::<AppState>();
    let transition = {
        let mut rec = state
            .recording
            .lock()
            .map_err(|_| PlatformError::Failed("recording lock poisoned".to_string()))?;
        if region.is_some() {
            rec.begin_start(kind).map(|_| RecordingAction::Start)
        } else {
            rec.begin_toggle(kind)
        }
    };
    let report_error = |err: PlatformError| {
        emit_and_present_recording_feedback(&app, kind, &feedback_for_error(kind, false, &err));
        err
    };
    let stopping = match transition.map_err(report_error)? {
        RecordingAction::SelectRegion => {
            crate::windows::open_overlay_window(&app, "record")
                .map_err(PlatformError::Failed)
                .map_err(report_error)?;
            return Ok("SELECTING_REGION".into());
        }
        RecordingAction::Start => false,
        RecordingAction::Stop => true,
    };
    if region.is_some() {
        close_all_overlays(&app);
    }
    let generation = state.recording_ticker_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let handle = app.clone();
    let result = tokio::task::spawn_blocking(move || {
        let state = handle.state::<AppState>();
        if !stopping {
            return start_recording(&state, kind, region);
        }
        match kind {
            RecordingKind::Screen => state.platform.stop_screen_recording(),
            RecordingKind::Audio => state.platform.stop_audio_recording(),
        }
    })
    .await
    .map_err(|e| PlatformError::Failed(format!("{}后台线程异常：{e}", kind.display_name())))
    .and_then(|r| r);

    {
        let mut rec = state
            .recording
            .lock()
            .map_err(|_| PlatformError::Failed("recording lock poisoned".to_string()))?;
        match (stopping, &result) {
            (false, Ok(path)) => rec.commit_start(kind, path.clone()),
            (false, Err(_)) => rec.rollback_start(kind),
            (true, _) => rec.finish_stop(),
        }
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || sync_tray_state(&handle));
    match result {
        Ok(_) if !stopping => {
            spawn_recording_tray_ticker(app, generation);
            Ok("RECORDING_STARTED".to_string())
        }
        Ok(path) => {
            if let Ok(storage) = state.storage.lock() {
                if let (Ok(mut cfg), Some(parent)) =
                    (storage.load_settings(), std::path::Path::new(&path).parent())
                {
                    cfg.last_saved_dir = parent.to_string_lossy().into_owned();
                    let _ = storage.save_settings(&cfg);
                }
            }
            emit_and_present_recording_feedback(&app, kind, &feedback_for_saved(kind, &path));
            Ok(path)
        }
        Err(err) => {
            let feedback = feedback_for_error(kind, stopping, &err);
            emit_and_present_recording_feedback(&app, kind, &feedback);
            Err(err)
        }
    }
}

#[tauri::command]
pub async fn toggle_screen_recording<R: Runtime>(app: AppHandle<R>) -> Result<String, PlatformError> {
    toggle_recording(app, RecordingKind::Screen, None).await
}

#[tauri::command]
pub async fn start_region_recording<R: Runtime>(
    app: AppHandle<R>,
    display_id: u32,
    selection: RectF64,
) -> Result<String, PlatformError> {
    toggle_recording(app, RecordingKind::Screen, Some((display_id, selection))).await
}

#[tauri::command]
pub async fn toggle_audio_recording<R: Runtime>(app: AppHandle<R>) -> Result<String, PlatformError> {
    toggle_recording(app, RecordingKind::Audio, None).await
}

#[tauri::command]
pub fn get_recording_status(state: State<'_, AppState>) -> Result<RecordingStatus, PlatformError> {
    let rec = state
        .recording
        .lock()
        .map_err(|_| PlatformError::Failed("recording lock poisoned".to_string()))?;
    Ok(rec.status())
}

pub fn toggle_menubar_hider_inner<R: Runtime>(
    app: &AppHandle<R>,
    hidden: Option<bool>,
) -> Result<bool, String> {
    let state = app.state::<AppState>();
    // Do NOT hold `storage` lock across main-thread AppKit calls to avoid ABBA deadlock.
    let current = state.platform.is_menubar_hidden().map_err(|e| e.to_string())?;
    let target = hidden.unwrap_or(!current);
    let result = state
        .platform
        .set_menubar_hidden(target)
        .map_err(|e| e.to_string())?;
    {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "storage lock poisoned".to_string())?;
        let mut settings = storage.load_settings()?;
        settings.menubar_hidden = result;
        storage.save_settings(&settings)?;
    }
    sync_tray_state(app);
    Ok(result)
}

#[tauri::command]
pub fn import_clipboard_image_for_beautify(
    state: State<'_, AppState>,
) -> Result<PendingImagePayload, PlatformError> {
    let snapshot = state.platform.read_pasteboard()?;
    let b64 = snapshot.image_png_base64.ok_or_else(|| {
        PlatformError::Failed("当前剪贴板中没有可导入的图片".to_string())
    })?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&b64)
        .map_err(|e| PlatformError::Failed(format!("failed to decode clipboard PNG: {e}")))?;
    let (width, height) = image::load_from_memory(&bytes)
        .map(|img| (img.width(), img.height()))
        .unwrap_or((800, 500));
    let next_id = state.pending_image_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let payload = PendingImagePayload {
        id: next_id,
        mode: "beautify".to_string(),
        image_png_base64: b64,
        width,
        height,
    };
    if let Ok(mut slot) = state.pending_image.lock() {
        *slot = Some(payload.clone());
    }
    Ok(payload)
}

#[tauri::command]
pub fn toggle_menubar_hider<R: Runtime>(
    app: AppHandle<R>,
    hidden: Option<bool>,
) -> Result<bool, PlatformError> {
    toggle_menubar_hider_inner(&app, hidden).map_err(PlatformError::Failed)
}

#[tauri::command]
pub async fn start_longshot<R: Runtime>(
    app: AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    display_id: u32,
    selection: RectF64,
    progress: tauri::ipc::Channel<LongshotStatus>,
) -> Result<LongshotStatus, PlatformError> {
    let state = app.state::<AppState>();
    let display = state
        .platform
        .list_displays()?
        .into_iter()
        .find(|d| d.id == display_id)
        .ok_or_else(|| PlatformError::Failed("所选显示器已断开，请重新框选".into()))?;
    let crop = logical_to_physical_crop(
        selection,
        &display,
        (display.width * display.scale_factor).round() as u32,
        (display.height * display.scale_factor).round() as u32,
    )
    .map_err(PlatformError::Failed)?;
    if u64::from(crop.width) * u64::from(crop.height) > (MAX_LONGSHOT_BYTES / 4) as u64 {
        return Err(PlatformError::Failed("选区过大，请缩小滚动截图区域".into()));
    }

    let id = uuid::Uuid::new_v4();
    let sessions = Arc::clone(&state.longshot);
    let closed = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let destroyed = Arc::clone(&closed);
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            destroyed.store(true, Ordering::SeqCst);
            if let Ok(mut slot) = sessions.lock() {
                if slot.as_ref().is_some_and(|active| active.id == id) {
                    *slot = None;
                }
            }
        }
    });

    let platform = Arc::clone(&state.platform);
    let active = tokio::task::spawn_blocking(move || {
        let mut source = platform.open_longshot(display_id, crop)?;
        let first = source
            .take_frame()?
            .ok_or_else(|| PlatformError::Failed("未能获取第一张截图".into()))?;
        let mut session = LongshotSession::new(DEFAULT_MAX_HEIGHT_PX);
        let initial = session.push_frame(first);
        Ok::<_, PlatformError>(ActiveLongshot {
            id,
            session,
            source: (!initial.stopped).then_some(source),
        })
    })
    .await
    .map_err(|e| PlatformError::Failed(e.to_string()))??;
    let initial = active.session.status();
    let sessions = Arc::clone(&state.longshot);
    {
        let mut slot = sessions
            .lock()
            .map_err(|_| PlatformError::Failed("longshot lock poisoned".into()))?;
        if closed.load(Ordering::SeqCst) {
            return Err(PlatformError::Failed("滚动截图已取消".into()));
        }
        *slot = Some(active);
    }
    crate::windows::close_overlays_except(&app, Some(window.label()));

    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(60));
        let status = {
            let Ok(mut slot) = sessions.lock() else { break };
            let Some(active) = slot.as_mut().filter(|s| s.id == id) else {
                break;
            };
            let Some(source) = active.source.as_mut() else {
                break;
            };
            let before = active.session.status();
            let after = match source.take_frame() {
                Ok(None) => continue,
                Ok(Some(frame)) => active.session.push_frame(frame),
                Err(_) => {
                    let mut status = before.clone();
                    status.stopped = true;
                    status.stopped_reason = Some("interrupted".into());
                    status
                }
            };
            if after.stopped {
                active.source = None;
            }
            if after == before {
                continue;
            }
            after
        };
        let stopped = status.stopped;
        if progress.send(status).is_err() {
            if let Ok(mut slot) = sessions.lock() {
                if slot.as_ref().is_some_and(|active| active.id == id) {
                    *slot = None;
                }
            }
            break;
        }
        if stopped {
            break;
        }
    });
    Ok(initial)
}

#[tauri::command]
pub fn cancel_longshot(state: State<'_, AppState>) {
    if let Ok(mut slot) = state.longshot.lock() {
        *slot = None;
    }
}

#[tauri::command]
pub async fn finish_longshot(
    state: State<'_, AppState>,
    save_to_disk: bool,
) -> Result<String, PlatformError> {
    let mut active = state
        .longshot
        .lock()
        .map_err(|_| PlatformError::Failed("longshot lock poisoned".into()))?
        .take()
        .ok_or_else(|| PlatformError::Failed("没有进行中的滚动截图".into()))?;
    let png = tokio::task::spawn_blocking(move || {
        if let Some(mut source) = active.source.take() {
            // Let the last scroll redraw land before sealing the image.
            std::thread::sleep(std::time::Duration::from_millis(90));
            if let Ok(Some(frame)) = source.take_frame() {
                active.session.push_frame(frame);
            }
        }
        active.session.into_png().map_err(PlatformError::Failed)
    })
    .await
    .map_err(|e| PlatformError::Failed(e.to_string()))??;
    let copied = state.platform.write_clipboard_png(&png);
    if save_to_disk {
        let storage = state
            .storage
            .lock()
            .map_err(|_| PlatformError::Failed("storage lock poisoned".to_string()))?;
        let path = storage
            .save_capture_png(&png, None, "glint-longshot")
            .map_err(PlatformError::Failed)?;
        Ok(path.to_string_lossy().to_string())
    } else {
        copied?;
        Ok("COPIED".to_string())
    }
}

pub fn decode_ocr_base64_image(image_png_base64: &str) -> Result<Vec<u8>, PlatformError> {
    let raw = strip_data_url_prefix(image_png_base64);
    if raw.is_empty() {
        return Err(PlatformError::Failed(
            "empty image payload for OCR".to_string(),
        ));
    }
    base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|e| PlatformError::Failed(format!("invalid base64 image: {e}")))
}

#[tauri::command]
pub async fn run_ocr(
    state: State<'_, AppState>,
    image_png_base64: String,
) -> Result<OcrResult, PlatformError> {
    let bytes = decode_ocr_base64_image(&image_png_base64)?;
    let platform = Arc::clone(&state.platform);
    tokio::task::spawn_blocking(move || platform.recognize_text(&bytes))
        .await
        .map_err(|e| PlatformError::Failed(format!("OCR worker thread failed: {e}")))?
}

#[tauri::command]
pub fn open_external_url(
    state: State<'_, AppState>,
    url: String,
) -> Result<(), PlatformError> {
    state.platform.open_external_url(&url)
}

#[tauri::command]
pub fn copy_text_to_clipboard(
    state: State<'_, AppState>,
    text: String,
) -> Result<(), PlatformError> {
    state.platform.write_clipboard_text(&text)
}

pub fn strip_data_url_prefix(input: &str) -> &str {
    let trimmed = input.trim();
    trimmed
        .split_once("base64,")
        .map(|(_, rest)| rest.trim())
        .unwrap_or(trimmed)
}
