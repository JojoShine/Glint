use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShortcutAction {
    Capture,
    LongScreenshot,
    DelayedCapture,
    Beautify,
    Ocr,
    ToggleScreenRecord,
    ToggleAudioRecord,
    PinClipboard,
    OpenLibrary,
}

impl ShortcutAction {
    pub fn available(self) -> bool {
        !cfg!(windows) || !matches!(self, Self::Ocr | Self::LongScreenshot | Self::ToggleScreenRecord | Self::ToggleAudioRecord)
    }
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ShortcutError {
    #[error("failed to unregister shortcut {key}: {reason}")]
    UnregisterFailed { key: String, reason: String },
    #[error("failed to register shortcut {key}: {reason}")]
    RegisterFailed { key: String, reason: String },
    #[error("duplicate shortcut key assigned: {key}")]
    DuplicateBinding { key: String },
    #[error("empty shortcut key for action {action:?}")]
    EmptyBinding { action: ShortcutAction },
}

pub const DEFAULT_SHORTCUTS: &[(ShortcutAction, &str)] = &[
    (ShortcutAction::Capture, "Alt+A"),
    (ShortcutAction::PinClipboard, "Alt+S"),
    (ShortcutAction::DelayedCapture, "Alt+D"),
    (ShortcutAction::Beautify, "Alt+R"),
    (ShortcutAction::Ocr, "Alt+O"),
    (ShortcutAction::ToggleScreenRecord, "Alt+W"),
    (ShortcutAction::ToggleAudioRecord, "Alt+E"),
    (ShortcutAction::OpenLibrary, "Alt+F"),
    (ShortcutAction::LongScreenshot, "Alt+L"),
];

pub fn default_shortcut_map() -> BTreeMap<ShortcutAction, String> {
    DEFAULT_SHORTCUTS
        .iter()
        .map(|(action, key)| (*action, (*key).to_string()))
        .collect()
}

pub fn rebind_shortcuts<U, R>(
    old_map: &BTreeMap<ShortcutAction, String>,
    new_map: &BTreeMap<ShortcutAction, String>,
    mut unregister: U,
    mut register: R,
) -> Result<(), ShortcutError>
where
    U: FnMut(&str) -> Result<(), String>,
    R: FnMut(ShortcutAction, &str) -> Result<(), String>,
{
    let mut seen = std::collections::HashSet::new();
    for (&action, raw_key) in new_map {
        let key = raw_key.trim();
        if key.is_empty() {
            return Err(ShortcutError::EmptyBinding { action });
        }
        let normalized = key.to_ascii_lowercase();
        if !seen.insert(normalized) {
            return Err(ShortcutError::DuplicateBinding {
                key: key.to_string(),
            });
        }
    }

    // Phase 1: Unregister all old shortcuts, tracking what we removed for rollback.
    let mut unregistered: Vec<(ShortcutAction, String)> = Vec::with_capacity(old_map.len());
    for (&action, old_key) in old_map {
        if let Err(reason) = unregister(old_key) {
            for (rb_action, rb_key) in unregistered.into_iter().rev() {
                let _ = register(rb_action, &rb_key);
            }
            return Err(ShortcutError::UnregisterFailed {
                key: old_key.clone(),
                reason,
            });
        }
        unregistered.push((action, old_key.clone()));
    }

    // Phase 2: Register all new shortcuts; roll back atomically on any failure.
    let mut registered_new: Vec<String> = Vec::with_capacity(new_map.len());
    for (&action, new_key) in new_map {
        let key = new_key.trim();
        if let Err(reason) = register(action, key) {
            for added in registered_new.into_iter().rev() {
                let _ = unregister(&added);
            }
            for (rb_action, rb_key) in unregistered.into_iter().rev() {
                let _ = register(rb_action, &rb_key);
            }
            return Err(ShortcutError::RegisterFailed {
                key: key.to_string(),
                reason,
            });
        }
        registered_new.push(key.to_string());
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::collections::HashSet;

    #[test]
    fn default_shortcuts_match_spec_bindings() {
        let map = default_shortcut_map();
        assert_eq!(map.get(&ShortcutAction::Capture).map(String::as_str), Some("Alt+A"));
        assert_eq!(map.get(&ShortcutAction::PinClipboard).map(String::as_str), Some("Alt+S"));
        assert_eq!(map.get(&ShortcutAction::DelayedCapture).map(String::as_str), Some("Alt+D"));
        assert_eq!(map.get(&ShortcutAction::Beautify).map(String::as_str), Some("Alt+R"));
        assert_eq!(map.get(&ShortcutAction::Ocr).map(String::as_str), Some("Alt+O"));
        assert_eq!(map.get(&ShortcutAction::ToggleScreenRecord).map(String::as_str), Some("Alt+W"));
        assert_eq!(map.get(&ShortcutAction::ToggleAudioRecord).map(String::as_str), Some("Alt+E"));
        assert_eq!(map.get(&ShortcutAction::OpenLibrary).map(String::as_str), Some("Alt+F"));
        assert_eq!(map.get(&ShortcutAction::LongScreenshot).map(String::as_str), Some("Alt+L"));
        assert_eq!(map.len(), 9);
    }

    #[test]
    fn rebind_shortcuts_rolls_back_when_new_registration_fails() {
        let old_map = default_shortcut_map();
        let mut new_map = old_map.clone();
        new_map.insert(ShortcutAction::Capture, "Alt+Z".to_string());
        new_map.insert(ShortcutAction::Ocr, "Alt+K".to_string());

        let active: RefCell<HashSet<String>> = RefCell::new(old_map.values().cloned().collect());
        let err = rebind_shortcuts(
            &old_map,
            &new_map,
            |key| {
                active.borrow_mut().remove(key);
                Ok(())
            },
            |_action, key| {
                if key == "Alt+K" {
                    return Err("conflict with OS hotkey".to_string());
                }
                active.borrow_mut().insert(key.to_string());
                Ok(())
            },
        )
        .unwrap_err();

        assert!(matches!(err, ShortcutError::RegisterFailed { ref key, .. } if key == "Alt+K"));
        let expected: HashSet<String> = old_map.values().cloned().collect();
        assert_eq!(*active.borrow(), expected);
    }

    #[test]
    fn rebind_shortcuts_rejects_duplicate_keys_without_mutating() {
        let old_map = default_shortcut_map();
        let mut new_map = old_map.clone();
        new_map.insert(ShortcutAction::Ocr, "Alt+A".to_string());
        let touched = Cell::new(false);
        let err = rebind_shortcuts(
            &old_map,
            &new_map,
            |_| {
                touched.set(true);
                Ok(())
            },
            |_, _| {
                touched.set(true);
                Ok(())
            },
        )
        .unwrap_err();
        assert!(matches!(err, ShortcutError::DuplicateBinding { ref key } if key == "Alt+A"));
        assert!(!touched.get());
    }
}
