//! SPEC-3.0 §5 同步读路径：握手 `/hello`、增量拉取 `/sync`、一致性统计 `/sync/stats`。
//!
//! 服务器是壳：本模块只做"读 change_log + 按可见性过滤 + 极小化响应"，
//! 不含业务规则判定；变更写入由各业务路由在同一事务内调 [`crate::db::append_change_log`]（§5.4）。
//!
//! 口径说明（spec 未逐条覆盖处，已回传主 Agent）：
//! - 草稿可见性按**服务器当前状态**判定（join 父课表的 `status`），而非变更发生时点的快照；
//!   因此草稿课表发布后，其历史上的草稿态变更随之公开，与"公开课表全量可同步"一致。
//! - §5.6 归档点：v1 不实现 change_log 归档，故无 410 路径。
//! - gzip 由 `routes::router` 的全局 `CompressionLayer` 处理，本模块不重复添加。

use std::collections::HashMap;

use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::db;
use crate::error::ApiError;
use crate::state::AppState;

/// §5.1 同步白名单：仅这些实体的变更进入同步响应，其余（sessions、login_events、
/// change_log 本身、插件/UI 等）即使出现在 change_log 也直接忽略。
pub use sched_core::types::SYNC_WHITELIST;

/// §5.5 草稿作用域实体：随所属课表的草稿状态过滤。
const DEFAULT_LIMIT: i64 = 500;
const MAX_LIMIT: i64 = 500;
const MIN_LIMIT: i64 = 1;
/// CR-10：单次请求最多扫描的原始页数（防止全是不可见变更时无限扫描）。
const MAX_SCAN_ROUNDS: usize = 50;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/hello", get(hello))
        .route("/sync", get(sync))
        .route("/sync/stats", get(stats))
}

fn internal<E: std::fmt::Debug>(e: E) -> ApiError {
    tracing::warn!(?e, "sync read path db error");
    ApiError::internal()
}

// ---------------------------------------------------------------------------
// §5.2 握手
// ---------------------------------------------------------------------------

/// 免认证：声明内核版本与 schema 兼容区间，客户端自行强制拒绝区间外版本。
async fn hello() -> Result<Json<Value>, ApiError> {
    Ok(Json(json!({
        "serverVersion": sched_core::version::KERNEL_VERSION,
        "schemaMin": sched_core::version::SCHEMA_MIN,
        "schemaMax": sched_core::version::SCHEMA_MAX,
        "devGuideVersion": sched_core::version::DEV_GUIDE_VERSION,
        "pluginGuideVersion": sched_core::version::PLUGIN_GUIDE_VERSION,
        "serverTime": db::now_utc(),
    })))
}

// ---------------------------------------------------------------------------
// §5.3 拉取 + §5.5 草稿例外
// ---------------------------------------------------------------------------

/// 单条变更的可见性。
enum Visibility {
    Public,
    OwnerOnly(String),
}

fn pstr<'a>(payload: &'a Value, key: &str) -> Option<&'a str> {
    payload.get(key).and_then(Value::as_str)
}

/// 所有者线索：payload 的 owner_id，其次 change_log.actor_id（写入者即课表所有者）。
/// 两者皆缺 → 空串，任何用户都不匹配，变更对所有人隐藏（保守）。
fn owner_hint(payload: &Value, actor: Option<&str>) -> String {
    pstr(payload, "owner_id")
        .or(actor)
        .unwrap_or_default()
        .to_string()
}

fn schedule_status_owner(
    conn: &Connection,
    schedule_id: &str,
) -> Result<Option<(String, String)>, rusqlite::Error> {
    conn.query_row(
        "SELECT status, owner_id FROM schedules WHERE id = ?1",
        rusqlite::params![schedule_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
}

fn entry_parent(conn: &Connection, entry_id: &str) -> Result<Option<(String, String)>, rusqlite::Error> {
    conn.query_row(
        "SELECT s.status, s.owner_id FROM schedule_entries e \
         JOIN schedules s ON s.id = e.schedule_id WHERE e.id = ?1",
        rusqlite::params![entry_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
}

/// 逻辑条目是否已被任一非草稿课表的实体修订引用。
fn identity_has_public_revision(conn: &Connection, identity_id: &str) -> Result<bool, rusqlite::Error> {
    let found: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM schedule_entries e JOIN schedules s ON s.id = e.schedule_id \
             WHERE e.logical_entry_id = ?1 AND s.status <> 'draft' LIMIT 1",
            rusqlite::params![identity_id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(found.is_some())
}

fn identity_owner(conn: &Connection, identity_id: &str, payload: &Value) -> Result<Option<String>, rusqlite::Error> {
    if let Some(o) = conn
        .query_row("SELECT owner_id FROM schedule_entry_identities WHERE id = ?1", rusqlite::params![identity_id], |r| r.get::<_, String>(0))
        .optional()?
    {
        return Ok(Some(o));
    }
    Ok(pstr(payload, "owner_id").map(str::to_string))
}

/// 用户是否已注销（users.revoked = 1）。注销账号的内容对一切现存用户不可见。
fn user_revoked(conn: &Connection, user_id: &str) -> Result<bool, rusqlite::Error> {
    let flag: Option<i64> = conn
        .query_row(
            "SELECT revoked FROM users WHERE id = ?1",
            rusqlite::params![user_id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(flag.unwrap_or(0) != 0)
}

/// 实体的所有者，用于注销隐藏判定。
/// 治理数据（提案/选民/票/票事件）与 users 行本身返回 None：治理历史必须全公开、
/// 用户行需保持可见以便治理页显示真实姓名；只隐藏课表族、感想、留言、作息。
fn entity_owner_id(
    conn: &Connection,
    entity: &str,
    entity_id: &str,
    payload: &Value,
) -> Result<Option<String>, rusqlite::Error> {
    match entity {
        "schedules" => Ok(schedule_status_owner(conn, entity_id)?.map(|(_, o)| o)),
        "schedule_entries" | "schedule_entry_weeks" => {
            if let Some((_, o)) = entry_parent(conn, entity_id)? {
                return Ok(Some(o));
            }
            if let Some(pid) = pstr(payload, "schedule_id") {
                if let Some((_, o)) = schedule_status_owner(conn, pid)? {
                    return Ok(Some(o));
                }
            }
            Ok(pstr(payload, "owner_id").map(str::to_string))
        }
        "schedule_entry_identities" => identity_owner(conn, entity_id, payload),
        "reflections" | "schedule_messages" => Ok(pstr(payload, "author_id").map(str::to_string)),
        "time_configs" => Ok(pstr(payload, "user_id").map(str::to_string)),
        "time_slots" => {
            if let Some(cid) = pstr(payload, "config_id") {
                Ok(conn
                    .query_row(
                        "SELECT user_id FROM time_configs WHERE id = ?1",
                        rusqlite::params![cid],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()?)
            } else {
                Ok(None)
            }
        }
        _ => Ok(None),
    }
}

/// 按实体类型判定可见性。
///
/// 草稿作用域实体以**服务器当前状态**为准（join 父课表 `status`）；解析不出父记录时按
/// 所有者隐藏，而不是按公开处理——依据 §5.3"delete 仅用于草稿放弃"：课表/条目/周/逻辑条目
/// 的行只会随草稿放弃而消失（公开课表记录受 FK 约束恒可解析），因此"解析不出"必然属于草稿。
/// 这也保证草稿放弃后，草稿期的 upsert 历史不会随行的删除而转为公开。
fn classify(
    conn: &Connection,
    entity: &str,
    entity_id: &str,
    payload: &Value,
    actor: Option<&str>,
) -> Result<Visibility, rusqlite::Error> {
    let draft_or_public = |status: &str, owner: String| match status {
        "draft" => Visibility::OwnerOnly(owner),
        _ => Visibility::Public,
    };
    let abandoned = || Visibility::OwnerOnly(owner_hint(payload, actor));

    match entity {
        "schedules" => {
            if let Some((status, owner)) = schedule_status_owner(conn, entity_id)? {
                return Ok(draft_or_public(&status, owner));
            }
            // 行已不存在：草稿放弃
            Ok(abandoned())
        }
        "schedule_entries" | "schedule_entry_weeks" => {
            if let Some((status, owner)) = entry_parent(conn, entity_id)? {
                return Ok(draft_or_public(&status, owner));
            }
            // entity_id 无法关联（例如 weeks 的 entity_id 不是 entry id，或写入端用逻辑 id）：
            // 退回 payload 的父指针
            if let Some(eid) = pstr(payload, "entry_id") {
                if let Some((status, owner)) = entry_parent(conn, eid)? {
                    return Ok(draft_or_public(&status, owner));
                }
            }
            if let Some(pid) = pstr(payload, "schedule_id") {
                if let Some((status, owner)) = schedule_status_owner(conn, pid)? {
                    return Ok(draft_or_public(&status, owner));
                }
            }
            Ok(abandoned())
        }
        "schedule_entry_identities" => {
            if identity_has_public_revision(conn, entity_id)? {
                return Ok(Visibility::Public);
            }
            // 尚无公开修订（草稿阶段或已放弃）：仅所有者可见
            Ok(Visibility::OwnerOnly(
                identity_owner(conn, entity_id, payload)?.unwrap_or_else(|| owner_hint(payload, actor)),
            ))
        }
        _ => Ok(Visibility::Public),
    }
}

async fn sync(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let since = q.get("since").and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
    let limit = q
        .get("limit")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(DEFAULT_LIMIT)
        .clamp(MIN_LIMIT, MAX_LIMIT);
    let include_drafts = matches!(
        q.get("includeDrafts").map(|s| s.as_str()),
        Some("1") | Some("true") | Some("TRUE") | Some("yes")
    );

    let conn = state.db.lock().map_err(|_| ApiError::internal())?;
    // CR-10：可见性过滤发生在截断之后，一页原始行可能全是别人看不到的变更。
    // 因而按原始行持续扫描，直到凑满 limit 或日志耗尽；游标只推进到本页最后
    // 一条真正返回的变更，避免把未返回的可见变更跳过。
    let mut cursor = since;
    let mut changes: Vec<Value> = Vec::new();
    let mut cache: HashMap<(String, String), (CachedVisibility, bool)> = HashMap::new();
    let mut has_more = false;
    let mut last_included: Option<i64> = None;
    let mut scan_rounds = 0usize;

    loop {
        let remaining = limit - changes.len() as i64;
        if remaining <= 0 {
            // 已凑满一页：用索引探测是否真的还有后续行，避免多发一次空请求。
            let more: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM change_log WHERE seq > ?1 LIMIT 1",
                    rusqlite::params![cursor],
                    |r| r.get(0),
                )
                .optional()
                .map_err(internal)?;
            has_more = more.is_some();
            break;
        }
        let rows = db::rows_to_json(
            &conn,
            "SELECT seq, entity, entity_id, op, payload, created_at, actor_id FROM change_log \
             WHERE seq > ?1 ORDER BY seq LIMIT ?2",
            rusqlite::params![cursor, remaining + 1],
        )
        .map_err(internal)?;

        if rows.is_empty() {
            // 本批无记录（since 已达日志末尾）：游标不回退
            let max: Option<i64> = conn
                .query_row("SELECT MAX(seq) FROM change_log", [], |r| r.get::<_, Option<i64>>(0))
                .optional()
                .map_err(internal)?
                .flatten();
            cursor = max.unwrap_or(cursor).max(cursor);
            break;
        }

        let page_len = rows.len() as i64;
        let mut page_full = false;
        for row in &rows {
            let seq = row["seq"].as_i64().unwrap_or(cursor);
            cursor = seq;
            let entity = row["entity"].as_str().unwrap_or_default().to_string();
            if !SYNC_WHITELIST.contains(&entity.as_str()) {
                continue; // 白名单外实体忽略（§5.1）
            }
            let entity_id = row["entity_id"].as_str().unwrap_or_default().to_string();
            let actor = row["actor_id"].as_str().map(str::to_string);
            let mut payload = row["payload"].clone();
            if entity == "users" {
                // 写入端已排除，此处纵深防御再剥一次（§5.1）
                if let Some(obj) = payload.as_object_mut() {
                    obj.remove("password_hash");
                }
            }

            let key = (entity.clone(), entity_id.clone());
            let (vis, owner_hidden) = match cache.get(&key) {
                Some(c) => c.clone(),
                None => {
                    let v = classify(&conn, &entity, &entity_id, &payload, actor.as_deref()).map_err(internal)?;
                    let hidden = match entity_owner_id(&conn, &entity, &entity_id, &payload).map_err(internal)? {
                        Some(owner) => user_revoked(&conn, &owner).map_err(internal)?,
                        None => false,
                    };
                    let c = (cacheable(&v), hidden);
                    cache.insert(key, c.clone());
                    c
                }
            };
            // 注销账号的内容对所有人隐藏（包括本人——注销后已无法登录）。
            // delete 事件例外：必须放行，让其他客户端删除此前已同步的本地副本。
            let op = row["op"].as_str().unwrap_or("");
            if owner_hidden && op != "delete" {
                continue;
            }
            let visible = match vis {
                None => true,
                Some(owner) => include_drafts && owner == user.id,
            };
            if !visible {
                continue;
            }
            if changes.len() as i64 >= limit {
                page_full = true;
                break;
            }
            changes.push(json!({
                "seq": row["seq"],
                "entity": entity,
                "entityId": entity_id,
                "op": row["op"],
                "payload": payload,
                "createdAt": row["created_at"],
            }));
            last_included = Some(seq);
        }

        if page_full {
            has_more = true;
            cursor = last_included.unwrap_or(since);
            break;
        }
        if page_len <= remaining {
            break; // 日志耗尽
        }
        scan_rounds += 1;
        if scan_rounds >= MAX_SCAN_ROUNDS {
            has_more = true;
            break;
        }
    }

    // §5.3 流量预算：无变更时响应只含 cursor 与 hasMore
    let mut body = serde_json::Map::new();
    if !changes.is_empty() {
        body.insert("changes".into(), Value::Array(changes));
    }
    body.insert("cursor".into(), json!(cursor));
    body.insert("hasMore".into(), json!(has_more));
    Ok(Json(Value::Object(body)))
}

/// [`Visibility`] 的缓存形态：`None` = 公开，`Some(owner_id)` = 仅该所有者可见。
type CachedVisibility = Option<String>;

fn cacheable(v: &Visibility) -> CachedVisibility {
    match v {
        Visibility::Public => None,
        Visibility::OwnerOnly(o) => Some(o.clone()),
    }
}

// ---------------------------------------------------------------------------
// 一致性校验统计
// ---------------------------------------------------------------------------

/// 各白名单实体的公共口径行数：schedules 及其 entries/weeks/identities 只计非草稿
/// （草稿因人而异，不计入公共口径，§5.5），其余全计。
const STATS: &[(&str, &str)] = &[
    ("users", "SELECT COUNT(*) FROM users"),
    ("time_configs", "SELECT COUNT(*) FROM time_configs"),
    ("time_slots", "SELECT COUNT(*) FROM time_slots"),
    ("schedules", "SELECT COUNT(*) FROM schedules WHERE status <> 'draft'"),
    (
        "schedule_entries",
        "SELECT COUNT(*) FROM schedule_entries e JOIN schedules s ON s.id = e.schedule_id WHERE s.status <> 'draft'",
    ),
    (
        "schedule_entry_weeks",
        "SELECT COUNT(*) FROM schedule_entry_weeks w \
         JOIN schedule_entries e ON e.id = w.entry_id \
         JOIN schedules s ON s.id = e.schedule_id WHERE s.status <> 'draft'",
    ),
    (
        "schedule_entry_identities",
        "SELECT COUNT(*) FROM schedule_entry_identities i WHERE EXISTS (\
           SELECT 1 FROM schedule_entries e JOIN schedules s ON s.id = e.schedule_id \
           WHERE e.logical_entry_id = i.id AND s.status <> 'draft')",
    ),
    ("reflections", "SELECT COUNT(*) FROM reflections"),
    ("schedule_messages", "SELECT COUNT(*) FROM schedule_messages"),
    ("update_proposals", "SELECT COUNT(*) FROM update_proposals"),
    ("proposal_electorate", "SELECT COUNT(*) FROM proposal_electorate"),
    ("votes", "SELECT COUNT(*) FROM votes"),
    ("vote_events", "SELECT COUNT(*) FROM vote_events"),
];

async fn stats(State(state): State<AppState>, _user: AuthUser) -> Result<Json<Value>, ApiError> {
    let conn = state.db.lock().map_err(|_| ApiError::internal())?;
    let mut out = serde_json::Map::new();
    for (entity, sql) in STATS {
        let n: i64 = conn.query_row(sql, [], |r| r.get(0)).map_err(internal)?;
        out.insert((*entity).to_string(), json!(n));
    }
    Ok(Json(Value::Object(out)))
}
