mod common;

use axum::extract::FromRequestParts;
use common::*;
use sched_server::auth::AuthUser;
use sched_server::state::AppState;
use serde_json::json;
use std::sync::{Arc, Mutex};

#[tokio::test]
async fn dev_guide_public_no_auth() {
    let (app, _state) = test_app();
    let (status, body) = call(&app, "GET", "/api/dev-guide", None, None).await;
    assert_eq!(status, 200);
    assert_eq!(body["devGuideVersion"], json!("DEV-GUIDE-3.0"));
    assert_eq!(body["pluginGuideVersion"], json!("PLUGIN-GUIDE-3.0"));
    assert!(body["devGuide"].as_str().unwrap().contains("7.3"));
    assert!(body["pluginGuide"].as_str().unwrap().contains("8.1"));
}

#[tokio::test]
async fn unknown_route_404_unified_error_with_request_id() {
    let (app, _state) = test_app();
    let (status, body) = call(&app, "GET", "/api/v1/nonexistent", None, None).await;
    assert_eq!(status, 404);
    assert_eq!(body["code"], json!("NOT_FOUND"));
    assert!(body["requestId"].as_str().unwrap().len() > 0);
}

#[tokio::test]
async fn auth_extractor_rejects_missing_and_accepts_seeded_session() {
    let state = test_state();

    let (mut parts, _) = axum::http::Request::new(()).into_parts();
    let err = AuthUser::from_request_parts(&mut parts, &state).await.unwrap_err();
    assert_eq!(err.code, "AUTH_REQUIRED");

    let uid = seed_user(&state, "陈同学", "user");
    let token = seed_session(&state, &uid);
    let (mut parts, _) = axum::http::Request::new(()).into_parts();
    parts.headers.insert("cookie", format!("session={token}").parse().unwrap());
    let user = AuthUser::from_request_parts(&mut parts, &state).await.unwrap();
    assert_eq!(user.username, "陈同学");
    assert!(!user.is_admin());

    let admin_tok = admin_token(&state);
    let (mut admin_parts, _) = axum::http::Request::new(()).into_parts();
    admin_parts.headers.insert("cookie", format!("session={admin_tok}").parse().unwrap());
    let admin = AuthUser::from_request_parts(&mut admin_parts, &state).await.unwrap();
    assert!(admin.is_admin());
}

#[tokio::test]
async fn disabled_account_session_rejected() {
    let state = test_state();
    let uid = seed_user(&state, "周同学", "user");
    let token = seed_session(&state, &uid);
    {
        let db = state.db.lock().unwrap();
        db.execute("UPDATE users SET status = 'disabled' WHERE id = ?1", rusqlite::params![uid]).unwrap();
    }
    let (mut parts, _) = axum::http::Request::new(()).into_parts();
    parts.headers.insert("cookie", format!("session={token}").parse().unwrap());
    let err = AuthUser::from_request_parts(&mut parts, &state).await.unwrap_err();
    assert_eq!(err.code, "ACCOUNT_DISABLED");
}

#[tokio::test]
async fn backup_creates_file_and_keeps_seven() {
    let mut cfg = test_config();
    cfg.backup_dir = format!("./target/test-backups-{}", uuid::Uuid::new_v4());
    let conn = sched_server::db::open_memory().unwrap();
    sched_server::db::migrate(&conn).unwrap();
    let state = AppState { db: Arc::new(Mutex::new(conn)), config: Arc::new(cfg) };

    let path = sched_server::backup::run_backup(&state).unwrap();
    assert!(std::path::Path::new(&path).exists());

    for i in 0..9 {
        let fake = std::path::Path::new(&state.config.backup_dir).join(format!("sched-2020010{i}.db"));
        std::fs::write(fake, b"x").unwrap();
    }
    sched_server::backup::run_backup(&state).unwrap();
    let count = std::fs::read_dir(&state.config.backup_dir).unwrap().count();
    assert!(count <= 7, "expected <= 7 backups, got {count}");
    let _ = std::fs::remove_dir_all(&state.config.backup_dir);
}

#[tokio::test]
async fn responses_gzip_when_accepted() {
    let (app, _state) = test_app();
    let req = axum::http::Request::builder()
        .method("GET")
        .uri("/api/dev-guide")
        .header("accept-encoding", "gzip")
        .body(axum::body::Body::empty())
        .unwrap();
    let resp = tower::ServiceExt::oneshot(app, req).await.unwrap();
    assert_eq!(resp.status(), 200);
    assert_eq!(
        resp.headers().get("content-encoding").map(|v| v.to_str().unwrap()),
        Some("gzip")
    );
}