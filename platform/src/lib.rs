//! ADR-11：core/platform 分层。Platform trait 抽象全部平台相关副作用，
//! 每个平台一份实现；trait 不得包含桌面专有概念（保留 macOS/手机迁移可能）。
//! 所有 #[cfg] 只允许出现在本 crate。

use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq)]
pub struct Capabilities {
    pub can_autostart: bool,
    pub can_server_mode: bool,
    pub can_file_picker: bool,
    pub can_custom_data_dir: bool,
}

pub trait Platform: Send + Sync {
    fn capabilities(&self) -> Capabilities;
    fn default_data_dir(&self) -> PathBuf;
    fn set_autostart(&self, enabled: bool) -> Result<(), String>;
}

pub struct WindowsPlatform;

impl Platform for WindowsPlatform {
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            can_autostart: true,
            can_server_mode: true,
            can_file_picker: true,
            can_custom_data_dir: true,
        }
    }

    fn default_data_dir(&self) -> PathBuf {
        dirs::data_dir().unwrap_or_else(|| PathBuf::from(".")).join("sched")
    }

    fn set_autostart(&self, enabled: bool) -> Result<(), String> {
        use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (run, _) = hkcu
            .create_subkey_with_flags("Software\\Microsoft\\Windows\\CurrentVersion\\Run", KEY_SET_VALUE)
            .map_err(|e| e.to_string())?;
        if enabled {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            run.set_value("SchedClient", &exe.to_string_lossy().to_string())
                .map_err(|e| e.to_string())?;
        } else {
            let _ = run.delete_value("SchedClient");
        }
        Ok(())
    }
}