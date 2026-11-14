//! 主机 API（§4.6）：插件唯一的数据通道。插件不得直接 fetch 服务器、
//! 不得直接打开内核数据库、不得绕过本层（ADR-1/§8.5）。

use crate::state::KernelState;
use serde_json::{json, Value};
use std::sync::Arc;

pub struct HostApi {
    pub state: Arc<KernelState>,
}

impl HostApi {
    pub fn new(state: Arc<KernelState>) -> Self {
        Self { state }
    }

    /// data.query(entity, filter)：只读本地镜像；filter 为字段等值匹配。
    pub fn data_query(&self, entity: &str, filter: &Value) -> Result<Vec<Value>, String> {
        if !sched_core::types::SYNC_WHITELIST.contains(&entity) {
            return Err(format!("entity not queryable: {entity}"));
        }
        let rows = self.state.engine.lock().unwrap().mirror().query(entity)?;
        Ok(rows
            .into_iter()
            .filter(|row| match filter.as_object() {
                Some(f) if !f.is_empty() => f.iter().all(|(k, v)| row.get(k) == Some(v)),
                _ => true,
            })
            .collect())
    }

    /// data.write(request)：在线直连服务器，自动幂等键（§5.4）。
    /// 返回 {status, body}；409 等以正常返回上抛，调用方重拉重放（§5.7）。
    ///
    /// A-4：2xx 成功后立即拉一轮增量并广播变更实体，界面 1 tick 内重渲染；
    /// 传输失败原样 `Err`，由调用方按"未送达"提示（不能假装已保存）。
    pub fn data_write(&self, method: &str, path: &str, body: &Value) -> Result<Value, String> {
        let resp = {
            let session = self.state.session.lock().unwrap();
            match method.to_uppercase().as_str() {
                "POST" => session.write(path, body)?,
                "PUT" => session.put(path, body)?,
                "PATCH" => session.patch(path, body)?,
                "DELETE" => session.delete(path)?,
                _ => return Err(format!("unsupported write method: {method}")),
            }
        };
        if (200..300).contains(&resp.status) {
            // 写成功 → 立刻把服务器结果拉进镜像（幂等，重复拉取无副作用）。
            self.state.poll_now();
        }
        Ok(json!({ "status": resp.status, "body": resp.body }))
    }


    /// data.store(namespace)：插件私有 KV；namespace 必须等于 pluginId（§8.2）。
    ///
    /// C-2：按用户名分区 `{data_dir}/plugin-data/{pluginId}/users/{user}/store.json`。
    /// 3.0.0 是一台电脑多人用（同学借用管理员电脑建号/查课表），共用一份 store.json
    /// 会把上一个账号的向导进度、用户名、scheduleId 泄漏给下一个账号。
    /// 未登录时落到 `users/_anonymous/`，不阻塞首启引导（此时还没有账号可归属）。
    /// CR-12：每插件互斥 + 临时文件原子 rename；损坏 JSON 先备份再报错，不静默当空。
    pub fn data_store_set(&self, plugin_id: &str, key: &str, value: &Value) -> Result<(), String> {
        validate_plugin_id(plugin_id)?;
        let lock = self.state.store_lock(plugin_id);
        let _guard = lock.lock().unwrap();
        let path = self.store_path(plugin_id)?;
        let dir = path.parent().ok_or_else(|| "plugin store path has no parent".to_string())?;
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let mut map = read_store(&path)?;
        map.insert(key.to_string(), value.clone());
        let tmp = dir.join(format!("store.json.tmp-{}", uuid::Uuid::new_v4()));
        write_atomic(&tmp, &path, Value::Object(map).to_string().as_bytes())?;
        Ok(())
    }

    pub fn data_store_get(&self, plugin_id: &str, key: &str) -> Result<Option<Value>, String> {
        validate_plugin_id(plugin_id)?;
        let lock = self.state.store_lock(plugin_id);
        let _guard = lock.lock().unwrap();
        let path = self.store_path(plugin_id)?;
        let map = read_store(&path)?;
        Ok(map.get(key).cloned())
    }

    /// C-2：当前账号在插件私有存储里的落点；首次访问时顺带迁移旧版共用文件。
    fn store_path(&self, plugin_id: &str) -> Result<std::path::PathBuf, String> {
        let root = self
            .state
            .config
            .resolve(&self.state.data_dir, "pluginData")?
            .join(plugin_id);
        let username = self.current_username();
        migrate_legacy_store(&root, &username)?;
        Ok(root.join("users").join(partition_of(&username)).join("store.json"))
    }

    /// 当前登录用户名（未登录时为空串 → 落到 `_anonymous` 分区）。
    fn current_username(&self) -> String {
        self.state
            .session
            .lock()
            .unwrap()
            .current_user()
            .and_then(|u| u.get("username"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    }


    /// sync.status()：连接状态与数据截止时间（§5.3 界面显示）。
    pub fn sync_status(&self) -> Value {
        let engine = self.state.engine.lock().unwrap();
        json!({
            "status": format!("{:?}", engine.status()),
            "lastSyncAt": engine.last_sync_at(),
            "cursor": engine.mirror().cursor().unwrap_or(0),
        })
    }

    /// sync.onSync(callback)：同步完成事件，携带本轮变更实体清单（§4.6）。
    pub fn sync_on_sync(&self, cb: crate::state::SyncCallback) {
        self.state.on_sync(cb);
    }

    /// session.current()：当前登录用户（无 password_hash）。
    pub fn session_current(&self) -> Option<Value> {
        self.state.session.lock().unwrap().current_user().cloned()
    }

    /// algorithms.invoke(name, input)：跨插件算法契约调用（§8.3）；
    /// 缺失返回 Err，调用方必须降级，禁止崩溃。
    pub fn algorithms_invoke(&self, name: &str, input: &Value) -> Result<Value, String> {
        let reg = self.state.algorithms.lock().unwrap();
        match reg.get(name) {
            Some(f) => f(input),
            None => Err(format!("algorithm not available: {name} (degrade per 8.3)")),
        }
    }

    pub fn algorithms_register(&self, name: &str, f: crate::state::AlgorithmFn) {
        self.state
            .algorithms
            .lock()
            .unwrap()
            .insert(name.to_string(), f);
    }

    /// platform.capabilities()：平台能力清单 + 可用主机 API 分组（ADR-11/§8.3）。
    pub fn platform_capabilities(&self) -> Value {
        let c = self.state.platform.capabilities();
        json!({
            "kernelVersion": sched_core::version::KERNEL_VERSION,
            "canAutostart": c.can_autostart,
            "canServerMode": c.can_server_mode,
            "canFilePicker": c.can_file_picker,
            "canCustomDataDir": c.can_custom_data_dir,
            "hostApi": [
                "data.query", "data.write", "data.store",
                "sync.onSync", "sync.status", "session.current",
                "algorithms.invoke", "ui.dialog", "ui.toast", "ui.states",
                "platform.capabilities", "plugin.manage"
            ],
        })
    }

    /// ui.*：空/加载/失败/无权限四态组件契约（§8.4），渲染由前端实现。
    pub fn ui_states(&self) -> Value {
        json!(["empty", "loading", "error", "forbidden"])
    }
}

/// C-2：用户名 → 目录名。保留安全字符，对其余字符做可逆的 hex 编码，
/// 避免中文/空格/斜杠造成路径穿越或不同用户名落到同一目录。
pub fn partition_of(username: &str) -> String {
    let trimmed = username.trim();
    if trimmed.is_empty() {
        return "_anonymous".to_string();
    }
    let mut out = String::new();
    for ch in trimmed.chars() {
        if ch.is_ascii_alphanumeric() || ch == '.' || ch == '_' || ch == '-' {
            out.push(ch);
        } else {
            let mut buf = [0u8; 4];
            for byte in ch.encode_utf8(&mut buf).bytes() {
                out.push_str(&format!("%{byte:02X}"));
            }
        }
    }
    // 防止 "." / ".." 之类的路径段。
    if out == "." || out == ".." {
        return format!("_legacy-{out}");
    }
    out
}

/// C-2：旧版共用 `store.json` 的归属判定。
///
/// 旧文件是 `{key: value}` 的 KV 表（如 `{"wizard":{"server":{"username":"alice"}}}`），
/// 用户名不在顶层，因此这里递归找第一个非空 `username`；找不到才判为无法归属。
pub fn legacy_owner(store: &Value) -> Option<String> {
    fn find(value: &Value, depth: usize) -> Option<String> {
        if depth > 5 {
            return None;
        }
        match value {
            Value::Object(map) => {
                if let Some(name) = map.get("username").and_then(Value::as_str) {
                    if !name.trim().is_empty() {
                        return Some(name.trim().to_string());
                    }
                }
                for (_, child) in map {
                    if let Some(found) = find(child, depth + 1) {
                        return Some(found);
                    }
                }
                None
            }
            Value::Array(items) => items.iter().find_map(|item| find(item, depth + 1)),
            _ => None,
        }
    }
    find(store, 0)
}

/// C-2：首次访问时把旧版共用文件迁到分区目录。
///
/// 规则（§10 风险与回退）：判得出归属就放该账号；判不出放 `users/_legacy/`；
/// 原文件改名成 `store.legacy.bak` **不删除**，判错也能人工找回。
pub fn migrate_legacy_store(root: &std::path::Path, username: &str) -> Result<(), String> {
    let legacy = root.join("store.json");
    if !legacy.exists() {
        return Ok(());
    }
    let users_dir = root.join("users");
    let text = std::fs::read_to_string(&legacy).map_err(|e| format!("read legacy store: {e}"))?;
    let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let owner = legacy_owner(&parsed).unwrap_or_else(|| "_legacy".to_string());
    // 归属与当前账号不一致时仍迁到归属账号名下（数据跟着人走，不跟着当前登录者走）。
    let target_dir = users_dir.join(partition_of(&owner));
    std::fs::create_dir_all(&target_dir).map_err(|e| format!("create {}: {e}", target_dir.display()))?;
    let target = target_dir.join("store.json");
    if !target.exists() {
        std::fs::write(&target, text.as_bytes())
            .map_err(|e| format!("write {}: {e}", target.display()))?;
    }
    let backup = root.join("store.legacy.bak");
    std::fs::rename(&legacy, &backup).map_err(|e| format!("archive legacy store: {e}"))?;
    tracing::info!(owner = %owner, current = %username, "plugin store migrated to per-user partition");
    Ok(())
}

/// §8.2：pluginId 为 slug（小写字母、数字、中划线）。
pub fn validate_plugin_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return Err(format!("invalid pluginId slug: {id}"));
    }
    Ok(())
}

/// 读插件 KV；文件不存在视为空表，JSON 损坏则备份后报错（CR-12）。
fn read_store(path: &std::path::Path) -> Result<serde_json::Map<String, Value>, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.as_object().cloned())
            .ok_or_else(|| {
                backup_corrupt(path);
                format!("plugin store corrupt: {} (backed up)", path.display())
            }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
        Err(e) => Err(format!("read plugin store {}: {e}", path.display())),
    }
}

fn backup_corrupt(path: &std::path::Path) {
    let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%S");
    let backup = path.with_extension(format!("corrupt-{stamp}"));
    let _ = std::fs::rename(path, backup);
}

/// 临时文件写完并 sync 后原子 rename（Windows 上 MoveFileEx 覆盖同名文件）。
fn write_atomic(tmp: &std::path::Path, dest: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut file = std::fs::File::create(tmp).map_err(|e| format!("create {}: {e}", tmp.display()))?;
    file.write_all(bytes).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    file.sync_all().map_err(|e| format!("sync {}: {e}", tmp.display()))?;
    drop(file);
    if let Err(e) = std::fs::rename(tmp, dest) {
        let _ = std::fs::remove_file(tmp);
        return Err(format!("commit plugin store {}: {e}", dest.display()));
    }
    Ok(())
}