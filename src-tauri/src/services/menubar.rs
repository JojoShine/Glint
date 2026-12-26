use crate::platform::{MenuBarBackend, PlatformError};
use crate::services::storage::StorageService;

pub fn toggle_menubar_hider_and_persist(
    backend: &dyn MenuBarBackend,
    storage: &StorageService,
    explicit: Option<bool>,
) -> Result<bool, PlatformError> {
    let current = backend.is_menubar_hidden()?;
    let target = explicit.unwrap_or(!current);
    let actual = backend.set_menubar_hidden(target)?;

    let mut settings = storage.load_settings().map_err(PlatformError::Failed)?;
    settings.menubar_hidden = actual;
    storage
        .save_settings(&settings)
        .map_err(PlatformError::Failed)?;
    Ok(actual)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::stub::StubPlatformBackend;
    use tempfile::TempDir;

    #[test]
    fn menubar_hider_toggle_persists_state_in_settings() {
        let tmp = TempDir::new().unwrap();
        let storage = StorageService::new(tmp.path().to_path_buf()).unwrap();
        let backend = StubPlatformBackend::new();

        assert!(!storage.load_settings().unwrap().menubar_hidden);

        let hidden = toggle_menubar_hider_and_persist(&backend, &storage, None).unwrap();
        assert!(hidden);
        assert!(backend.is_menubar_hidden().unwrap());
        assert!(storage.load_settings().unwrap().menubar_hidden);

        let shown = toggle_menubar_hider_and_persist(&backend, &storage, None).unwrap();
        assert!(!shown);
        assert!(!backend.is_menubar_hidden().unwrap());
        assert!(!storage.load_settings().unwrap().menubar_hidden);
    }
}
