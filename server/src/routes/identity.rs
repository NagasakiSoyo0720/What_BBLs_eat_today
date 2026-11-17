//! SPEC-3.0 §4.5 身份端点（unit A）。
//!
//! 原则：服务器是壳，规则调 core 纯函数（identity::validate_username /
//! normalize_username）；写路径按 §5.4 单事务 core 校验→写入→append_change_log；
//! users 的 change_log payload 与一切响应永不包含 password_hash（§5.1）；
//! sessions / login_events 不同步，不写 change_log（ADR-10）。

use crate::auth;
use crate::db;
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::{ConnectInfo, Json, Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Router;
use rusqlite::{params, ErrorCode, Transaction, TransactionBehavior};
use sched_core::validate::ValidationError;
use serde_json::{json, Value};
use std::net::SocketAddr;

type Result<T> = std::result::Result<T, ApiError>;

/// 对外响应/审计视图的用户列（永不含 password_hash，§5.1）。
const USER_PUBLIC_COLS: &str =
    "id, username, display_name, role, status, avatar_text, created_at";
/// change_log payload 用列（额外带 schema_version，满足 core change_log 校验）。
const USER_PAYLOAD_COLS: &str =
    "id, username, display_name, role, status, avatar_text, created_at, schema_version, revoked";

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/auth/login", axum::routing::post(login))
        .route("/auth/logout", axum::routing::post(logout))
        .route("/users/me", axum::routing::get(get_me).patch(patch_me))
        .route("/users/me/logins", axum::routing::get(get_my_logins))
        .route("/users", axum::routing::get(list_users))
        .route("/admin/users", axum::routing::post(create_user))
        .route("/admin/users/{id}", axum::routing::patch(patch_user))
        .route(
            "/admin/users/{id}/reset-password",
            axum::routing::post(reset_password),
        )
        .route(
            "/admin/sessions/{id}/revoke",
            axum::routing::post(revoke_session),
        )
        .route(
            "/admin/users/{id}/revoke",
            axum::routing::post(revoke_account),
        )
}

fn internal() -> ApiError {
    ApiError::internal()
}

/// 已注销账号冻结：注销不可撤销（用户名永久保留、不占名额、内容不可见）。
fn account_revoked() -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        "ACCOUNT_REVOKED",
        "该账号已注销，用户名永久保留，不可再变更",
    )
}

/// `revoked` 在 `db::rows_to_json` 里被统一转成 JSON 布尔（与 sessions.revoked 同形），
/// 这里两种形态都认，避免 `as_i64()` 拿到 None 导致守卫被静默绕过。
fn is_revoked(row: &Value) -> bool {
    match row.get("revoked") {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        _ => false,
    }
}

fn idem_key(headers: &HeaderMap) -> Option<String> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
}

fn req_validation(field: &str, message: &str) -> ApiError {
    ApiError::validation(vec![ValidationError {
        field: field.to_string(),
        code: "MISSING_FIELD".to_string(),
        message: message.to_string(),
    }])
}

fn type_validation(field: &str, message: &str) -> ApiError {
    ApiError::validation(vec![ValidationError {
        field: field.to_string(),
        code: "TYPE_ERROR".to_string(),
        message: message.to_string(),
    }])
}

fn user_public_json(row: &Value) -> Value {
    let mut obj = serde_json::Map::new();
    for k in ["id", "username", "display_name", "role", "status", "avatar_text", "created_at"] {
        if let Some(v) = row.get(k) {
            obj.insert(k.to_string(), v.clone());
        }
    }
    Value::Object(obj)
}

fn user_payload_json(row: &Value) -> Value {
    // change_log users payload：完整记录但剔除 password_hash（本函数输入本就无该列）。
    let mut obj = row.as_object().cloned().unwrap_or_default();
    obj.remove("password_hash");
    if !obj.contains_key("schema_version") {
        obj.insert(
            "schema_version".to_string(),
            json!(sched_core::types::SCHEMA_VERSION),
        );
    }
    Value::Object(obj)
}

/// 按列读取单用户（cols 永不含 password_hash）。
fn query_user(conn: &rusqlite::Connection, id: &str, cols: &str) -> Result<Option<Value>> {
    db::row_to_json_opt(
        conn,
        &format!("SELECT {cols} FROM users WHERE id = ?1"),
        params![id],
    )
    .map_err(|_| internal())
}

// ---------------------------------------------------------------------------
// POST /auth/login
// ---------------------------------------------------------------------------

/// 登录查询列：含 password_hash 供校验，响应与 change_log 永不携带它。
const LOGIN_COLS: &str =
    "id, username, display_name, password_hash, role, status, avatar_text, created_at, revoked";

fn verify_existing(row: &Value, password: &str) -> Result<()> {
    let hash = row.get("password_hash").and_then(Value::as_str).unwrap_or_default();
    if !auth::verify_password(password, hash) {
        return Err(ApiError::auth_required());
    }
    // 已注销账号永不可登录：注销后 status 已被置为 disabled，但管理员若把它「启用」回去，
    // 仅凭 status 就会复活——必须同时看 revoked（注销是不可撤销的）。
    if is_revoked(row) {
        return Err(ApiError::auth_required());
    }
    // disabled 账号不复活、不释放名额：统一 401，不额外暴露存在性（ADR-10）。
    if row.get("status").and_then(Value::as_str) != Some("active") {
        return Err(ApiError::auth_required());
    }
    Ok(())
}

/// §4.1 LoginOrClaim：一个 `BEGIN IMMEDIATE` 事务内完成登录或占坑。
///
/// 六条语义：
/// 1. 用户名已存在：校验密码与 `status='active'`，成功即登录（满员也允许）；
/// 2. 用户名不存在且固定密码错误：`401 AUTH_REQUIRED`，零写入；
/// 3. 不存在、密码正确、`COUNT(*) < 6`：同事务建 user + change_log + session + login_event；
/// 4. 不存在、密码正确、`COUNT(*) >= 6`：`409 USER_LIMIT_REACHED`，零写入；
/// 5. 同名并发只产生一条用户；后续请求按已有账号登录，不得 `USERNAME_TAKEN`；
/// 6. 用户名非法：`400 VALIDATION_ERROR`；disabled 不复活。
async fn login(
    State(state): State<AppState>,
    parts: axum::http::request::Parts,
    Json(body): Json<Value>,
) -> Result<Response> {
    // Option<ConnectInfo<SocketAddr>> 语义：未挂 ConnectInfo 层时视为缺失，source_ip 存 NULL。
    let source_ip: Option<String> = parts
        .extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ci| ci.0.ip().to_string());
    // 缺字段统一 AUTH_REQUIRED（不暴露任何存在性）；语法非法才给 400。
    let raw_username = body
        .get("username")
        .and_then(Value::as_str)
        .ok_or_else(ApiError::auth_required)?;
    let password = body
        .get("password")
        .and_then(Value::as_str)
        .ok_or_else(ApiError::auth_required)?;
    let username =
        sched_core::identity::validate_username(raw_username).map_err(ApiError::validation)?;

    let conn = state.db.lock().map_err(|_| internal())?;
    // BEGIN IMMEDIATE：占坑的「查已有 → 判容量 → 插入」在写锁内完成，
    // 同名并发不可能产生第二行（U1.1）。
    let tx = Transaction::new_unchecked(&conn, TransactionBehavior::Immediate)
        .map_err(|_| internal())?;

    let existing = db::row_to_json_opt(&tx, &format!("SELECT {LOGIN_COLS} FROM users WHERE username = ?1"), params![username])
        .map_err(|_| internal())?;

    let mut claim: Option<(String, Value)> = None;
    let row: Value = match existing {
        Some(row) => {
            verify_existing(&row, password)?;
            row
        }
        None => {
            if !auth::fixed_password_matches(password, &state.config.fixed_password) {
                return Err(ApiError::auth_required());
            }
            if crate::limits::capacity_reached(&tx).map_err(|_| internal())? {
                return Err(ApiError::user_limit_reached());
            }
            let id = uuid::Uuid::new_v4().to_string();
            let now = db::now_utc();
            let hash = auth::hash_password(&state.config.fixed_password);
            let inserted = tx.execute(
                "INSERT INTO users (id, username, display_name, password_hash, role, status, avatar_text, created_at, schema_version)
                 VALUES (?1, ?2, ?3, ?4, 'user', 'active', NULL, ?5, 1)",
                params![id, username, username, hash, now],
            );
            match inserted {
                Ok(_) => {
                    let payload = json!({
                        "id": id,
                        "username": username,
                        "display_name": username,
                        "role": "user",
                        "status": "active",
                        "avatar_text": Value::Null,
                        "created_at": now,
                        "schema_version": sched_core::types::SCHEMA_VERSION,
                    });
                    claim = Some((id, payload.clone()));
                    payload
                }
                // 防御路径：若实现被换成多连接，同名并发插入仍按已有账号登录，
                // 绝不返回 USERNAME_TAKEN（§4.1 第 5 条）。
                Err(rusqlite::Error::SqliteFailure(e, _))
                    if e.code == ErrorCode::ConstraintViolation =>
                {
                    let again = db::row_to_json_opt(
                        &tx,
                        &format!("SELECT {LOGIN_COLS} FROM users WHERE username = ?1"),
                        params![username],
                    )
                    .map_err(|_| internal())?
                    .ok_or_else(internal)?;
                    verify_existing(&again, password)?;
                    again
                }
                Err(_) => return Err(internal()),
            }
        }
    };

    let now = db::now_utc();
    let token = auth::generate_token();
    let user_id = row["id"].as_str().unwrap_or_default().to_string();
    tx.execute(
        "INSERT INTO sessions (id, user_id, token_hash, created_at, last_seen_at, revoked, schema_version)
         VALUES (?1, ?2, ?3, ?4, ?4, 0, 1)",
        params![uuid::Uuid::new_v4().to_string(), user_id, auth::hash_token(&token), now],
    )
    .map_err(|_| internal())?;
    tx.execute(
        "INSERT INTO login_events (id, user_id, created_at, source_ip, schema_version)
         VALUES (?1, ?2, ?3, ?4, 1)",
        params![uuid::Uuid::new_v4().to_string(), user_id, now, source_ip],
    )
    .map_err(|_| internal())?;
    if let Some((id, payload)) = &claim {
        // 占坑建号的用户记录与 change_log 必须同事务（§4.1 / ADR-10）。
        db::append_change_log(&tx, "users", id, "upsert", payload, Some(id))
            .map_err(|_| internal())?;
    }

    let body = json!({ "user": user_public_json(&row) });
    tx.commit().map_err(|_| internal())?;

    let mut resp = (StatusCode::OK, Json(body)).into_response();
    resp.headers_mut()
        .insert(header::SET_COOKIE, auth::session_cookie(&token).to_string().parse().unwrap());
    Ok(resp)
}

// ---------------------------------------------------------------------------
// POST /auth/logout
// ---------------------------------------------------------------------------

async fn logout(user: auth::AuthUser, State(state): State<AppState>) -> Result<Json<Value>> {
    let conn = state.db.lock().map_err(|_| internal())?;
    conn.execute(
        "UPDATE sessions SET revoked = 1 WHERE id = ?1",
        params![user.session_id],
    )
    .map_err(|_| internal())?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------
// GET /users/me · PATCH /users/me
// ---------------------------------------------------------------------------

async fn get_me(user: auth::AuthUser, State(state): State<AppState>) -> Result<Json<Value>> {
    let conn = state.db.lock().map_err(|_| internal())?;
    let row = db::row_to_json_opt(
        &conn,
        &format!("SELECT {USER_PUBLIC_COLS} FROM users WHERE id = ?1"),
        params![user.id],
    )
    .map_err(|_| internal())?
    .ok_or_else(ApiError::not_found)?;
    Ok(Json(row))
}

async fn patch_me(
    user: auth::AuthUser,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    // 仅 display_name / avatar_text 可改，其余字段忽略（不得超编）。
    let mut errors: Vec<ValidationError> = Vec::new();
    let display_name = match body.get("display_name") {
        None => None,
        Some(v) => match v.as_str() {
            Some(s) => Some(s.to_string()),
            None => {
                errors.push(ValidationError {
                    field: "display_name".into(),
                    code: "TYPE_ERROR".into(),
                    message: "display_name must be a string".into(),
                });
                None
            }
        },
    };
    let avatar_text = match body.get("avatar_text") {
        None => None,
        Some(v) if v.is_null() => Some(None),
        Some(v) => match v.as_str() {
            Some(s) => Some(Some(s.to_string())),
            None => {
                errors.push(ValidationError {
                    field: "avatar_text".into(),
                    code: "TYPE_ERROR".into(),
                    message: "avatar_text must be a string or null".into(),
                });
                None
            }
        },
    };
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }

    let key = idem_key(&headers);
    let conn = state.db.lock().map_err(|_| internal())?;
    let tx = conn.unchecked_transaction().map_err(|_| internal())?;
    if let Some(k) = &key {
        if let Some(hit) = db::idempotency_lookup(&tx, &user.id, k).map_err(|_| internal())? {
            return Ok(Json(serde_json::from_str(&hit).map_err(|_| internal())?));
        }
    }

    let mut row = query_user(&tx, &user.id, USER_PAYLOAD_COLS)?
        .ok_or_else(ApiError::not_found)?;
    if let Some(dn) = &display_name {
        row["display_name"] = json!(dn);
    }
    if let Some(av) = &avatar_text {
        row["avatar_text"] = match av {
            Some(s) => json!(s),
            None => Value::Null,
        };
    }
    tx.execute(
        "UPDATE users SET display_name = ?2, avatar_text = ?3 WHERE id = ?1",
        params![
            user.id,
            row["display_name"].as_str().unwrap_or_default(),
            row["avatar_text"].as_str().map(|s| s.to_string())
        ],
    )
    .map_err(|_| internal())?;
    let payload = user_payload_json(&row);
    db::append_change_log(&tx, "users", &user.id, "upsert", &payload, Some(&user.id))
        .map_err(|_| internal())?;
    let response = user_public_json(&row);
    if let Some(k) = &key {
        db::idempotency_store(&tx, &user.id, k, &response.to_string())
            .map_err(|_| internal())?;
    }
    tx.commit().map_err(|_| internal())?;
    Ok(Json(response))
}

// ---------------------------------------------------------------------------
// GET /users/me/logins
// ---------------------------------------------------------------------------

async fn get_my_logins(
    user: auth::AuthUser,
    State(state): State<AppState>,
) -> Result<Json<Value>> {
    let conn = state.db.lock().map_err(|_| internal())?;
    let items = db::rows_to_json(
        &conn,
        "SELECT id, user_id, created_at, source_ip FROM login_events
         WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 20",
        params![user.id],
    )
    .map_err(|_| internal())?;
    Ok(Json(Value::Array(items)))
}

// ---------------------------------------------------------------------------
// GET /users
// ---------------------------------------------------------------------------

async fn list_users(
    _user: auth::AuthUser,
    State(state): State<AppState>,
) -> Result<Json<Value>> {
    let conn = state.db.lock().map_err(|_| internal())?;
    let items = db::rows_to_json(
        &conn,
        &format!("SELECT {USER_PUBLIC_COLS} FROM users ORDER BY created_at"),
        &[],
    )
    .map_err(|_| internal())?;
    Ok(Json(Value::Array(items)))
}

// ---------------------------------------------------------------------------
// POST /admin/users
// ---------------------------------------------------------------------------

async fn create_user(
    admin: auth::AdminUser,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let raw_username = body
        .get("username")
        .and_then(Value::as_str)
        .ok_or_else(|| req_validation("username", "username is required and must be a string"))?;
    let display_name = match body.get("display_name") {
        None => None,
        Some(v) => Some(
            v.as_str()
                .ok_or_else(|| type_validation("display_name", "display_name must be a string"))?
                .to_string(),
        ),
    };

    // core 纯函数校验（§4.1：控制字符过滤 + NFC + 长度 1..=64）。
    let username =
        sched_core::identity::validate_username(raw_username).map_err(ApiError::validation)?;

    let key = idem_key(&headers);
    let conn = state.db.lock().map_err(|_| internal())?;
    // §4.1：管理员建号与登录占坑共用同一容量判定，事务行为一致。
    let tx = Transaction::new_unchecked(&conn, TransactionBehavior::Immediate)
        .map_err(|_| internal())?;
    if let Some(k) = &key {
        if let Some(hit) = db::idempotency_lookup(&tx, &admin.0.id, k).map_err(|_| internal())? {
            return Ok(Json(serde_json::from_str(&hit).map_err(|_| internal())?));
        }
    }

    // NFC 规范化后精确比较的全局唯一性。
    let taken: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM users WHERE username = ?1)",
            params![username],
            |r| r.get(0),
        )
        .map_err(|_| internal())?;
    if taken {
        return Err(ApiError::username_taken());
    }
    // §4.1：管理员建号不得绕过 6 人上限。
    if crate::limits::capacity_reached(&tx).map_err(|_| internal())? {
        return Err(ApiError::user_limit_reached());
    }

    let id = uuid::Uuid::new_v4().to_string();
    let now = db::now_utc();
    let display = display_name.unwrap_or_else(|| username.clone());
    let hash = auth::hash_password(&state.config.fixed_password);
    tx.execute(
        "INSERT INTO users (id, username, display_name, password_hash, role, status, avatar_text, created_at, schema_version)
         VALUES (?1, ?2, ?3, ?4, 'user', 'active', NULL, ?5, 1)",
        params![id, username, display, hash, now],
    )
    .map_err(|_| internal())?;

    let payload = json!({
        "id": id, "username": username, "display_name": display,
        "role": "user", "status": "active", "avatar_text": Value::Null,
        "created_at": now, "schema_version": sched_core::types::SCHEMA_VERSION,
    });
    db::append_change_log(&tx, "users", &id, "upsert", &payload, Some(&admin.0.id))
        .map_err(|_| internal())?;
    let response = user_public_json(&payload);
    if let Some(k) = &key {
        db::idempotency_store(&tx, &admin.0.id, k, &response.to_string())
            .map_err(|_| internal())?;
    }
    tx.commit().map_err(|_| internal())?;
    Ok(Json(response))
}

// ---------------------------------------------------------------------------
// POST /admin/users/{id}/reset-password
// ---------------------------------------------------------------------------

/// E-2：把账号密码重置回服务器统一固定密码。
///
/// 为什么需要它：3.0.0 的目的是"把课表发给同学用"，而新建账号的初始密码
/// 由服务器 `FIXED_PASSWORD` 统一管理、客户端无法读取（ADR-10 不落明文）。
/// 管理员改过 FIXED_PASSWORD 或同学忘记密码时，没有这个动作就只能重装服务器。
/// 只改 password_hash，不写审计变更日志（哈希不得进同步通道）。
async fn reset_password(
    admin: auth::AdminUser,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    let hash = auth::hash_password(&state.config.fixed_password);
    let conn = state.db.lock().map_err(|_| internal())?;
    let tx = conn.unchecked_transaction().map_err(|_| internal())?;

    let target = query_user(&tx, &id, USER_PAYLOAD_COLS)?.ok_or_else(ApiError::not_found)?;
    // 已注销账号不改密码：它已无法登录，重置只会让「注销」看起来像还能复活。
    if is_revoked(&target) {
        return Err(account_revoked());
    }
    let username = target
        .get("username")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    tx.execute(
        "UPDATE users SET password_hash = ?1 WHERE id = ?2",
        params![hash, id],
    )
    .map_err(|_| internal())?;
    tx.commit().map_err(|_| internal())?;

    // 重置不改会话：已登录设备继续有效，由管理员按需吊销。
    tracing::info!(admin = %admin.0.id, target = %id, "admin reset password to server default");
    Ok(Json(json!({ "ok": true, "username": username })))
}

// ---------------------------------------------------------------------------
// PATCH /admin/users/{id}
// ---------------------------------------------------------------------------

async fn patch_user(
    admin: auth::AdminUser,
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let new_status = match body.get("status") {
        None | Some(Value::Null) => None,
        Some(v) => match v.as_str() {
            Some(s @ ("active" | "disabled")) => Some(s.to_string()),
            _ => {
                return Err(ApiError::validation(vec![ValidationError {
                    field: "status".into(),
                    code: "INVALID_ENUM".into(),
                    message: "status must be 'active' or 'disabled'".into(),
                }]))
            }
        },
    };
    let new_role = match body.get("role") {
        None | Some(Value::Null) => None,
        Some(v) => match v.as_str() {
            Some(s @ ("user" | "admin")) => Some(s.to_string()),
            _ => {
                return Err(ApiError::validation(vec![ValidationError {
                    field: "role".into(),
                    code: "INVALID_ENUM".into(),
                    message: "role must be 'user' or 'admin'".into(),
                }]))
            }
        },
    };

    let key = idem_key(&headers);
    let conn = state.db.lock().map_err(|_| internal())?;
    let tx = conn.unchecked_transaction().map_err(|_| internal())?;
    if let Some(k) = &key {
        if let Some(hit) = db::idempotency_lookup(&tx, &admin.0.id, k).map_err(|_| internal())? {
            return Ok(Json(serde_json::from_str(&hit).map_err(|_| internal())?));
        }
    }

    let target = query_user(&tx, &id, USER_PAYLOAD_COLS)?.ok_or_else(ApiError::not_found)?;
    let cur_role = target.get("role").and_then(Value::as_str).unwrap_or("");
    let cur_status = target.get("status").and_then(Value::as_str).unwrap_or("");

    // 注销不可撤销：已注销账号冻结。否则管理员「启用」一下就会让 status 回到 active，
    // 而 revoked 仍为 1（不占名额），形成「能登录但不占名额」的漏洞。
    if is_revoked(&target) {
        return Err(account_revoked());
    }

    // ADR-10：不得停用自己。
    if id == admin.0.id && new_status.as_deref() == Some("disabled") {
        return Err(ApiError::permission_denied());
    }
    // ADR-10：不得移除最后一名有效管理员（停用或降级导致 active 管理员减一）。
    let removes_active_admin = cur_role == "admin"
        && cur_status == "active"
        && (new_status.as_deref() == Some("disabled") || new_role.as_deref() == Some("user"));
    if removes_active_admin {
        let others: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active' AND id != ?1",
                params![id],
                |r| r.get(0),
            )
            .map_err(|_| internal())?;
        if others == 0 {
            return Err(ApiError::permission_denied());
        }
    }

    let mut row = target.clone();
    if let Some(s) = &new_status {
        row["status"] = json!(s);
    }
    if let Some(r) = &new_role {
        row["role"] = json!(r);
    }
    tx.execute(
        "UPDATE users SET role = ?2, status = ?3 WHERE id = ?1",
        params![
            id,
            row["role"].as_str().unwrap_or_default(),
            row["status"].as_str().unwrap_or_default()
        ],
    )
    .map_err(|_| internal())?;
    // 停用立即失效该用户全部会话（§4.1）。
    if new_status.as_deref() == Some("disabled") {
        tx.execute(
            "UPDATE sessions SET revoked = 1 WHERE user_id = ?1 AND revoked = 0",
            params![id],
        )
        .map_err(|_| internal())?;
    }
    let payload = user_payload_json(&row);
    db::append_change_log(&tx, "users", &id, "upsert", &payload, Some(&admin.0.id))
        .map_err(|_| internal())?;
    let response = user_public_json(&payload);
    if let Some(k) = &key {
        db::idempotency_store(&tx, &admin.0.id, k, &response.to_string())
            .map_err(|_| internal())?;
    }
    tx.commit().map_err(|_| internal())?;
    Ok(Json(response))
}

// ---------------------------------------------------------------------------
// POST /admin/sessions/{id}/revoke
// ---------------------------------------------------------------------------

async fn revoke_session(
    _admin: auth::AdminUser,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    let conn = state.db.lock().map_err(|_| internal())?;
    let n = conn
        .execute("UPDATE sessions SET revoked = 1 WHERE id = ?1", params![id])
        .map_err(|_| internal())?;
    if n == 0 {
        return Err(ApiError::not_found());
    }
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------
// POST /admin/users/{id}/revoke —— 管理员注销账号
// ---------------------------------------------------------------------------

/// 管理员注销账号（软删除）：
/// - 仅管理员可调用（AdminUser 提取器）。
/// - 账号行保留：维系治理外键（提案人/选民/选票），用户名不释放、不可重用。
/// - status 置 disabled、revoked 置 1：不可登录、不占名额、内容对其他用户不可见。
/// - 吊销该用户全部会话。
/// - 为该用户的共享实体（课表族/感想/留言/作息）写 delete 变更，令其他客户端
///   删除此前同步的本地副本；治理实体不动（历史公开、外键有效）。
async fn revoke_account(
    admin: auth::AdminUser,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    // 不可注销自己。
    if id == admin.0.id {
        return Err(ApiError::permission_denied());
    }
    let conn = state.db.lock().map_err(|_| internal())?;
    let tx = conn.unchecked_transaction().map_err(|_| internal())?;

    let target = query_user(&tx, &id, USER_PAYLOAD_COLS)?.ok_or_else(ApiError::not_found)?;
    let cur_role = target.get("role").and_then(Value::as_str).unwrap_or("");
    let cur_status = target.get("status").and_then(Value::as_str).unwrap_or("");
    let already_revoked: i64 = tx
        .query_row("SELECT revoked FROM users WHERE id = ?1", params![id], |r| r.get(0))
        .map_err(|_| internal())?;
    if already_revoked != 0 {
        // 幂等：已注销再次调用直接返回成功，不重复写日志。
        tx.commit().map_err(|_| internal())?;
        return Ok(Json(json!({ "ok": true, "id": id, "alreadyRevoked": true })));
    }
    // 不可移除最后一名有效管理员（注销等同于停用 + 名额释放）。
    if cur_role == "admin" && cur_status == "active" {
        let others: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active' AND revoked = 0 AND id != ?1",
                params![id],
                |r| r.get(0),
            )
            .map_err(|_| internal())?;
        if others == 0 {
            return Err(ApiError::permission_denied());
        }
    }

    // 1) 账号置停用 + 注销标记。
    tx.execute(
        "UPDATE users SET status = 'disabled', revoked = 1 WHERE id = ?1",
        params![id],
    )
    .map_err(|_| internal())?;
    // 2) 吊销该用户全部会话。
    tx.execute(
        "UPDATE sessions SET revoked = 1 WHERE user_id = ?1 AND revoked = 0",
        params![id],
    )
    .map_err(|_| internal())?;

    // 3) 为该用户的共享内容写 delete 事件，让其他客户端移除本地副本。
    //    delete 事件在 sync 侧不受注销隐藏过滤（见 sync.rs），因此会正常推送。
    let content_entities: [(&str, &str); 5] = [
        ("schedules", "owner_id"),
        ("schedule_entry_identities", "owner_id"),
        ("reflections", "author_id"),
        ("schedule_messages", "author_id"),
        ("time_configs", "user_id"),
    ];
    for (entity, owner_col) in content_entities {
        let ids: Vec<String> = {
            let mut stmt = tx
                .prepare(&format!("SELECT id FROM {entity} WHERE {owner_col} = ?1"))
                .map_err(|_| internal())?;
            let rows = stmt
                .query_map(params![id], |r| r.get::<_, String>(0))
                .map_err(|_| internal())?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r.map_err(|_| internal())?);
            }
            out
        };
        for eid in ids {
            let payload = json!({ "id": eid, "schema_version": sched_core::types::SCHEMA_VERSION });
            db::append_change_log(&tx, entity, &eid, "delete", &payload, Some(&admin.0.id))
                .map_err(|_| internal())?;
        }
    }
    // 条目随课表删除而失去父记录；其镜像行由客户端按 delete 事件清除。
    let entry_ids: Vec<String> = {
        let mut stmt = tx
            .prepare(
                "SELECT e.id FROM schedule_entries e JOIN schedules s ON s.id = e.schedule_id \
                 WHERE s.owner_id = ?1",
            )
            .map_err(|_| internal())?;
        let rows = stmt
            .query_map(params![id], |r| r.get::<_, String>(0))
            .map_err(|_| internal())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|_| internal())?);
        }
        out
    };
    for eid in entry_ids {
        let payload = json!({ "id": eid, "schema_version": sched_core::types::SCHEMA_VERSION });
        db::append_change_log(&tx, "schedule_entries", &eid, "delete", &payload, Some(&admin.0.id))
            .map_err(|_| internal())?;
    }

    // 4) 发一条 users upsert（status=disabled，供客户端显示；revoked 不进 payload）。
    let mut row = target.clone();
    row["status"] = json!("disabled");
    let payload = user_payload_json(&row);
    db::append_change_log(&tx, "users", &id, "upsert", &payload, Some(&admin.0.id))
        .map_err(|_| internal())?;

    tx.commit().map_err(|_| internal())?;
    tracing::info!(admin = %admin.0.id, target = %id, "admin revoked account");
    Ok(Json(json!({ "ok": true, "id": id })))
}
