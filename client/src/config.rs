use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// §9.2：内核配置定义相对路径键，解析规则统一；core 不出现任何路径字符串，
/// 路径解析只经 platform/壳层。绝对路径键一律拒绝。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PathKeys {
    pub data: String,
    pub plugins: String,
    pub plugin_data: String,
    pub runtimes: String,
    pub cache: String,
    pub logs: String,
}

impl Default for PathKeys {
    fn default() -> Self {
        Self {
            data: "data".into(),
            plugins: "plugins".into(),
            plugin_data: "plugin-data".into(),
            runtimes: "runtimes".into(),
            cache: "cache".into(),
            logs: "logs".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Config {
    pub server_url: String,
    /// 服务器证书 SHA-256 指纹（hex）；构建时内置默认值，TOFU 更新须用户显式确认（ADR-13）。
    pub cert_fingerprint: String,
    #[serde(default)]
    pub paths: PathKeys,
}

impl Config {
    pub fn config_path(data_dir: &Path) -> PathBuf {
        data_dir.join("config.toml")
    }

    pub fn load(data_dir: &Path) -> Result<Self, String> {
        let p = Self::config_path(data_dir);
        let s = std::fs::read_to_string(&p).map_err(|e| format!("read {}: {e}", p.display()))?;
        toml::from_str(&s).map_err(|e| format!("parse {}: {e}", p.display()))
    }

    pub fn save(&self, data_dir: &Path) -> Result<(), String> {
        std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
        let s = toml::to_string_pretty(self).map_err(|e| e.to_string())?;
        std::fs::write(Self::config_path(data_dir), s).map_err(|e| e.to_string())
    }

    pub fn resolve(&self, data_dir: &Path, key: &str) -> Result<PathBuf, String> {
        let rel = match key {
            "data" => &self.paths.data,
            "plugins" => &self.paths.plugins,
            "pluginData" => &self.paths.plugin_data,
            "runtimes" => &self.paths.runtimes,
            "cache" => &self.paths.cache,
            "logs" => &self.paths.logs,
            _ => return Err(format!("unknown path key: {key}")),
        };
        if Path::new(rel).is_absolute() {
            return Err(format!("path key {key} must be relative (9.2)"));
        }
        Ok(data_dir.join(rel))
    }
}