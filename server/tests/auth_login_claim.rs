//! U1.1/U1.5：登录即占坑（LoginOrClaim）六分支与 Argon2id 落库实测（SPEC-3.2 §4.1 / ADR-10）。
//!
//! 每个用例自带独立 in-memory 库；`test_state()` 会先建首启管理员（占 1 个名额）。

mod common;

use common::*;
use axum::http::StatusCode;
use axum::Router;
use serde_json::{json, Value};
use sched_server::state::AppState;

async fn login(app: &Router, username: &str, password: &str) -> (StatusCode, Value) {
    call(
        app,
        "POST",
        "/api/v1/auth/login",
        None,
        Some(json!({ "username": username, "password": password })),
    )
    .await
}

fn counts(state: &AppState) -> (i64, i64, i64, i64) {
    let db = state.db.lock().unwrap();
    let one = |sql: &str| -> i64 { db.query_row(sql, [], |r| r.get(0)).unwrap() };
    (
        one("SELECT COUNT(*) FROM users"),
        one("SELECT COUNT(*) FROM change_log WHERE entity = 'users'"),
        one("SELECT COUNT(*) FROM sessions"),
        one("SELECT COUNT(*) FROM login_events"),
    )
}

fn count_users_with(state: &AppState, username: &str) -> i64 {
    let db = state.db.lock().unwrap();
    db.query_row(
        "SELECT COUNT(*) FROM users WHERE username = ?1",
        rusqlite::params![username],
        |r| r.get(0),
    )
    .unwrap()
}

fn fill_to_capacity(state: &AppState) {
    for i in 0..(sched_server::limits::MAX_USERS - 1) {
        seed_user(state, &format!("占位同学{i}"), "user");
    }
}

// ---------------------------------------------------------------------------
// 分支 3：不存在 + 密码正确 + 未满 → 同事务建 user/change_log/session/login_event
// ---------------------------------------------------------------------------

#[tokio::test]
async fn claim_creates_user_and_audit_rows_in_one_transaction() {
    let (app, state) = test_app();
    let before = counts(&state);

    let (status, body) = login(&app, "林小满", TEST_PASSWORD).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["user"]["username"], json!("林小满"));
    assert_eq!(body["user"]["role"], json!("user"));
    assert_eq!(body["user"]["status"], json!("active"));
    assert!(body["user"].get("password_hash").is_none());
    assert!(!body.to_string().contains(TEST_PASSWORD));

    let after = counts(&state);
    assert_eq!(after.0, before.0 + 1, "users +1");
    assert_eq!(after.1, before.1 + 1, "users change_log +1");
    assert_eq!(after.2, before.2 + 1, "sessions +1");
    assert_eq!(after.3, before.3 + 1, "login_events +1");

    // change_log 的 actor 是占坑者本人，payload 不含 password_hash。
    let db = state.db.lock().unwrap();
    let uid: String = db
        .query_row("SELECT id FROM users WHERE username = '林小满'", [], |r| r.get(0))
        .unwrap();
    let (actor, payload): (Option<String>, String) = db
        .query_row(
            "SELECT actor_id, payload FROM change_log WHERE entity = 'users' AND entity_id = ?1",
            rusqlite::params![uid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(actor.as_deref(), Some(uid.as_str()));
    assert!(!payload.contains("password_hash"));
    assert!(!payload.contains(TEST_PASSWORD));
}

// ---------------------------------------------------------------------------
// 分支 2：不存在 + 密码错误 → 401 且零写入
// ---------------------------------------------------------------------------

#[tokio::test]
async fn wrong_password_on_new_username_writes_nothing() {
    let (app, state) = test_app();
    let before = counts(&state);

    let (status, body) = login(&app, "想混进来的人", "not-the-fixed-password").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body["code"], json!("AUTH_REQUIRED"));

    assert_eq!(counts(&state), before);
    assert_eq!(count_users_with(&state, "想混进来的人"), 0);
}

// ---------------------------------------------------------------------------
// 分支 4：不存在 + 密码正确 + 满员 → 409 USER_LIMIT_REACHED 且零写入
// ---------------------------------------------------------------------------

#[tokio::test]
async fn capacity_full_blocks_new_username_with_zero_write() {
    let (app, state) = test_app();
    fill_to_capacity(&state);
    let before = counts(&state);
    assert_eq!(before.0, sched_server::limits::MAX_USERS);

    let (status, body) = login(&app, "第七位同学", TEST_PASSWORD).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["code"], json!("USER_LIMIT_REACHED"));
    assert_eq!(counts(&state), before);
}

// ---------------------------------------------------------------------------
// 分支 1：已有账号在满员时仍可登录
// ---------------------------------------------------------------------------

#[tokio::test]
async fn existing_account_still_logs_in_when_full() {
    let (app, state) = test_app();
    fill_to_capacity(&state);
    let (status, body) = login(&app, "admin", TEST_PASSWORD).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["user"]["role"], json!("admin"));
}

// ---------------------------------------------------------------------------
// 分支 5：同名并发只产生一行，其余按已有账号登录，不返回 USERNAME_TAKEN
// ---------------------------------------------------------------------------

#[tokio::test]
async fn concurrent_same_name_creates_single_row_and_logs_in_others() {
    let (app, state) = test_app();
    let n = 4;
    let mut handles = Vec::new();
    for _ in 0..n {
        let app = app.clone();
        handles.push(tokio::spawn(async move {
            login(&app, "并发占坑同学", TEST_PASSWORD).await
        }));
    }
    for h in handles {
        let (status, body) = h.await.unwrap();
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_ne!(body["code"], json!("USERNAME_TAKEN"));
        assert_eq!(body["user"]["username"], json!("并发占坑同学"));
    }
    assert_eq!(count_users_with(&state, "并发占坑同学"), 1);
    let db = state.db.lock().unwrap();
    let events: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM login_events WHERE user_id = (SELECT id FROM users WHERE username = '并发占坑同学')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(events, n, "每次成功登录都要有审计行");
}

// ---------------------------------------------------------------------------
// 分支 6：用户名非法 → 400 VALIDATION_ERROR，零写入
// ---------------------------------------------------------------------------

#[tokio::test]
async fn invalid_username_is_validation_error() {
    let (app, state) = test_app();
    let before = counts(&state);
    let too_long = "很".repeat(65);
    for bad in ["", too_long.as_str(), "\u{1}\u{2}\u{3}"] {
        let (status, body) = login(&app, bad, TEST_PASSWORD).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "username={bad:?} body={body}");
        assert_eq!(body["code"], json!("VALIDATION_ERROR"));
    }
    assert_eq!(counts(&state), before);
}

// ---------------------------------------------------------------------------
// 分支 6：disabled 不复活、不释放名额
// ---------------------------------------------------------------------------

#[tokio::test]
async fn disabled_account_is_rejected_not_revived_and_still_counted() {
    let (app, state) = test_app();
    let uid = seed_user(&state, "已停用同学", "user");
    {
        let db = state.db.lock().unwrap();
        db.execute(
            "UPDATE users SET status = 'disabled' WHERE id = ?1",
            rusqlite::params![uid],
        )
        .unwrap();
    }
    let before = counts(&state);

    let (status, body) = login(&app, "已停用同学", TEST_PASSWORD).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body["code"], json!("AUTH_REQUIRED"));
    // 不复活：状态仍是 disabled；会话与审计零新增；名额仍被占用（COUNT 不变）。
    {
        let db = state.db.lock().unwrap();
        let status_now: String = db
            .query_row("SELECT status FROM users WHERE id = ?1", rusqlite::params![uid], |r| r.get(0))
            .unwrap();
        assert_eq!(status_now, "disabled");
    }
    assert_eq!(counts(&state), before);
}

// ---------------------------------------------------------------------------
// H2：Argon2id 落库实测（占坑建号后直读 SQLite）
// ---------------------------------------------------------------------------

#[tokio::test]
async fn claimed_account_password_hash_is_argon2id() {
    let (app, state) = test_app();
    let (status, _) = login(&app, "哈希同学", TEST_PASSWORD).await;
    assert_eq!(status, StatusCode::OK);

    let db = state.db.lock().unwrap();
    let hash: String = db
        .query_row(
            "SELECT password_hash FROM users WHERE username = '哈希同学'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(hash.starts_with("$argon2id$"), "expected argon2id, got {hash}");
    assert!(hash.contains("m="), "argon2id parameters must be encoded");
    assert_ne!(hash, TEST_PASSWORD, "plaintext must never be stored");

    // 明文不得出现在同步 payload 与登录事件里。
    let payload: String = db
        .query_row("SELECT payload FROM change_log WHERE entity = 'users' ORDER BY seq DESC LIMIT 1", [], |r| r.get(0))
        .unwrap();
    assert!(!payload.contains(TEST_PASSWORD));
    assert!(!payload.contains("password_hash"));
}
