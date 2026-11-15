//! U1.5：最后管理员保护（H1）与管理员权限边界
//! （SPEC-3.2 §4.1「管理员」/ ADR-10 细则）。

mod common;

use common::*;
use axum::http::StatusCode;
use serde_json::{json, Value};
use sched_server::state::AppState;

fn user_row(state: &AppState, id: &str) -> (String, String) {
    let db = state.db.lock().unwrap();
    db.query_row(
        "SELECT role, status FROM users WHERE id = ?1",
        rusqlite::params![id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .unwrap()
}

async fn patch_user(
    app: &axum::Router,
    token: &str,
    id: &str,
    body: Value,
) -> (StatusCode, Value) {
    call(
        app,
        "PATCH",
        &format!("/api/v1/admin/users/{id}"),
        Some(token),
        Some(body),
    )
    .await
}

#[tokio::test]
async fn last_admin_cannot_be_disabled_or_demoted() {
    let (app, state) = test_app();
    let admin = admin_id(&state);
    let token = admin_token(&state);

    let (status, body) = patch_user(&app, &token, &admin, json!({ "status": "disabled" })).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["code"], json!("PERMISSION_DENIED"));

    let (status, body) = patch_user(&app, &token, &admin, json!({ "role": "user" })).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["code"], json!("PERMISSION_DENIED"));

    // 零写入：仍是唯一 active 管理员。
    assert_eq!(user_row(&state, &admin), ("admin".to_string(), "active".to_string()));
    let db = state.db.lock().unwrap();
    let active_admins: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(active_admins, 1);
}

#[tokio::test]
async fn demotion_allowed_when_another_active_admin_exists() {
    let (app, state) = test_app();
    let admin = admin_id(&state);
    seed_user(&state, "第二位管理员", "admin");
    let token = admin_token(&state);

    let (status, body) = patch_user(&app, &token, &admin, json!({ "role": "user" })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["role"], json!("user"));
    assert_eq!(user_row(&state, &admin), ("user".to_string(), "active".to_string()));
}

#[tokio::test]
async fn admin_cannot_disable_self_even_with_another_admin() {
    let (app, state) = test_app();
    let admin = admin_id(&state);
    seed_user(&state, "第二位管理员", "admin");
    let token = admin_token(&state);

    let (status, body) = patch_user(&app, &token, &admin, json!({ "status": "disabled" })).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(user_row(&state, &admin), ("admin".to_string(), "active".to_string()));
}
