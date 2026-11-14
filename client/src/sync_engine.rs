//! SPEC-3.0 §5.2 / §5.3 / §5.6 / §5.7 + ADR-6 —— 同步引擎（壳层编排）。
//!
//! 分工：[`crate::mirror::Mirror`] 只管存储与幂等应用（子A），[`crate::http::PinnedClient`]
//! 只管钉扎 TLS 传输（ADR-13）；本模块把两者串成同步链路（子B）：
//!
//! - **握手**（§5.2）：`GET /api/v1/hello`（免认证），用 core 常量 `SCHEMA_VERSION`
//!   对服务器声明的 `[schemaMin, schemaMax]` 区间做强制校验。区间外 →
//!   `ConnectionStatus::SchemaMismatch` 且此后 `poll_once` / `full_resync` / `reconcile`
//!   一律拒绝执行（§5.2"禁止读写"），提示文案指向"获取新包"。
//! - **增量拉取**（§5.3）：`GET /api/v1/sync?since={持久化游标}&limit=500&includeDrafts=1`。
//!   顺序固定为 *应用整批 → 推进游标 → 写连接元数据*：**只有应用成功游标才前进**，
//!   任何一步失败都上抛 `Err` 且游标留在原位（§5.3/§5.7 崩溃重放的前提）。
//!   空批（服务器只回 `cursor` + `hasMore:false`）按"应用 0 条"正常处理。
//! - **传输失败**：`HttpError`（含指纹不符的 `Tls`）→ `status = Disconnected`、
//!   `Err` 上抛、游标与镜像数据不动；镜像此后仍可直接读（§5.7 断网读缓存）。
//! - **重新同步**（§5.6）：`reset()` 丢弃本地镜像 + 游标归零，自 `since=0`
//!   循环拉取直到 `hasMore == false`。
//! - **对账**（§5.6 + ADR-MAIN-28 口径）：`GET /api/v1/sync/stats` 与 `mirror.stats()`
//!   逐实体比较。课表族（`SCHEDULE_FAMILY`）允许"本地 ≥ 远程"——本人草稿经
//!   `includeDrafts=1` 进入镜像，而服务器公共口径不计草稿；其余实体严格相等。
//!   `local < remote` 即缺数据，上层据此提示"重新同步"。
//! - **节奏**（§5.3）：[`polling_interval`] 给出活跃 30s / 闲置 120s。定时器接线、
//!   活跃判定属壳层 main/UI（本单元只提供原语）。
//!
//! 服务器是数据唯一权威（ADR-6）：本模块从不本地生成或修改业务数据，只做拉取与落地。
//!
//! 两处 spec 未逐条覆盖、本模块的选择（已回传主 Agent）：
//! 1. **非 2xx 响应**（401 会话失效、5xx 等）与传输失败同等处理：`Disconnected` +
//!    `Err` + 游标不动。spec 只写了"连接失败由用户手动重试"，未区分 HTTP 状态码，
//!    而游标不前进是唯一安全方向。
//! 2. **`apply_changes` 失败**（批次形状不合法/本地库损坏）不改 `status`：
//!    链路是通的，问题在数据；把状态翻成 Disconnected 会误导用户去"重试连接"。

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use chrono::{SecondsFormat, Utc};
use serde_json::{json, Value};

use sched_core::types::SCHEMA_VERSION;

use crate::http::PinnedClient;
use crate::mirror::Mirror;

/// §5.1 同步白名单（与镜像、服务器同一权威来源，对账遍历用）。
pub use crate::mirror::SYNC_WHITELIST;

/// §5.3 单批上限（与服务器 `MAX_LIMIT` 同值，超出由服务器分页）。
pub const POLL_LIMIT: i64 = 500;

/// §5.3 界面活跃时的轮询间隔。
pub const POLL_ACTIVE: Duration = Duration::from_secs(30);

/// §5.3 界面闲置时的轮询间隔。
pub const POLL_IDLE: Duration = Duration::from_secs(120);

/// ADR-MAIN-28 课表族：对账走"本地 ≥ 远程"口径的实体（§5.5 草稿因人而异，
/// 服务器 `/sync/stats` 只计非草稿，客户端镜像含本人草稿）。
pub const SCHEDULE_FAMILY: &[&str] = &[
    "schedules",
    "schedule_entries",
    "schedule_entry_weeks",
    "schedule_entry_identities",
];

/// §5.6 全量重拉的分页保护上限（10000 批 = 500 万条变更；防御畸形服务器）。
const MAX_RESYNC_ROUNDS: usize = 10_000;

/// §5.3 轮询节奏：界面活跃每 30 秒，闲置每 120 秒。
pub fn polling_interval(active: bool) -> Duration {
    if active {
        POLL_ACTIVE
    } else {
        POLL_IDLE
    }
}

/// §5.2 握手兼容判定：客户端 `SCHEMA_VERSION` 必须落在服务器声明区间内。
/// 纯函数，便于脱离网络单测。
pub fn schema_supported(schema_min: i64, schema_max: i64) -> bool {
    SCHEMA_VERSION >= schema_min && SCHEMA_VERSION <= schema_max
}

/// 一轮拉取的结果（游标为该轮结束后的持久化游标）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncOutcome {
    /// 本轮实际送入镜像的变更条数（空批为 0）。
    pub applied: usize,
    /// 应用成功后的游标（§5.3：仅应用成功才前进）。
    pub cursor: i64,
    /// 服务器是否还有后续批次（`hasMore`）。
    pub has_more: bool,
    /// 本轮变更实体清单（去重排序，供 sync.onSync 回调，§4.6）。
    pub entities: Vec<String>,
}

/// §5.3 "界面明确显示连接状态"。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnectionStatus {
    /// 最近一次同步成功。
    Connected,
    /// 传输失败/HTTP 错误/尚未成功连接过：读走本地缓存，写禁止。
    Disconnected,
    /// §5.2 schema 不兼容：禁止读写镜像，提示获取新包。
    SchemaMismatch,
}

/// 同步引擎：本地镜像 + 钉扎 TLS 客户端 + 连接状态。
pub struct SyncEngine {
    mirror: Mirror,
    base_url: String,
    fingerprint: String,
    /// 钉扎客户端惰性构建（`new` 签名不返回 `Result`，指纹 hex 非法等配置错误
    /// 在首次网络调用时以 `Err` 呈现，并缓存供后续调用给出同一原因）。
    client: OnceLock<Result<Arc<PinnedClient>, String>>,
    status: ConnectionStatus,
    last_sync_at: Option<String>,
}

impl SyncEngine {
    /// 用已有镜像、服务器地址与证书指纹（hex SHA-256）构造引擎。
    /// 初始状态 `Disconnected`（§5.3 连接失败由用户手动重试，不自动乐观）；
    /// 数据截止时间从镜像 `sync_state` 恢复，重启后断网仍可显示。
    pub fn new(mirror: Mirror, base_url: &str, fingerprint: &str) -> Self {
        let last_sync_at = mirror
            .sync_meta()
            .ok()
            .and_then(|m| m.get("last_sync_at").and_then(Value::as_str).map(str::to_string));
        Self {
            mirror,
            base_url: base_url.trim_end_matches('/').to_string(),
            fingerprint: fingerprint.trim().to_string(),
            client: OnceLock::new(),
            status: ConnectionStatus::Disconnected,
            last_sync_at,
        }
    }

    /// A-2：配置变更后运行时重绑（不重启即可用新地址握手/同步）。
    /// 惰性客户端丢弃重建，连接状态回到 `Disconnected`，下一 tick 重新握手。
    pub fn rebind(&mut self, base_url: &str, fingerprint: &str) {
        self.base_url = base_url.trim_end_matches('/').to_string();
        self.fingerprint = fingerprint.trim().to_string();
        self.client = OnceLock::new();
        self.status = ConnectionStatus::Disconnected;
    }

    /// §5.2 握手：读服务器版本与 schema 区间，客户端强制校验兼容性。
    /// 免认证；成功返回 `hello` 原文（`serverVersion` / `schemaMin` / `schemaMax` /
    /// `devGuideVersion` / `pluginGuideVersion` / `serverTime`）并置 `Connected`；
    /// 传输或状态码失败置 `Disconnected`；区间外置 `SchemaMismatch` 并 `Err`——
    /// 此后所有读写路径被拒绝。握手本身不读写镜像。
    pub fn handshake(&mut self) -> Result<Value, String> {
        let body = self.get_json("/api/v1/hello", None, "handshake")?;
        let schema_min = response_int(&body, "schemaMin", "handshake")?;
        let schema_max = response_int(&body, "schemaMax", "handshake")?;
        if !schema_supported(schema_min, schema_max) {
            self.status = ConnectionStatus::SchemaMismatch;
            return Err(format!(
                "§5.2 schema 不兼容：客户端 SCHEMA_VERSION={SCHEMA_VERSION}，服务器区间 [{schema_min}, {schema_max}]；系统版本过旧/过新，请去群里获取新包"
            ));
        }
        self.status = ConnectionStatus::Connected;
        Ok(body)
    }

    /// §5.3 单轮增量拉取：`since` 取当前持久化游标（首次即 0 → 全量拉取）。
    ///
    /// 失败模式（全部保持游标不动）：传输/HTTP 错误 → `Disconnected`；
    /// 响应形状不合法或整批应用失败 → `Err`（状态不变，见模块头说明 2）。
    pub fn poll_once(&mut self, cookie: &str) -> Result<SyncOutcome, String> {
        self.assert_schema_allowed()?;
        let since = self.mirror.cursor()?;
        let (changes, server_cursor, has_more) = self.fetch_page(since, cookie, "sync")?;
        let mut outcome = self.apply_page(&changes, server_cursor)?;
        outcome.has_more = has_more;
        Ok(outcome)
    }

    /// 拉一页并校验响应形状；不碰镜像（`full_resync` 靠它先验证首屏再清库）。
    fn fetch_page(
        &mut self,
        since: i64,
        cookie: &str,
        phase: &str,
    ) -> Result<(Vec<Value>, i64, bool), String> {
        let path = format!(
            "/api/v1/sync?since={since}&limit={POLL_LIMIT}&includeDrafts=1"
        );
        let body = self.get_json(&path, Some(cookie), phase)?;

        // §5.3 无变更时响应只含 cursor 与 hasMore:false，changes 键缺席即为空批。
        let changes = match body.get("changes") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(arr)) => arr.clone(),
            Some(other) => return Err(format!("{phase}: \"changes\" must be an array, got {other}")),
        };
        let server_cursor = response_int(&body, "cursor", phase)?;
        let has_more = body
            .get("hasMore")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        Ok((changes, server_cursor, has_more))
    }

    /// 应用一页并持久化游标/元数据；失败上抛且游标不动。
    fn apply_page(&mut self, changes: &[Value], server_cursor: i64) -> Result<SyncOutcome, String> {
        let since = self.mirror.cursor()?;
        // 先整批应用（Mirror 保证单事务原子、幂等），失败即上抛且不碰游标。
        self.mirror
            .apply_changes(changes)
            .map_err(|e| format!("sync: apply failed, cursor stays at {since}: {e}"))?;
        // 应用成功才持久化游标（Mirror 内部保证只前进不回退）。
        self.mirror.set_cursor(server_cursor)?;

        let now = now_utc();
        self.mirror
            .set_sync_meta(&self.base_url, &self.fingerprint, &now)?;
        self.last_sync_at = Some(now);
        self.status = ConnectionStatus::Connected;

        let mut entities: Vec<String> = changes
            .iter()
            .filter_map(|c| c.get("entity").and_then(Value::as_str).map(String::from))
            .collect();
        entities.sort();
        entities.dedup();
        Ok(SyncOutcome {
            applied: changes.len(),
            cursor: self.mirror.cursor()?,
            has_more: false,
            entities,
        })
    }

    /// §5.6 "重新同步"：丢弃本地镜像、游标归零、自 `since=0` 全量重拉至
    /// `hasMore == false`。返回累计应用条数与最终游标。
    ///
    /// CR-04：先完成认证与首屏拉取，成功后才 `reset()`；401/断网/5xx/首屏畸形
    /// 一律保持旧镜像、游标与可读性。中途某批失败时游标停在最后成功位置，
    /// 重跑 `full_resync` 或 `poll_once` 都会从该处继续（§5.7 幂等重放）。
    pub fn full_resync(&mut self, cookie: &str) -> Result<SyncOutcome, String> {
        self.assert_schema_allowed()?;
        let (first_changes, first_cursor, first_more) =
            self.fetch_page(0, cookie, "full_resync")?;

        self.mirror.reset()?;
        let mut applied_total = 0usize;
        let mut all_entities: Vec<String> = Vec::new();
        let first = self.apply_page(&first_changes, first_cursor)?;
        applied_total += first.applied;
        all_entities.extend(first.entities.iter().cloned());
        let mut cursor = first.cursor;
        let mut has_more = first_more;
        let mut rounds = 1usize;

        while has_more {
            if rounds >= MAX_RESYNC_ROUNDS {
                return Err(format!(
                    "full_resync: exceeded {MAX_RESYNC_ROUNDS} pages without hasMore=false (cursor={cursor})"
                ));
            }
            let (changes, next_cursor, next_more) =
                self.fetch_page(cursor, cookie, "full_resync")?;
            if changes.is_empty() && next_cursor <= cursor {
                return Err(format!(
                    "full_resync: server reported hasMore at cursor {cursor} without progress"
                ));
            }
            let page = self.apply_page(&changes, next_cursor)?;
            applied_total += page.applied;
            all_entities.extend(page.entities.iter().cloned());
            cursor = page.cursor;
            has_more = next_more;
            rounds += 1;
        }

        all_entities.sort();
        all_entities.dedup();
        Ok(SyncOutcome {
            applied: applied_total,
            cursor,
            has_more: false,
            entities: all_entities,
        })
    }

    /// §5.6 每日首次启动的一致性校验：`GET /api/v1/sync/stats` 与本地行数对账。
    ///
    /// 返回 `{entity: {local, remote, ok}}`，逐白名单实体一条（ADR-MAIN-28 口径）：
    /// - [`SCHEDULE_FAMILY`]：`local >= remote` 即 ok（本人草稿使本地偏多）；
    ///   `local < remote` 说明本地缺数据，上层提示"重新同步"；
    /// - 其余实体：`local == remote` 才 ok。
    ///
    /// 只读，不修改镜像；`ok` 全为 true 时上层无需动作。
    pub fn reconcile(&mut self, cookie: &str) -> Result<Value, String> {
        self.assert_schema_allowed()?;
        let remote = self.get_json("/api/v1/sync/stats", Some(cookie), "reconcile")?;
        let local = self.mirror.stats()?;
        Ok(reconcile_stats(&local, &remote))
    }

    /// 当前连接状态（§5.3 界面显示）。
    pub fn status(&self) -> ConnectionStatus {
        self.status
    }

    /// 最近一次成功同步的数据截止时间（ISO 8601 UTC；从未同步过为 `None`）。
    /// §5.7 断网时界面据此标注"缓存数据截止时间"。
    pub fn last_sync_at(&self) -> Option<&str> {
        self.last_sync_at.as_deref()
    }

    /// 本地镜像只读访问：断网读缓存走这里（§5.7）。
    pub fn mirror(&self) -> &Mirror {
        &self.mirror
    }

    /// 本地镜像可变访问：壳层写入前须自行确认在线（§11.3 写操作必须在线）。
    pub fn mirror_mut(&mut self) -> &mut Mirror {
        &mut self.mirror
    }

    /// §5.2：schema 不兼容时禁止任何读写路径。
    fn assert_schema_allowed(&self) -> Result<(), String> {
        if self.status == ConnectionStatus::SchemaMismatch {
            return Err(
                "§5.2 schema 不兼容，禁止读写本地镜像：请握手成功后再同步（系统版本过旧/过新，请去群里获取新包）"
                    .to_string(),
            );
        }
        Ok(())
    }

    fn client(&self) -> Result<Arc<PinnedClient>, String> {
        let slot = self
            .client
            .get_or_init(|| PinnedClient::new(&self.base_url, &self.fingerprint).map(Arc::new).map_err(|e| e.to_string()));
        slot.clone()
            .map_err(|e| format!("pinned client unavailable (fingerprint {:?}): {e}", self.fingerprint))
    }

    /// 一次 GET，返回 2xx 响应体。失败统一置 `Disconnected`（§5.3 手动重试语义）。
    fn get_json(&mut self, path: &str, cookie: Option<&str>, phase: &str) -> Result<Value, String> {
        let client = match self.client() {
            Ok(c) => c,
            Err(e) => {
                self.status = ConnectionStatus::Disconnected;
                return Err(format!("{phase}: {e}"));
            }
        };
        let resp = match client.get(path, cookie) {
            Ok(r) => r,
            Err(e) => {
                // 含 HttpError::Tls（ADR-13 指纹不符）与 HttpError::Transport（断网）。
                self.status = ConnectionStatus::Disconnected;
                return Err(format!("{phase}: {e}"));
            }
        };
        if !(200..300).contains(&resp.status) {
            self.status = ConnectionStatus::Disconnected;
            return Err(format!("{phase}: http {} at {path}: {}", resp.status, resp.body));
        }
        Ok(resp.body)
    }
}

/// 对账纯函数：两侧行数 map → `{entity:{local,remote,ok}}`。
///
/// 键顺序与 [`SYNC_WHITELIST`] 一致；白名单外实体不参与（服务器也不上报）。
/// 某侧缺键按 0 计（`Mirror::stats` 恒含全部白名单键，服务器 `STATS` 同理，
/// 缺键只可能是版本不一致，保守地按 0 处理即可暴露为不等）。
pub fn reconcile_stats(local: &Value, remote: &Value) -> Value {
    let count = |v: &Value, entity: &str| -> i64 {
        v.get(entity).and_then(Value::as_i64).unwrap_or(0)
    };
    let mut out = serde_json::Map::new();
    for entity in SYNC_WHITELIST {
        let l = count(local, entity);
        let r = count(remote, entity);
        let ok = if SCHEDULE_FAMILY.contains(entity) {
            l >= r
        } else {
            l == r
        };
        out.insert(
            (*entity).to_string(),
            json!({ "local": l, "remote": r, "ok": ok }),
        );
    }
    Value::Object(out)
}

fn response_int(body: &Value, key: &str, phase: &str) -> Result<i64, String> {
    body.get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| format!("{phase}: response field {key:?} missing or not an integer, got {body}"))
}

/// §5.3 / §4.2 `last_sync_at` 文本：ISO 8601 UTC 秒级（与服务器 `now_utc` 同格式）。
fn now_utc() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}
