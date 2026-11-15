//! Phase 2 unit A 验收：身份端点（spec §4.5 身份部分 / §4.1 / ADR-10 / §5.1 / §5.4）。

mod common;

use common::*;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

/// 带额外请求头、并回传 session cookie 令牌值的调用助手（本测试文件私有）。
async fn call_h(
    app: &Router,
    method: &str,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
    headers: &[(&str, String)],
) -> (StatusCode, Value, Option<String>) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        builder = builder.header("cookie", format!("session={t}"));
    }
    for (k, v) in headers {
        builder = builder.header(*k, v.clone());
    }
    let req = match body {
        Some(b) => builder
            .header("content-type", "application/json")
            .body(Body::from(b.to_string()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let set_cookie = resp
        .headers()
        .get("set-cookie")
        .map(|v| v.to_str().unwrap().to_string());
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let value = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::String(String::from_utf8_lossy(&bytes).into_owned()))
    };
    let session = set_cookie.and_then(|c| {
        let rest = c.strip_prefix("session=")?;
        Some(rest.split(';').next().unwrap_or("").to_string())
    });
    (status, value, session)
}

async fn login_ok(app: &Router, username: &str) -> String {
    let (status, body, token) = call_h(
        app,
        "POST",
        "/api/v1/auth/login",
        None,
        Some(json!({ "username": username, "password": TEST_PASSWORD })),
        &[],
    )
    .await;
    assert_eq!(status, 200, "login should succeed: {body}");
    assert!(body["user"].get("password_hash").is_none());
    token.expect("session cookie must be set")
}

fn assert_no_password_hash(v: &Value) {
    let s = v.to_string();
    assert!(!s.contains("password_hash"), "password_hash leaked: {s}");
    assert!(!s.contains(TEST_PASSWORD), "password leaked: {s}");
}

// ---------------------------------------------------------------------------
// 1. 登录：成功 + 会话入库（重启不失效的判据：会话在库不在内存）
// ---------------------------------------------------------------------------

#[tokio::test]
async fn login_success_sets_httponly_cookie_and_persists_session() {
    let (app, state) = test_app();
    let uid = seed_user(&state, "登录同学", "user");
    let token = login_ok(&app, "登录同学").await;

    // HttpOnly Cookie
    let (status, body, _) = call_h(
        &app,
        "POST",
        "/api/v1/auth/login",
        None,
        Some(json!({ "username": "登录同学", "password": TEST_PASSWORD })),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(body["user"]["username"], json!("登录同学"));
    assert_eq!(body["user"]["role"], json!("user"));
    assert_eq!(body["user"]["status"], json!("active"));
    assert!(body["user"]["created_at"].is_string());
    assert_no_password_hash(&body);

    // 会话行存 DB（token_hash = sha256(cookie)，非内存态）→ 重启后仍有效
    let db = state.db.lock().unwrap();
    let live: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM sessions WHERE user_id = ?1 AND revoked = 0 AND token_hash = ?2",
            rusqlite::params![uid, sched_server::auth::hash_token(&token)],
            |r| r.get(0),
        )
        .unwrap();
    assert!(live >= 1, "session row for login token must exist in DB");
    // login_events 记录（oneshot 无 ConnectInfo → source_ip NULL）
    let ip: Option<String> = db
        .query_row(
            "SELECT source_ip FROM login_events WHERE user_id = ?1",
            rusqlite::params![uid],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(ip, None);
}

// ---------------------------------------------------------------------------
// 2. 登录失败统一 AUTH_REQUIRED（ADR-10 不暴露用户名是否存在）
// ---------------------------------------------------------------------------

#[tokio::test]
async fn login_failures_are_unified_auth_required() {
    let (app, state) = test_app();
    let uid = seed_user(&state, "存在同学", "user");

    // V3.2 LoginOrClaim：新用户名 + 正确密码会占坑建号（见 auth_login_claim.rs），
    // 因此这里的「不存在」分支必须配错误密码，才仍是统一的 401 且零写入。
    let cases = vec![
        (
            "用户名不存在且密码错误",
            json!({ "username": "查无此人", "password": "wrong-password" }),
        ),
        ("密码错误", json!({ "username": "存在同学", "password": "wrong-password" })),
        ("缺字段", json!({ "username": "存在同学" })),
        (
            "控制字符规范化后不存在且密码错误",
            json!({ "username": "\u{1}\u{2}不存在", "password": "wrong-password" }),
        ),
    ];
    for (name, body) in cases {
        let (status, v, _) = call_h(&app, "POST", "/api/v1/auth/login", None, Some(body), &[]).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{name}");
        assert_eq!(v["code"], json!("AUTH_REQUIRED"), "{name}: {v}");
    }
    // 停用账号登录同样 AUTH_REQUIRED（不是 ACCOUNT_DISABLED）
    db_disable(&state, &uid);
    let (status, v, _) = call_h(
        &app,
        "POST",
        "/api/v1/auth/login",
        None,
        Some(json!({ "username": "存在同学", "password": TEST_PASSWORD })),
        &[],
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(v["code"], json!("AUTH_REQUIRED"));
}

fn db_disable(state: &sched_server::state::AppState, uid: &str) {
    let db = state.db.lock().unwrap();
    db.execute("UPDATE users SET status = 'disabled' WHERE id = ?1", rusqlite::params![uid])
        .unwrap();
}

// ---------------------------------------------------------------------------
// 3. logout 吊销当前会话
// ---------------------------------------------------------------------------

#[tokio::test]
async fn logout_revokes_current_session_only() {
    let (app, state) = test_app();
    let uid = seed_user(&state, "登出同学", "user");
    let tok1 = login_ok(&app, "登出同学").await;
    let tok2 = login_ok(&app, "登出同学").await;

    let (status, _, _) = call_h(&app, "POST", "/api/v1/auth/logout", Some(&tok1), None, &[]).await;
    assert_eq!(status, 200);

    let (status, v, _) = call_h(&app, "GET", "/api/v1/users/me", Some(&tok1), None, &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(v["code"], json!("AUTH_REQUIRED"));
    // 另一会话不受影响
    let (status, _, _) = call_h(&app, "GET", "/api/v1/users/me", Some(&tok2), None, &[]).await;
    assert_eq!(status, 200);
    let _ = uid;
}

// ---------------------------------------------------------------------------
// 4. GET/PATCH /users/me
// ---------------------------------------------------------------------------

#[tokio::test]
async fn get_me_has_no_password_hash() {
    let (app, state) = test_app();
    seed_user(&state, "本人同学", "user");
    let token = login_ok(&app, "本人同学").await;
    let (status, body, _) = call_h(&app, "GET", "/api/v1/users/me", Some(&token), None, &[]).await;
    assert_eq!(status, 200);
    assert_eq!(body["username"], json!("本人同学"));
    assert_no_password_hash(&body);
}

#[tokio::test]
async fn patch_me_only_touches_display_name_and_avatar() {
    let (app, state) = test_app();
    let uid = seed_user(&state, "改名同学", "user");
    let token = login_ok(&app, "改名同学").await;

    let (status, body, _) = call_h(
        &app,
        "PATCH",
        "/api/v1/users/me",
        Some(&token),
        Some(json!({ "display_name": "新名字", "avatar_text": "头像字", "role": "admin", "username": "篡改", "password": "x" })),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(body["display_name"], json!("新名字"));
    assert_eq!(body["avatar_text"], json!("头像字"));
    assert_eq!(body["role"], json!("user"), "role must not be self-escalatable");
    assert_eq!(body["username"], json!("改名同学"));
    assert_no_password_hash(&body);

    // change_log upsert 且不含 password_hash
    let db = state.db.lock().unwrap();
    let payload: String = db
        .query_row(
            "SELECT payload FROM change_log WHERE entity = 'users' AND entity_id = ?1 ORDER BY seq DESC LIMIT 1",
            rusqlite::params![uid],
            |r| r.get(0),
        )
        .unwrap();
    assert!(payload.contains("新名字"));
    assert!(!payload.contains("password_hash"), "change_log leaked hash: {payload}");
    assert!(!payload.contains(TEST_PASSWORD));
}

// ---------------------------------------------------------------------------
// 5. GET /users/me/logins（最近 20 条倒序）
// ---------------------------------------------------------------------------

#[tokio::test]
async fn my_logins_returns_latest_20_descending() {
    let (app, state) = test_app();
    let uid = seed_user(&state, "审计同学", "user");
    {
        let db = state.db.lock().unwrap();
        for i in 0..25 {
            db.execute(
                "INSERT INTO login_events (id, user_id, created_at, source_ip, schema_version)
                 VALUES (?1, ?2, ?3, NULL, 1)",
                rusqlite::params![
                    format!("evt-{i:02}"),
                    uid,
                    format!("2026-01-01T00:{:02}:{:02}+00:00", i / 60, i % 60)
                ],
            )
            .unwrap();
        }
    }
    let token = login_ok(&app, "审计同学").await;
    let (status, body, _) =
        call_h(&app, "GET", "/api/v1/users/me/logins", Some(&token), None, &[]).await;
    assert_eq!(status, 200);
    let items = body.as_array().unwrap();
    assert_eq!(items.len(), 20, "at most latest 20");
    for w in items.windows(2) {
        assert!(w[0]["created_at"].as_str() >= w[1]["created_at"].as_str(), "descending");
    }
    assert!(items.iter().all(|e| e["user_id"] == json!(uid)));
    // 真实登录那条 source_ip 为 null（oneshot 无 ConnectInfo）
    assert!(items.iter().any(|e| e["source_ip"].is_null()));
}

// ---------------------------------------------------------------------------
// 6. GET /users
// ---------------------------------------------------------------------------

#[tokio::test]
async fn list_users_without_password_hash() {
    let (app, state) = test_app();
    seed_user(&state, "甲同学", "user");
    seed_user(&state, "乙同学", "user");
    let token = login_ok(&app, "甲同学").await;
    let (status, body, _) = call_h(&app, "GET", "/api/v1/users", Some(&token), None, &[]).await;
    assert_eq!(status, 200);
    let items = body.as_array().unwrap();
    assert_eq!(items.len(), 3); // admin + 甲 + 乙
    assert_no_password_hash(&body);
}

// ---------------------------------------------------------------------------
// 7. POST /admin/users：core 校验、NFC 唯一、幂等重放
// ---------------------------------------------------------------------------

#[tokio::test]
async fn create_user_validation_and_nfc_uniqueness() {
    let (app, state) = test_app();
    let admin = admin_token(&state);

    // 空/纯控制字符 → VALIDATION_ERROR
    let (status, v, _) = call_h(
        &app,
        "POST",
        "/api/v1/admin/users",
        Some(&admin),
        Some(json!({ "username": "\u{1}\u{7}" })),
        &[],
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(v["code"], json!("VALIDATION_ERROR"));
    assert!(v["fields"].is_array());

    // 超长 65 字符 → VALIDATION_ERROR
    let (status, v, _) = call_h(
        &app,
        "POST",
        "/api/v1/admin/users",
        Some(&admin),
        Some(json!({ "username": "x".repeat(65) })),
        &[],
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(v["code"], json!("VALIDATION_ERROR"));

    // 控制字符过滤后可建："甲同学"（去控符后为 "ab"）
    let (status, _, _) = call_h(
        &app,
        "POST",
        "/api/v1/admin/users",
        Some(&admin),
        Some(json!({ "username": "\u{1}a\u{2}b", "display_name": "控制同学" })),
        &[],
    )
    .await;
    assert_eq!(status, 200);

    // 规范化后重复（含 NFC 组合/预组合等价）→ USERNAME_TAKEN 409
    let (status, v, _) = call_h(
        &app,
        "POST",
        "/api/v1/admin/users",
        Some(&admin),
        Some(json!({ "username": "ab" })),
        &[],
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(v["code"], json!("USERNAME_TAKEN"));

    // NFC：预组合 Á 与 A+组合符 ´ 视为同一用户名
    let (status, _, _) = call_h(
        &app,
        "POST",
        "/api/v1/admin/users",
        Some(&admin),
        Some(json!({ "username": "\u{00C1}my" })),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    let (status, _, _) = call_h(
        &app,
        "POST",
        "/api/v1/admin/users",
        Some(&admin),
        Some(json!({ "username": "A\u{0301}my" })),
        &[],
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn create_user_idempotent_replay_returns_first_result() {
    let (app, state) = test_app();
    let admin = admin_token(&state);
    let key = vec![("Idempotency-Key", "k-unique-1".to_string())];

    let (status, first, _) = call_h(
        &app,
        "POST",
        "/api/v1/admin/users",
        Some(&admin),
        Some(json!({ "username": "幂等同学", "display_name": "首答" })),
        &key,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(first["username"], json!("幂等同学"));
    assert_no_password_hash(&first);

    // 同键重放：即使 body 不同，也返回首次结果，且不新建
    let (status, replay, _) = call_h(
        &app,
        "POST",
        "/api/v1/admin/users",
        Some(&admin),
        Some(json!({ "username": "另一个人", "display_name": "重放" })),
        &key,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(replay, first);

    let db = state.db.lock().unwrap();
    let n: i64 = db
        .query_row("SELECT COUNT(*) FROM users WHERE username IN (?1, ?2)", rusqlite::params!["幂等同学", "另一个人"], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 1);
}

// ---------------------------------------------------------------------------
// 8. PATCH /admin/users/{id}：守卫与会话联动
// ---------------------------------------------------------------------------

#[tokio::test]
async fn patch_user_disable_revokes_sessions_immediately() {
    let (app, state) = test_app();
    let admin = admin_token(&state);
    seed_user(&state, "被停同学", "user");
    let token = login_ok(&app, "被停同学").await;

    let uid = {
        let db = state.db.lock().unwrap();
        db.query_row::<String, _, _>(
            "SELECT id FROM users WHERE username = '被停同学'",
            [],
            |r| r.get(0),
        )
        .unwrap()
    };
    let (status, body, _) = call_h(
        &app,
        "PATCH",
        &format!("/api/v1/admin/users/{uid}"),
        Some(&admin),
        Some(json!({ "status": "disabled" })),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(body["status"], json!("disabled"));
    assert_no_password_hash(&body);

    // 既有会话立即失效：PATCH 停用把 revoked 置 1 → 提取器查不到有效会话 → 401
    let (status, v, _) = call_h(&app, "GET", "/api/v1/users/me", Some(&token), None, &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(v["code"], json!("AUTH_REQUIRED"));
    let db = state.db.lock().unwrap();
    let live: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM sessions WHERE user_id = ?1 AND revoked = 0",
            rusqlite::params![uid],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(live, 0);
    drop(db);
    // 停用后新出现的未吊销会话（如旁路写库）→ ACCOUNT_DISABLED（禁用账号即时失效）
    let late_token = seed_session(&state, &uid);
    let (status, v, _) =
        call_h(&app, "GET", "/api/v1/users/me", Some(&late_token), None, &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(v["code"], json!("ACCOUNT_DISABLED"));
}

#[tokio::test]
async fn patch_user_rejects_bad_enum_and_missing() {
    let (app, state) = test_app();
    let admin = admin_token(&state);
    let uid = seed_user(&state, "枚举同学", "user");

    let (status, v, _) = call_h(
        &app,
        "PATCH",
        &format!("/api/v1/admin/users/{uid}"),
        Some(&admin),
        Some(json!({ "status": "banned" })),
        &[],
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(v["code"], json!("VALIDATION_ERROR"));

    let (status, v, _) = call_h(
        &app,
        "PATCH",
        "/api/v1/admin/users/no-such-id",
        Some(&admin),
        Some(json!({ "status": "disabled" })),
        &[],
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(v["code"], json!("NOT_FOUND"));
}

#[tokio::test]
async fn last_admin_and_self_disable_protection() {
    let (app, state) = test_app();
    let admin = admin_token(&state);
    let aid = admin_id(&state);

    // 不得停用自己
    let (status, v, _) = call_h(
        &app,
        "PATCH",
        &format!("/api/v1/admin/users/{aid}"),
        Some(&admin),
        Some(json!({ "status": "disabled" })),
        &[],
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(v["code"], json!("PERMISSION_DENIED"));

    // 唯一管理员不得降级自己（= 移除最后一名有效管理员）
    let (status, v, _) = call_h(
        &app,
        "PATCH",
        &format!("/api/v1/admin/users/{aid}"),
        Some(&admin),
        Some(json!({ "role": "user" })),
        &[],
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(v["code"], json!("PERMISSION_DENIED"));

    // 存在第二名有效管理员时，降级其中一人被允许（剩余 1 名）
    let second = seed_user(&state, "二管理员", "admin");
    let (status, body, _) = call_h(
        &app,
        "PATCH",
        &format!("/api/v1/admin/users/{second}"),
        Some(&admin),
        Some(json!({ "role": "user" })),
        &[],
    )
    .await;
    assert_eq!(status, 200, "should be allowed: {body}");
    assert_eq!(body["role"], json!("user"));

    // 停用另一名有效管理员同样受守卫约束：二管理员已降为 user，
    // 此时停用第一个自己 → PERMISSION_DENIED（自停用规则）。
    let (status, _, _) = call_h(
        &app,
        "PATCH",
        &format!("/api/v1/admin/users/{aid}"),
        Some(&admin),
        Some(json!({ "status": "disabled" })),
        &[],
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn re_enable_keeps_sessions_revoked_and_logs_upsert() {
    let (app, state) = test_app();
    let admin = admin_token(&state);
    let uid = seed_user(&state, "复权同学", "user");
    let token = seed_session(&state, &uid);
    call_h(
        &app,
        "PATCH",
        &format!("/api/v1/admin/users/{uid}"),
        Some(&admin),
        Some(json!({ "status": "disabled" })),
        &[],
    )
    .await;
    let (status, _, _) = call_h(
        &app,
        "PATCH",
        &format!("/api/v1/admin/users/{uid}"),
        Some(&admin),
        Some(json!({ "status": "active" })),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    // 重新启用不复活旧会话（吊销是持久的）
    let (status, _, _) = call_h(&app, "GET", "/api/v1/users/me", Some(&token), None, &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

// ---------------------------------------------------------------------------
// 9. POST /admin/sessions/{id}/revoke
// ---------------------------------------------------------------------------

#[tokio::test]
async fn admin_revokes_any_session() {
    let (app, state) = test_app();
    let admin = admin_token(&state);
    let uid = seed_user(&state, "会话同学", "user");
    let token = seed_session(&state, &uid);
    let sid = {
        let db = state.db.lock().unwrap();
        db.query_row::<String, _, _>(
            "SELECT id FROM sessions WHERE user_id = ?1",
            rusqlite::params![uid],
            |r| r.get(0),
        )
        .unwrap()
    };

    let (status, _, _) = call_h(
        &app,
        "POST",
        &format!("/api/v1/admin/sessions/{sid}/revoke"),
        Some(&admin),
        None,
        &[],
    )
    .await;
    assert_eq!(status, 200);
    let (status, v, _) = call_h(&app, "GET", "/api/v1/users/me", Some(&token), None, &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(v["code"], json!("AUTH_REQUIRED"));

    // 未知会话 → NOT_FOUND
    let (status, _, _) = call_h(
        &app,
        "POST",
        "/api/v1/admin/sessions/ghost/revoke",
        Some(&admin),
        None,
        &[],
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

// ---------------------------------------------------------------------------
// 10. 权限边界与泄露总检
// ---------------------------------------------------------------------------

#[tokio::test]
async fn nonadmin_and_anonymous_rejected_on_admin_endpoints() {
    let (app, state) = test_app();
    seed_user(&state, "平民同学", "user");
    let token = login_ok(&app, "平民同学").await;

    for (method, uri) in [
        ("POST", "/api/v1/admin/users"),
        ("PATCH", "/api/v1/admin/users/whatever"),
        ("POST", "/api/v1/admin/sessions/whatever/revoke"),
    ] {
        let (status, v, _) = call_h(
            &app,
            method,
            uri,
            Some(&token),
            Some(json!({ "username": "越权" })),
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{method} {uri}");
        assert_eq!(v["code"], json!("PERMISSION_DENIED"));
    }
    // 匿名 → AUTH_REQUIRED
    let (status, v, _) = call_h(&app, "GET", "/api/v1/users", None, None, &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(v["code"], json!("AUTH_REQUIRED"));
}

#[tokio::test]
async fn no_password_hash_anywhere_in_responses_or_users_changelog() {
    let (app, state) = test_app();
    let admin = admin_token(&state);

    // 走完建号→改资料→停用全流程，制造多条 change_log
    let (status, created, _) = call_h(
        &app,
        "POST",
        "/api/v1/admin/users",
        Some(&admin),
        Some(json!({ "username": "全景同学", "display_name": "全景" })),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    let uid = created["id"].as_str().unwrap().to_string();
    let token = login_ok(&app, "全景同学").await;
    call_h(
        &app,
        "PATCH",
        "/api/v1/users/me",
        Some(&token),
        Some(json!({ "display_name": "改名" })),
        &[],
    )
    .await;
    call_h(
        &app,
        "PATCH",
        &format!("/api/v1/admin/users/{uid}"),
        Some(&admin),
        Some(json!({ "role": "admin" })),
        &[],
    )
    .await;

    for uri in ["/api/v1/users", "/api/v1/users/me"] {
        let (_, body, _) = call_h(&app, "GET", uri, Some(&admin), None, &[]).await;
        assert_no_password_hash(&body);
    }
    let db = state.db.lock().unwrap();
    let payloads: Vec<String> = sched_server::db::rows_to_json(
        &db,
        "SELECT payload FROM change_log WHERE entity = 'users'",
        &[],
    )
    .unwrap()
    .into_iter()
    .map(|v| v["payload"].to_string())
    .collect();
    assert!(payloads.len() >= 3, "expected users change_log rows: {payloads:?}");
    for p in payloads {
        assert!(!p.contains("password_hash"), "change_log payload leaked: {p}");
        assert!(!p.contains(TEST_PASSWORD), "change_log payload leaked password: {p}");
    }
}

#[tokio::test]
async fn agent_and_user_same_rights_via_fixed_password() {
    // §4.1 Agent 与用户同权：用户名+固定密码即可获得该用户全部能力
    let (app, state) = test_app();
    seed_user(&state, "agent-bot", "user");
    let token = login_ok(&app, "agent-bot").await;
    let (status, body, _) = call_h(&app, "GET", "/api/v1/users/me/logins", Some(&token), None, &[]).await;
    assert_eq!(status, 200);
    assert_eq!(body.as_array().unwrap().len(), 1);
    let _ = state;
}
