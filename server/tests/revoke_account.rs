//! 管理员注销账号（软删除）行为测试。
//! 契约：账号行保留（治理外键/用户名不释放），status=disabled + revoked=1，
//! 不可登录、不占名额、内容对其他用户不可见；仅管理员可调用。

mod common;

use common::*;
use axum::http::StatusCode;
use sched_server::state::AppState;
use serde_json::{json, Value};

async fn revoke(app: &axum::Router, token: &str, id: &str) -> (StatusCode, Value) {
    call(
        app,
        "POST",
        &format!("/api/v1/admin/users/{id}/revoke"),
        Some(token),
        Some(json!({})),
    )
    .await
}

async fn login(app: &axum::Router, username: &str) -> (StatusCode, Value) {
    call(
        app,
        "POST",
        "/api/v1/auth/login",
        None,
        Some(json!({ "username": username, "password": TEST_PASSWORD })),
    )
    .await
}

fn active_capacity(state: &AppState) -> i64 {
    sched_server::limits::user_count(&state.db.lock().unwrap()).unwrap()
}

fn row_count(state: &AppState, sql: &str) -> i64 {
    state.db.lock().unwrap().query_row(sql, [], |r| r.get(0)).unwrap()
}

#[tokio::test]
async fn non_admin_cannot_revoke() {
    let (app, state) = test_app();
    let victim = seed_user(&state, "待删同学", "user");
    let user_token = seed_session(&state, &seed_user(&state, "普通同学", "user"));

    let (status, body) = revoke(&app, &user_token, &victim).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["code"], json!("PERMISSION_DENIED"));
}

#[tokio::test]
async fn unauthenticated_cannot_revoke() {
    let (app, state) = test_app();
    let victim = seed_user(&state, "待删同学", "user");
    let (status, _) = revoke(&app, "", &victim).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn revoke_hides_account_releases_quota_and_keeps_row() {
    let (app, state) = test_app();
    let admin = admin_token(&state);
    let victim = seed_user(&state, "测试同学", "user");
    seed_session(&state, &victim);

    // 满员：admin + victim + 4 个 = 6
    for i in 0..4 {
        seed_user(&state, &format!("同学{i}"), "user");
    }
    assert_eq!(active_capacity(&state), 6);

    let (status, body) = revoke(&app, &admin, &victim).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["ok"], json!(true));

    // 账号行保留、用户名不被释放；状态与标记正确。
    assert_eq!(row_count(&state, "SELECT COUNT(*) FROM users WHERE username = '测试同学'"), 1);
    let (st, revoked): (String, i64) = state
        .db
        .lock()
        .unwrap()
        .query_row("SELECT status, revoked FROM users WHERE id = ?1", [&victim], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(st, "disabled");
    assert_eq!(revoked, 1);

    // 名额释放：注销后计数从 6 降到 5，新用户名可以占坑。
    assert_eq!(active_capacity(&state), 5);
    let (status, body) = login(&app, "新来的同学").await;
    assert_eq!(status, StatusCode::OK, "{body}");

    // 注销账号不能登录；用户名不可重用（管理员建号同用户名被拒）。
    let (status, _) = login(&app, "测试同学").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // 全部会话被吊销。
    let live: i64 = state
        .db
        .lock()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM sessions WHERE user_id = ?1 AND revoked = 0", [&victim], |r| r.get(0))
        .unwrap();
    assert_eq!(live, 0);
}

#[tokio::test]
async fn cannot_revoke_self() {
    let (app, state) = test_app();
    let admin_id = admin_id(&state);
    let admin = admin_token(&state);
    let (status, body) = revoke(&app, &admin, &admin_id).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
}

#[tokio::test]
async fn cannot_revoke_last_active_admin() {
    let (app, state) = test_app();
    let admin = admin_id(&state);
    let token = admin_token(&state);
    // 系统只有一名管理员（首启管理员）。
    let (status, body) = revoke(&app, &token, &admin).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
}

#[tokio::test]
async fn revoke_is_idempotent() {
    let (app, state) = test_app();
    let admin = admin_token(&state);
    let victim = seed_user(&state, "测试同学", "user");

    let (status, _) = revoke(&app, &admin, &victim).await;
    assert_eq!(status, StatusCode::OK);
    let before: i64 = row_count(&state, "SELECT COUNT(*) FROM change_log");
    let (status, body) = revoke(&app, &admin, &victim).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["alreadyRevoked"], json!(true));
    let after: i64 = row_count(&state, "SELECT COUNT(*) FROM change_log");
    assert_eq!(before, after, "重复注销不写变更日志");
}

#[tokio::test]
async fn revoke_emits_delete_events_for_content_but_not_governance() {
    let (app, state) = test_app();
    let admin = admin_token(&state);
    let victim = seed_user(&state, "测试同学", "user");
    let seed = seed_published_schedule(&state, &victim);

    let (status, body) = revoke(&app, &admin, &victim).await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let db = state.db.lock().unwrap();
    let deleted_schedules: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM change_log WHERE entity = 'schedules' AND entity_id = ?1 AND op = 'delete'",
            [&seed.schedule_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(deleted_schedules, 1, "课表应有 delete 变更供客户端移除本地副本");

    let deleted_admin_events: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM change_log WHERE entity IN ('votes','vote_events','update_proposals','proposal_electorate') AND op = 'delete'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(deleted_admin_events, 0, "治理记录不删除");
}
