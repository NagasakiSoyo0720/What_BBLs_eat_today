//! 插件加载器（§4.6/§7.3/§8.6）：manifest 校验、生命周期、多版本并存。
//! 内置插件与第三方插件走同一套流程，没有后门（§6）。
//! .schedpkg 的 ZIP 解包属阶段五打包单元；本加载器接受已解包目录。

use crate::config::Config;
use crate::host_api::validate_plugin_id;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct Manifest {
    pub kind: String,
    pub id: String,
    pub name: String,
    pub version: String,
    pub author: String,
    pub dev_guide_version: String,
    pub plugin_guide_version: Option<String>,
    pub min_kernel: String,
    pub max_kernel: String,
    pub entry: Option<String>,
    pub sha256: String,
    pub requires_host_api: Vec<String>,
    pub provides: Value,
}

/// §7.3 命名：{slug}-{semver}.{kind}.schedpkg
pub fn parse_filename(name: &str) -> Result<(String, String, String), String> {
    let base = name
        .strip_suffix(".schedpkg")
        .ok_or_else(|| "package must end with .schedpkg".to_string())?;
    let (rest, kind) = base
        .rsplit_once('.')
        .ok_or_else(|| "missing .{kind} segment".to_string())?;
    if kind != "plugin" && kind != "system" {
        return Err(format!("kind must be plugin|system, got {kind}"));
    }
    let (slug, version) = rest
        .rsplit_once('-')
        .ok_or_else(|| "missing -{semver} segment".to_string())?;
    validate_plugin_id(slug)?;
    let parts: Vec<&str> = version.split('.').collect();
    if parts.len() != 3 || !parts.iter().all(|p| p.parse::<u64>().is_ok()) {
        return Err(format!("version must be semver x.y.z, got {version}"));
    }
    Ok((slug.to_string(), version.to_string(), kind.to_string()))
}

fn req_str<'a>(v: &'a Value, field: &str) -> Result<&'a str, String> {
    v.get(field)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("manifest missing field: {field}"))
}

fn ver_parts(s: &str) -> Option<(u64, u64, u64)> {
    let p: Vec<&str> = s.split('.').collect();
    if p.len() != 3 {
        return None;
    }
    Some((p[0].parse().ok()?, p[1].parse().ok()?, p[2].parse().ok()?))
}

/// 内核版本区间判定：max 支持 "3.x"/"3.2.x" 通配与完整 semver。
pub fn kernel_range_accepts(min: &str, max: &str) -> bool {
    let cur = match ver_parts(sched_core::version::KERNEL_VERSION) {
        Some(v) => v,
        None => return false,
    };
    let lo = match ver_parts(min) {
        Some(v) => v,
        None => return false,
    };
    if cur < lo {
        return false;
    }
    if let Some(prefix) = max.strip_suffix(".x") {
        let pp: Vec<u64> = prefix.split('.').filter_map(|p| p.parse().ok()).collect();
        return match pp.len() {
            1 => cur.0 == pp[0],
            2 => cur.0 == pp[0] && cur.1 == pp[1],
            _ => false,
        };
    }
    match ver_parts(max) {
        Some(hi) => cur <= hi,
        None => false,
    }
}

/// §7.3/§8.6 manifest 校验。actual_content_sha256 为除 manifest 外全部内容的
/// SHA-256（目录安装约定：排序相对路径 + 文件字节，见 content_sha256）。
pub fn validate_manifest(v: &Value, actual_content_sha256: &str) -> Result<Manifest, String> {
    let kind = req_str(v, "kind")?.to_string();
    if kind != "plugin" && kind != "system" {
        return Err(format!("kind must be plugin|system, got {kind}"));
    }
    let id = if kind == "plugin" {
        req_str(v, "pluginId")?.to_string()
    } else {
        req_str(v, "packageId")?.to_string()
    };
    if kind == "plugin" {
        validate_plugin_id(&id)?;
    }
    let version = req_str(v, "version")?.to_string();
    if ver_parts(&version).is_none() {
        return Err(format!("version must be semver x.y.z, got {version}"));
    }
    let dev = req_str(v, "devGuideVersion")?.to_string();
    if dev != sched_core::version::DEV_GUIDE_VERSION {
        return Err(format!("devGuideVersion {dev} not accepted by this system"));
    }
    let plugin_guide = if kind == "plugin" {
        let pg = req_str(v, "pluginGuideVersion")?.to_string();
        if pg != sched_core::version::PLUGIN_GUIDE_VERSION {
            return Err(format!("pluginGuideVersion {pg} not accepted by this system"));
        }
        Some(pg)
    } else {
        None
    };
    let min_kernel = req_str(v, "minKernelVersion")?.to_string();
    let max_kernel = req_str(v, "maxKernelVersion")?.to_string();
    if !kernel_range_accepts(&min_kernel, &max_kernel) {
        return Err(format!(
            "kernel version {} outside [{min_kernel}, {max_kernel}]",
            sched_core::version::KERNEL_VERSION
        ));
    }
    if kind == "system" {
        // §7.3：system 包必须携带提案信息，才能进入治理流程。
        let proposal = v
            .get("proposal")
            .ok_or_else(|| "system package requires proposal (7.3)".to_string())?;
        for field in ["title", "reason", "migration", "rollback"] {
            if proposal.get(field).and_then(Value::as_str).filter(|s| !s.is_empty()).is_none() {
                return Err(format!("system proposal missing field: {field}"));
            }
        }
    }
    let sha = req_str(v, "sha256")?.to_string();
    if sha != actual_content_sha256 {
        return Err("package SHA-256 mismatch (manifest vs content)".to_string());
    }
    let requires_host_api = v
        .get("requiresHostApi")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    Ok(Manifest {
        kind,
        id,
        name: req_str(v, "name")?.to_string(),
        version,
        author: req_str(v, "author")?.to_string(),
        dev_guide_version: dev,
        plugin_guide_version: plugin_guide,
        min_kernel,
        max_kernel,
        entry: v.get("entry").and_then(Value::as_str).map(String::from),
        sha256: sha,
        requires_host_api,
        provides: v.get("provides").cloned().unwrap_or(json!({})),
    })
}

/// 目录内容 SHA-256（除 manifest.json）：排序相对路径 + 字节，确定可复算。
pub fn content_sha256(dir: &Path) -> Result<String, String> {
    fn walk(dir: &Path, base: &Path, out: &mut Vec<PathBuf>) -> Result<(), String> {
        for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let p = entry.path();
            if p.is_dir() {
                walk(&p, base, out)?;
            } else {
                out.push(p);
            }
        }
        Ok(())
    }
    let mut files = Vec::new();
    walk(dir, dir, &mut files)?;
    let mut rels: Vec<(String, PathBuf)> = files
        .into_iter()
        .map(|p| {
            let rel = p
                .strip_prefix(dir)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            (rel, p)
        })
        .filter(|(rel, _)| rel != "manifest.json")
        .collect();
    rels.sort();
    let mut h = Sha256::new();
    for (rel, p) in rels {
        h.update(rel.as_bytes());
        h.update([0u8]);
        h.update(std::fs::read(&p).map_err(|e| e.to_string())?);
        h.update([0u8]);
    }
    Ok(hex::encode(h.finalize()))
}

/// §8.3：requiresHostApi 硬依赖校验，缺失拒绝安装。
pub fn check_host_api(requires: &[String], available: &[&str]) -> Result<(), String> {
    for req in requires {
        if !available.contains(&req.as_str()) {
            return Err(format!("required host API group missing: {req}"));
        }
    }
    Ok(())
}

pub const HOST_API_GROUPS: &[&str] = &[
    "data.query",
    "data.write",
    "data.store",
    "sync.onSync",
    "sync.status",
    "session.current",
    "algorithms.invoke",
    "ui.dialog",
    "ui.toast",
    "ui.states",
    "platform.capabilities",
];

/// §4.6/§6：内置插件与第三方走同一生命周期；首次打开注册表时登记为已启用。
/// 只在该 pluginId 没有任何记录时写入，保留用户后续的禁用/卸载选择。
pub const BUILTIN_PLUGINS: &[(&str, &str)] = &[
    ("onboarding-admin", "3.0.0"),
    ("schedule-view", "0.1.0"),
    ("pdf-import", "1.0.0"),
    ("compare", "1.0.0"),
    ("discussion", "3.0.0"),
];

fn seed_builtins(db: &rusqlite::Connection) -> Result<(), String> {
    for (id, version) in BUILTIN_PLUGINS {
        let existing: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM plugin_records WHERE plugin_id = ?1",
                rusqlite::params![id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if existing > 0 {
            continue;
        }
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        db.execute(
            "INSERT INTO plugin_records (id, plugin_id, version, author, dev_guide_version, status, installed_at)
             VALUES (?1, ?2, ?3, 'system', ?4, 'enabled', ?5)",
            rusqlite::params![
                uuid::Uuid::new_v4().to_string(),
                id,
                version,
                sched_core::version::DEV_GUIDE_VERSION,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub struct PluginRegistry {
    db: rusqlite::Connection,
    plugins_dir: PathBuf,
}

impl PluginRegistry {
    pub fn open(data_dir: &Path, config: &Config) -> Result<Self, String> {
        let db_path = config.resolve(data_dir, "data")?.join("local.db");
        let db = rusqlite::Connection::open(&db_path).map_err(|e| e.to_string())?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS plugin_records (
                id TEXT PRIMARY KEY,
                plugin_id TEXT NOT NULL,
                version TEXT NOT NULL,
                author TEXT NOT NULL,
                dev_guide_version TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('installed','enabled','disabled','uninstalled')),
                installed_at TEXT NOT NULL,
                uninstalled_at TEXT,
                UNIQUE(plugin_id, version)
            )",
        )
        .map_err(|e| e.to_string())?;
        seed_builtins(&db)?;
        let plugins_dir = config.resolve(data_dir, "plugins")?;
        Ok(Self { db, plugins_dir })
    }

    /// 安装：校验过的 manifest + 源目录 → plugins/{id}/{version}/。
    /// 已发布的 (id, version) 不可覆盖（§7.3）。
    pub fn install(&mut self, src_dir: &Path, m: &Manifest) -> Result<Value, String> {
        check_host_api(&m.requires_host_api, HOST_API_GROUPS)?;
        let dest = self.plugins_dir.join(&m.id).join(&m.version);
        if dest.exists() {
            return Err(format!(
                "({}, {}) already published; corrections must ship a new version (7.3)",
                m.id, m.version
            ));
        }
        copy_tree(src_dir, &dest)?;
        let id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        self.db
            .execute(
                "INSERT INTO plugin_records (id, plugin_id, version, author, dev_guide_version, status, installed_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'installed', ?6)",
                rusqlite::params![id, m.id, m.version, m.author, m.dev_guide_version, now],
            )
            .map_err(|e| e.to_string())?;
        Ok(json!({ "id": id, "pluginId": m.id, "version": m.version, "status": "installed" }))
    }

    /// 启用某版本：同插件其他启用版本先禁用（当前启用版本唯一，§4.6）。
    pub fn enable(&mut self, plugin_id: &str, version: &str) -> Result<(), String> {
        self.require_record(plugin_id, version)?;
        self.db
            .execute(
                "UPDATE plugin_records SET status = 'disabled' WHERE plugin_id = ?1 AND status = 'enabled'",
                rusqlite::params![plugin_id],
            )
            .map_err(|e| e.to_string())?;
        self.db
            .execute(
                "UPDATE plugin_records SET status = 'enabled' WHERE plugin_id = ?1 AND version = ?2 AND status <> 'uninstalled'",
                rusqlite::params![plugin_id, version],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn disable(&mut self, plugin_id: &str, version: &str) -> Result<(), String> {
        self.require_record(plugin_id, version)?;
        self.db
            .execute(
                "UPDATE plugin_records SET status = 'disabled' WHERE plugin_id = ?1 AND version = ?2 AND status = 'enabled'",
                rusqlite::params![plugin_id, version],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 卸载：先禁用再清理目录；安装记录保留供审计（§4.6/§7.4）。
    pub fn uninstall(&mut self, plugin_id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        self.db
            .execute(
                "UPDATE plugin_records SET status = 'uninstalled', uninstalled_at = ?2 WHERE plugin_id = ?1 AND status <> 'uninstalled'",
                rusqlite::params![plugin_id, now],
            )
            .map_err(|e| e.to_string())?;
        let dir = self.plugins_dir.join(plugin_id);
        if dir.exists() {
            std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// 删除旧版本目录：当前启用版本不可删（§4.6 可切换回退）。
    pub fn delete_version(&mut self, plugin_id: &str, version: &str) -> Result<(), String> {
        let status: String = self
            .db
            .query_row(
                "SELECT status FROM plugin_records WHERE plugin_id = ?1 AND version = ?2",
                rusqlite::params![plugin_id, version],
                |r| r.get(0),
            )
            .map_err(|_| "version not found".to_string())?;
        if status == "enabled" {
            return Err("cannot delete the enabled version; switch first".to_string());
        }
        let dir = self.plugins_dir.join(plugin_id).join(version);
        if dir.exists() {
            std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
        }
        self.db
            .execute(
                "DELETE FROM plugin_records WHERE plugin_id = ?1 AND version = ?2",
                rusqlite::params![plugin_id, version],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list(&self) -> Result<Vec<Value>, String> {
        let mut stmt = self
            .db
            .prepare("SELECT id, plugin_id, version, author, dev_guide_version, status, installed_at, uninstalled_at FROM plugin_records ORDER BY plugin_id, installed_at")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "pluginId": r.get::<_, String>(1)?,
                    "version": r.get::<_, String>(2)?,
                    "author": r.get::<_, String>(3)?,
                    "devGuideVersion": r.get::<_, String>(4)?,
                    "status": r.get::<_, String>(5)?,
                    "installedAt": r.get::<_, String>(6)?,
                    "uninstalledAt": r.get::<_, Option<String>>(7)?,
                }))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    fn require_record(&self, plugin_id: &str, version: &str) -> Result<(), String> {
        let n: i64 = self
            .db
            .query_row(
                "SELECT COUNT(*) FROM plugin_records WHERE plugin_id = ?1 AND version = ?2 AND status <> 'uninstalled'",
                rusqlite::params![plugin_id, version],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err(format!("plugin ({plugin_id}, {version}) not installed"));
        }
        Ok(())
    }
}

/// §7.3 包内容必需项：README、LICENSE、规范副本；插件另需 pluginGuide 副本与 src/dist。
pub fn validate_package_layout(root: &Path, kind: &str) -> Result<(), String> {
    let must_have = |rel: &str| {
        if root.join(rel).exists() {
            Ok(())
        } else {
            Err(format!("package missing required file: {rel} (7.3)"))
        }
    };
    must_have("README.md")?;
    must_have("LICENSE")?;
    must_have("docs/开发改造规范.md")?;
    if kind == "plugin" {
        must_have("docs/插件开发规范.md")?;
        if !root.join("src").exists() && !root.join("dist").exists() {
            return Err("package must contain src/ or dist/ (7.3)".to_string());
        }
    } else {
        must_have("frontend/src")?;
        must_have("plugins/builtin")?;
    }
    Ok(())
}

/// .schedpkg（ZIP）安装：解包到临时目录 → 文件名/manifest 一致性（§7.3）→
/// 内容 SHA-256 → manifest 校验 → 注册安装。临时目录由调用方清理。
pub fn install_package_zip(
    reg: &mut PluginRegistry,
    filename: &str,
    bytes: &[u8],
    tmp: &Path,
) -> Result<Value, String> {
    let (slug, version, kind) = parse_filename(filename)?;
    if kind == "system" {
        // §7.5：系统包由各人手动替换安装并重启，不走插件安装器。
        return Err("system packages are applied by replacing the app (7.5), not via the plugin installer".into());
    }
    std::fs::create_dir_all(tmp).map_err(|e| e.to_string())?;
    let cursor = std::io::Cursor::new(bytes);
    let mut archive = zip::ZipArchive::new(cursor).map_err(|e| format!("zip: {e}"))?;
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
        let rel = match file.enclosed_name() {
            Some(p) => p.to_path_buf(),
            None => return Err("zip entry path unsafe".into()),
        };
        let out = tmp.join(&rel);
        if file.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut buf = Vec::new();
            std::io::Read::read_to_end(&mut file, &mut buf).map_err(|e| e.to_string())?;
            std::fs::write(&out, buf).map_err(|e| e.to_string())?;
        }
    }
    validate_package_layout(tmp, &kind)?;
    let manifest_text = std::fs::read_to_string(tmp.join("manifest.json"))
        .map_err(|_| "package missing manifest.json".to_string())?;
    let manifest: Value = serde_json::from_str(&manifest_text).map_err(|e| e.to_string())?;
    let mid = if kind == "plugin" {
        manifest["pluginId"].as_str()
    } else {
        manifest["packageId"].as_str()
    };
    if mid != Some(slug.as_str())
        || manifest["version"].as_str() != Some(version.as_str())
        || manifest["kind"].as_str() != Some(kind.as_str())
    {
        return Err("filename and manifest id/version/kind mismatch (7.3)".into());
    }
    let sha = content_sha256(tmp)?;
    let m = validate_manifest(&manifest, &sha)?;
    reg.install(tmp, &m)
}

fn copy_tree(src: &Path, dest: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let from = entry.path();
        let to = dest.join(entry.file_name());
        if from.is_dir() {
            copy_tree(&from, &to)?;
        } else {
            std::fs::copy(&from, &to).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}