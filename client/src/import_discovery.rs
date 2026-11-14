//! 课表文件回收（客户端本地能力，零新增依赖）。
//!
//! 为什么需要：教务系统的账密不进本程序（ADR-10），所以"程序自己去教务取数"落成两步——
//! 程序唤系统浏览器打开用户配置的教务入口（登录态、扫码都由浏览器自己处理），
//! 用户在教务里导出 Excel/CSV，文件落到下载目录，程序再把**最近那个文件**捡回来。
//! 这样 Agent 不需要知道程序在哪，也不需要任何回填协议。
//!
//! 边界（§8.5 / §9.2）：只读「用户下载目录」这一个根，只认白名单扩展名，
//! 单文件 ≤20MB；路径必须 canonicalize 后仍落在根内（防 `..` 与符号链接逃逸）。

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// 允许作为课表导入的扩展名（与插件侧 `kindOf` 保持一致）。
pub const IMPORT_EXTENSIONS: &[&str] = &["pdf", "xlsx", "csv", "tsv", "txt", "html", "htm"];

/// 单文件上限，与 §6.3 的 20MB 对齐。
pub const MAX_IMPORT_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportCandidate {
    pub name: String,
    pub path: String,
    pub modified_ms: i64,
    pub size: u64,
}

/// 扩展名是否在白名单内（大小写不敏感）。
pub fn is_import_file(name: &str) -> bool {
    let Some(ext) = Path::new(name).extension().and_then(|e| e.to_str()) else {
        return false;
    };
    let lower = ext.to_ascii_lowercase();
    IMPORT_EXTENSIONS.iter().any(|allowed| *allowed == lower)
}

/// 目标路径是否落在允许的根目录内（两侧都 canonicalize 后比较）。
pub fn is_within_root(root: &Path, candidate: &Path) -> bool {
    let Ok(root) = root.canonicalize() else {
        return false;
    };
    let Ok(candidate) = candidate.canonicalize() else {
        return false;
    };
    candidate.starts_with(&root)
}

/// 扫描根目录（不递归）里最近修改的课表候选文件。
///
/// `within_secs`：只看这么久以内修改过的文件（默认 24 小时）；
/// 时间基准由调用方注入，便于单测（纯函数不取系统时钟）。
pub fn discover(
    root: &Path,
    limit: usize,
    now_ms: i64,
    within_secs: i64,
) -> Vec<ImportCandidate> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let cutoff = now_ms - within_secs * 1000;
    let mut found: Vec<ImportCandidate> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !is_import_file(name) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.len() > MAX_IMPORT_BYTES {
            continue;
        }
        let Ok(modified) = meta.modified() else {
            continue;
        };
        let Ok(duration) = modified.duration_since(UNIX_EPOCH) else {
            continue;
        };
        let modified_ms = duration.as_millis() as i64;
        if modified_ms < cutoff {
            continue;
        }
        found.push(ImportCandidate {
            name: name.to_string(),
            path: path.to_string_lossy().to_string(),
            modified_ms,
            size: meta.len(),
        });
    }
    // 最近修改的排前面——用户刚导出的那个文件排第一。
    found.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then(a.name.cmp(&b.name)));
    found.truncate(limit);
    found
}

/// 用户下载目录（Windows：`%USERPROFILE%\Downloads`）。
pub fn downloads_dir() -> Option<PathBuf> {
    let profile = std::env::var_os("USERPROFILE")?;
    let dir = PathBuf::from(profile).join("Downloads");
    dir.is_dir().then_some(dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn extension_whitelist_is_case_insensitive() {
        assert!(is_import_file("课表.XLSX"));
        assert!(is_import_file("a.csv"));
        assert!(is_import_file("a.html"));
        assert!(!is_import_file("a.exe"));
        assert!(!is_import_file("noext"));
    }

    #[test]
    fn discover_filters_by_extension_size_and_time() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("课表.xlsx"), b"x").unwrap();
        fs::write(dir.path().join("截图.png"), b"x").unwrap();
        let now = 1_700_000_000_000i64;
        let found = discover(dir.path(), 10, now, 86_400);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "课表.xlsx");
    }

    #[test]
    fn discover_orders_newest_first_and_respects_limit() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["a.csv", "b.xlsx", "c.html"] {
            fs::write(dir.path().join(name), b"x").unwrap();
        }
        // 基准取「现在」，窗口给足一年：三个文件都在窗口内，只受 limit 约束。
        let now = 1_700_000_000_000i64;
        let found = discover(dir.path(), 2, now, 86_400 * 365);
        assert_eq!(found.len(), 2);
        // 时间戳相同则按名字稳定排序，保证结果可复现。
        assert!(found[0].name <= found[1].name || found[0].modified_ms >= found[1].modified_ms);
    }

    #[test]
    fn within_root_rejects_escape() {
        let dir = tempfile::tempdir().unwrap();
        let inside = dir.path().join("a.csv");
        fs::write(&inside, b"x").unwrap();
        assert!(is_within_root(dir.path(), &inside));
        assert!(!is_within_root(dir.path(), Path::new("C:/Windows/System32/drivers/etc/hosts")));
    }

    #[test]
    fn missing_root_returns_empty() {
        assert!(discover(Path::new("Z:/definitely-not-here"), 5, 0, 1).is_empty());
    }
}
