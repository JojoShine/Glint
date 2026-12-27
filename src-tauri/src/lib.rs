pub mod commands;
pub mod geometry;
pub mod platform;
pub mod services;
pub mod shortcuts;
pub mod tray;
pub mod windows;

use commands::AppState;
use platform::create_platform_backend;
use services::clipboard::ClipboardHistory;
use services::media::RecordingStateMachine;
use services::storage::StorageService;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex};
use tauri::{Manager, RunEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tray::TrayState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            #[cfg(windows)]
            app.handle().plugin(tauri_plugin_autostart::Builder::new().build())?;
            #[cfg(target_os = "macos")]
            {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }

            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from(".glint-data"));
            let storage = StorageService::new(data_dir.clone())
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            let initial_settings = storage.load_settings().unwrap_or_default();
            let clipboard =
                ClipboardHistory::new(data_dir, initial_settings.clipboard_history_limit)
                    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

            let platform = create_platform_backend();
            let storage_arc = Arc::new(Mutex::new(storage));
            let clipboard_arc = Arc::new(Mutex::new(clipboard));

            // Background privacy-guarded clipboard watcher:
            // Seed `last_change_count` to the current pasteboard counter so pre-launch content is NOT ingested.
            let watcher_platform = Arc::clone(&platform);
            let watcher_storage = Arc::clone(&storage_arc);
            let watcher_clipboard = Arc::clone(&clipboard_arc);
            std::thread::spawn(move || {
                #[cfg(windows)]
                let mut last_change_count = platform::windows::clipboard_sequence();
                #[cfg(not(windows))]
                let mut last_change_count: i64 = watcher_platform
                    .read_pasteboard()
                    .map(|s| s.change_count)
                    .unwrap_or(-1);
                loop {
                    std::thread::sleep(std::time::Duration::from_millis(750));
                    let (enabled, limit, custom_blocked) = {
                        match watcher_storage
                            .lock()
                            .ok()
                            .and_then(|s| s.load_settings().ok())
                        {
                            Some(cfg) => (
                                cfg.clipboard_history_enabled,
                                cfg.clipboard_history_limit,
                                cfg.clipboard_blocked_bundles,
                            ),
                            None => continue,
                        }
                    };
                    #[cfg(windows)]
                    {
                        let sequence = platform::windows::clipboard_sequence();
                        if !enabled || sequence == 0 || last_change_count == 0 {
                            last_change_count = sequence;
                            continue;
                        }
                        if last_change_count == sequence { continue; }
                    }
                    if !enabled {
                        continue;
                    }
                    if let Ok(snapshot) = watcher_platform.read_pasteboard() {
                        if snapshot.change_count != last_change_count {
                            last_change_count = snapshot.change_count;
                            if let Ok(mut hist) = watcher_clipboard.lock() {
                                let _ = hist.set_max_items(limit);
                                let _ = hist.ingest_snapshot(&snapshot, &custom_blocked);
                            }
                        }
                    }
                }
            });

            // Build Glint's tray icon FIRST so the menu bar hider separator spawns to its LEFT on macOS!
            let initial_tray_state = TrayState {
                screen_recording: false,
                audio_recording: false,
                recording_elapsed_secs: None,
                menubar_hidden: initial_settings.menubar_hidden,
            };
            tray::build_tray(app.handle(), initial_tray_state, &initial_settings.shortcuts)?;

            let _ = platform.init_menubar_hider();
            if initial_settings.menubar_hidden {
                let _ = platform.set_menubar_hidden(true);
            }

            app.manage(AppState {
                platform,
                storage: storage_arc,
                clipboard: clipboard_arc,
                pending_image: Arc::new(Mutex::new(None)),
                pending_image_seq: Arc::new(AtomicU64::new(0)),
                longshot: Arc::new(Mutex::new(None)),
                recording: Arc::new(Mutex::new(RecordingStateMachine::new())),
                recording_ticker_gen: Arc::new(AtomicU64::new(0)),
            });

            // Register configured global shortcuts
            for (&action, key) in &initial_settings.shortcuts {
                let handle = app.handle().clone();
                if let Err(err) = app.global_shortcut().on_shortcut(
                    key.as_str(),
                    move |_app, _shortcut, event| {
                        if event.state == ShortcutState::Pressed {
                            windows::dispatch_shortcut_action(&handle, action);
                        }
                    },
                ) {
                    eprintln!("glint: failed to register startup shortcut {key}: {err}");
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_default_shortcuts,
            commands::get_permissions,
            commands::request_permission,
            commands::open_permission_settings,
            commands::close_overlay_windows,
            #[cfg(target_os = "macos")]
            platform::macos::window_mask,
            commands::start_capture_session,
            commands::capture_delayed_fullscreen,
            commands::save_captured_image,
            commands::copy_image_to_clipboard,
            commands::open_last_saved_dir,
            commands::get_settings,
            commands::check_update,
            commands::update_settings,
            commands::update_shortcuts,
            commands::list_pin_library,
            commands::delete_pin_item,
            commands::copy_pin_image,
            commands::reveal_pin_file,
            commands::list_clipboard_history,
            commands::clear_clipboard_history,
            commands::copy_clipboard_item,
            commands::pin_from_clipboard_item,
            commands::finish_overlay_action,
            commands::get_pending_image,
            commands::get_pin_payload,
            commands::reopen_pin_window,
            commands::ocr_pin_item,
            commands::beautify_pin_item,
            commands::import_clipboard_image_for_beautify,
            commands::toggle_menubar_hider,
            commands::start_longshot,
            commands::cancel_longshot,
            commands::finish_longshot,
            commands::run_ocr,
            commands::open_external_url,
            commands::copy_text_to_clipboard,
            commands::toggle_screen_recording,
            commands::start_region_recording,
            commands::toggle_audio_recording,
            commands::get_recording_status,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Glint application");

    app.run(|_app_handle, event| {
        if let RunEvent::ExitRequested { api, code, .. } = event {
            // Keep tray-resident app alive when closing auxiliary windows unless explicitly exited.
            if code.is_none() {
                api.prevent_exit();
            }
        }
    });
}
