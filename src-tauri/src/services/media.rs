use crate::platform::{AudioRecordConfig, MediaBackend, PlatformError, ScreenRecordConfig};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Instant;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RecordingKind {
    Screen,
    Audio,
}

impl RecordingKind {
    pub fn display_name(self) -> &'static str {
        match self {
            RecordingKind::Screen => "录屏",
            RecordingKind::Audio => "录音",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStatus {
    pub active: bool,
    pub kind: Option<RecordingKind>,
    pub elapsed_secs: u64,
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordingFeedback {
    pub title: String,
    pub message: String,
    pub is_error: bool,
    pub permission_to_open: Option<String>,
    pub reveal_path: Option<String>,
}

/// Ensures H.264 / AVAssetWriter pixel dimensions are always positive even integers (>= 2).
pub fn normalize_even_dimension(px: u32) -> u32 {
    let clamped = px.max(2);
    clamped - (clamped % 2)
}

/// Clamps FPS and aligns optional crop dimensions to even pixels before invoking native encoders.
pub fn normalize_screen_record_config(config: &ScreenRecordConfig) -> ScreenRecordConfig {
    let mut normalized = config.clone();
    normalized.fps = normalized.fps.clamp(15, 60);
    if let Some(w) = normalized.crop_width {
        normalized.crop_width = Some(normalize_even_dimension(w));
    }
    if let Some(h) = normalized.crop_height {
        normalized.crop_height = Some(normalize_even_dimension(h));
    }
    normalized
}

/// Expands leading `~` / `~/` in user-configured save directories and falls back to Pictures/Glint.
pub fn resolve_save_dir(save_dir: &str) -> PathBuf {
    let trimmed = save_dir.trim();
    if trimmed == "~" {
        if let Some(home) = dirs::home_dir() {
            return home;
        }
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest.trim_start_matches('/'));
        }
    }
    if trimmed.is_empty() {
        dirs::picture_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Glint")
    } else {
        PathBuf::from(trimmed)
    }
}

pub fn feedback_for_error(
    kind: RecordingKind,
    is_stopping: bool,
    err: &PlatformError,
) -> RecordingFeedback {
    let label = kind.display_name();
    let verb = if is_stopping { "停止" } else { "启动" };
    match err {
        PlatformError::PermissionDenied { permission, .. } => match permission.as_str() {
            "screen_recording" => RecordingFeedback {
                title: format!("无法{verb}{label}：缺少「屏幕录制」权限"),
                message: "请在「系统设置 → 隐私与安全性 → 屏幕录制」中允许 Glint 后重试（首次勾选可能需要重新打开 Glint）。".to_string(),
                is_error: true,
                permission_to_open: Some("screen_recording".to_string()),
                reveal_path: None,
            },
            "microphone" => RecordingFeedback {
                title: format!("无法{verb}{label}：缺少「麦克风」权限"),
                message: "请在「系统设置 → 隐私与安全性 → 麦克风」中允许 Glint 后重试。".to_string(),
                is_error: true,
                permission_to_open: Some("microphone".to_string()),
                reveal_path: None,
            },
            other => RecordingFeedback {
                title: format!("无法{verb}{label}：缺少系统权限"),
                message: format!("请前往系统设置授予 {other} 权限后重试。"),
                is_error: true,
                permission_to_open: Some(other.to_string()),
                reveal_path: None,
            },
        },
        PlatformError::Unsupported(reason) => RecordingFeedback {
            title: format!("当前系统暂不支持{label}"),
            message: reason.clone(),
            is_error: true,
            permission_to_open: None,
            reveal_path: None,
        },
        PlatformError::Failed(reason) => RecordingFeedback {
            title: format!("{label}{verb}失败"),
            message: reason.clone(),
            is_error: true,
            permission_to_open: None,
            reveal_path: None,
        },
    }
}

pub fn feedback_for_saved(kind: RecordingKind, saved_path: &str) -> RecordingFeedback {
    let label = kind.display_name();
    let filename = Path::new(saved_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(saved_path);
    RecordingFeedback {
        title: format!("{label}已保存"),
        message: format!("文件：{filename}（可在菜单「打开最后保存目录」查看）"),
        is_error: false,
        permission_to_open: None,
        reveal_path: Some(saved_path.to_string()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordingAction {
    SelectRegion,
    Start,
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RecordingPhase {
    Idle,
    Starting(RecordingKind),
    Recording {
        kind: RecordingKind,
        started_at: Instant,
    },
    Stopping(RecordingKind),
}

impl Default for RecordingPhase {
    fn default() -> Self {
        Self::Idle
    }
}

#[derive(Default)]
pub struct RecordingStateMachine {
    phase: RecordingPhase,
    output_path: Option<String>,
}

impl RecordingStateMachine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn format_elapsed(secs: u64) -> String {
        let mins = secs / 60;
        let rem = secs % 60;
        format!("{mins:02}:{rem:02}")
    }

    pub fn build_output_path(save_dir: &str, kind: RecordingKind) -> PathBuf {
        let dir = resolve_save_dir(save_dir);
        let stamp = Local::now().format("%Y%m%d-%H%M%S");
        let short_id = &Uuid::new_v4().simple().to_string()[..5];
        let filename = match kind {
            RecordingKind::Screen => format!("glint-screen-{stamp}-{short_id}.mp4"),
            RecordingKind::Audio => format!("glint-audio-{stamp}-{short_id}.m4a"),
        };
        dir.join(filename)
    }

    pub fn begin_toggle(&mut self, kind: RecordingKind) -> Result<RecordingAction, PlatformError> {
        if kind == RecordingKind::Screen && self.phase == RecordingPhase::Idle {
            return Ok(RecordingAction::SelectRegion);
        }
        if matches!(self.phase, RecordingPhase::Recording { kind: active, .. } if active == kind) {
            self.begin_stop(kind)?;
            Ok(RecordingAction::Stop)
        } else {
            self.begin_start(kind)?;
            Ok(RecordingAction::Start)
        }
    }

    pub fn begin_start(&mut self, kind: RecordingKind) -> Result<(), PlatformError> {
        match self.phase {
            RecordingPhase::Idle => {
                self.phase = RecordingPhase::Starting(kind);
                self.output_path = None;
                Ok(())
            }
            RecordingPhase::Starting(active) | RecordingPhase::Stopping(active) => Err(
                PlatformError::Failed(format!("{}状态切换中，请稍候再试", active.display_name())),
            ),
            RecordingPhase::Recording { kind: active, .. } => Err(PlatformError::Failed(format!(
                "已有{}正在进行中，请先停止后再开始{}",
                active.display_name(),
                kind.display_name()
            ))),
        }
    }

    pub fn commit_start(&mut self, kind: RecordingKind, output_path: String) {
        self.phase = RecordingPhase::Recording {
            kind,
            started_at: Instant::now(),
        };
        self.output_path = Some(output_path);
    }

    pub fn rollback_start(&mut self, kind: RecordingKind) {
        if matches!(self.phase, RecordingPhase::Starting(k) if k == kind) {
            self.phase = RecordingPhase::Idle;
            self.output_path = None;
        }
    }

    pub fn begin_stop(&mut self, kind: RecordingKind) -> Result<(), PlatformError> {
        match self.phase {
            RecordingPhase::Recording { kind: active, .. } if active == kind => {
                self.phase = RecordingPhase::Stopping(kind);
                Ok(())
            }
            RecordingPhase::Starting(active) | RecordingPhase::Stopping(active) => Err(
                PlatformError::Failed(format!("{}状态切换中，请稍候再试", active.display_name())),
            ),
            _ => Err(PlatformError::Failed(format!(
                "当前没有正在进行的{}",
                kind.display_name()
            ))),
        }
    }

    pub fn finish_stop(&mut self) {
        self.phase = RecordingPhase::Idle;
        self.output_path = None;
    }

    pub fn is_busy(&self) -> bool {
        matches!(
            self.phase,
            RecordingPhase::Starting(_) | RecordingPhase::Stopping(_)
        )
    }

    pub fn start_screen(
        &mut self,
        backend: &dyn MediaBackend,
        config: &ScreenRecordConfig,
    ) -> Result<(), PlatformError> {
        self.begin_start(RecordingKind::Screen)?;
        let normalized = normalize_screen_record_config(config);
        match backend.start_screen_recording(&normalized) {
            Ok(()) => {
                self.commit_start(RecordingKind::Screen, normalized.output_path);
                Ok(())
            }
            Err(err) => {
                self.rollback_start(RecordingKind::Screen);
                Err(err)
            }
        }
    }

    pub fn stop_screen(&mut self, backend: &dyn MediaBackend) -> Result<String, PlatformError> {
        self.begin_stop(RecordingKind::Screen)?;
        let result = backend.stop_screen_recording();
        self.finish_stop();
        result
    }

    pub fn start_audio(
        &mut self,
        backend: &dyn MediaBackend,
        config: &AudioRecordConfig,
    ) -> Result<(), PlatformError> {
        self.begin_start(RecordingKind::Audio)?;
        match backend.start_audio_recording(config) {
            Ok(()) => {
                self.commit_start(RecordingKind::Audio, config.output_path.clone());
                Ok(())
            }
            Err(err) => {
                self.rollback_start(RecordingKind::Audio);
                Err(err)
            }
        }
    }

    pub fn stop_audio(&mut self, backend: &dyn MediaBackend) -> Result<String, PlatformError> {
        self.begin_stop(RecordingKind::Audio)?;
        let result = backend.stop_audio_recording();
        self.finish_stop();
        result
    }

    pub fn status(&self) -> RecordingStatus {
        match self.phase {
            RecordingPhase::Recording { kind, started_at } => RecordingStatus {
                active: true,
                kind: Some(kind),
                elapsed_secs: started_at.elapsed().as_secs(),
                output_path: self.output_path.clone(),
            },
            RecordingPhase::Idle | RecordingPhase::Starting(_) | RecordingPhase::Stopping(_) => {
                RecordingStatus {
                    active: false,
                    kind: None,
                    elapsed_secs: 0,
                    output_path: None,
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct MockMediaBackend {
        fail_permission: bool,
        last_output: Mutex<String>,
        last_screen_config: Mutex<Option<ScreenRecordConfig>>,
    }

    impl MockMediaBackend {
        fn new(fail_permission: bool) -> Self {
            Self {
                fail_permission,
                last_output: Mutex::new(String::new()),
                last_screen_config: Mutex::new(None),
            }
        }
    }

    impl MediaBackend for MockMediaBackend {
        fn start_screen_recording(&self, config: &ScreenRecordConfig) -> Result<(), PlatformError> {
            if self.fail_permission {
                return Err(PlatformError::PermissionDenied {
                    permission: "screen_recording".to_string(),
                    settings_url: "x-apple.systempreferences:Privacy_ScreenCapture".to_string(),
                });
            }
            *self.last_output.lock().unwrap() = config.output_path.clone();
            *self.last_screen_config.lock().unwrap() = Some(config.clone());
            Ok(())
        }

        fn stop_screen_recording(&self) -> Result<String, PlatformError> {
            Ok(self.last_output.lock().unwrap().clone())
        }

        fn start_audio_recording(&self, config: &AudioRecordConfig) -> Result<(), PlatformError> {
            if self.fail_permission {
                return Err(PlatformError::PermissionDenied {
                    permission: "microphone".to_string(),
                    settings_url: "x-apple.systempreferences:Privacy_Microphone".to_string(),
                });
            }
            *self.last_output.lock().unwrap() = config.output_path.clone();
            Ok(())
        }

        fn stop_audio_recording(&self) -> Result<String, PlatformError> {
            Ok(self.last_output.lock().unwrap().clone())
        }
    }

    #[test]
    fn recording_state_machine_prevents_concurrent_starts_and_resets_cleanly_on_stop() {
        let backend = MockMediaBackend::new(false);
        let mut sm = RecordingStateMachine::new();
        let cfg = ScreenRecordConfig {
            display_id: 1,
            crop_x: None,
            crop_y: None,
            crop_width: Some(1729),
            crop_height: Some(1117),
            fps: 60,
            capture_system_audio: true,
            capture_microphone: false,
            export_gif: false,
            output_path: "/tmp/glint-screen.mp4".to_string(),
        };

        sm.start_screen(&backend, &cfg).unwrap();
        assert_eq!(sm.status().kind, Some(RecordingKind::Screen));
        let recorded_cfg = backend.last_screen_config.lock().unwrap().clone().unwrap();
        assert_eq!(recorded_cfg.crop_width, Some(1728));
        assert_eq!(recorded_cfg.crop_height, Some(1116));

        assert!(sm.start_screen(&backend, &cfg).is_err());
        assert!(sm
            .start_audio(
                &backend,
                &AudioRecordConfig {
                    capture_system_audio: false,
                    capture_microphone: true,
                    output_path: "/tmp/a.m4a".to_string(),
                }
            )
            .is_err());

        let finalized = sm.stop_screen(&backend).unwrap();
        assert_eq!(finalized, "/tmp/glint-screen.mp4");
        assert!(!sm.status().active);
    }

    #[test]
    fn recording_propagates_permission_denied_and_stays_idle() {
        let backend = MockMediaBackend::new(true);
        let mut sm = RecordingStateMachine::new();
        let err = sm
            .start_audio(
                &backend,
                &AudioRecordConfig {
                    capture_system_audio: false,
                    capture_microphone: true,
                    output_path: "/tmp/a.m4a".to_string(),
                },
            )
            .unwrap_err();
        assert!(matches!(err, PlatformError::PermissionDenied { .. }));
        assert!(!sm.status().active);
        assert!(!sm.is_busy());
        assert_eq!(RecordingStateMachine::format_elapsed(125), "02:05");
    }

    #[test]
    fn normalizes_odd_and_tiny_pixel_dimensions_to_even_h264_safe_values() {
        assert_eq!(normalize_even_dimension(0), 2);
        assert_eq!(normalize_even_dimension(1), 2);
        assert_eq!(normalize_even_dimension(2), 2);
        assert_eq!(normalize_even_dimension(3), 2);
        assert_eq!(normalize_even_dimension(1117), 1116);
        assert_eq!(normalize_even_dimension(1920), 1920);
        assert_eq!(normalize_even_dimension(2559), 2558);

        let cfg = ScreenRecordConfig {
            display_id: 0,
            crop_x: Some(11),
            crop_y: Some(21),
            crop_width: Some(501),
            crop_height: Some(1),
            fps: 120,
            capture_system_audio: true,
            capture_microphone: false,
            export_gif: false,
            output_path: "/tmp/out.mp4".to_string(),
        };
        let normalized = normalize_screen_record_config(&cfg);
        assert_eq!(normalized.crop_width, Some(500));
        assert_eq!(normalized.crop_height, Some(2));
        assert_eq!(normalized.fps, 60);
    }

    #[test]
    fn transition_phases_block_reentrant_calls_and_rollback_cleanly_on_error() {
        let mut sm = RecordingStateMachine::new();
        sm.begin_start(RecordingKind::Screen).unwrap();
        assert!(sm.is_busy());
        assert!(!sm.status().active);
        // Re-entrant start/stop while starting is rejected cleanly
        assert!(sm.begin_start(RecordingKind::Audio).is_err());
        assert!(sm.begin_stop(RecordingKind::Screen).is_err());

        sm.rollback_start(RecordingKind::Screen);
        assert!(!sm.is_busy());
        assert!(!sm.status().active);

        // After rollback, audio start succeeds
        sm.begin_start(RecordingKind::Audio).unwrap();
        sm.commit_start(RecordingKind::Audio, "/tmp/audio.m4a".to_string());
        assert!(sm.status().active);
        assert_eq!(sm.status().kind, Some(RecordingKind::Audio));

        sm.begin_stop(RecordingKind::Audio).unwrap();
        assert!(sm.is_busy());
        sm.finish_stop();
        assert!(!sm.is_busy());
        assert!(!sm.status().active);
    }

    #[test]
    fn toggle_reserves_the_transition_before_native_work_and_rejects_reentry() {
        let mut sm = RecordingStateMachine::new();
        let screen = RecordingKind::Screen;
        let audio = RecordingKind::Audio;
        assert_eq!(
            sm.begin_toggle(screen).unwrap(),
            RecordingAction::SelectRegion
        );
        assert!(!sm.is_busy() && !sm.status().active);
        sm.begin_start(screen).unwrap();
        assert!(sm.begin_toggle(screen).is_err());
        assert!(sm.begin_toggle(audio).is_err());
        sm.commit_start(screen, "/tmp/clip.mp4".into());
        assert!(sm.begin_toggle(audio).is_err());
        assert_eq!(sm.begin_toggle(screen).unwrap(), RecordingAction::Stop);
        assert!(sm.begin_toggle(screen).is_err());
        assert!(sm.begin_toggle(audio).is_err());
        sm.finish_stop();
        assert_eq!(sm.begin_toggle(audio).unwrap(), RecordingAction::Start);
    }

    #[test]
    fn recording_paths_keep_home_relative_directories_under_home() {
        let home = dirs::home_dir().unwrap();
        assert_eq!(resolve_save_dir("~"), home);
        assert_eq!(
            resolve_save_dir(" ~//Movies/Glint "),
            home.join("Movies/Glint")
        );
        for (kind, extension) in [
            (RecordingKind::Screen, "mp4"),
            (RecordingKind::Audio, "m4a"),
        ] {
            let path = RecordingStateMachine::build_output_path("~/Movies/Glint", kind);
            assert_eq!(path.parent().unwrap(), home.join("Movies/Glint"));
            assert_eq!(path.extension().unwrap(), extension);
        }
    }

    #[test]
    fn maps_recording_errors_and_saved_paths_to_actionable_user_feedback() {
        let mic_err = PlatformError::PermissionDenied {
            permission: "microphone".to_string(),
            settings_url: "x-apple.systempreferences:Privacy_Microphone".to_string(),
        };
        let fb = feedback_for_error(RecordingKind::Audio, false, &mic_err);
        assert!(fb.is_error);
        assert_eq!(fb.permission_to_open.as_deref(), Some("microphone"));
        assert!(fb.title.contains("麦克风"));

        let screen_err = PlatformError::PermissionDenied {
            permission: "screen_recording".to_string(),
            settings_url: "x-apple.systempreferences:Privacy_ScreenCapture".to_string(),
        };
        let sfb = feedback_for_error(RecordingKind::Screen, false, &screen_err);
        assert!(sfb.is_error);
        assert_eq!(sfb.permission_to_open.as_deref(), Some("screen_recording"));
        assert!(sfb.title.contains("屏幕录制"));

        let saved_fb =
            feedback_for_saved(RecordingKind::Screen, "/Users/test/Pictures/Glint/clip.mp4");
        assert!(!saved_fb.is_error);
        assert_eq!(saved_fb.title, "录屏已保存");
        assert!(saved_fb.message.contains("clip.mp4"));
        assert_eq!(
            saved_fb.reveal_path.as_deref(),
            Some("/Users/test/Pictures/Glint/clip.mp4")
        );
    }
}
