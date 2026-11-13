//! SPEC-3.0 §6.5 —— 讨论写路径（感想 + 留言线程）。
//!
//! 模式（§5.4）：单事务内 core 校验 → 业务写入 → 追加 change_log；
//! 写端点支持 Idempotency-Key 去重（ADR-MAIN-10）。
//! 权限一律经 [`sched_core::discussion::authorize_discussion_action`] 判定
//! （服务器端强制，§11.8）；管理员治理授权来源 = role == 'admin'
//! （ADR-MAIN-18，注入 `DiscussionAuthContext.governance_granted`）。

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get};
use axum::{Json, Router};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::HashMap;

use sched_core::discussion::{
    authorize_discussion_action, build_message_threads, project_message_for_viewer,
    upsert_reflection_for_entry, validate_reflection_target, DiscussionAction, DiscussionActor,
    DiscussionAuthContext, DiscussionThread, MessageTreeNode, ReflectionTargetSpec,
    UpsertReflectionDecision,
};
use sched_core::types::{Reflection, Role, ScheduleMessage};
use sched_core::validate::ValidationError;

use crate::auth::AuthUser;
use crate::db;
use crate::error::ApiError;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/schedules/{schedule_id}/entries/{logical_entry_id}/reflection",
            get(get_reflection).put(put_reflection).delete(delete_reflection),
        )
        .route(
            "/schedules/{schedule_id}/entries/{logical_entry_id}/messages",
            get(list_messages).post(post_root_message),
        )
        .route(
            "/messages/{message_id}/replies",
            get(get_replies).post(post_reply),
        )
        .route("/messages/{message_id}", delete(delete_message))
}

// ---------------------------------------------------------------------------
// 通用辅助
// ---------------------------------------------------------------------------

const MSG_CONTENT_MAX: usize = 500;

fn err_field(field: &str, code: &str, message: &str) -> ApiError {
    ApiError::validation(vec![ValidationError {
        field: field.to_string(),
        code: code.to_string(),
        message: message.to_string(),
    }])
}

fn user_role(user: &AuthUser) -> Role {
    if user.is_admin() {
        Role::Admin
    } else {
        Role::User
    }
}

/// ADR-MAIN-18：管理员治理授权来源 = role == 'admin'。
fn auth_ctx(
    user: &AuthUser,
    owner_id: String,
    target_author_id: Option<String>,
    reflection_alive: bool,
) -> DiscussionAuthContext {
    DiscussionAuthContext {
        actor: DiscussionActor { id: user.id.clone(), role: user_role(user) },
        owner_id,
        target_author_id,
        reflection_alive,
        governance_granted: user.is_admin(),
    }
}

fn idem_key(headers: &HeaderMap) -> Option<String> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
}

fn replay(conn: &Connection, user_id: &str, key: &str) -> Result<Option<Response>, ApiError> {
    let stored = db::idempotency_lookup(conn, user_id, key).map_err(|_| ApiError::internal())?;
    Ok(match stored {
        Some(s) => Some(
            match serde_json::from_str::<Value>(&s) {
                Ok(v) => (StatusCode::OK, Json(v)).into_response(),
                Err(_) => (
                    StatusCode::OK,
                    Json(json!({ "replayed": s })),
                )
                    .into_response(),
            },
        ),
        None => None,
    })
}

fn parse_body(body: &Bytes) -> Result<Value, ApiError> {
    serde_json::from_slice(body)
        .map_err(|_| err_field("$record", "TYPE_ERROR", "request body must be a JSON object"))
}

fn body_str<'a>(payload: &'a Value, field: &str) -> Result<&'a str, ApiError> {
    payload
        .get(field)
        .and_then(Value::as_str)
        .ok_or_else(|| err_field(field, "MISSING_FIELD", "required string field is missing"))
}

fn require_date(q: &HashMap<String, String>) -> Result<String, ApiError> {
    q.get("date")
        .cloned()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| err_field("date", "MISSING_FIELD", "date query parameter (YYYY-MM-DD) is required"))
}

/// 课表可访问：已发布，或本人草稿；否则 404（不泄露存在性）。
fn load_accessible_schedule(
    conn: &Connection,
    schedule_id: &str,
    user: &AuthUser,
) -> Result<Value, ApiError> {
    let row = db::row_to_json_opt(conn, "SELECT * FROM schedules WHERE id = ?1", &[&schedule_id.to_string()])
        .map_err(|_| ApiError::internal())?
        .ok_or_else(ApiError::not_found)?;
    let status = row["status"].as_str().unwrap_or("");
    let owner = row["owner_id"].as_str().unwrap_or("");
    if status == "published" || (status == "draft" && owner == user.id) {
        Ok(row)
    } else {
        Err(ApiError::not_found())
    }
}

fn load_entry(conn: &Connection, schedule_id: &str, logical: &str) -> Result<Value, ApiError> {
    db::row_to_json_opt(
        conn,
        "SELECT * FROM schedule_entries WHERE schedule_id = ?1 AND logical_entry_id = ?2",
        &[&schedule_id.to_string(), &logical.to_string()],
    )
    .map_err(|_| ApiError::internal())?
    .ok_or_else(ApiError::not_found)
}

fn weeks_for(conn: &Connection, entry_id: &str) -> Result<Vec<i64>, ApiError> {
    let mut stmt = conn
        .prepare("SELECT week_no FROM schedule_entry_weeks WHERE entry_id = ?1 ORDER BY week_no")
        .map_err(|_| ApiError::internal())?;
    let v = stmt
        .query_map(params![entry_id], |r| r.get::<_, i64>(0))
        .map_err(|_| ApiError::internal())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| ApiError::internal())?;
    Ok(v)
}

fn reflection_spec(sched: &Value, entry: &Value, weeks: Vec<i64>) -> ReflectionTargetSpec {
    ReflectionTargetSpec {
        term_start_date: sched["term_start_date"].as_str().unwrap_or("").to_string(),
        weekday: entry["weekday"].as_i64().unwrap_or(0),
        applicable_weeks: weeks,
    }
}

fn reflection_json(r: &Reflection) -> Result<Value, ApiError> {
    serde_json::to_value(r).map_err(|_| ApiError::internal())
}

fn message_json(m: &ScheduleMessage) -> Result<Value, ApiError> {
    serde_json::to_value(m).map_err(|_| ApiError::internal())
}

fn live_reflection(
    conn: &Connection,
    author_id: &str,
    logical: &str,
    date: &str,
) -> Result<Option<Reflection>, ApiError> {
    let row = db::row_to_json_opt(
        conn,
        "SELECT * FROM reflections WHERE author_id = ?1 AND logical_entry_id = ?2 AND entry_date = ?3 AND deleted_at IS NULL LIMIT 1",
        &[&author_id.to_string(), &logical.to_string(), &date.to_string()],
    )
    .map_err(|_| ApiError::internal())?;
    match row {
        Some(v) => serde_json::from_value(v)
            .map(Some)
            .map_err(|_| ApiError::internal()),
        None => Ok(None),
    }
}

fn any_reflection(
    conn: &Connection,
    author_id: &str,
    logical: &str,
    date: &str,
) -> Result<Option<Reflection>, ApiError> {
    let row = db::row_to_json_opt(
        conn,
        "SELECT * FROM reflections WHERE author_id = ?1 AND logical_entry_id = ?2 AND entry_date = ?3 ORDER BY deleted_at IS NULL DESC, updated_at DESC LIMIT 1",
        &[&author_id.to_string(), &logical.to_string(), &date.to_string()],
    )
    .map_err(|_| ApiError::internal())?;
    match row {
        Some(v) => serde_json::from_value(v)
            .map(Some)
            .map_err(|_| ApiError::internal()),
        None => Ok(None),
    }
}

fn all_reflections(
    conn: &Connection,
    logical: &str,
    date: &str,
) -> Result<Vec<Reflection>, ApiError> {
    let rows = db::rows_to_json(
        conn,
        "SELECT * FROM reflections WHERE logical_entry_id = ?1 AND entry_date = ?2",
        &[&logical.to_string(), &date.to_string()],
    )
    .map_err(|_| ApiError::internal())?;
    rows.into_iter()
        .map(|v| serde_json::from_value(v).map_err(|_| ApiError::internal()))
        .collect()
}

fn message_by_id(conn: &Connection, id: &str) -> Result<Option<ScheduleMessage>, ApiError> {
    let row = db::row_to_json_opt(
        conn,
        "SELECT * FROM schedule_messages WHERE id = ?1",
        &[&id.to_string()],
    )
    .map_err(|_| ApiError::internal())?;
    match row {
        Some(v) => serde_json::from_value(v)
            .map(Some)
            .map_err(|_| ApiError::internal()),
        None => Ok(None),
    }
}

/// 该发生实例下的全部消息（含软删除，投影由 core 处理）。
fn messages_for(
    conn: &Connection,
    logical: &str,
    date: &str,
) -> Result<Vec<ScheduleMessage>, ApiError> {
    let rows = db::rows_to_json(
        conn,
        "SELECT * FROM schedule_messages WHERE logical_entry_id = ?1 AND entry_date = ?2",
        &[&logical.to_string(), &date.to_string()],
    )
    .map_err(|_| ApiError::internal())?;
    rows.into_iter()
        .map(|v| serde_json::from_value(v).map_err(|_| ApiError::internal()))
        .collect()
}

fn check_message_content(content: &str) -> Result<(), ApiError> {
    let len = content.chars().count();
    if !(1..=MSG_CONTENT_MAX).contains(&len) {
        return Err(err_field(
            "content",
            "OUT_OF_RANGE",
            "schedule_messages.content must be 1 to 500 characters",
        ));
    }
    Ok(())
}

/// 留言日期必须是该条目成立的课程发生实例（复用 core 目标校验的日期规则）。
fn check_message_date(spec: &ReflectionTargetSpec, date: &str) -> Result<(), ApiError> {
    validate_reflection_target(spec, date, "ok").map_err(ApiError::validation)
}

fn insert_message(
    conn: &Connection,
    m: &ScheduleMessage,
) -> Result<(), ApiError> {
    conn.execute(
        "INSERT INTO schedule_messages (id, schedule_id, logical_entry_id, entry_date, author_id,
            target_type, target_reflection_id, parent_message_id, root_message_id, depth,
            target_snapshot, link_status, content, created_at, deleted_at, deleted_by, schema_version)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,NULL,NULL,1)",
        params![
            m.id,
            m.schedule_id,
            m.logical_entry_id,
            m.entry_date,
            m.author_id,
            serde_json::to_value(&m.target_type).map_err(|_| ApiError::internal())?
                .as_str()
                .unwrap_or("entry")
                .to_string(),
            m.target_reflection_id,
            m.parent_message_id,
            m.root_message_id,
            m.depth,
            m.target_snapshot,
            serde_json::to_value(&m.link_status).map_err(|_| ApiError::internal())?
                .as_str()
                .unwrap_or("active")
                .to_string(),
            m.content,
            m.created_at,
        ],
    )
    .map_err(|_| ApiError::internal())?;
    Ok(())
}

fn thread_contains(thread: &DiscussionThread, id: &str) -> bool {
    if thread.root.id == id {
        return true;
    }
    let mut stack: Vec<&MessageTreeNode> = thread.replies.iter().collect();
    while let Some(n) = stack.pop() {
        if n.message.id == id {
            return true;
        }
        stack.extend(n.children.iter());
    }
    false
}

/// 线程投影：根线程元信息 + 线程内 (created_at,id) 正序的 viewer 投影。
fn thread_json(thread: &DiscussionThread) -> Result<Value, ApiError> {
    let mut all: Vec<&ScheduleMessage> = vec![&thread.root];
    let mut stack: Vec<&MessageTreeNode> = thread.replies.iter().collect();
    while let Some(n) = stack.pop() {
        all.push(&n.message);
        stack.extend(n.children.iter());
    }
    all.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
    let messages = all
        .iter()
        .map(|m| serde_json::to_value(project_message_for_viewer(m)).map_err(|_| ApiError::internal()))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({
        "root_message_id": thread.root.id,
        "last_activity_at": thread.last_activity_at,
        "messages": messages,
    }))
}

// ---------------------------------------------------------------------------
// 感想：GET / PUT / DELETE
// ---------------------------------------------------------------------------

async fn get_reflection(
    user: AuthUser,
    State(state): State<AppState>,
    Path((schedule_id, logical)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let date = require_date(&q)?;
    let conn = state.db.lock().map_err(|_| ApiError::internal())?;
    let sched = load_accessible_schedule(&conn, &schedule_id, &user)?;
    let _entry = load_entry(&conn, &schedule_id, &logical)?;
    let owner_id = sched["owner_id"].as_str().unwrap_or_default().to_string();
    // 查看权限矩阵格：所有者/其他均允许（authorize 恒真，服务器端显式判定）
    let ctx = auth_ctx(&user, owner_id.clone(), None, true);
    if !authorize_discussion_action(&ctx, &DiscussionAction::ViewDiscussion) {
        return Err(ApiError::permission_denied());
    }
    let r = live_reflection(&conn, &owner_id, &logical, &date)?.ok_or_else(ApiError::not_found)?;
    Ok(Json(reflection_json(&r)?).into_response())
}

async fn put_reflection(
    user: AuthUser,
    State(state): State<AppState>,
    Path((schedule_id, logical)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let date = require_date(&q)?;
    let payload = parse_body(&body)?;
    // ADR-MAIN-40：重新关联（§6.5）——PUT 带 retarget_from_id 时把既有感想移动到新
    // (logical,date)，复用现有端点不新增；仅所有者可操作，目标校验复用 core。
    if let Some(from_id) = payload.get("retarget_from_id").and_then(Value::as_str) {
        let idem = idem_key(&headers);
        let mut conn = state.db.lock().map_err(|_| ApiError::internal())?;
        if let Some(k) = &idem {
            if let Some(resp) = replay(&conn, &user.id, k)? {
                return Ok(resp);
            }
        }
        let sched = load_accessible_schedule(&conn, &schedule_id, &user)?;
        let entry = load_entry(&conn, &schedule_id, &logical)?;
        let owner_id = sched["owner_id"].as_str().unwrap_or_default().to_string();
        // 权限矩阵：重新关联仅所有者（§6.5，与 core RetargetReflection 同一判定）
        let ctx = auth_ctx(&user, owner_id.clone(), None, true);
        if !authorize_discussion_action(&ctx, &DiscussionAction::RetargetReflection) {
            return Err(ApiError::permission_denied());
        }
        let old = db::row_to_json_opt(
            &conn,
            "SELECT * FROM reflections WHERE id = ?1 AND deleted_at IS NULL",
            &[&from_id.to_string()],
        )
        .map_err(|_| ApiError::internal())?
        .ok_or_else(ApiError::not_found)?;
        if old["author_id"].as_str() != Some(user.id.as_str()) {
            return Err(ApiError::permission_denied());
        }
        let spec = reflection_spec(&sched, &entry, weeks_for(&conn, entry["id"].as_str().unwrap_or(""))?);
        let content = old["content"].as_str().unwrap_or_default().to_string();
        validate_reflection_target(&spec, &date, &content).map_err(ApiError::validation)?;
        let tx = conn.transaction().map_err(|_| ApiError::internal())?;
        let clash: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM reflections WHERE author_id = ?1 AND logical_entry_id = ?2 AND entry_date = ?3 AND deleted_at IS NULL AND id <> ?4",
                rusqlite::params![user.id, logical, date, from_id],
                |r| r.get(0),
            )
            .map_err(|_| ApiError::internal())?;
        if clash > 0 {
            // 目标实例已有未删除感想：同一接口的结构校验失败（§4.4 错误码表内），
            // 不新增 409 业务码，也不改变任何一方。
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "VALIDATION_ERROR",
                "target occurrence already has a reflection",
            ));
        }
        let now = db::now_utc();
        let entry_id = entry["id"].as_str().unwrap_or_default().to_string();
        tx.execute(
            "UPDATE reflections SET logical_entry_id = ?2, entry_date = ?3, current_entry_revision_id = ?4, link_status = 'active', updated_at = ?5 WHERE id = ?1",
            rusqlite::params![from_id, logical, date, entry_id, now],
        )
        .map_err(|_| ApiError::internal())?;
        let moved = db::row_to_json_opt(&tx, "SELECT * FROM reflections WHERE id = ?1", &[&from_id.to_string()])
            .map_err(|_| ApiError::internal())?
            .ok_or_else(ApiError::internal)?;
        db::append_change_log(&tx, "reflections", from_id, "upsert", &moved, Some(&user.id))
            .map_err(|_| ApiError::internal())?;
        if let Some(k) = &idem {
            db::idempotency_store(&tx, &user.id, k, &moved.to_string()).map_err(|_| ApiError::internal())?;
        }
        tx.commit().map_err(|_| ApiError::internal())?;
        return Ok((StatusCode::OK, Json(moved)).into_response());
    }
    let content = body_str(&payload, "content")?.to_string();
    let idem = idem_key(&headers);

    let mut conn = state.db.lock().map_err(|_| ApiError::internal())?;
    if let Some(k) = &idem {
        if let Some(resp) = replay(&conn, &user.id, k)? {
            return Ok(resp);
        }
    }
    let sched = load_accessible_schedule(&conn, &schedule_id, &user)?;
    let entry = load_entry(&conn, &schedule_id, &logical)?;
    let owner_id = sched["owner_id"].as_str().unwrap_or_default().to_string();

    // 权限矩阵：创建/更新唯一感想仅所有者
    let ctx = auth_ctx(&user, owner_id.clone(), None, true);
    if !authorize_discussion_action(&ctx, &DiscussionAction::CreateReflection) {
        return Err(ApiError::permission_denied());
    }

    // core 目标校验：星期一致 + 适用周 + 内容 1..2000
    let spec = reflection_spec(&sched, &entry, weeks_for(&conn, &entry["id"].as_str().unwrap_or(""))?);
    validate_reflection_target(&spec, &date, &content).map_err(ApiError::validation)?;

    let tx = conn.transaction().map_err(|_| ApiError::internal())?;
    let existing = all_reflections(&tx, &logical, &date)?;
    let decision = upsert_reflection_for_entry(&existing, &user.id, &logical, &date);
    let now = db::now_utc();
    let entry_id = entry["id"].as_str().unwrap_or_default().to_string();
    let rid = match decision {
        UpsertReflectionDecision::Update { existing_id } => {
            tx.execute(
                "UPDATE reflections SET content = ?1, updated_at = ?2 WHERE id = ?3",
                params![content, now, existing_id],
            )
            .map_err(|_| ApiError::internal())?;
            existing_id
        }
        UpsertReflectionDecision::Create => {
            let id = uuid::Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO reflections (id, author_id, logical_entry_id, entry_date,
                    schedule_id_at_creation, source_entry_revision_id, current_entry_revision_id,
                    entry_snapshot, link_status, content, created_at, updated_at, deleted_at, schema_version)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'active',?9,?10,?10,NULL,1)",
                params![
                    id,
                    user.id,
                    logical,
                    date,
                    schedule_id,
                    entry_id,
                    entry_id,
                    entry.to_string(),
                    content,
                    now,
                ],
            )
            .map_err(|_| ApiError::internal())?;
            id
        }
    };
    let row = db::row_to_json_opt(&tx, "SELECT * FROM reflections WHERE id = ?1", &[&rid])
        .map_err(|_| ApiError::internal())?
        .ok_or_else(ApiError::internal)?;
    db::append_change_log(&tx, "reflections", &rid, "upsert", &row, Some(&user.id))
        .map_err(|_| ApiError::internal())?;
    if let Some(k) = &idem {
        db::idempotency_store(&tx, &user.id, k, &row.to_string()).map_err(|_| ApiError::internal())?;
    }
    tx.commit().map_err(|_| ApiError::internal())?;
    Ok(Json(row).into_response())
}

async fn delete_reflection(
    user: AuthUser,
    State(state): State<AppState>,
    Path((schedule_id, logical)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let date = require_date(&q)?;
    let mut conn = state.db.lock().map_err(|_| ApiError::internal())?;
    let sched = load_accessible_schedule(&conn, &schedule_id, &user)?;
    let _entry = load_entry(&conn, &schedule_id, &logical)?;
    let owner_id = sched["owner_id"].as_str().unwrap_or_default().to_string();

    // 权限矩阵：删除唯一感想仅所有者
    let ctx = auth_ctx(&user, owner_id.clone(), None, true);
    if !authorize_discussion_action(&ctx, &DiscussionAction::DeleteReflection) {
        return Err(ApiError::permission_denied());
    }
    let r = live_reflection(&conn, &owner_id, &logical, &date)?.ok_or_else(ApiError::not_found)?;

    let tx = conn.transaction().map_err(|_| ApiError::internal())?;
    let now = db::now_utc();
    tx.execute("UPDATE reflections SET deleted_at = ?1 WHERE id = ?2", params![now, r.id])
        .map_err(|_| ApiError::internal())?;
    let row = db::row_to_json_opt(&tx, "SELECT * FROM reflections WHERE id = ?1", &[&r.id])
        .map_err(|_| ApiError::internal())?
        .ok_or_else(ApiError::internal)?;
    // 软删除标记同步进 change_log（upsert）
    db::append_change_log(&tx, "reflections", &r.id, "upsert", &row, Some(&user.id))
        .map_err(|_| ApiError::internal())?;
    tx.commit().map_err(|_| ApiError::internal())?;
    Ok(Json(row).into_response())
}

// ---------------------------------------------------------------------------
// 根留言 / 直接回复感想：GET / POST
// ---------------------------------------------------------------------------

async fn list_messages(
    user: AuthUser,
    State(state): State<AppState>,
    Path((schedule_id, logical)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let date = require_date(&q)?;
    let limit = q
        .get("limit")
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|v| *v >= 1)
        .unwrap_or(20)
        .min(100);
    let offset = q.get("offset").and_then(|s| s.parse::<i64>().ok()).filter(|v| *v >= 0).unwrap_or(0);

    let conn = state.db.lock().map_err(|_| ApiError::internal())?;
    let sched = load_accessible_schedule(&conn, &schedule_id, &user)?;
    let _entry = load_entry(&conn, &schedule_id, &logical)?;
    let owner_id = sched["owner_id"].as_str().unwrap_or_default().to_string();
    let ctx = auth_ctx(&user, owner_id, None, true);
    if !authorize_discussion_action(&ctx, &DiscussionAction::ViewDiscussion) {
        return Err(ApiError::permission_denied());
    }
    let messages = messages_for(&conn, &logical, &date)?;
    let built = build_message_threads(&messages);
    let total = built.threads.len() as i64;
    let page: Vec<Value> = built
        .threads
        .into_iter()
        .skip(offset as usize)
        .take(limit as usize)
        .map(|t| thread_json(&t))
        .collect::<Result<_, _>>()?;
    Ok(Json(json!({ "threads": page, "total": total, "limit": limit, "offset": offset })).into_response())
}

async fn post_root_message(
    user: AuthUser,
    State(state): State<AppState>,
    Path((schedule_id, logical)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let date = require_date(&q)?;
    let payload = parse_body(&body)?;
    let target_type = body_str(&payload, "target_type")?.to_string();
    if target_type != "entry" && target_type != "reflection" {
        return Err(err_field(
            "target_type",
            "INVALID_ENUM",
            "target_type must be entry or reflection on this endpoint",
        ));
    }
    let content = body_str(&payload, "content")?.to_string();
    check_message_content(&content)?;
    let idem = idem_key(&headers);

    let mut conn = state.db.lock().map_err(|_| ApiError::internal())?;
    if let Some(k) = &idem {
        if let Some(resp) = replay(&conn, &user.id, k)? {
            return Ok(resp);
        }
    }
    let sched = load_accessible_schedule(&conn, &schedule_id, &user)?;
    let entry = load_entry(&conn, &schedule_id, &logical)?;
    let owner_id = sched["owner_id"].as_str().unwrap_or_default().to_string();

    let want_reflection = target_type == "reflection";
    let live = live_reflection(&conn, &owner_id, &logical, &date)?;
    if want_reflection && live.is_none() && any_reflection(&conn, &owner_id, &logical, &date)?.is_none() {
        return Err(ApiError::not_found());
    }

    // 权限矩阵：普通根留言 / 直接回复感想均仅非所有者；
    // 已删除感想禁止新的直接回复（reflection_alive=false → 拒绝）
    let ctx = auth_ctx(&user, owner_id, None, live.is_some());
    let action = if want_reflection {
        DiscussionAction::ReplyToReflection
    } else {
        DiscussionAction::PostRootMessage
    };
    if !authorize_discussion_action(&ctx, &action) {
        return Err(ApiError::message_not_allowed());
    }

    let spec = reflection_spec(&sched, &entry, weeks_for(&conn, &entry["id"].as_str().unwrap_or(""))?);
    check_message_date(&spec, &date)?;

    let now = db::now_utc();
    let id = uuid::Uuid::new_v4().to_string();
    let msg = ScheduleMessage {
        id: id.clone(),
        schedule_id: schedule_id.clone(),
        logical_entry_id: logical.clone(),
        entry_date: date.clone(),
        author_id: user.id.clone(),
        target_type: if want_reflection {
            sched_core::types::TargetType::Reflection
        } else {
            sched_core::types::TargetType::Entry
        },
        target_reflection_id: live.as_ref().map(|r| r.id.clone()),
        parent_message_id: None,
        root_message_id: Some(id.clone()),
        depth: 0,
        target_snapshot: match (&live, want_reflection) {
            (Some(r), true) => Some(reflection_json(r)?.to_string()),
            _ => None,
        },
        link_status: sched_core::types::LinkStatus::Active,
        content,
        created_at: now,
        deleted_at: None,
        deleted_by: None,
        schema_version: sched_core::types::SCHEMA_VERSION,
    };

    let tx = conn.transaction().map_err(|_| ApiError::internal())?;
    insert_message(&tx, &msg)?;
    let row = db::row_to_json_opt(&tx, "SELECT * FROM schedule_messages WHERE id = ?1", &[&id])
        .map_err(|_| ApiError::internal())?
        .ok_or_else(ApiError::internal)?;
    db::append_change_log(&tx, "schedule_messages", &id, "upsert", &row, Some(&user.id))
        .map_err(|_| ApiError::internal())?;
    if let Some(k) = &idem {
        db::idempotency_store(&tx, &user.id, k, &row.to_string()).map_err(|_| ApiError::internal())?;
    }
    tx.commit().map_err(|_| ApiError::internal())?;
    Ok((StatusCode::CREATED, Json(row)).into_response())
}

// ---------------------------------------------------------------------------
// 回复已有消息：GET / POST /messages/{id}/replies
// ---------------------------------------------------------------------------

async fn get_replies(
    user: AuthUser,
    State(state): State<AppState>,
    Path(message_id): Path<String>,
) -> Result<Response, ApiError> {
    let conn = state.db.lock().map_err(|_| ApiError::internal())?;
    let msg = message_by_id(&conn, &message_id)?.ok_or_else(ApiError::not_found)?;
    let sched = load_accessible_schedule(&conn, &msg.schedule_id, &user)?;
    // 查看线程：权限矩阵经 core 判定（所有者/其他均允许）
    let ctx = auth_ctx(&user, sched["owner_id"].as_str().unwrap_or_default().to_string(), None, true);
    if !authorize_discussion_action(&ctx, &DiscussionAction::ViewDiscussion) {
        return Err(ApiError::permission_denied());
    }
    let messages = messages_for(&conn, &msg.logical_entry_id, &msg.entry_date)?;
    let built = build_message_threads(&messages);
    let thread = built
        .threads
        .iter()
        .find(|t| thread_contains(t, &message_id))
        .ok_or_else(ApiError::not_found)?;
    Ok(Json(thread_json(thread)?).into_response())
}

async fn post_reply(
    user: AuthUser,
    State(state): State<AppState>,
    Path(message_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let payload = parse_body(&body)?;
    let content = body_str(&payload, "content")?.to_string();
    check_message_content(&content)?;
    let idem = idem_key(&headers);

    let mut conn = state.db.lock().map_err(|_| ApiError::internal())?;
    if let Some(k) = &idem {
        if let Some(resp) = replay(&conn, &user.id, k)? {
            return Ok(resp);
        }
    }
    // 父消息存在即可（已删除父消息仍可回复，§6.5）
    let parent = message_by_id(&conn, &message_id)?.ok_or_else(ApiError::not_found)?;
    let sched = load_accessible_schedule(&conn, &parent.schedule_id, &user)?;
    let owner_id = sched["owner_id"].as_str().unwrap_or_default().to_string();

    // 父 / 根 / 当前必须同 logical_entry_id + entry_date（禁止跨课程回复）
    let root_id = parent.root_message_id.clone().unwrap_or_else(|| parent.id.clone());
    if root_id != parent.id {
        if let Some(root) = message_by_id(&conn, &root_id)? {
            if root.logical_entry_id != parent.logical_entry_id || root.entry_date != parent.entry_date {
                return Err(ApiError::message_not_allowed());
            }
        }
    }

    // 权限矩阵：回复他人留言及后续回复 —— 双方允许
    let ctx = auth_ctx(&user, owner_id, None, true);
    if !authorize_discussion_action(&ctx, &DiscussionAction::ReplyToMessage) {
        return Err(ApiError::message_not_allowed());
    }

    let now = db::now_utc();
    let id = uuid::Uuid::new_v4().to_string();
    let msg = ScheduleMessage {
        id: id.clone(),
        schedule_id: parent.schedule_id.clone(),
        logical_entry_id: parent.logical_entry_id.clone(),
        entry_date: parent.entry_date.clone(),
        author_id: user.id.clone(),
        target_type: sched_core::types::TargetType::Message,
        target_reflection_id: None,
        parent_message_id: Some(parent.id.clone()),
        root_message_id: Some(root_id),
        depth: parent.depth + 1,
        target_snapshot: None,
        link_status: sched_core::types::LinkStatus::Active,
        content,
        created_at: now,
        deleted_at: None,
        deleted_by: None,
        schema_version: sched_core::types::SCHEMA_VERSION,
    };

    let tx = conn.transaction().map_err(|_| ApiError::internal())?;
    insert_message(&tx, &msg)?;
    let row = db::row_to_json_opt(&tx, "SELECT * FROM schedule_messages WHERE id = ?1", &[&id])
        .map_err(|_| ApiError::internal())?
        .ok_or_else(ApiError::internal)?;
    db::append_change_log(&tx, "schedule_messages", &id, "upsert", &row, Some(&user.id))
        .map_err(|_| ApiError::internal())?;
    if let Some(k) = &idem {
        db::idempotency_store(&tx, &user.id, k, &row.to_string()).map_err(|_| ApiError::internal())?;
    }
    tx.commit().map_err(|_| ApiError::internal())?;
    Ok((StatusCode::CREATED, Json(row)).into_response())
}

// ---------------------------------------------------------------------------
// 删除留言：DELETE /messages/{id}
// ---------------------------------------------------------------------------

async fn delete_message(
    user: AuthUser,
    State(state): State<AppState>,
    Path(message_id): Path<String>,
) -> Result<Response, ApiError> {
    let mut conn = state.db.lock().map_err(|_| ApiError::internal())?;
    let row_opt = db::row_to_json_opt(
        &conn,
        "SELECT * FROM schedule_messages WHERE id = ?1 AND deleted_at IS NULL",
        &[&message_id.clone()],
    )
    .map_err(|_| ApiError::internal())?;
    let msg: ScheduleMessage = serde_json::from_value(row_opt.ok_or_else(ApiError::not_found)?)
        .map_err(|_| ApiError::internal())?;
    let sched = db::row_to_json_opt(
        &conn,
        "SELECT * FROM schedules WHERE id = ?1",
        &[&msg.schedule_id.clone()],
    )
    .map_err(|_| ApiError::internal())?
    .ok_or_else(ApiError::not_found)?;
    let owner_id = sched["owner_id"].as_str().unwrap_or_default().to_string();

    // ADR-MAIN-21：治理删除限于可访问课表（已发布或本人草稿）；他人草稿 404 防枚举
    if sched["status"].as_str() != Some("published") && owner_id != user.id {
        return Err(ApiError::not_found());
    }

    // 权限矩阵：删自己的留言（双方）OR 删本课表下他人留言（所有者治理；
    // 管理员按治理授权，来源 role == 'admin'，ADR-MAIN-18）
    let ctx = auth_ctx(&user, owner_id, Some(msg.author_id.clone()), true);
    let allowed = authorize_discussion_action(&ctx, &DiscussionAction::DeleteOwnMessage)
        || authorize_discussion_action(&ctx, &DiscussionAction::DeleteOthersMessage);
    if !allowed {
        return Err(ApiError::permission_denied());
    }

    let tx = conn.transaction().map_err(|_| ApiError::internal())?;
    let now = db::now_utc();
    // 软删除保留父子结构（§6.5 / §4.3 不变量 6：禁止物理删除）
    tx.execute(
        "UPDATE schedule_messages SET deleted_at = ?1, deleted_by = ?2 WHERE id = ?3",
        params![now, user.id, msg.id],
    )
    .map_err(|_| ApiError::internal())?;
    let row = db::row_to_json_opt(&tx, "SELECT * FROM schedule_messages WHERE id = ?1", &[&msg.id])
        .map_err(|_| ApiError::internal())?
        .ok_or_else(ApiError::internal)?;
    db::append_change_log(&tx, "schedule_messages", &msg.id, "upsert", &row, Some(&user.id))
        .map_err(|_| ApiError::internal())?;
    tx.commit().map_err(|_| ApiError::internal())?;
    Ok(Json(row).into_response())
}

