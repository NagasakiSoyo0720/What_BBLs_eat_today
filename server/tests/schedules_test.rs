//! Phase 2 unit B —— 课表写路径端到端测试（spec §4.5/§5.4/§5.5/§6.2/§4.3）。
//!
//! 覆盖验收标准：配置校验全错误类别；被引用配置修改产生新版本且历史课表不受
//! 影响；草稿仅所有者可见；发布归档旧版本；expectedBaseVersion 过期→409；
//! 幂等重放返回首次结果；歧义映射阻断发布；影响矩阵经 core 函数落实到
//! link_status；change_log 完整。

#![allow(dead_code)]

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use common::*;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

// ---------------------------------------------------------------------------
// 局部助手
// ---------------------------------------------------------------------------

fn slot(weekday: i64, slot_no: i64, label: &str, start: &str, end: &str) -> Value {
    json!({ "weekday": weekday, "slot_no": slot_no, "label": label,
            "start_time": start, "end_time": end })
}

/// 与 seed_published_schedule 一致的作息：周一 1～2 节。
fn base_slots() -> Vec<Value> {
    vec![
        slot(1, 1, "第1节", "08:00", "08:45"),
        slot(1, 2, "第2节", "08:55", "09:40"),
    ]
}

fn db_rows(state: &sched_server::state::AppState, sql: &str, ps: &[&dyn rusqlite::ToSql]) -> Vec<Value> {
    let db = state.db.lock().unwrap();
    sched_server::db::rows_to_json(&db, sql, ps).unwrap()
}

fn db_row(state: &sched_server::state::AppState, sql: &str, ps: &[&dyn rusqlite::ToSql]) -> Option<Value> {
    db_rows(state, sql, ps).into_iter().next()
}

/// 参数个数必须与 SQL 中 ? 占位符一致。
fn count_where(state: &sched_server::state::AppState, table: &str, cond: &str, ps: &[&dyn rusqlite::ToSql]) -> i64 {
    let sql = format!("SELECT COUNT(*) AS c FROM {table} WHERE {cond}");
    db_rows(state, &sql, ps)
        .first()
        .and_then(|r| r["c"].as_i64())
        .unwrap_or(0)
}

/// 新建普通用户 + 会话，返回 (user_id, token)。
fn new_user(state: &sched_server::state::AppState, username: &str) -> (String, String) {
    let id = seed_user(state, username, "user");
    let token = seed_session(state, &id);
    (id, token)
}

/// 经 API 创建时间配置，返回 config.id。
async fn api_create_config(app: &Router, token: &str, name: &str, slots: Vec<Value>) -> String {
    let (status, body) = call(
        app,
        "POST",
        "/api/v1/time-configs",
        Some(token),
        Some(json!({ "name": name, "slots": slots })),
    )
    .await;
    assert_eq!(status, 201, "create config {name}: {body}");
    body["config"]["id"].as_str().unwrap().to_string()
}

fn draft_body(config_id: &str) -> Value {
    json!({
        "term_name": "2026春季",
        "term_start_date": "2026-03-02",
        "term_end_date": "2026-06-21",
        "total_weeks": 16,
        "time_config_id": config_id,
        "entries": [{
            "weekday": 1, "start_slot_no": 1, "end_slot_no": 2,
            "course_name": "高等数学", "teacher": "张明理", "location": "教一-305",
            "weeks": [1, 2, 3]
        }]
    })
}

/// 经 API 创建草稿课表，返回 (schedule_id, logical_entry_id)。
async fn api_create_draft(app: &Router, token: &str, config_id: &str) -> (String, String) {
    let (status, body) =
        call(app, "POST", "/api/v1/schedules", Some(token), Some(draft_body(config_id))).await;
    assert_eq!(status, 201, "create draft: {body}");
    let sid = body["schedule"]["id"].as_str().unwrap().to_string();
    let lid = body["entries"][0]["logical_entry_id"].as_str().unwrap().to_string();
    (sid, lid)
}

/// 带 Idempotency-Key 头的请求（common::call 不带自定义头，此处本地实现）。
async fn call_idem(
    app: &Router,
    method: &str,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
    key: &str,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header("idempotency-key", key);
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

/// 直插感想（reflections 表，link_status=active，current 为空）。
fn seed_reflection(
    state: &sched_server::state::AppState,
    author_id: &str,
    logical_entry_id: &str,
    entry_date: &str,
    schedule_id: &str,
    source_revision_id: &str,
) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = sched_server::db::now_utc();
    let db = state.db.lock().unwrap();
    db.execute(
        "INSERT INTO reflections (id, author_id, logical_entry_id, entry_date,
            schedule_id_at_creation, source_entry_revision_id, entry_snapshot,
            link_status, content, created_at, updated_at, schema_version)
         VALUES (?1,?2,?3,?4,?5,?6,'{}','active','这堂课很有收获',?7,?7,1)",
        rusqlite::params![id, author_id, logical_entry_id, entry_date, schedule_id, source_revision_id, now],
    )
    .unwrap();
    id
}

fn reflection_row(state: &sched_server::state::AppState, id: &str) -> Value {
    db_row(state, "SELECT * FROM reflections WHERE id = ?1", &[&id.to_string()]).unwrap()
}

fn changelog_count(state: &sched_server::state::AppState, entity: &str, entity_id: &str, op: &str) -> i64 {
    count_where(
        state,
        "change_log",
        "entity = ?1 AND entity_id = ?2 AND op = ?3",
        &[&entity.to_string(), &entity_id.to_string(), &op.to_string()],
    )
}

/// 400 VALIDATION_ERROR → (field, message) 对。注意：error.rs 的响应体只含
/// field+message（不含内部 code），错误类别经字段与消息文本断言。
fn field_codes(status: StatusCode, body: &Value) -> Vec<(String, String)> {
    assert_eq!(status, 400, "expected 400: {body}");
    assert_eq!(body["code"], json!("VALIDATION_ERROR"));
    body["fields"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            (
                f["field"].as_str().unwrap().to_string(),
                f["message"].as_str().unwrap().to_string(),
            )
        })
        .collect()
}

fn has_code(codes: &[(String, String)], field: &str, msg_sub: &str) -> bool {
    codes.iter().any(|(f, m)| f == field && m.contains(msg_sub))
}

// ---------------------------------------------------------------------------
// /time-configs
// ---------------------------------------------------------------------------

#[tokio::test]
async fn config_create_list_get_and_ownership() {
    let (app, state) = test_app();
    let (_ua, ta) = new_user(&state, "alice");
    let (_ub, tb) = new_user(&state, "bob");

    // 未登录 401
    let (s, _) = call(&app, "GET", "/api/v1/time-configs", None, None).await;
    assert_eq!(s, 401);

    let cid = api_create_config(&app, &ta, "常规作息", base_slots()).await;
    let (s, body) = call(
        &app,
        "POST",
        "/api/v1/time-configs",
        Some(&ta),
        Some(json!({ "name": "常规作息", "slots": base_slots() })),
    )
    .await;
    assert_eq!(s, 400, "同 (user,name,version=1) 重复: {body}");

    // 本人列表可见，他人列表不含
    let (s, body) = call(&app, "GET", "/api/v1/time-configs", Some(&ta), None).await;
    assert_eq!(s, 200);
    let cfgs = body["configs"].as_array().unwrap();
    assert_eq!(cfgs.len(), 1);
    assert_eq!(cfgs[0]["version"], json!(1));
    assert_eq!(cfgs[0]["id"], json!(cid));
    let (s, body) = call(&app, "GET", "/api/v1/time-configs", Some(&tb), None).await;
    assert_eq!(s, 200);
    assert!(body["configs"].as_array().unwrap().is_empty());

    // GET 详情：数据公开，已登录可读（含他人配置）
    let (s, body) = call(&app, "GET", &format!("/api/v1/time-configs/{cid}"), Some(&tb), None).await;
    assert_eq!(s, 200);
    assert_eq!(body["slots"].as_array().unwrap().len(), 2);
    let (s, _) = call(&app, "GET", &format!("/api/v1/time-configs/{cid}"), None, None).await;
    assert_eq!(s, 401);
    let (s, _) = call(&app, "GET", "/api/v1/time-configs/nonexistent", Some(&ta), None).await;
    assert_eq!(s, 404);
}

#[tokio::test]
async fn config_validation_all_error_categories() {
    let (app, state) = test_app();
    let (_u, t) = new_user(&state, "alice");

    // 缺字段
    let (s, b) = call(&app, "POST", "/api/v1/time-configs", Some(&t), Some(json!({}))).await;
    let codes = field_codes(s, &b);
    assert!(has_code(&codes, "name", "required"), "{codes:?}");
    let (s, b) =
        call(&app, "POST", "/api/v1/time-configs", Some(&t), Some(json!({ "name": "n2" }))).await;
    let codes = field_codes(s, &b);
    assert!(has_code(&codes, "slots", "required"), "{codes:?}");

    // 空 slots → 至少一天有效节次 违规
    let (s, b) =
        call(&app, "POST", "/api/v1/time-configs", Some(&t), Some(json!({ "name": "x", "slots": [] })))
            .await;
    let codes = field_codes(s, &b);
    assert!(has_code(&codes, "$record", "at least one valid slot"), "{codes:?}");

    // 混合错误：end<=start、slot_no 重复+断档、label 重复、同日重叠、非法 HH:mm、weekday 越界
    let (s, b) = call(
        &app,
        "POST",
        "/api/v1/time-configs",
        Some(&t),
        Some(json!({
            "name": "bad", "slots": [
                slot(1, 1, "A", "08:00", "08:45"),
                slot(1, 1, "B", "09:00", "08:30"),
                slot(1, 3, "A", "10:00", "10:40"),
                slot(2, 1, "D", "08:00", "09:40"),
                slot(2, 2, "E", "09:30", "10:15"),
                slot(3, 1, "F", "9:00", "09:40"),
                slot(8, 1, "G", "11:00", "11:45")
            ]
        })),
    )
    .await;
    let codes = field_codes(s, &b);
    assert!(has_code(&codes, "end_time", "must be later than"), "{codes:?}"); // end<=start
    assert!(has_code(&codes, "slot_no", "duplicate"), "{codes:?}"); // 同日 slot_no 重复
    assert!(has_code(&codes, "slot_no", "continuously"), "{codes:?}"); // 断档
    assert!(has_code(&codes, "label", "duplicate label"), "{codes:?}"); // 同日 label 重复
    assert!(has_code(&codes, "start_time", "overlaps"), "{codes:?}"); // E 与 D 重叠
    assert!(has_code(&codes, "start_time", "zero-padded"), "{codes:?}"); // "9:00"
    assert!(has_code(&codes, "weekday", "between 1 and 7"), "{codes:?}"); // 8

    // 首尾相接允许（合法）
    let (s, _) = call(
        &app,
        "POST",
        "/api/v1/time-configs",
        Some(&t),
        Some(json!({
            "name": "touch",
            "slots": [slot(1, 1, "A", "08:00", "09:00"), slot(1, 2, "B", "09:00", "10:00")]
        })),
    )
    .await;
    assert_eq!(s, 201);
}

#[tokio::test]
async fn config_put_owner_only_always_clone_and_no_delete_route() {
    let (app, state) = test_app();
    let (_ua, ta) = new_user(&state, "alice");
    let (_ub, tb) = new_user(&state, "bob");
    let cid = api_create_config(&app, &ta, "常规作息", base_slots()).await;

    // 他人 PUT → 403
    let (s, _) = call(
        &app,
        "PUT",
        &format!("/api/v1/time-configs/{cid}"),
        Some(&tb),
        Some(json!({ "slots": base_slots() })),
    )
    .await;
    assert_eq!(s, 403);

    // ADR-MAIN-17：不提供 DELETE → 405
    let (s, _) = call(&app, "DELETE", &format!("/api/v1/time-configs/{cid}"), Some(&ta), None).await;
    assert_eq!(s, 405);

    // ADR-MAIN-17（修订）：未被引用也克隆新版本——旧配置与节次原样保留
    let (s, body) = call(
        &app,
        "PUT",
        &format!("/api/v1/time-configs/{cid}"),
        Some(&ta),
        Some(json!({ "slots": [slot(1, 1, "第1节", "08:30", "09:15")] })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(body["cloned"], json!(true));
    let new_cid = body["config"]["id"].as_str().unwrap().to_string();
    assert_ne!(new_cid, cid);
    assert_eq!(body["config"]["version"], json!(2));
    assert_eq!(body["slots"].as_array().unwrap().len(), 1);
    let old_rows = db_rows(&state, "SELECT * FROM time_slots WHERE config_id = ?1", &[&cid]);
    assert_eq!(old_rows.len(), base_slots().len());
    let new_rows = db_rows(&state, "SELECT * FROM time_slots WHERE config_id = ?1", &[&new_cid]);
    assert_eq!(new_rows.len(), 1);
    assert_eq!(new_rows[0]["start_time"], json!("08:30"));

    // change_log：公共实体永不 delete（§5.5 / ADR-MAIN-19）
    assert_eq!(count_where(&state, "change_log", "entity = 'time_slots' AND op = 'delete'", &[]), 0);
    assert_eq!(changelog_count(&state, "time_configs", &new_cid, "upsert"), 1);
    assert_eq!(changelog_count(&state, "time_configs", &cid, "upsert"), 1);
}

#[tokio::test]
async fn config_update_referenced_by_published_clones_history_intact() {
    let (app, state) = test_app();
    let (uid, token) = new_user(&state, "alice");
    let fx = seed_published_schedule(&state, &uid);

    let old_slots = db_rows(&state, "SELECT * FROM time_slots WHERE config_id = ?1 ORDER BY slot_no", &[&fx.config_id]);
    assert_eq!(old_slots.len(), 2);

    // 修改被已发布课表引用的配置 → cloneTimeConfig 新版本
    let (s, body) = call(
        &app,
        "PUT",
        &format!("/api/v1/time-configs/{}", fx.config_id),
        Some(&token),
        Some(json!({
            "slots": [slot(1, 1, "第1节", "08:10", "08:55"), slot(1, 2, "第2节", "09:05", "09:50")]
        })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(body["cloned"], json!(true));
    let new_id = body["config"]["id"].as_str().unwrap().to_string();
    assert_ne!(new_id, fx.config_id);
    assert_eq!(body["config"]["version"], json!(2));

    // 历史课表不受影响：旧配置行、旧节次行、课表引用原样
    assert_eq!(
        db_row(&state, "SELECT * FROM time_configs WHERE id = ?1", &[&fx.config_id]).unwrap()["version"],
        json!(1)
    );
    let old_slots_after = db_rows(&state, "SELECT * FROM time_slots WHERE config_id = ?1 ORDER BY slot_no", &[&fx.config_id]);
    assert_eq!(old_slots_after.len(), 2);
    assert_eq!(old_slots_after[0]["start_time"], old_slots[0]["start_time"]);
    assert_eq!(
        db_row(&state, "SELECT * FROM schedules WHERE id = ?1", &[&fx.schedule_id]).unwrap()["time_config_id"],
        json!(fx.config_id)
    );
    assert_eq!(changelog_count(&state, "time_configs", &new_id, "upsert"), 1);
}

// ---------------------------------------------------------------------------
// /schedules 草稿
// ---------------------------------------------------------------------------

#[tokio::test]
async fn schedule_create_draft_rows_and_change_log() {
    let (app, state) = test_app();
    let (_u, token) = new_user(&state, "alice");
    let cid = api_create_config(&app, &token, "常规作息", base_slots()).await;

    // total_weeks < 1 → 400
    let (s, _) = call(
        &app,
        "POST",
        "/api/v1/schedules",
        Some(&token),
        Some(json!({
            "term_name": "T", "term_start_date": "2026-03-02", "term_end_date": "2026-06-21",
            "total_weeks": 0, "time_config_id": cid, "entries": []
        })),
    )
    .await;
    assert_eq!(s, 400);
    // 结束日早于起始日 → 400
    let (s, _) = call(
        &app,
        "POST",
        "/api/v1/schedules",
        Some(&token),
        Some(json!({
            "term_name": "T", "term_start_date": "2026-03-02", "term_end_date": "2026-01-01",
            "total_weeks": 16, "time_config_id": cid, "entries": []
        })),
    )
    .await;
    assert_eq!(s, 400);
    // 未知时间配置 → 404
    let (s, _) = call(&app, "POST", "/api/v1/schedules", Some(&token), Some(draft_body("no-such-config"))).await;
    assert_eq!(s, 404);

    let (s, body) = call(&app, "POST", "/api/v1/schedules", Some(&token), Some(draft_body(&cid))).await;
    assert_eq!(s, 201, "{body}");
    let sid = body["schedule"]["id"].as_str().unwrap().to_string();
    let lid = body["entries"][0]["logical_entry_id"].as_str().unwrap().to_string();
    let eid = body["entries"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(body["schedule"]["status"], json!("draft"));
    assert_eq!(body["schedule"]["version"], json!(1));
    assert_eq!(body["schedule"]["is_current"], json!(false));
    assert_eq!(body["schedule"]["published_at"], Value::Null);
    assert_eq!(body["entries"][0]["weeks"], json!([1, 2, 3]));

    // 教学周展开存储 + 逻辑身份独立行
    assert_eq!(count_where(&state, "schedule_entry_weeks", "entry_id = ?1", &[&eid]), 3);
    assert_eq!(count_where(&state, "schedule_entry_identities", "id = ?1", &[&lid]), 1);

    // change_log 各实体齐备
    assert_eq!(changelog_count(&state, "schedules", &sid, "upsert"), 1);
    assert_eq!(changelog_count(&state, "schedule_entries", &eid, "upsert"), 1);
    assert_eq!(changelog_count(&state, "schedule_entry_identities", &lid, "upsert"), 1);
    assert_eq!(
        count_where(
            &state,
            "change_log",
            "entity = 'schedule_entry_weeks' AND json_extract(payload,'$.entry_id') = ?1",
            &[&eid]
        ),
        3
    );
}

#[tokio::test]
async fn schedule_draft_only_visible_to_owner() {
    let (app, state) = test_app();
    let (_ua, ta) = new_user(&state, "alice");
    let (_ub, tb) = new_user(&state, "bob");
    let cid = api_create_config(&app, &ta, "常规作息", base_slots()).await;
    let (sid, _lid) = api_create_draft(&app, &ta, &cid).await;

    // 他人：详情 404、列表不含
    let (s, _) = call(&app, "GET", &format!("/api/v1/schedules/{sid}"), Some(&tb), None).await;
    assert_eq!(s, 404);
    let (s, body) = call(&app, "GET", "/api/v1/schedules", Some(&tb), None).await;
    assert_eq!(s, 200);
    assert!(body["schedules"].as_array().unwrap().is_empty());
    let (s, body) = call(&app, "GET", "/api/v1/schedules", Some(&ta), None).await;
    assert_eq!(s, 200);
    assert_eq!(body["schedules"].as_array().unwrap().len(), 1);

    // 发布后全员可见
    let (s, body) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid}/publish"),
        Some(&ta),
        Some(json!({ "expectedBaseVersion": 0 })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(body["schedule"]["status"], json!("published"));
    assert_eq!(body["schedule"]["is_current"], json!(true));
    assert!(body["schedule"]["published_at"].is_string());
    let (s, body) = call(&app, "GET", &format!("/api/v1/schedules/{sid}"), Some(&tb), None).await;
    assert_eq!(s, 200, "{body}");
    let (s, body) = call(&app, "GET", "/api/v1/schedules", Some(&tb), None).await;
    assert_eq!(s, 200);
    assert_eq!(body["schedules"].as_array().unwrap().len(), 1);
    // 未登录不可访问列表
    let (s, _) = call(&app, "GET", "/api/v1/schedules", None, None).await;
    assert_eq!(s, 401);
}

#[tokio::test]
async fn schedule_entry_semantics_rejected() {
    let (app, state) = test_app();
    let (_u, token) = new_user(&state, "alice");
    let cid = api_create_config(&app, &token, "常规作息", base_slots()).await;

    // 周超出 total_weeks
    let mut b = draft_body(&cid);
    b["entries"][0]["weeks"] = json!([1, 20]);
    let (s, body) = call(&app, "POST", "/api/v1/schedules", Some(&token), Some(b)).await;
    let codes = field_codes(s, &body);
    assert!(has_code(&codes, "weeks", "out of range"), "{codes:?}");

    // 节次区间在配置中未定义（weekday 2 无节次）
    let mut b = draft_body(&cid);
    b["entries"][0]["weekday"] = json!(2);
    let (s, body) = call(&app, "POST", "/api/v1/schedules", Some(&token), Some(b)).await;
    let codes = field_codes(s, &body);
    assert!(has_code(&codes, "$record", "not fully defined"), "{codes:?}");

    // start_slot_no > end_slot_no → 记录级 schema 校验 400
    let mut b = draft_body(&cid);
    b["entries"][0]["start_slot_no"] = json!(2);
    b["entries"][0]["end_slot_no"] = json!(1);
    let (s, _) = call(&app, "POST", "/api/v1/schedules", Some(&token), Some(b)).await;
    assert_eq!(s, 400);
}

/// 发布时会重新跑一遍不变量：草稿绑定的作息缺少条目用到的节次 → 400 VALIDATION_ERROR。
/// 这条路径是客户端唯一拿不到「创建期校验」的机会：草稿可以合法建出来，
/// 之后把 time_config_id 换小（PATCH 只校验配置存在），发布时才炸。
#[tokio::test]
async fn publish_rejects_entries_not_defined_in_time_config() {
    let (app, state) = test_app();
    let (_uid, token) = new_user(&state, "alice");
    let cid = api_create_config(&app, &token, "两节作息", base_slots()).await;
    let (sid, _lid) = api_create_draft(&app, &token, &cid).await;

    let small = api_create_config(
        &app,
        &token,
        "只有第一节",
        vec![slot(1, 1, "第1节", "08:00", "08:45")],
    )
    .await;
    let (s, body) = call(
        &app,
        "PATCH",
        &format!("/api/v1/schedules/{sid}"),
        Some(&token),
        Some(json!({ "time_config_id": small })),
    )
    .await;
    assert_eq!(s, 200, "{body}");

    let (s, body) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid}/publish"),
        Some(&token),
        Some(json!({ "expectedBaseVersion": 0 })),
    )
    .await;
    assert_eq!(s, 400, "publish should reject missing slot: {body}");
    assert_eq!(body["code"], json!("VALIDATION_ERROR"));
    let codes = field_codes(s, &body);
    assert!(has_code(&codes, "$record", "not fully defined"), "{codes:?}");
}

// ---------------------------------------------------------------------------
// PATCH：草稿编辑 / 已发布建草稿副本
// ---------------------------------------------------------------------------

#[tokio::test]
async fn patch_published_creates_draft_logical_id_stable() {
    let (app, state) = test_app();
    let (uid, token) = new_user(&state, "alice");
    let fx = seed_published_schedule(&state, &uid);

    let (s, body) = call(
        &app,
        "PATCH",
        &format!("/api/v1/schedules/{}", fx.schedule_id),
        Some(&token),
        Some(json!({ "total_weeks": 17 })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(body["createdDraft"], json!(true));
    let draft_id = body["schedule"]["id"].as_str().unwrap().to_string();
    assert_ne!(draft_id, fx.schedule_id);
    assert_eq!(body["schedule"]["status"], json!("draft"));
    assert_eq!(body["schedule"]["version"], json!(2));
    assert_eq!(body["schedule"]["total_weeks"], json!(17));
    // logical_entry_id 跨版本稳定；物理行 id 全新
    assert_eq!(body["entries"][0]["logical_entry_id"], json!(fx.logical_entry_id));
    assert_ne!(body["entries"][0]["id"], json!(fx.entry_id));
    assert_eq!(body["entries"][0]["weeks"].as_array().unwrap().len(), 16);

    // 已发布课表未被原地覆盖
    let pub_row = db_row(&state, "SELECT * FROM schedules WHERE id = ?1", &[&fx.schedule_id]).unwrap();
    assert_eq!(pub_row["total_weeks"], json!(16));
    assert_eq!(pub_row["status"], json!("published"));
    assert_eq!(pub_row["is_current"], json!(true));

    // 再次 PATCH 已发布 → 复用同一草稿，后续编辑落在草稿
    let (s, body) = call(
        &app,
        "PATCH",
        &format!("/api/v1/schedules/{}", fx.schedule_id),
        Some(&token),
        Some(json!({ "term_end_date": "2026-06-28" })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(body["createdDraft"], json!(false));
    assert_eq!(body["schedule"]["id"], json!(draft_id));
    assert_eq!(body["schedule"]["term_end_date"], json!("2026-06-28"));

    // 草稿内编辑条目；历史版本不动
    let (s, body) = call(
        &app,
        "PATCH",
        &format!("/api/v1/schedules/{draft_id}/entries/{}", fx.logical_entry_id),
        Some(&token),
        Some(json!({ "course_name": "高等数学（上）" })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    let (s, body) = call(&app, "GET", &format!("/api/v1/schedules/{}", fx.schedule_id), Some(&token), None).await;
    assert_eq!(s, 200);
    assert_eq!(body["entries"][0]["course_name"], json!("高等数学"));
}

#[tokio::test]
async fn patch_rejects_archived_and_non_owner() {
    let (app, state) = test_app();
    let (uid, _ta_unused) = new_user(&state, "alice");
    let ta = seed_session(&state, &uid);
    let (_ub, tb) = new_user(&state, "bob");
    let fx = seed_published_schedule(&state, &uid);
    let arch_id = uuid::Uuid::new_v4().to_string();
    let now = sched_server::db::now_utc();
    {
        let db = state.db.lock().unwrap();
        db.execute(
            "INSERT INTO schedules (id, owner_id, term_name, term_start_date, term_end_date,
                total_weeks, time_config_id, status, is_current, version, created_at, updated_at, schema_version)
             VALUES (?1,?2,'2025秋季','2025-09-01','2025-12-28',16,?3,'archived',0,3,?4,?4,1)",
            rusqlite::params![arch_id, uid, fx.config_id, now],
        )
        .unwrap();
    }
    // 归档版本不可编辑 → 409
    let (s, body) =
        call(&app, "PATCH", &format!("/api/v1/schedules/{arch_id}"), Some(&ta), Some(json!({ "total_weeks": 16 })))
            .await;
    assert_eq!(s, 409, "{body}");

    // 他人草稿 PATCH → 404（草稿不可见）
    let cid = api_create_config(&app, &tb, "b作息", base_slots()).await;
    let (sid, _lid) = api_create_draft(&app, &tb, &cid).await;
    let (s, _) =
        call(&app, "PATCH", &format!("/api/v1/schedules/{sid}"), Some(&ta), Some(json!({ "total_weeks": 15 })))
            .await;
    assert_eq!(s, 404);

    // 非所有者对已发布课表 PATCH → 403
    let (s, body) =
        call(&app, "PATCH", &format!("/api/v1/schedules/{}", fx.schedule_id), Some(&tb), Some(json!({ "total_weeks": 15 })))
            .await;
    assert_eq!(s, 403, "{body}");
}

// ---------------------------------------------------------------------------
// 发布：归档、乐观锁、歧义映射、影响矩阵
// ---------------------------------------------------------------------------

#[tokio::test]
async fn publish_republish_archives_previous_version() {
    let (app, state) = test_app();
    let (uid, token) = new_user(&state, "alice");
    let cid = api_create_config(&app, &token, "常规作息", base_slots()).await;
    let (sid1, lid) = api_create_draft(&app, &token, &cid).await;

    // 首发布 expectedBaseVersion=0
    let (s, body) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid1}/publish"),
        Some(&token),
        Some(json!({ "expectedBaseVersion": 0 })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(body["archivedScheduleId"], Value::Null);

    // 对已发布课表再次 publish → 409（仅草稿可发布）
    let (s, body) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid1}/publish"),
        Some(&token),
        Some(json!({ "expectedBaseVersion": 0 })),
    )
    .await;
    assert_eq!(s, 409, "{body}");
    assert_eq!(body["code"], json!("SCHEDULE_VERSION_CONFLICT"));

    // 编辑已发布 → 草稿 v2 → 发布（先试过期基线 2 → 409，再 1 → 成功）
    let (s, body) =
        call(&app, "PATCH", &format!("/api/v1/schedules/{sid1}"), Some(&token), Some(json!({ "total_weeks": 16 })))
            .await;
    assert_eq!(s, 200, "{body}");
    let sid2 = body["schedule"]["id"].as_str().unwrap().to_string();
    let (s, body) = call(
        &app,
        "PATCH",
        &format!("/api/v1/schedules/{sid2}/entries/{lid}"),
        Some(&token),
        Some(json!({ "location": "教一-201" })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    let (s, _) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid2}/publish"),
        Some(&token),
        Some(json!({ "expectedBaseVersion": 2 })),
    )
    .await;
    assert_eq!(s, 409);
    let (s, body) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid2}/publish"),
        Some(&token),
        Some(json!({ "expectedBaseVersion": 1 })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(body["archivedScheduleId"], json!(sid1));
    let old = db_row(&state, "SELECT * FROM schedules WHERE id = ?1", &[&sid1]).unwrap();
    assert_eq!(old["status"], json!("archived"));
    assert_eq!(old["is_current"], json!(false));
    let new = db_row(&state, "SELECT * FROM schedules WHERE id = ?1", &[&sid2]).unwrap();
    assert_eq!(new["status"], json!("published"));
    assert_eq!(new["is_current"], json!(true));
    // 历史版本行不删除（回滚生成新版本不删除历史的存储前提）
    assert_eq!(count_where(&state, "schedules", "owner_id = ?1", &[&uid]), 2);
    // change_log：两版状态变迁均有 upsert
    assert!(changelog_count(&state, "schedules", &sid1, "upsert") >= 2);
    assert!(changelog_count(&state, "schedules", &sid2, "upsert") >= 2);
}

#[tokio::test]
async fn publish_stale_base_and_invalid_body() {
    let (app, state) = test_app();
    let (uid, ta) = new_user(&state, "alice");
    let fx = seed_published_schedule(&state, &uid); // 已发布 v1

    // 对已发布课表直接 publish → 409（仅草稿可发布）
    let (s, _) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{}/publish", fx.schedule_id),
        Some(&ta),
        Some(json!({ "expectedBaseVersion": 1 })),
    )
    .await;
    assert_eq!(s, 409);

    // 基于当前发布版建草稿
    let (s, body) =
        call(&app, "PATCH", &format!("/api/v1/schedules/{}", fx.schedule_id), Some(&ta), Some(json!({ "total_weeks": 16 })))
            .await;
    assert_eq!(s, 200, "{body}");
    let draft = body["schedule"]["id"].as_str().unwrap().to_string();

    // 缺 expectedBaseVersion → 400
    let (s, _) =
        call(&app, "POST", &format!("/api/v1/schedules/{draft}/publish"), Some(&ta), Some(json!({}))).await;
    assert_eq!(s, 400);
    // 过期基线（当前已发布为 1，给首发布值 0）→ 409
    let (s, body) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{draft}/publish"),
        Some(&ta),
        Some(json!({ "expectedBaseVersion": 0 })),
    )
    .await;
    assert_eq!(s, 409, "{body}");
    assert_eq!(body["code"], json!("SCHEDULE_VERSION_CONFLICT"));

    // 并发对手先发布（模拟：当前发布版本号变为 2）→ 携带 1 的请求 409（§11.8）
    {
        let db = state.db.lock().unwrap();
        db.execute("UPDATE schedules SET version = 2 WHERE id = ?1", rusqlite::params![fx.schedule_id]).unwrap();
    }
    let (s, _) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{draft}/publish"),
        Some(&ta),
        Some(json!({ "expectedBaseVersion": 1 })),
    )
    .await;
    assert_eq!(s, 409);
    // 草稿未被发布
    assert_eq!(
        db_row(&state, "SELECT status FROM schedules WHERE id = ?1", &[&draft]).unwrap()["status"],
        json!("draft")
    );
}

#[tokio::test]
async fn publish_blocks_ambiguous_mappings() {
    let (app, state) = test_app();
    let (uid, ta) = new_user(&state, "dave");
    let fx = seed_published_schedule(&state, &uid);
    // 感想在周一第 1 周（2026-03-02）
    let rid = seed_reflection(&state, &uid, &fx.logical_entry_id, "2026-03-02", &fx.schedule_id, &fx.entry_id);

    // 草稿：删除高数，拆成两门相似课程 → 映射歧义（矩阵行 5）
    let (s, body) =
        call(&app, "PATCH", &format!("/api/v1/schedules/{}", fx.schedule_id), Some(&ta), Some(json!({ "total_weeks": 16 })))
            .await;
    assert_eq!(s, 200, "{body}");
    let draft = body["schedule"]["id"].as_str().unwrap().to_string();
    let (s, _) =
        call(&app, "DELETE", &format!("/api/v1/schedules/{draft}/entries/{}", fx.logical_entry_id), Some(&ta), None)
            .await;
    assert_eq!(s, 200);
    for (name, no) in [("高数(上)", 1i64), ("高数(下)", 2)] {
        let (s, body) = call(
            &app,
            "POST",
            &format!("/api/v1/schedules/{draft}/entries"),
            Some(&ta),
            Some(json!({
                "weekday": 1, "start_slot_no": no, "end_slot_no": no,
                "course_name": name, "weeks": [1, 2, 3]
            })),
        )
        .await;
        assert_eq!(s, 201, "{body}");
    }
    let (s, body) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{draft}/publish"),
        Some(&ta),
        Some(json!({ "expectedBaseVersion": 1 })),
    )
    .await;
    let codes = field_codes(s, &body);
    assert!(has_code(&codes, "ambiguousMappings", "ambiguous"), "{codes:?}");

    // 阻断：草稿与旧发布状态不变、感想未被改动
    assert_eq!(db_row(&state, "SELECT status FROM schedules WHERE id = ?1", &[&draft]).unwrap()["status"], json!("draft"));
    assert_eq!(
        db_row(&state, "SELECT status FROM schedules WHERE id = ?1", &[&fx.schedule_id]).unwrap()["status"],
        json!("published")
    );
    assert_eq!(reflection_row(&state, &rid)["link_status"], json!("active"));
}

#[tokio::test]
async fn publish_impact_matrix_applied_to_link_status() {
    let (app, state) = test_app();

    // --- 场景 A：条目原样复制发布 → 感想 unchanged（active，指向新修订） ---
    let (ua, ta) = new_user(&state, "alice");
    let fxa = seed_published_schedule(&state, &ua);
    let ra = seed_reflection(&state, &ua, &fxa.logical_entry_id, "2026-03-09", &fxa.schedule_id, &fxa.entry_id);
    let (s, body) = call(
        &app,
        "PATCH",
        &format!("/api/v1/schedules/{}", fxa.schedule_id),
        Some(&ta),
        Some(json!({ "total_weeks": 16 })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    let draft_a = body["schedule"]["id"].as_str().unwrap().to_string();
    let (s, body) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{draft_a}/publish"),
        Some(&ta),
        Some(json!({ "expectedBaseVersion": 1 })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(body["impact"]["unchanged"].as_array().unwrap().len(), 1);
    assert!(body["impact"]["sourceChanged"].as_array().unwrap().is_empty());
    assert!(body["impact"]["detached"].as_array().unwrap().is_empty());
    let r = reflection_row(&state, &ra);
    assert_eq!(r["link_status"], json!("active"));
    assert_eq!(r["current_entry_revision_id"], body["entries"][0]["id"]);

    // --- 场景 B：课程名修改（同日期同逻辑身份）→ source_changed ---
    let (ub, tb) = new_user(&state, "bob");
    let fxb = seed_published_schedule(&state, &ub);
    let rb = seed_reflection(&state, &ub, &fxb.logical_entry_id, "2026-03-09", &fxb.schedule_id, &fxb.entry_id);
    let (s, body) = call(
        &app,
        "PATCH",
        &format!("/api/v1/schedules/{}", fxb.schedule_id),
        Some(&tb),
        Some(json!({ "total_weeks": 16 })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    let draft_b = body["schedule"]["id"].as_str().unwrap().to_string();
    let (s, body) = call(
        &app,
        "PATCH",
        &format!("/api/v1/schedules/{draft_b}/entries/{}", fxb.logical_entry_id),
        Some(&tb),
        Some(json!({ "course_name": "高等数学B" })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    let (s, body) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{draft_b}/publish"),
        Some(&tb),
        Some(json!({ "expectedBaseVersion": 1 })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(body["impact"]["sourceChanged"].as_array().unwrap().len(), 1);
    let r = reflection_row(&state, &rb);
    assert_eq!(r["link_status"], json!("source_changed"));
    assert_eq!(r["current_entry_revision_id"], body["entries"][0]["id"]);

    // --- 场景 C：条目删除 → detached 且当前修订引用置空 ---
    let (uc, tc) = new_user(&state, "carol");
    let fxc = seed_published_schedule(&state, &uc);
    let rc = seed_reflection(&state, &uc, &fxc.logical_entry_id, "2026-03-09", &fxc.schedule_id, &fxc.entry_id);
    let (s, body) = call(
        &app,
        "PATCH",
        &format!("/api/v1/schedules/{}", fxc.schedule_id),
        Some(&tc),
        Some(json!({ "total_weeks": 16 })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    let draft_c = body["schedule"]["id"].as_str().unwrap().to_string();
    let (s, _) =
        call(&app, "DELETE", &format!("/api/v1/schedules/{draft_c}/entries/{}", fxc.logical_entry_id), Some(&tc), None)
            .await;
    assert_eq!(s, 200);
    let (s, body) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{draft_c}/publish"),
        Some(&tc),
        Some(json!({ "expectedBaseVersion": 1 })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(body["impact"]["detached"].as_array().unwrap().len(), 1);
    let r = reflection_row(&state, &rc);
    assert_eq!(r["link_status"], json!("detached"));
    assert_eq!(r["current_entry_revision_id"], Value::Null);
    // change_log 反映感想的更新
    assert!(changelog_count(&state, "reflections", &rc, "upsert") >= 1);
}

#[tokio::test]
async fn revisions_listed_descending() {
    let (app, state) = test_app();
    let (_u, token) = new_user(&state, "alice");
    let cid = api_create_config(&app, &token, "常规作息", base_slots()).await;
    let (sid1, _lid) = api_create_draft(&app, &token, &cid).await;
    let (s, _) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid1}/publish"),
        Some(&token),
        Some(json!({ "expectedBaseVersion": 0 })),
    )
    .await;
    assert_eq!(s, 200);
    let (s, body) =
        call(&app, "PATCH", &format!("/api/v1/schedules/{sid1}"), Some(&token), Some(json!({ "total_weeks": 16 })))
            .await;
    assert_eq!(s, 200, "{body}");
    let sid2 = body["schedule"]["id"].as_str().unwrap().to_string();
    call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid2}/publish"),
        Some(&token),
        Some(json!({ "expectedBaseVersion": 1 })),
    )
    .await;

    let (s, body) = call(&app, "GET", &format!("/api/v1/schedules/{sid2}/revisions"), Some(&token), None).await;
    assert_eq!(s, 200, "{body}");
    let revs = body["revisions"].as_array().unwrap();
    assert_eq!(revs.len(), 2);
    assert_eq!(revs[0]["version"], json!(2));
    assert_eq!(revs[1]["version"], json!(1));
    assert_eq!(revs[0]["id"], json!(sid2));
}

// ---------------------------------------------------------------------------
// 草稿内课程端点
// ---------------------------------------------------------------------------

#[tokio::test]
async fn entry_crud_in_draft_keeps_logical_identity() {
    let (app, state) = test_app();
    let (_u, token) = new_user(&state, "alice");
    let cid = api_create_config(&app, &token, "常规作息", base_slots()).await;
    let (sid, lid0) = api_create_draft(&app, &token, &cid).await;

    // 新增课程 → 新逻辑身份
    let (s, body) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid}/entries"),
        Some(&token),
        Some(json!({
            "weekday": 1, "start_slot_no": 2, "end_slot_no": 2,
            "course_name": "大学英语", "confidence": 0.9, "weeks": [1, 2]
        })),
    )
    .await;
    assert_eq!(s, 201, "{body}");
    let lid = body["logicalEntryId"].as_str().unwrap().to_string();
    let eid = body["entry"]["id"].as_str().unwrap().to_string();
    assert_ne!(lid, lid0);
    assert_eq!(body["entry"]["weeks"], json!([1, 2]));
    assert_eq!(body["entry"]["confidence"], json!(0.9));

    // 修改教学周集合 → 最小差异替换，逻辑身份与物理行 id 不变
    let (s, body) = call(
        &app,
        "PATCH",
        &format!("/api/v1/schedules/{sid}/entries/{lid}"),
        Some(&token),
        Some(json!({ "weeks": [2, 3], "location": "外语楼-102" })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(body["entry"]["weeks"], json!([2, 3]));
    assert_eq!(body["entry"]["id"], json!(eid));
    assert_eq!(body["entry"]["location"], json!("外语楼-102"));
    assert_eq!(count_where(&state, "change_log", "entity = 'schedule_entry_weeks' AND op = 'delete'", &[]), 1);

    // 删除：物理行移除，逻辑身份与历史保留（不物理删除）
    let (s, body) = call(&app, "DELETE", &format!("/api/v1/schedules/{sid}/entries/{lid}"), Some(&token), None).await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(count_where(&state, "schedule_entries", "id = ?1", &[&eid]), 0);
    assert_eq!(count_where(&state, "schedule_entry_identities", "id = ?1", &[&lid]), 1);
    assert_eq!(changelog_count(&state, "schedule_entries", &eid, "delete"), 1);

    // 未知 logical id → 404；已发布课表上的条目操作 → 409（不可原地覆盖）
    let (s, _) = call(
        &app,
        "PATCH",
        &format!("/api/v1/schedules/{sid}/entries/no-such-id"),
        Some(&token),
        Some(json!({ "course_name": "x" })),
    )
    .await;
    assert_eq!(s, 404);
    let (s, _) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid}/publish"),
        Some(&token),
        Some(json!({ "expectedBaseVersion": 0 })),
    )
    .await;
    assert_eq!(s, 200);
    let (s, _) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid}/entries"),
        Some(&token),
        Some(json!({
            "weekday": 1, "start_slot_no": 1, "end_slot_no": 1, "course_name": "体育", "weeks": [1]
        })),
    )
    .await;
    assert_eq!(s, 409);
    let (s, _) = call(&app, "DELETE", &format!("/api/v1/schedules/{sid}/entries/{lid0}"), Some(&token), None).await;
    assert_eq!(s, 409);
}

// ---------------------------------------------------------------------------
// 幂等（§5.4）
// ---------------------------------------------------------------------------

#[tokio::test]
async fn idempotency_key_replay_returns_first_result() {
    let (app, state) = test_app();
    let (_u, token) = new_user(&state, "alice");

    let key = uuid::Uuid::new_v4().to_string();
    let body = json!({ "name": "常规作息", "slots": base_slots() });
    let (s1, b1) = call_idem(&app, "POST", "/api/v1/time-configs", Some(&token), Some(body.clone()), &key).await;
    assert_eq!(s1, 201);
    // 同 key 重放（即使换 body）→ 首次结果，不重复写入
    let (s2, b2) =
        call_idem(&app, "POST", "/api/v1/time-configs", Some(&token), Some(json!({ "name": "其它", "slots": [] })), &key)
            .await;
    assert_eq!(s2, 201);
    assert_eq!(b1, b2);
    assert_eq!(count_where(&state, "time_configs", "name = ?1", &[&String::from("常规作息")]), 1);

    // 草稿创建同样幂等
    let cid = b1["config"]["id"].as_str().unwrap().to_string();
    let kkey = uuid::Uuid::new_v4().to_string();
    let (s1, d1) = call_idem(&app, "POST", "/api/v1/schedules", Some(&token), Some(draft_body(&cid)), &kkey).await;
    assert_eq!(s1, 201);
    let (s2, d2) = call_idem(&app, "POST", "/api/v1/schedules", Some(&token), Some(draft_body(&cid)), &kkey).await;
    assert_eq!(s2, 201);
    assert_eq!(d1, d2);
    let sid = d1["schedule"]["id"].as_str().unwrap().to_string();
    assert_eq!(count_where(&state, "schedules", "id = ?1", &[&sid]), 1);

    // 发布重放不产生二次归档
    let pkey = uuid::Uuid::new_v4().to_string();
    let (s1, p1) = call_idem(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid}/publish"),
        Some(&token),
        Some(json!({ "expectedBaseVersion": 0 })),
        &pkey,
    )
    .await;
    assert_eq!(s1, 200, "{p1}");
    let (s2, p2) = call_idem(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid}/publish"),
        Some(&token),
        Some(json!({ "expectedBaseVersion": 0 })),
        &pkey,
    )
    .await;
    assert_eq!(s2, 200);
    assert_eq!(p1, p2);

    // 失败请求不落幂等记录（同 key 可换 body 重试成功）
    let (s, _) =
        call_idem(&app, "POST", "/api/v1/time-configs", Some(&token), Some(json!({ "name": "bad", "slots": [] })), "k-fail")
            .await;
    assert_eq!(s, 400);
    let retry = json!({ "name": "retry-ok", "slots": base_slots() });
    let (s, _) = call_idem(&app, "POST", "/api/v1/time-configs", Some(&token), Some(retry), "k-fail").await;
    assert_eq!(s, 201);
}

#[tokio::test]
async fn idempotency_scoped_per_user() {
    let (app, state) = test_app();
    let (_ua, ta) = new_user(&state, "alice");
    let (_ub, tb) = new_user(&state, "bob");
    let key = "shared-key";
    let body = json!({ "name": "常规作息", "slots": base_slots() });
    let (s1, b1) = call_idem(&app, "POST", "/api/v1/time-configs", Some(&ta), Some(body.clone()), key).await;
    let (s2, b2) = call_idem(&app, "POST", "/api/v1/time-configs", Some(&tb), Some(body), key).await;
    assert_eq!(s1, 201);
    assert_eq!(s2, 201);
    assert_ne!(b1["config"]["id"], b2["config"]["id"], "(user_id,key) 去重不跨用户");
}

#[tokio::test]
async fn entry_extras_roundtrip_and_size_limit() {
    let (app, state) = test_app();
    let (_uid, token) = new_user(&state, "alice");
    let cid = api_create_config(&app, &token, "常规作息", base_slots()).await;

    let extras = r#"{"credits":"5.0","assessment":"考试"}"#;
    let mut body = draft_body(&cid);
    body["entries"][0]["extras"] = json!(extras);
    let (s, created) = call(&app, "POST", "/api/v1/schedules", Some(&token), Some(body)).await;
    assert_eq!(s, 201, "{created}");
    assert_eq!(created["entries"][0]["extras"], json!(extras));

    let sid = created["schedule"]["id"].as_str().unwrap();
    let (s, detail) = call(
        &app,
        "GET",
        &format!("/api/v1/schedules/{sid}"),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(s, 200, "{detail}");
    assert_eq!(detail["entries"][0]["extras"], json!(extras));

    // 超过 8KB 的 extras 直接 400，不写库
    let mut bad = draft_body(&cid);
    bad["entries"][0]["extras"] = json!("x".repeat(9000));
    let (s, _) = call(&app, "POST", "/api/v1/schedules", Some(&token), Some(bad)).await;
    assert_eq!(s, 400);
}

#[tokio::test]
async fn patch_clears_time_config_back_to_slot_only() {
    let (app, state) = test_app();
    let (_uid, token) = new_user(&state, "alice");
    let cid = api_create_config(
        &app,
        &token,
        "标准作息",
        vec![
            json!({"weekday": 1, "slot_no": 1, "label": "第1节", "start_time": "08:00", "end_time": "08:45"}),
            json!({"weekday": 1, "slot_no": 2, "label": "第2节", "start_time": "08:55", "end_time": "09:40"}),
        ],
    )
    .await;
    let (sid, _lid) = api_create_draft(&app, &token, &cid).await;

    // 切换配置允许清空：null = 只按节次比对。
    let (status, body) = call(
        &app,
        "PATCH",
        &format!("/api/v1/schedules/{sid}"),
        Some(&token),
        Some(json!({ "time_config_id": null })),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    assert!(body["schedule"]["time_config_id"].is_null(), "{body}");

    // 清空后发布不再做节次时间解析，成功。
    let (status, published) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid}/publish"),
        Some(&token),
        Some(json!({ "expectedBaseVersion": 0 })),
    )
    .await;
    assert_eq!(status, 200, "{published}");
    assert!(published["schedule"]["time_config_id"].is_null(), "{published}");
}

#[tokio::test]
async fn draft_without_time_config_is_slot_only() {
    let (app, state) = test_app();
    let (_uid, token) = new_user(&state, "alice");
    // 空 time_config_id = 未提供作息；服务端应存 NULL 并跳过节次时间解析。
    let (s, created) = call(
        &app,
        "POST",
        "/api/v1/schedules",
        Some(&token),
        Some(draft_body("")),
    )
    .await;
    assert_eq!(s, 201, "{created}");
    assert!(created["schedule"]["time_config_id"].is_null(), "{created}");

    let sid = created["schedule"]["id"].as_str().unwrap().to_string();
    let (s, published) = call(
        &app,
        "POST",
        &format!("/api/v1/schedules/{sid}/publish"),
        Some(&token),
        Some(json!({ "expectedBaseVersion": 0 })),
    )
    .await;
    assert_eq!(s, 200, "{published}");
}
