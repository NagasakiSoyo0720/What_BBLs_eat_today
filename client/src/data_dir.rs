//! SPEC-3.0 §9.2：data_dir 布局与整体迁移。
//!
//! 全部客户端本地状态收拢在一个数据目录（本地镜像库、插件、插件私有数据、
//! 缓存、日志、客户端配置）。语义与服务器侧对称（ADR-12）：
//! 拷走 data_dir = 迁移客户端全部本地状态；删除 data_dir = 干净卸载。
//!
//! 目录布局中的子目录全部经 [`Config::resolve`] 的相对路径键解析，
//! 本模块不出现任何绝对路径字符串；路径落地只经 platform/壳层。

use crate::config::Config;
use sched_platform::Platform;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// §9.2 目录布局对应的 config 相对路径键（core 不出现路径字面量，
/// 键名即 Config::resolve 的统一解析规则入口）。
pub const SUBDIR_KEYS: [&str; 6] = [
    "data",
    "plugins",
    "pluginData",
    "runtimes",
    "cache",
    "logs",
];

/// 按 config.paths 相对键在 data_dir 下创建全部子目录；幂等（已存在不报错）。
pub fn ensure_layout(data_dir: &Path, config: &Config) -> Result<(), String> {
    std::fs::create_dir_all(data_dir)
        .map_err(|e| format!("create {}: {e}", data_dir.display()))?;
    for key in SUBDIR_KEYS {
        let dir = config.resolve(data_dir, key)?;
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("create subdir {key} at {}: {e}", dir.display()))?;
    }
    Ok(())
}

/// 校验 data_dir 下子目录齐备且均为目录（迁移前后验证用）。
pub fn validate_layout(data_dir: &Path, config: &Config) -> Result<(), String> {
    if !data_dir.is_dir() {
        return Err(format!("data_dir {} is not a directory", data_dir.display()));
    }
    for key in SUBDIR_KEYS {
        let dir = config.resolve(data_dir, key)?;
        if !dir.is_dir() {
            return Err(format!(
                "missing layout subdir {key} at {}",
                dir.display()
            ));
        }
    }
    Ok(())
}

/// platform 标准目录下的缺省 data_dir（§9.2：用户可指定，缺省走 platform）。
pub fn default_data_dir() -> PathBuf {
    sched_platform::WindowsPlatform.default_data_dir()
}

/// §9.2 强制的整体迁移流程：
/// 前置校验 → 整体复制到 new → 布局与内容逐一核验 → 保存 config 到 new →
/// 全部成功后才删除 old。任何一步失败：清理 new 的本次残留、old 原样保留、返回 Err。
///
/// **调用方负责在迁移期间暂停对 old 的一切写操作**（spec：暂停写操作→迁移→
/// 更新配置→重启验证）；本函数只做目录级迁移，不做进程内状态协调。
pub fn migrate_data_dir(
    old_dir: &Path,
    new_dir: &Path,
    config: &Config,
) -> Result<Config, String> {
    // ---- 1. 前置校验 ----
    if !old_dir.exists() {
        return Err(format!("old data_dir {} does not exist", old_dir.display()));
    }
    validate_layout(old_dir, config)?;

    if new_dir == old_dir {
        return Err("new data_dir must differ from old data_dir".into());
    }
    if new_dir.exists() {
        if !new_dir.is_dir() {
            return Err(format!(
                "new data_dir {} exists but is not a directory",
                new_dir.display()
            ));
        }
        let mut entries = std::fs::read_dir(new_dir)
            .map_err(|e| format!("read {}: {e}", new_dir.display()))?;
        if entries.next().is_some() {
            return Err(format!(
                "new data_dir {} is not empty, refusing to overwrite",
                new_dir.display()
            ));
        }
    }
    // 防递归：new 不得位于 old 内部。
    if new_dir.starts_with(old_dir) {
        return Err(format!(
            "new data_dir {} is inside old data_dir {}, refusing (would recurse)",
            new_dir.display(),
            old_dir.display()
        ));
    }

    // new 是本次迁移创建的还是预先存在的空目录：只清理本次创建的残留内容，
    // 预存在的空目录本身保留为空（不删除用户给定的路径）。
    let created_new = !new_dir.exists();

    let outcome = migrate_inner(old_dir, new_dir, config);
    if let Err(e) = outcome {
        // ---- 失败回退：清理 new 的本次残留，old 原样保留 ----
        if let Err(ce) = clean_new(new_dir, created_new) {
            return Err(format!(
                "migration failed: {e}; rollback cleanup of {} also failed: {ce}",
                new_dir.display()
            ));
        }
        return Err(format!("migration failed, old data_dir kept intact: {e}"));
    }

    // 全部验证通过后才删除 old。
    std::fs::remove_dir_all(old_dir).map_err(|e| {
        format!(
            "migration verified but failed to remove old {}: {e} \
             (new {} holds the migrated, verified copy)",
            old_dir.display(),
            new_dir.display()
        )
    })?;

    Ok(config.clone())
}

fn migrate_inner(old_dir: &Path, new_dir: &Path, config: &Config) -> Result<(), String> {
    // ---- 2. 整体复制（保留全部内容与相对结构，含嵌套 plugin-data/{pluginId}/...） ----
    std::fs::create_dir_all(new_dir)
        .map_err(|e| format!("create {}: {e}", new_dir.display()))?;
    copy_tree(old_dir, new_dir, old_dir)?;

    // ---- 3. 布局校验 + 内容逐一核验（文件集合与字节数一致） ----
    validate_layout(new_dir, config)?;
    let old_manifest = file_manifest(old_dir)?;
    let new_manifest = file_manifest(new_dir)?;
    if old_manifest != new_manifest {
        let mismatched = old_manifest
            .iter()
            .find(|(rel, sz)| new_manifest.get(*rel) != Some(sz))
            .map(|(rel, sz)| format!("{:?} expected {} byte(s)", rel, sz))
            .unwrap_or_else(|| "additional file(s) in new".to_string());
        return Err(format!(
            "content mismatch after copy ({} file(s) old vs {} file(s) new): {}",
            old_manifest.len(),
            new_manifest.len(),
            mismatched
        ));
    }

    // ---- 4. config 随迁：保存到 new 并回读验证 ----
    config.save(new_dir)?;
    let reloaded = Config::load(new_dir)?;
    if &reloaded != config {
        return Err("config.toml in new data_dir does not match the migrated config".into());
    }
    Ok(())
}

/// 递归复制 old 的全部子项到 new（相对结构不变）。
fn copy_tree(src_root: &Path, dst_root: &Path, src: &Path) -> Result<(), String> {
    let entries =
        std::fs::read_dir(src).map_err(|e| format!("read dir {}: {e}", src.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("read dir entry under {}: {e}", src.display()))?;
        let src_path = entry.path();
        let rel = src_path
            .strip_prefix(src_root)
            .map_err(|e| format!("strip prefix {}: {e}", src_path.display()))?;
        let dst_path = dst_root.join(rel);
        let ft = entry
            .file_type()
            .map_err(|e| format!("file type {}: {e}", src_path.display()))?;
        if ft.is_dir() {
            std::fs::create_dir_all(&dst_path)
                .map_err(|e| format!("create {}: {e}", dst_path.display()))?;
            copy_tree(src_root, dst_root, &src_path)?;
        } else if ft.is_file() {
            if let Some(parent) = dst_path.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("create {}: {e}", parent.display()))?;
            }
            std::fs::copy(&src_path, &dst_path).map_err(|e| {
                format!("copy {} -> {}: {e}", src_path.display(), dst_path.display())
            })?;
        } else {
            return Err(format!(
                "unsupported entry kind at {}: only regular files and directories may live in data_dir",
                src_path.display()
            ));
        }
    }
    Ok(())
}

/// 收集一棵树的清单：相对路径 -> 字节数。
fn file_manifest(root: &Path) -> Result<BTreeMap<PathBuf, u64>, String> {
    let mut map = BTreeMap::new();
    walk(root, root, &mut map)?;
    Ok(map)
}

fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<PathBuf, u64>) -> Result<(), String> {
    let entries = std::fs::read_dir(dir).map_err(|e| format!("read dir {}: {e}", dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("read dir entry under {}: {e}", dir.display()))?;
        let path = entry.path();
        let ft = entry
            .file_type()
            .map_err(|e| format!("file type {}: {e}", path.display()))?;
        if ft.is_dir() {
            walk(root, &path, out)?;
        } else if ft.is_file() {
            let len = entry
                .metadata()
                .map_err(|e| format!("metadata {}: {e}", path.display()))?
                .len();
            let rel = path
                .strip_prefix(root)
                .map_err(|e| format!("strip prefix {}: {e}", path.display()))?
                .to_path_buf();
            out.insert(rel, len);
        }
    }
    Ok(())
}

/// 失败回退时清理 new：删除本次迁移写入的全部内容；
/// 若 new 是本次创建的目录则连同目录一并移除。
fn clean_new(new_dir: &Path, remove_root: bool) -> Result<(), String> {
    if remove_root {
        if new_dir.exists() {
            std::fs::remove_dir_all(new_dir)
                .map_err(|e| format!("remove {}: {e}", new_dir.display()))?;
        }
        return Ok(());
    }
    if !new_dir.is_dir() {
        return Ok(());
    }
    let entries = std::fs::read_dir(new_dir)
        .map_err(|e| format!("read dir {}: {e}", new_dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("read dir entry: {e}"))?;
        let path = entry.path();
        let ft = entry
            .file_type()
            .map_err(|e| format!("file type {}: {e}", path.display()))?;
        if ft.is_dir() {
            std::fs::remove_dir_all(&path)
                .map_err(|e| format!("remove dir {}: {e}", path.display()))?;
        } else {
            std::fs::remove_file(&path)
                .map_err(|e| format!("remove file {}: {e}", path.display()))?;
        }
    }
    Ok(())
}
