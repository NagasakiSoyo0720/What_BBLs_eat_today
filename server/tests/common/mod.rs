use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use sched_server::state::AppState;
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

pub const TEST_PASSWORD: &str = "test-fixed-password-123";

pub fn test_config() -> sched_server::env::Config {
    sched_server::env::Config {
        fixed_password: TEST_PASSWORD.into(),
        admin_username: "admin".into(),
        database_path: ":memory:".into(),
        cert_dir: "./target/test-certs".into(),
        backup_dir: "./target/test-backups".into(),
        listen_addr: "127.0.0.1:0".into(),
    }
}

pub fn test_state() -> AppState {
    let conn = sched_server::db::open_memory().unwrap();
    sched_server::db::migrate(&conn).unwrap();
    sched_server::db::init_admin(&conn, "admin", TEST_PASSWORD).unwrap();
    AppState { db: Arc::new(Mutex::new(conn)), config: Arc::new(test_config()) }
}

pub fn test_app() -> (Router, AppState) {
    let state = test_state();
    (sched_server::routes::router(state.clone()), state)
}

pub fn seed_user(state: &AppState, username: &str, role: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let hash = sched_server::auth::hash_password(TEST_PASSWORD);
    let db = state.db.lock().unwrap();
    db.execute(
        "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, schema_version)
         VALUES (?1, ?2, ?3, ?4, ?5, 'active', ?6, 1)",
        rusqlite::params![id, username, username, hash, role, sched_server::db::now_utc()],
    )
    .unwrap();
    id
}

/// 直接种会话（不依赖身份端点），保证各单元独立可测（spec 0.2）。
pub fn seed_session(state: &AppState, user_id: &str) -> String {
    let token = sched_server::auth::generate_token();
    let now = sched_server::db::now_utc();
    let db = state.db.lock().unwrap();
    db.execute(
        "INSERT INTO sessions (id, user_id, token_hash, created_at, last_seen_at, revoked, schema_version)
         VALUES (?1, ?2, ?3, ?4, ?5, 0, 1)",
        rusqlite::params![
            uuid::Uuid::new_v4().to_string(),
            user_id,
            sched_server::auth::hash_token(&token),
            now,
            now
        ],
    )
    .unwrap();
    token
}

pub fn admin_id(state: &AppState) -> String {
    let db = state.db.lock().unwrap();
    db.query_row("SELECT id FROM users WHERE username = 'admin'", [], |r| r.get(0)).unwrap()
}

pub fn admin_token(state: &AppState) -> String {
    let id = admin_id(state);
    seed_session(state, &id)
}

pub async fn call(
    app: &Router,
    method: &str,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        builder = builder.header("cookie", format!("session={t}"));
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
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let value = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    };
    (status, value)
}

pub struct ScheduleFixture {
    pub schedule_id: String,
    pub config_id: String,
    pub logical_entry_id: String,
    pub entry_id: String,
}

/// 已发布课表：周一第 1～2 节高等数学，16 周，学期 2026-03-02（周一）起。
pub fn seed_published_schedule(state: &AppState, owner_id: &str) -> ScheduleFixture {
    let db = state.db.lock().unwrap();
    let now = sched_server::db::now_utc();
    let config_id = uuid::Uuid::new_v4().to_string();
    let schedule_id = uuid::Uuid::new_v4().to_string();
    let logical_entry_id = uuid::Uuid::new_v4().to_string();
    let entry_id = uuid::Uuid::new_v4().to_string();

    db.execute(
        "INSERT INTO time_configs (id, user_id, name, version, created_at, schema_version)
         VALUES (?1, ?2, '默认作息', 1, ?3, 1)",
        rusqlite::params![config_id, owner_id, now],
    )
    .unwrap();
    for (slot_no, label, start, end) in [(1, "第1节", "08:00", "08:45"), (2, "第2节", "08:55", "09:40")] {
        db.execute(
            "INSERT INTO time_slots (id, config_id, weekday, slot_no, label, start_time, end_time, schema_version)
             VALUES (?1, ?2, 1, ?3, ?4, ?5, ?6, 1)",
            rusqlite::params![uuid::Uuid::new_v4().to_string(), config_id, slot_no, label, start, end],
        )
        .unwrap();
    }
    db.execute(
        "INSERT INTO schedules (id, owner_id, term_name, term_start_date, term_end_date, total_weeks, time_config_id, status, is_current, version, published_at, created_at, updated_at, schema_version)
         VALUES (?1, ?2, '2026春季', '2026-03-02', '2026-06-21', 16, ?3, 'published', 1, 1, ?4, ?4, ?4, 1)",
        rusqlite::params![schedule_id, owner_id, config_id, now],
    )
    .unwrap();
    db.execute(
        "INSERT INTO schedule_entry_identities (id, owner_id, term_key, created_at, schema_version)
         VALUES (?1, ?2, '2026春季', ?3, 1)",
        rusqlite::params![logical_entry_id, owner_id, now],
    )
    .unwrap();
    db.execute(
        "INSERT INTO schedule_entries (id, logical_entry_id, schedule_id, weekday, start_slot_no, end_slot_no, course_name, teacher, location, created_at, updated_at, schema_version)
         VALUES (?1, ?2, ?3, 1, 1, 2, '高等数学', '张明理', '教一-305', ?4, ?4, 1)",
        rusqlite::params![entry_id, logical_entry_id, schedule_id, now],
    )
    .unwrap();
    for week in 1..=16 {
        db.execute(
            "INSERT INTO schedule_entry_weeks (entry_id, week_no, schema_version) VALUES (?1, ?2, 1)",
            rusqlite::params![entry_id, week],
        )
        .unwrap();
    }
    ScheduleFixture { schedule_id, config_id, logical_entry_id, entry_id }
}