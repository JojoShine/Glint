use crate::shortcuts::{default_shortcut_map, ShortcutAction};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CaptureAppearance {
    pub enabled: bool,
    pub rounded: bool,
    pub radius: u8,
    pub shadow: bool,
    pub shadow_color: String,
    pub opacity: u8,
    pub blur: u8,
    pub offset_y: i8,
}

impl Default for CaptureAppearance {
    fn default() -> Self {
        Self {
            enabled: true,
            rounded: true,
            radius: 8,
            shadow: true,
            shadow_color: "#000000".into(),
            opacity: 15,
            blur: 16,
            offset_y: 4,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub save_dir: String,
    pub last_saved_dir: String,
    pub launch_at_login: bool,
    pub play_capture_sound: bool,
    pub include_window_shadow: bool,
    #[serde(default)]
    pub capture_appearance: CaptureAppearance,
    pub default_delay_seconds: u32,
    pub default_image_format: String,
    pub record_fps: u32,
    pub record_system_audio: bool,
    pub record_microphone: bool,
    pub record_export_gif: bool,
    pub clipboard_history_enabled: bool,
    pub clipboard_history_limit: usize,
    pub clipboard_blocked_bundles: Vec<String>,
    pub menubar_hidden: bool,
    pub shortcuts: BTreeMap<ShortcutAction, String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        let default_dir = dirs::picture_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Glint")
            .to_string_lossy()
            .to_string();
        Self {
            save_dir: default_dir.clone(),
            last_saved_dir: default_dir,
            launch_at_login: false,
            play_capture_sound: true,
            include_window_shadow: true,
            capture_appearance: CaptureAppearance::default(),
            default_delay_seconds: 3,
            default_image_format: "png".to_string(),
            record_fps: 60,
            record_system_audio: true,
            record_microphone: false,
            record_export_gif: false,
            clipboard_history_enabled: true,
            clipboard_history_limit: 50,
            clipboard_blocked_bundles: vec![],
            menubar_hidden: false,
            shortcuts: default_shortcut_map(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PinItem {
    pub id: String,
    pub file_path: String,
    pub width: u32,
    pub height: u32,
    pub created_at: String,
    pub note: String,
}

use chrono::Local;
use std::fs;
use std::path::Path;
use uuid::Uuid;

pub struct StorageService {
    data_dir: PathBuf,
}

impl StorageService {
    pub fn new(data_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&data_dir)
            .map_err(|e| format!("failed to create data dir {}: {e}", data_dir.display()))?;
        fs::create_dir_all(data_dir.join("pins"))
            .map_err(|e| format!("failed to create pins dir: {e}"))?;
        Ok(Self { data_dir })
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    fn settings_path(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }

    fn pins_index_path(&self) -> PathBuf {
        self.data_dir.join("pins").join("index.json")
    }

    fn write_json_atomic<T: Serialize>(&self, path: &Path, value: &T) -> Result<(), String> {
        let json = serde_json::to_string_pretty(value)
            .map_err(|e| format!("failed to serialize json: {e}"))?;
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, json).map_err(|e| format!("failed to write temp file: {e}"))?;
        fs::rename(&tmp, path).map_err(|e| format!("failed to atomically replace file: {e}"))?;
        Ok(())
    }

    pub fn load_settings(&self) -> Result<AppSettings, String> {
        let path = self.settings_path();
        if !path.exists() {
            return Ok(AppSettings::default());
        }
        let raw = fs::read_to_string(&path)
            .map_err(|e| format!("failed to read settings {}: {e}", path.display()))?;
        let mut data: serde_json::Value = serde_json::from_str(&raw)
            .map_err(|e| format!("failed to parse settings {}: {e}", path.display()))?;
        if let Some(obj) = data.as_object_mut() {
            obj.entry("clipboardHistoryEnabled").or_insert(true.into());
        }
        // Older versions stored this action as a key in the typed shortcut map.
        if let Some(shortcuts) = data.get_mut("shortcuts").and_then(|v| v.as_object_mut()) {
            shortcuts.remove("translate");
        }
        let mut settings: AppSettings = serde_json::from_value(data)
            .map_err(|e| format!("failed to parse settings {}: {e}", path.display()))?;
        // Ensure all known shortcut actions have defaults if new actions were added.
        for (action, key) in default_shortcut_map() {
            settings.shortcuts.entry(action).or_insert(key);
        }
        Ok(settings)
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        self.write_json_atomic(&self.settings_path(), settings)
    }

    pub fn save_capture_png(
        &self,
        png_bytes: &[u8],
        custom_dir: Option<&str>,
        prefix: &str,
    ) -> Result<PathBuf, String> {
        let mut settings = self.load_settings()?;
        let target_dir = custom_dir
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(&settings.save_dir));
        fs::create_dir_all(&target_dir)
            .map_err(|e| format!("failed to create save dir {}: {e}", target_dir.display()))?;

        let stamp = Local::now().format("%Y%m%d-%H%M%S");
        let short_id = &Uuid::new_v4().simple().to_string()[..6];
        let safe_prefix = if prefix.trim().is_empty() {
            "glint"
        } else {
            prefix.trim()
        };
        let is_jpeg = settings
            .default_image_format
            .eq_ignore_ascii_case("jpeg")
            || settings.default_image_format.eq_ignore_ascii_case("jpg");
        let ext = if is_jpeg { "jpg" } else { "png" };
        let filename = format!("{safe_prefix}-{stamp}-{short_id}.{ext}");
        let out_path = target_dir.join(filename);

        if is_jpeg {
            if let Ok(decoded) = image::load_from_memory(png_bytes) {
                // JPEG cannot keep the transparent corners or the shadow's alpha.
                let rgba = decoded.into_rgba8();
                let rgb = image::RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
                    let [r, g, b, a] = rgba.get_pixel(x, y).0;
                    image::Rgb([r, g, b].map(|c| {
                        255 - (((255 - u16::from(c)) * u16::from(a) + 127) / 255) as u8
                    }))
                });
                rgb.save_with_format(&out_path, image::ImageFormat::Jpeg)
                    .map_err(|e| format!("failed to write JPEG capture {}: {e}", out_path.display()))?;
            } else {
                fs::write(&out_path, png_bytes)
                    .map_err(|e| format!("failed to write capture {}: {e}", out_path.display()))?;
            }
        } else {
            fs::write(&out_path, png_bytes)
                .map_err(|e| format!("failed to write capture {}: {e}", out_path.display()))?;
        }

        settings.last_saved_dir = target_dir.to_string_lossy().to_string();
        self.save_settings(&settings)?;
        Ok(out_path)
    }

    fn load_pin_index(&self) -> Result<Vec<PinItem>, String> {
        let path = self.pins_index_path();
        if !path.exists() {
            return Ok(vec![]);
        }
        let raw = fs::read_to_string(&path)
            .map_err(|e| format!("failed to read pin index: {e}"))?;
        serde_json::from_str(&raw).map_err(|e| format!("failed to parse pin index: {e}"))
    }

    pub fn add_pin(
        &self,
        png_bytes: &[u8],
        width: u32,
        height: u32,
        note: &str,
    ) -> Result<PinItem, String> {
        let id = Uuid::new_v4().to_string();
        let file_path = self.data_dir.join("pins").join(format!("{id}.png"));
        fs::write(&file_path, png_bytes)
            .map_err(|e| format!("failed to write pin image: {e}"))?;

        let item = PinItem {
            id,
            file_path: file_path.to_string_lossy().to_string(),
            width,
            height,
            created_at: Local::now().to_rfc3339(),
            note: note.to_string(),
        };

        let mut items = self.load_pin_index()?;
        items.insert(0, item.clone());
        self.write_json_atomic(&self.pins_index_path(), &items)?;
        Ok(item)
    }

    pub fn list_pins(&self, query: Option<&str>) -> Result<Vec<PinItem>, String> {
        let items = self.load_pin_index()?;
        let Some(q) = query.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(items);
        };
        let needle = q.to_lowercase();
        Ok(items
            .into_iter()
            .filter(|item| {
                item.note.to_lowercase().contains(&needle)
                    || item.created_at.to_lowercase().contains(&needle)
                    || item.file_path.to_lowercase().contains(&needle)
            })
            .collect())
    }

    pub fn get_pin(&self, id: &str) -> Result<Option<PinItem>, String> {
        let items = self.load_pin_index()?;
        Ok(items.into_iter().find(|item| item.id == id))
    }

    pub fn delete_pin(&self, id: &str) -> Result<bool, String> {
        let mut items = self.load_pin_index()?;
        let Some(pos) = items.iter().position(|item| item.id == id) else {
            return Ok(false);
        };
        let removed = items.remove(pos);
        let path = PathBuf::from(&removed.file_path);
        if path.exists() {
            let _ = fs::remove_file(&path);
        }
        self.write_json_atomic(&self.pins_index_path(), &items)?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn appearance_migrates_without_resetting_the_window_preference() {
        let tmp = TempDir::new().unwrap();
        let svc = StorageService::new(tmp.path().into()).unwrap();
        let mut legacy = serde_json::to_value(AppSettings::default()).unwrap();
        legacy.as_object_mut().unwrap().remove("captureAppearance");
        legacy["includeWindowShadow"] = false.into();
        svc.write_json_atomic(&svc.settings_path(), &legacy).unwrap();
        let mut settings = svc.load_settings().unwrap();
        assert_eq!(settings.capture_appearance, CaptureAppearance::default());
        assert!(!settings.include_window_shadow);
        settings.capture_appearance.enabled = false;
        settings.capture_appearance.offset_y = -5;
        svc.save_settings(&settings).unwrap();
        assert_eq!(svc.load_settings().unwrap(), settings);
    }

    #[test]
    fn clipboard_history_defaults_on_and_preserves_saved_preferences() {
        let tmp = TempDir::new().unwrap();
        let svc = StorageService::new(tmp.path().into()).unwrap();
        let settings = svc.load_settings().unwrap();
        assert!(settings.clipboard_history_enabled);

        let mut legacy = serde_json::to_value(&settings).unwrap();
        legacy.as_object_mut().unwrap().remove("clipboardHistoryEnabled");
        svc.write_json_atomic(&svc.settings_path(), &legacy).unwrap();
        assert!(svc.load_settings().unwrap().clipboard_history_enabled);

        for enabled in [true, false] {
            legacy["clipboardHistoryEnabled"] = enabled.into();
            svc.write_json_atomic(&svc.settings_path(), &legacy).unwrap();
            assert_eq!(svc.load_settings().unwrap().clipboard_history_enabled, enabled);
            legacy["windowsHistoryOptIn"] = true.into();
            svc.write_json_atomic(&svc.settings_path(), &legacy).unwrap();
            let settings = svc.load_settings().unwrap();
            assert_eq!(settings.clipboard_history_enabled, enabled);
            svc.save_settings(&settings).unwrap();
            assert_eq!(svc.load_settings().unwrap().clipboard_history_enabled, enabled);
            legacy.as_object_mut().unwrap().remove("windowsHistoryOptIn");
        }
    }

    #[test]
    fn legacy_translation_settings_do_not_break_custom_shortcuts() {
        let tmp = TempDir::new().unwrap();
        let svc = StorageService::new(tmp.path().into()).unwrap();
        let mut legacy = serde_json::to_value(AppSettings::default()).unwrap();
        legacy["shortcuts"]["translate"] = "Alt+Y".into();
        legacy["shortcuts"]["ocr"] = "Alt+K".into();
        legacy["defaultDelaySeconds"] = 5.into();
        legacy["translate"] = serde_json::json!({
            "provider": "defaultFree", "targetLang": "zh-CN",
            "endpointUrl": "", "model": "", "apiKey": ""
        });
        svc.write_json_atomic(&svc.settings_path(), &legacy).unwrap();

        let settings = svc.load_settings().unwrap();
        assert_eq!(settings.shortcuts[&ShortcutAction::Ocr], "Alt+K");
        assert_eq!(settings.default_delay_seconds, 5);
        let saved = serde_json::to_value(settings).unwrap();
        assert!(saved["shortcuts"].get("translate").is_none());
        assert!(saved.get("translate").is_none());
    }

    #[test]
    fn storage_persists_settings_and_pin_library_and_tracks_last_saved_dir() {
        let tmp = TempDir::new().unwrap();
        let save_out = tmp.path().join("exports");
        let svc = StorageService::new(tmp.path().join("appdata")).unwrap();

        let mut settings = svc.load_settings().unwrap();
        settings.save_dir = save_out.to_string_lossy().to_string();
        settings.default_delay_seconds = 5;
        svc.save_settings(&settings).unwrap();

        let reloaded = svc.load_settings().unwrap();
        assert_eq!(reloaded.default_delay_seconds, 5);
        assert_eq!(reloaded.save_dir, save_out.to_string_lossy());

        let saved_path = svc
            .save_capture_png(b"\x89PNG\r\n\x1a\nfake", None, "glint")
            .unwrap();
        assert!(saved_path.exists());
        assert_eq!(
            svc.load_settings().unwrap().last_saved_dir,
            save_out.to_string_lossy()
        );

        let pin1 = svc.add_pin(b"\x89PNG\r\n\x1a\npin1", 400, 300, "Dashboard metrics").unwrap();
        let pin2 = svc.add_pin(b"\x89PNG\r\n\x1a\npin2", 200, 120, "Error stacktrace").unwrap();
        assert_eq!(svc.list_pins(None).unwrap().len(), 2);
        assert_eq!(svc.list_pins(Some("stack")).unwrap(), vec![pin2.clone()]);

        assert!(svc.delete_pin(&pin1.id).unwrap());
        assert!(!PathBuf::from(&pin1.file_path).exists());
        assert_eq!(svc.list_pins(None).unwrap(), vec![pin2]);
    }

    #[test]
    fn save_capture_honors_jpeg_default_image_format() {
        let tmp = TempDir::new().unwrap();
        let save_out = tmp.path().join("exports");
        let svc = StorageService::new(tmp.path().join("appdata")).unwrap();
        let mut settings = svc.load_settings().unwrap();
        settings.save_dir = save_out.to_string_lossy().to_string();
        settings.default_image_format = "jpeg".to_string();
        svc.save_settings(&settings).unwrap();

        let img = image::RgbaImage::from_fn(24, 8, |x, _| {
            image::Rgba([0, 0, 0, [0, 38, 255][x as usize / 8]])
        });
        let mut png_bytes = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut png_bytes), image::ImageFormat::Png)
            .unwrap();

        let saved = svc.save_capture_png(&png_bytes, None, "glint").unwrap();
        assert_eq!(saved.extension().and_then(|e| e.to_str()), Some("jpg"));
        let rgb = image::open(&saved).unwrap().into_rgb8();
        assert_eq!(rgb.get_pixel(3, 3)[0], 255);
        assert!(rgb.get_pixel(11, 3)[0].abs_diff(217) <= 2);
        assert!(rgb.get_pixel(19, 3)[0] <= 2);
    }
}
