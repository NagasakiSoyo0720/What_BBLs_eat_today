//! SPEC-3.0 §5.3 / §5.6 + §4.2 客户端本地表 —— 本地镜像（客户端缓存）。
//!
//! 定位：镜像只是缓存，服务器永远正确（§5.6）。本模块只负责**存储与幂等应用**，
//! 不负责握手、轮询与游标编排（子B `sync_engine`）：调用方拉到一批 change_log 后
//! [`Mirror::apply_changes`]，**应用成功**才 [`Mirror::set_cursor`]（§5.3）。
//! 本模块保证 `apply_changes` 单事务全批原子、`set_cursor` 单语句原子，故中途失败
//! 游标绝不前进。
//!
//! 存储形态（ADR-MAIN-27）：通用 KV 表 `mirror_rows(entity, id, payload)`，
//! payload 为整行 JSON **原文文本**——未知字段因此原样保留（ADR-7 只在读取方忽略），
//! 镜像层不做任何字段裁剪或类型化。
//!
//! 键规则（ADR-MAIN-27）：`id` 取 change_log 的 `entityId`；唯一例外
//! `schedule_entry_weeks` 用 `"{entityId}:{week_no}"`，`week_no` 取自 payload
//! （同一 entry 的多周行共享 entityId，不复合会互相覆盖）。
//!
//! 白名单（§5.1）：白名单外实体的变更**忽略且不报错**——服务器虽已在 `/sync`
//! 侧过滤，客户端独立复校一次（纵深防御，且 spec 明确要求）。
//! 注：此常量与 `server::routes::sync::SYNC_WHITELIST` 有意重复。二者都是纯数据，
//! 按分层规则本应下沉到 core（core 无 IO 可容纳常量表），但本任务文件边界不含 core，
//! 已回传主 Agent 决定是否统一。
//!
//! 游标回退策略（spec 未明说，本模块的选择并已回传主 Agent）：**静默忽略**，
//! 返回 `Ok`。理由是 §5.3 的不变式只有"游标不回退"，前进/不变即可；报错会让
//! 子B 的轮询循环在一次可忽略的乱序响应上失败，收益为零。

use std::path::Path;

use rusqlite::{params, Connection};
use serde_json::{json, Value};

/// §5.1 同步白名单：仅此列表内实体的变更进入镜像（与服务器 `/sync` 过滤同源）。
pub const SYNC_WHITELIST: &[&str] = &[
    "users",
    "time_configs",
    "time_slots",
    "schedules",
    "schedule_entries",
    "schedule_entry_weeks",
    "schedule_entry_identities",
    "reflections",
    "schedule_messages",
    "update_proposals",
    "proposal_electorate",
    "votes",
    "vote_events",
];

/// §5.5 需要复合键的实体（同一 entityId 对应多行）。
const COMPOSITE_KEY_ENTITY: &str = "schedule_entry_weeks";

/// §4.2 客户端本地表：镜像 KV 表 + sync_state 单行表。
const CREATE_SQL: &str = "
CREATE TABLE IF NOT EXISTS mirror_rows (
  entity  TEXT NOT NULL,
  id      TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (entity, id)
);
CREATE TABLE IF NOT EXISTS sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cursor INTEGER NOT NULL DEFAULT 0,
  server_url TEXT NOT NULL DEFAULT '',
  last_sync_at TEXT,
  cert_fingerprint TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO sync_state (id, cursor) VALUES (1, 0);
";

/// 本地镜像存储（ADR-MAIN-27）。壳层类型：持有 SQLite 连接，允许 IO。
pub struct Mirror {
    conn: Connection,
}

impl Mirror {
    /// 打开（或创建）文件库镜像：建表 + WAL。父目录不存在时创建。
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("create dir {}: {e}", parent.display()))?;
            }
        }
        let conn = Connection::open(path).map_err(|e| format!("open mirror db {}: {e}", path.display()))?;
        init(conn)
    }

    /// 内存库镜像（测试用）。表结构与应用语义与文件库完全一致。
    pub fn open_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| format!("open memory mirror: {e}"))?;
        init(conn)
    }

    /// §5.3 应用一批 `/sync` 变更，**单事务全批原子**。
    ///
    /// `changes` 元素形状（`/sync` 响应 `changes[]`）：
    /// `{seq, entity, entityId, op, payload, createdAt}`。
    /// - `op == "upsert"` → `INSERT OR REPLACE`（按主键覆盖，重放幂等）
    /// - `op == "delete"` → 按键删除；行不存在为 no-op（幂等）
    /// - 白名单外 `entity` → 跳过该条，不报错
    ///
    /// 任一元素形状不合法（缺 `entity`/`entityId`/`op`、`op` 非 upsert/delete、
    /// upsert 缺 `payload`）或写库出错 → 整批回滚并返回 `Err`；调用方据此**不推进游标**。
    /// 校验在任何写入之前完成，故失败批次不留半成品。
    pub fn apply_changes(&mut self, changes: &[Value]) -> Result<(), String> {
        // 第一阶段：纯校验 + 键推导，不碰数据库（坏批次零写入）。
        let mut prepared: Vec<Op> = Vec::with_capacity(changes.len());
        for (idx, c) in changes.iter().enumerate() {
            prepared.push(parse_change(c).map_err(|e| describe(idx, c, e))?);
        }

        // 第二阶段：单事务应用；任何错误经 Transaction::drop 自动回滚。
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("begin mirror tx: {e}"))?;
        for op in &prepared {
            match op {
                Op::Upsert { entity, id, payload } => {
                    tx.execute(
                        "INSERT OR REPLACE INTO mirror_rows (entity, id, payload) VALUES (?1, ?2, ?3)",
                        params![entity, id, payload],
                    )
                    .map_err(|e| format!("apply upsert {entity}/{id}: {e}"))?;
                }
                Op::Delete { entity, id } => {
                    tx.execute("DELETE FROM mirror_rows WHERE entity = ?1 AND id = ?2", params![entity, id])
                        .map_err(|e| format!("apply delete {entity}/{id}: {e}"))?;
                }
                Op::Ignore => {}
            }
        }
        tx.commit().map_err(|e| format!("commit mirror tx: {e}"))?;
        Ok(())
    }

    /// 当前持久化游标（sync_state.cursor）。
    pub fn cursor(&self) -> Result<i64, String> {
        self.conn
            .query_row("SELECT cursor FROM sync_state WHERE id = 1", [], |r| r.get::<_, i64>(0))
            .map_err(|e| format!("read cursor: {e}"))
    }

    /// 持久化游标，**仅前进不回退**：`cursor <= 现值` 的请求被静默忽略并返回 `Ok`
    /// （策略选择见模块头注释）。单语句原子。
    pub fn set_cursor(&mut self, cursor: i64) -> Result<(), String> {
        if cursor < 0 {
            return Err(format!("cursor must be non-negative, got {cursor}"));
        }
        self.conn
            .execute(
                "INSERT INTO sync_state (id, cursor) VALUES (1, ?1)
                 ON CONFLICT(id) DO UPDATE SET cursor = max(cursor, excluded.cursor)",
                params![cursor],
            )
            .map_err(|e| format!("set cursor: {e}"))?;
        Ok(())
    }

    /// §5.6 重新同步的第一步：丢弃本地镜像全部内容并把游标归零（好让下一轮 since=0 全量重拉）。
    /// `sync_state` 的 server_url / cert_fingerprint / last_sync_at 属于连接配置，保留不动。
    pub fn reset(&mut self) -> Result<(), String> {
        let tx = self.conn.transaction().map_err(|e| format!("begin reset tx: {e}"))?;
        tx.execute("DELETE FROM mirror_rows", [])
            .map_err(|e| format!("clear mirror_rows: {e}"))?;
        tx.execute("UPDATE sync_state SET cursor = 0 WHERE id = 1", [])
            .map_err(|e| format!("reset cursor: {e}"))?;
        tx.commit().map_err(|e| format!("commit reset: {e}"))
    }

    /// 某实体的全部镜像行 payload（`data.query` 本地后端）。按 id 稳定排序。
    /// payload 是入库原文，反序列化失败说明库被外部损坏 → 报错而非静默丢行。
    pub fn query(&self, entity: &str) -> Result<Vec<Value>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, payload FROM mirror_rows WHERE entity = ?1 ORDER BY id")
            .map_err(|e| format!("prepare query {entity}: {e}"))?;
        let rows = stmt
            .query_map(params![entity], |r| {
                let id: String = r.get(0)?;
                let text: String = r.get(1)?;
                Ok((id, text))
            })
            .map_err(|e| format!("query {entity}: {e}"))?;
        let mut out = Vec::new();
        for row in rows {
            let (id, text) = row.map_err(|e| format!("read row {entity}: {e}"))?;
            out.push(serde_json::from_str(&text).map_err(|e| format!("bad payload json {entity}/{id}: {e}"))?);
        }
        Ok(out)
    }

    /// 某实体镜像行数（§5.6 与 `/sync/stats` 对账用）。
    pub fn row_count(&self, entity: &str) -> Result<i64, String> {
        self.conn
            .query_row("SELECT COUNT(*) FROM mirror_rows WHERE entity = ?1", params![entity], |r| r.get::<_, i64>(0))
            .map_err(|e| format!("count {entity}: {e}"))
    }

    /// §5.6 对账快照：白名单每个实体的行数 map（未出现的实体计 0，便于与
    /// `/api/v1/sync/stats` 逐键直接比较）。
    pub fn stats(&self) -> Result<Value, String> {
        let mut map = serde_json::Map::new();
        for entity in SYNC_WHITELIST {
            map.insert((*entity).to_string(), json!(0));
        }
        {
            let mut stmt = self
                .conn
                .prepare("SELECT entity, COUNT(*) FROM mirror_rows GROUP BY entity")
                .map_err(|e| format!("prepare stats: {e}"))?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
                .map_err(|e| format!("query stats: {e}"))?;
            for row in rows {
                let (entity, n) = row.map_err(|e| format!("read stats: {e}"))?;
                map.insert(entity, json!(n));
            }
        }
        Ok(Value::Object(map))
    }

    /// 写 `sync_state` 连接元数据（§4.2）。`last_sync_at` 为 ISO 8601 UTC 文本，
    /// 由调用方（子B）在每次成功同步后传入。
    pub fn set_sync_meta(&mut self, server_url: &str, cert_fingerprint: &str, last_sync_at: &str) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE sync_state SET server_url = ?1, cert_fingerprint = ?2, last_sync_at = ?3 WHERE id = 1",
                params![server_url, cert_fingerprint, last_sync_at],
            )
            .map_err(|e| format!("set sync meta: {e}"))?;
        Ok(())
    }

    /// 读 `sync_state` 整行。键名与 §4.2 列名一致（本地表，非 API 响应，故 snake_case）。
    /// 从未成功同步过时 `last_sync_at` 为 `null`。
    pub fn sync_meta(&self) -> Result<Value, String> {
        self.conn
            .query_row(
                "SELECT cursor, server_url, last_sync_at, cert_fingerprint FROM sync_state WHERE id = 1",
                [],
                |r| {
                    Ok(json!({
                        "cursor": r.get::<_, i64>(0)?,
                        "server_url": r.get::<_, String>(1)?,
                        "last_sync_at": r.get::<_, Option<String>>(2)?,
                        "cert_fingerprint": r.get::<_, String>(3)?,
                    }))
                },
            )
            .map_err(|e| format!("read sync meta: {e}"))
    }
}

fn init(conn: Connection) -> Result<Mirror, String> {
    // WAL 只对文件库生效；内存库 SQLite 直接回 "memory"，不视为错误。
    let _ = conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get::<_, String>(0));
    let _ = conn.execute_batch("PRAGMA synchronous=NORMAL;");
    conn.execute_batch(CREATE_SQL)
        .map_err(|e| format!("migrate mirror schema: {e}"))?;
    Ok(Mirror { conn })
}

/// 已校验、可直接执行的单条变更。
enum Op {
    Upsert { entity: String, id: String, payload: String },
    Delete { entity: String, id: String },
    /// 白名单外实体：忽略（§5.1）。
    Ignore,
}

/// 校验并推导一条 change_log 变更。形状错误在写库前抛出，保证批次"全有或全无"。
fn parse_change(c: &Value) -> Result<Op, String> {
    let entity = c
        .get("entity")
        .and_then(Value::as_str)
        .ok_or("missing/invalid \"entity\" (string)")?;
    if !SYNC_WHITELIST.contains(&entity) {
        return Ok(Op::Ignore);
    }
    let entity_id = c
        .get("entityId")
        .and_then(Value::as_str)
        .ok_or("missing/invalid \"entityId\" (string)")?;
    let op = c.get("op").and_then(Value::as_str).ok_or("missing/invalid \"op\" (string)")?;
    let payload = c.get("payload");
    match op {
        "upsert" => {
            let payload = payload.ok_or("missing \"payload\" for upsert")?;
            Ok(Op::Upsert {
                entity: entity.to_string(),
                id: mirror_key(entity, entity_id, payload),
                payload: payload.to_string(),
            })
        }
        "delete" => Ok(Op::Delete {
            entity: entity.to_string(),
            // delete 的键同样来自 payload（weeks 需 week_no）；payload 缺失时退化为 entityId。
            id: mirror_key(entity, entity_id, payload.unwrap_or(&Value::Null)),
        }),
        other => Err(format!("unknown op {other:?} (expected \"upsert\" or \"delete\")")),
    }
}

/// ADR-MAIN-27 键规则。`week_no` 缺失（外部数据异常）时退化为裸 `entityId`：
/// 宁可保留一行可被后续 upsert 覆盖的记录，也不让整条同步链路因单行异常中断。
fn mirror_key(entity: &str, entity_id: &str, payload: &Value) -> String {
    if entity == COMPOSITE_KEY_ENTITY {
        if let Some(week) = payload.get("week_no").and_then(as_i64_loose) {
            return format!("{entity_id}:{week}");
        }
    }
    entity_id.to_string()
}

fn as_i64_loose(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        Value::String(s) => s.trim().parse::<i64>().ok(),
        _ => None,
    }
}

fn describe(idx: usize, c: &Value, err: String) -> String {
    let seq = c.get("seq").and_then(Value::as_i64);
    match seq {
        Some(s) => format!("change[{idx}] seq={s}: {err}"),
        None => format!("change[{idx}]: {err}"),
    }
}
