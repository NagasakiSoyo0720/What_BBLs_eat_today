//! U1.2/U1.3：容量常量不可漂移、管理员建号复用容量、历史超容库兼容
//! （SPEC-3.2 §4.1「容量」/ A3 / A8）。

mod common;

use common::*;
use axum::http::StatusCode;
use serde_json::{json, Value};
use sched_server::state::AppState;

fn user_total(state: &AppState) -> i64 {
    let db = state.db.lock().unwrap();
    db.query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0)).unwrap()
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

#[test]
fn max_users_is_a_code_constant_of_six() {
    assert_eq!(sched_server::limits::MAX_USERS, 6);
}

#[test]
fn env_config_never_reads_max_users() {
    // 配置键集合不含 MAX_USERS：容量是业务不变量，不是部署配置。
    const ENV_SRC: &str = include_str!("../src/env.rs");
    assert!(!ENV_SRC.contains("MAX_USERS"), "env.rs must not read MAX_USERS");
    assert!(!ENV_SRC.contains("max_users"), "env.rs must not define max_users");
}

#[test]
fn config_from_env_ignores_max_users_override() {
    // 同进程内仅有本测试写这些键；其他测试不调用 from_env。
    std::env::set_var("FIXED_PASSWORD", "env-fixed-password");
    std::env::set_var("ADMIN_USERNAME", "env-admin");
    std::env::set_var("MAX_USERS", "99");

    let cfg = sched_server::env::Config::from_env().expect("from_env should succeed");
    assert_eq!(cfg.fixed_password, "env-fixed-password");
    assert_eq!(cfg.admin_username, "env-admin");
    // 注入 MAX_USERS=99 后容量仍按常量 6。
    assert_eq!(sched_server::limits::MAX_USERS, 6);

    std::env::remove_var("MAX_USERS");
}

#[tokio::test]
async fn legacy_over_capacity_database_blocks_only_new_users() {
    let (app, state) = test_app();
    // 历史库已超过 6：管理员 + 6 个普通账号 = 7 行。
    for i in 0..6 {
        seed_user(&state, &format!("老同学{i}"), "user");
    }
    assert_eq!(user_total(&state), 7);

    let (status, body) = login(&app, "老同学0").await;
    assert_eq!(status, StatusCode::OK, "既有账号在超容库仍可登录: {body}");

    let (status, body) = login(&app, "新来的同学").await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["code"], json!("USER_LIMIT_REACHED"));
    assert_eq!(user_total(&state), 7, "拒绝新增时零写入");
}

#[tokio::test]
async fn admin_create_user_reuses_capacity_limit() {
    let (app, state) = test_app();
    for i in 0..5 {
        seed_user(&state, &format!("满员同学{i}"), "user");
    }
    assert_eq!(user_total(&state), 6);
    let token = admin_token(&state);

    let (status, body) = call(
        &app,
        "POST",
        "/api/v1/admin/users",
        Some(&token),
        Some(json!({ "username": "管理员硬塞的人", "display_name": "硬塞" })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["code"], json!("USER_LIMIT_REACHED"));
    assert_eq!(user_total(&state), 6);
}

#[tokio::test]
async fn admin_create_duplicate_username_still_returns_username_taken() {
    let (app, state) = test_app();
    seed_user(&state, "已存在同学", "user");
    let token = admin_token(&state);

    let (status, body) = call(
        &app,
        "POST",
        "/api/v1/admin/users",
        Some(&token),
        Some(json!({ "username": "已存在同学" })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["code"], json!("USERNAME_TAKEN"));
}
