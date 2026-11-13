//! SPEC-3.0 §11.8（单元 C 部分）—— 讨论写路径 API 验收：
//! 权限矩阵服务器端强制逐格、感想唯一（重复 PUT=更新、软删后可重建）、
//! 线程规则（跨课程回复拒绝、已删除感想禁新直接回复但可回复其已有消息、
//! 软删除保留结构 + 占位文本、根线程按最新活动倒序、线程内正序、
//! 分页以根线程为单位）、Idempotency-Key 幂等重放。

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use sched_server::state::AppState;
use serde_json::{json, Value};
use tower::ServiceExt;

use common::*;

/// 学期 2026-03-02（周一）起，课程 weekday=1，适用周 1..=16。
const D_WEEK1: &str = "2026-03-02"; // 第 1 周周一 ✓
const D_WEEK2: &str = "2026-03-09"; // 第 2 周周一 ✓
const D_BAD_WEEKDAY: &str = "2026-03-03"; // 周二 ✗
const D_OUT_OF_WEEKS: &str = "2026-06-22"; // 第 17 周 ✗

struct Env {
    app: Router,
    state: AppState,
    owner: String,
    other: String,
    other2: String,
    owner_tok: String,
    other_tok: String,
    other2_tok: String,
    admin_tok: String,
    sched: ScheduleFixture,
}

fn env() -> Env {
    let (app, state) = test_app();
    let owner = seed_user(&state, "owner-u", "user");
    let other = seed_user(&state, "other-a", "user");
    let other2 = seed_user(&state, "other-b", "user");
    let owner_tok = seed_session(&state, &owner);
    let other_tok = seed_session(&state, &other);
    let other2_tok = seed_session(&state, &other2);
    let admin_tok = admin_token(&state);
    let sched = seed_published_schedule(&state, &owner);
    align_entry_id(&state, &sched);
    Env { app, state, owner, other, other2, owner_tok, other_tok, other2_tok, admin_tok, sched }
}

/// schema 中 schedule_messages.logical_entry_id 外键指向 schedule_entries(id)，
/// 而 reflections.logical_entry_id 指向 schedule_entry_identities(id)。
/// 测试将条目物理修订 id 对齐为逻辑 id，使同一路径参数满足两侧外键。
fn align_entry_id(state: &AppState, f: &ScheduleFixture) {
    let db = state.db.lock().unwrap();
    db.execute("DELETE FROM schedule_entry_weeks WHERE entry_id = ?1", [&f.entry_id])
        .unwrap();
    db.execute("UPDATE schedule_entries SET id = ?1 WHERE id = ?2", [&f.logical_entry_id, &f.entry_id])
        .unwrap();
    for w in 1..=16i64 {
        db.execute(
            "INSERT INTO schedule_entry_weeks (entry_id, week_no, schema_version) VALUES (?1, ?2, 1)",
            rusqlite::params![&f.logical_entry_id, w],
        )
        .unwrap();
    }
}

fn refl_uri(f: &ScheduleFixture, date: &str) -> String {
    format!("/api/v1/schedules/{}/entries/{}/reflection?date={}", f.schedule_id, f.logical_entry_id, date)
}

fn msgs_uri(f: &ScheduleFixture, date: &str) -> String {
    format!("/api/v1/schedules/{}/entries/{}/messages?date={}", f.schedule_id, f.logical_entry_id, date)
}

async fn callh(
    app: &Router,
    method: &str,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
    headers: &[(&str, &str)],
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        builder = builder.header("cookie", format!("session={t}"));
    }
    for (k, v) in headers {
        builder = builder.header(*k, *v);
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

fn count(state: &AppState, sql: &str) -> i64 {
    let db = state.db.lock().unwrap();
    db.query_row(sql, [], |r| r.get(0)).unwrap()
}

fn set_created(state: &AppState, table: &str, id: &str, ts: &str) {
    let db = state.db.lock().unwrap();
    db.execute(
        &format!("UPDATE {table} SET created_at = ?2 WHERE id = ?1"),
        rusqlite::params![id, ts],
    )
    .unwrap();
}

/// 在同课表种第二条周一课程（entry id 与 logical id 对齐）。
fn seed_second_entry(state: &AppState, f: &ScheduleFixture) -> String {
    let lid = uuid::Uuid::new_v4().to_string();
    let now = sched_server::db::now_utc();
    let db = state.db.lock().unwrap();
    let owner: String = db
        .query_row("SELECT owner_id FROM schedules WHERE id = ?1", [&f.schedule_id], |r| r.get(0))
        .unwrap();
    db.execute(
        "INSERT INTO schedule_entry_identities (id, owner_id, term_key, created_at, schema_version)
         VALUES (?1, ?2, '2026春季', ?3, 1)",
        rusqlite::params![lid, owner, now],
    )
    .unwrap();
    db.execute(
        "INSERT INTO schedule_entries (id, logical_entry_id, schedule_id, weekday, start_slot_no, end_slot_no, course_name, teacher, location, created_at, updated_at, schema_version)
         VALUES (?1, ?1, ?2, 1, 3, 4, '线性代数', '李师', '教一-301', ?3, ?3, 1)",
        rusqlite::params![lid, f.schedule_id, now],
    )
    .unwrap();
    for w in 1..=16i64 {
        db.execute(
            "INSERT INTO schedule_entry_weeks (entry_id, week_no, schema_version) VALUES (?1, ?2, 1)",
            rusqlite::params![&lid, w],
        )
        .unwrap();
    }
    lid
}

async fn post_root(e: &Env, token: &str, date: &str, content: &str) -> (StatusCode, Value) {
    call(&e.app, "POST", &msgs_uri(&e.sched, date), Some(token), Some(json!({"target_type": "entry", "content": content}))).await
}

// ---------------------------------------------------------------------------
// 认证与可访问性
// ---------------------------------------------------------------------------

#[tokio::test]
async fn endpoints_require_auth() {
    let e = env();
    let (s, b) = call(&e.app, "GET", &refl_uri(&e.sched, D_WEEK1), None, None).await;
    assert_eq!(s, 401);
    assert_eq!(b["code"], json!("AUTH_REQUIRED"));
    let (s, _) = call(&e.app, "GET", &msgs_uri(&e.sched, D_WEEK1), None, None).await;
    assert_eq!(s, 401);
    let (s, _) = post_root(&e, "bogus-token", D_WEEK1, "hi").await;
    assert_eq!(s, 401);
}

#[tokio::test]
async fn unknown_schedule_or_entry_is_404() {
    let e = env();
    let (s, b) = call(
        &e.app,
        "GET",
        &format!("/api/v1/schedules/no-such-schedule/entries/{}/messages?date={}", e.sched.logical_entry_id, D_WEEK1),
        Some(&e.other_tok),
        None,
    )
    .await;
    assert_eq!(s, 404);
    assert_eq!(b["code"], json!("NOT_FOUND"));
    let (s, _) = call(
        &e.app,
        "GET",
        &format!("/api/v1/schedules/{}/entries/no-such-entry/messages?date={}", e.sched.schedule_id, D_WEEK1),
        Some(&e.other_tok),
        None,
    )
    .await;
    assert_eq!(s, 404);
}

#[tokio::test]
async fn draft_schedule_only_owner_visible() {
    let e = env();
    // 给 other 种一份草稿课表（复用其 time_config：直接引用 owner 的 config 满足外键）
    let draft_id = uuid::Uuid::new_v4().to_string();
    let lid = uuid::Uuid::new_v4().to_string();
    let now = sched_server::db::now_utc();
    {
        let db = e.state.db.lock().unwrap();
        db.execute(
            "INSERT INTO schedules (id, owner_id, term_name, term_start_date, term_end_date, total_weeks, time_config_id, status, is_current, version, published_at, created_at, updated_at, schema_version)
             VALUES (?1, ?2, '草稿学期', '2026-03-02', '2026-06-21', 16, ?3, 'draft', 0, 1, NULL, ?4, ?4, 1)",
            rusqlite::params![&draft_id, &e.other, &e.sched.config_id, &now],
        )
        .unwrap();
        db.execute(
            "INSERT INTO schedule_entry_identities (id, owner_id, term_key, created_at, schema_version) VALUES (?1, ?2, '草稿学期', ?3, 1)",
            rusqlite::params![&lid, &e.other, &now],
        )
        .unwrap();
        db.execute(
            "INSERT INTO schedule_entries (id, logical_entry_id, schedule_id, weekday, start_slot_no, end_slot_no, course_name, teacher, location, created_at, updated_at, schema_version)
             VALUES (?1, ?1, ?2, 1, 1, 2, '草稿课', NULL, NULL, ?3, ?3, 1)",
            rusqlite::params![&lid, &draft_id, &now],
        )
        .unwrap();
        db.execute(
            "INSERT INTO schedule_entry_weeks (entry_id, week_no, schema_version) VALUES (?1, 1, 1)",
            [&lid],
        )
        .unwrap();
    }
    let uri = format!("/api/v1/schedules/{}/entries/{}/messages?date={}", draft_id, lid, D_WEEK1);
    let (s, _) = call(&e.app, "GET", &uri, Some(&e.owner_tok), None).await;
    assert_eq!(s, 404, "他人草稿不可见");
    let (s, b) = call(&e.app, "GET", &uri, Some(&e.other_tok), None).await;
    assert_eq!(s, 200);
    assert_eq!(b["total"], json!(0));
}

// ---------------------------------------------------------------------------
// 感想：唯一性 / 校验 / 权限 / 软删除
// ---------------------------------------------------------------------------

#[tokio::test]
async fn reflection_put_then_visible_to_owner_and_others() {
    let e = env();
    // 无感想 → 404
    let (s, _) = call(&e.app, "GET", &refl_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), None).await;
    assert_eq!(s, 404);
    // 所有者 PUT 创建
    let (s, b) = call(
        &e.app,
        "PUT",
        &refl_uri(&e.sched, D_WEEK1),
        Some(&e.owner_tok),
        Some(json!({"content": "第一行\n第二行"})),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(b["content"], json!("第一行\n第二行"), "保留换行");
    assert_eq!(b["author_id"], json!(e.owner));
    assert_eq!(b["link_status"], json!("active"));
    assert_eq!(b["schedule_id_at_creation"], json!(e.sched.schedule_id));
    assert_eq!(b["source_entry_revision_id"], json!(e.sched.logical_entry_id));
    assert_eq!(b["current_entry_revision_id"], json!(e.sched.logical_entry_id));
    let snapshot: Value = serde_json::from_str(b["entry_snapshot"].as_str().unwrap()).unwrap();
    assert_eq!(snapshot["course_name"], json!("高等数学"));
    let rid = b["id"].as_str().unwrap().to_string();
    // 所有者 GET
    let (s, g) = call(&e.app, "GET", &refl_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), None).await;
    assert_eq!(s, 200);
    assert_eq!(g["id"], json!(rid));
    // 他人 GET 也可见（能打开课表即可见）
    let (s, _) = call(&e.app, "GET", &refl_uri(&e.sched, D_WEEK1), Some(&e.other_tok), None).await;
    assert_eq!(s, 200);
    // 该日期无感想的其它实例 → 404
    let (s, _) = call(&e.app, "GET", &refl_uri(&e.sched, D_WEEK2), Some(&e.owner_tok), None).await;
    assert_eq!(s, 404);
}

#[tokio::test]
async fn reflection_target_validation_via_core() {
    let e = env();
    // 星期不一致
    let (s, b) = call(
        &e.app,
        "PUT",
        &refl_uri(&e.sched, D_BAD_WEEKDAY),
        Some(&e.owner_tok),
        Some(json!({"content": "x"})),
    )
    .await;
    assert_eq!(s, 400);
    assert_eq!(b["code"], json!("VALIDATION_ERROR"));
    assert!(b["fields"]
        .as_array()
        .unwrap()
        .iter()
        .any(|f| f["field"] == json!("entry_date")));
    // 超出适用周（第 17 周）
    let (s, _) = call(
        &e.app,
        "PUT",
        &refl_uri(&e.sched, D_OUT_OF_WEEKS),
        Some(&e.owner_tok),
        Some(json!({"content": "x"})),
    )
    .await;
    assert_eq!(s, 400);
    // 内容为空 / 超 2000 字符
    let (s, _) = call(
        &e.app,
        "PUT",
        &refl_uri(&e.sched, D_WEEK1),
        Some(&e.owner_tok),
        Some(json!({"content": ""})),
    )
    .await;
    assert_eq!(s, 400);
    let (s, _) = call(
        &e.app,
        "PUT",
        &refl_uri(&e.sched, D_WEEK1),
        Some(&e.owner_tok),
        Some(json!({"content": "a".repeat(2001)})),
    )
    .await;
    assert_eq!(s, 400);
    assert_eq!(
        count(&e.state, "SELECT COUNT(*) FROM reflections"),
        0,
        "非法请求不得落库"
    );
    // 缺少 date 参数
    let (s, _) = call(
        &e.app,
        "PUT",
        &format!(
            "/api/v1/schedules/{}/entries/{}/reflection",
            e.sched.schedule_id, e.sched.logical_entry_id
        ),
        Some(&e.owner_tok),
        Some(json!({"content": "x"})),
    )
    .await;
    assert_eq!(s, 400);
}

#[tokio::test]
async fn reflection_write_only_owner() {
    let e = env();
    call(&e.app, "PUT", &refl_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), Some(json!({"content": "mine"}))).await;
    // 他人 PUT → PERMISSION_DENIED（不产生第二条感想）
    let (s, b) = call(
        &e.app,
        "PUT",
        &refl_uri(&e.sched, D_WEEK1),
        Some(&e.other_tok),
        Some(json!({"content": "hijack"})),
    )
    .await;
    assert_eq!(s, 403);
    assert_eq!(b["code"], json!("PERMISSION_DENIED"));
    // 他人 DELETE → PERMISSION_DENIED
    let (s, _) = call(&e.app, "DELETE", &refl_uri(&e.sched, D_WEEK1), Some(&e.other_tok), None).await;
    assert_eq!(s, 403);
    // 管理员同样非所有者 → PERMISSION_DENIED（治理授权不覆盖感想写路径）
    let (s, _) = call(&e.app, "DELETE", &refl_uri(&e.sched, D_WEEK1), Some(&e.admin_tok), None).await;
    assert_eq!(s, 403);
    let (s, g) = call(&e.app, "GET", &refl_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), None).await;
    assert_eq!(s, 200);
    assert_eq!(g["content"], json!("mine"));
}

#[tokio::test]
async fn reflection_duplicate_put_is_update_not_second_row() {
    let e = env();
    let (_, b1) = call(&e.app, "PUT", &refl_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), Some(json!({"content": "v1"}))).await;
    let (s, b2) = call(
        &e.app,
        "PUT",
        &refl_uri(&e.sched, D_WEEK1),
        Some(&e.owner_tok),
        Some(json!({"content": "v2"})),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(b2["id"], b1["id"], "重复提交为更新");
    assert_eq!(b2["content"], json!("v2"));
    assert_eq!(count(&e.state, "SELECT COUNT(*) FROM reflections"), 1);
    assert_eq!(
        count(&e.state, "SELECT COUNT(*) FROM change_log WHERE entity = 'reflections' AND op = 'upsert'"),
        2,
        "两次写各追加一条 change_log"
    );
}

#[tokio::test]
async fn reflection_soft_delete_then_recreate() {
    let e = env();
    let (_, b1) = call(&e.app, "PUT", &refl_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), Some(json!({"content": "old"}))).await;
    let id1 = b1["id"].as_str().unwrap().to_string();
    let (s, d) = call(&e.app, "DELETE", &refl_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), None).await;
    assert_eq!(s, 200);
    assert!(d["deleted_at"].is_string(), "软删除标记");
    // GET 不再可见
    let (s, _) = call(&e.app, "GET", &refl_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), None).await;
    assert_eq!(s, 404);
    assert_eq!(
        count(
            &e.state,
            &format!("SELECT COUNT(*) FROM change_log WHERE entity = 'reflections' AND entity_id = '{}' AND json_extract(payload, '$.deleted_at') IS NOT NULL", id1)
        ),
        1,
        "软删除标记同步进 change_log"
    );
    // 删除后可重建（Create 决策，新行）
    let (s, b2) = call(&e.app, "PUT", &refl_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), Some(json!({"content": "new"}))).await;
    assert_eq!(s, 200);
    assert_ne!(b2["id"], json!(id1));
    assert!(b2["deleted_at"].is_null());
}

#[tokio::test]
async fn reflection_idempotency_key_replay() {
    let e = env();
    let (s1, b1) = callh(
        &e.app,
        "PUT",
        &refl_uri(&e.sched, D_WEEK1),
        Some(&e.owner_tok),
        Some(json!({"content": "once"})),
        &[("idempotency-key", "k-ref-1")],
    )
    .await;
    assert_eq!(s1, 200);
    let (s2, b2) = callh(
        &e.app,
        "PUT",
        &refl_uri(&e.sched, D_WEEK1),
        Some(&e.owner_tok),
        Some(json!({"content": "once"})),
        &[("idempotency-key", "k-ref-1")],
    )
    .await;
    assert_eq!(s2, 200);
    assert_eq!(b2, b1, "幂等重放返回同一响应");
    assert_eq!(count(&e.state, "SELECT COUNT(*) FROM reflections"), 1);
    assert_eq!(count(&e.state, "SELECT COUNT(*) FROM change_log WHERE entity = 'reflections'"), 1);
}

// ---------------------------------------------------------------------------
// 感想重新关联（ADR-MAIN-40，§6.5 矩阵行 5 的解锁动作）
// ---------------------------------------------------------------------------

fn retarget_uri(f: &ScheduleFixture, logical: &str, date: &str) -> String {
    format!("/api/v1/schedules/{}/entries/{}/reflection?date={}", f.schedule_id, logical, date)
}

async fn create_reflection(e: &Env, logical: &str, date: &str) -> Value {
    let (s, b) = call(
        &e.app,
        "PUT",
        &retarget_uri(&e.sched, logical, date),
        Some(&e.owner_tok),
        Some(json!({"content": "需要保留的感想"})),
    )
    .await;
    assert_eq!(s, 200);
    b
}

#[tokio::test]
async fn retarget_moves_reflection_and_keeps_history() {
    let e = env();
    let original = create_reflection(&e, &e.sched.logical_entry_id, D_WEEK1).await;
    let rid = original["id"].as_str().unwrap().to_string();
    let target = seed_second_entry(&e.state, &e.sched);
    let (s, moved) = call(
        &e.app,
        "PUT",
        &retarget_uri(&e.sched, &target, D_WEEK1),
        Some(&e.owner_tok),
        Some(json!({"retarget_from_id": rid})),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(moved["id"], json!(rid));
    assert_eq!(moved["logical_entry_id"], json!(target));
    assert_eq!(moved["entry_date"], json!(D_WEEK1));
    assert_eq!(moved["link_status"], json!("active"));
    assert_eq!(moved["current_entry_revision_id"], json!(target));
    // 历史不变量（§4.3 不变量 6）：来源修订、创建时课表与条目快照不得被重新关联改写
    assert_eq!(moved["source_entry_revision_id"], original["source_entry_revision_id"]);
    assert_eq!(moved["schedule_id_at_creation"], original["schedule_id_at_creation"]);
    assert_eq!(moved["entry_snapshot"], original["entry_snapshot"]);
    // 旧实例不再有感想；新实例读到同一条
    let (s, _) = call(
        &e.app,
        "GET",
        &retarget_uri(&e.sched, &e.sched.logical_entry_id, D_WEEK1),
        Some(&e.owner_tok),
        None,
    )
    .await;
    assert_eq!(s, 404);
    let (s, g) = call(&e.app, "GET", &retarget_uri(&e.sched, &target, D_WEEK1), Some(&e.owner_tok), None).await;
    assert_eq!(s, 200);
    assert_eq!(g["id"], json!(rid));
    // 同步流水：创建 + 重新关联各一条 upsert
    assert_eq!(
        count(&e.state, "SELECT COUNT(*) FROM change_log WHERE entity = 'reflections'"),
        2
    );
}

#[tokio::test]
async fn retarget_is_owner_only() {
    let e = env();
    let original = create_reflection(&e, &e.sched.logical_entry_id, D_WEEK1).await;
    let rid = original["id"].as_str().unwrap().to_string();
    let target = seed_second_entry(&e.state, &e.sched);
    let (s, b) = call(
        &e.app,
        "PUT",
        &retarget_uri(&e.sched, &target, D_WEEK1),
        Some(&e.other_tok),
        Some(json!({"retarget_from_id": rid})),
    )
    .await;
    assert_eq!(s, 403);
    assert_eq!(b["code"], json!("PERMISSION_DENIED"));
    let (s, _) = call(
        &e.app,
        "GET",
        &retarget_uri(&e.sched, &e.sched.logical_entry_id, D_WEEK1),
        Some(&e.owner_tok),
        None,
    )
    .await;
    assert_eq!(s, 200, "被拒绝的请求不得移动感想");
}

#[tokio::test]
async fn retarget_validates_target_date() {
    let e = env();
    let original = create_reflection(&e, &e.sched.logical_entry_id, D_WEEK1).await;
    let rid = original["id"].as_str().unwrap().to_string();
    let target = seed_second_entry(&e.state, &e.sched);
    for bad in [D_BAD_WEEKDAY, D_OUT_OF_WEEKS] {
        let (s, b) = call(
            &e.app,
            "PUT",
            &retarget_uri(&e.sched, &target, bad),
            Some(&e.owner_tok),
            Some(json!({"retarget_from_id": rid})),
        )
        .await;
        assert_eq!(s, 400, "非法目标日期 {bad} 必须拒绝");
        assert_eq!(b["code"], json!("VALIDATION_ERROR"));
    }
    let (s, g) = call(
        &e.app,
        "GET",
        &retarget_uri(&e.sched, &e.sched.logical_entry_id, D_WEEK1),
        Some(&e.owner_tok),
        None,
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(g["id"], original["id"]);
}

#[tokio::test]
async fn retarget_conflict_when_target_occurrence_has_reflection() {
    let e = env();
    let a = create_reflection(&e, &e.sched.logical_entry_id, D_WEEK1).await;
    let target = seed_second_entry(&e.state, &e.sched);
    let b_ref = create_reflection(&e, &target, D_WEEK1).await;
    let (s, body) = call(
        &e.app,
        "PUT",
        &retarget_uri(&e.sched, &target, D_WEEK1),
        Some(&e.owner_tok),
        Some(json!({"retarget_from_id": a["id"]})),
    )
    .await;
    assert_eq!(s, 400);
    assert_eq!(body["code"], json!("VALIDATION_ERROR"));
    // 两条均未被改写
    let (s, ga) = call(
        &e.app,
        "GET",
        &retarget_uri(&e.sched, &e.sched.logical_entry_id, D_WEEK1),
        Some(&e.owner_tok),
        None,
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(ga["id"], a["id"]);
    let (s, gb) = call(&e.app, "GET", &retarget_uri(&e.sched, &target, D_WEEK1), Some(&e.owner_tok), None).await;
    assert_eq!(s, 200);
    assert_eq!(gb["id"], b_ref["id"]);
    assert!(body["code"].is_string());
}

#[tokio::test]
async fn retarget_unknown_or_deleted_source_is_404() {
    let e = env();
    let target = seed_second_entry(&e.state, &e.sched);
    let missing = uuid::Uuid::new_v4().to_string();
    let (s, b) = call(
        &e.app,
        "PUT",
        &retarget_uri(&e.sched, &target, D_WEEK1),
        Some(&e.owner_tok),
        Some(json!({"retarget_from_id": missing})),
    )
    .await;
    assert_eq!(s, 404);
    assert_eq!(b["code"], json!("NOT_FOUND"));
    // 软删除的感想不可作为重新关联来源
    let original = create_reflection(&e, &e.sched.logical_entry_id, D_WEEK1).await;
    let rid = original["id"].as_str().unwrap().to_string();
    let (s, _) = call(
        &e.app,
        "DELETE",
        &retarget_uri(&e.sched, &e.sched.logical_entry_id, D_WEEK1),
        Some(&e.owner_tok),
        None,
    )
    .await;
    assert_eq!(s, 200);
    let (s, _) = call(
        &e.app,
        "PUT",
        &retarget_uri(&e.sched, &target, D_WEEK1),
        Some(&e.owner_tok),
        Some(json!({"retarget_from_id": rid})),
    )
    .await;
    assert_eq!(s, 404);
}

#[tokio::test]
async fn retarget_idempotency_key_replay() {
    let e = env();
    let original = create_reflection(&e, &e.sched.logical_entry_id, D_WEEK1).await;
    let target = seed_second_entry(&e.state, &e.sched);
    let uri = retarget_uri(&e.sched, &target, D_WEEK1);
    let body = json!({"retarget_from_id": original["id"]});
    let headers = [("idempotency-key", "k-retarget-1")];
    let (s1, b1) = callh(&e.app, "PUT", &uri, Some(&e.owner_tok), Some(body.clone()), &headers).await;
    assert_eq!(s1, 200);
    let (s2, b2) = callh(&e.app, "PUT", &uri, Some(&e.owner_tok), Some(body), &headers).await;
    assert_eq!(s2, 200, "重放走缓存响应");
    assert_eq!(b2, b1);
    assert_eq!(
        count(&e.state, "SELECT COUNT(*) FROM change_log WHERE entity = 'reflections'"),
        2,
        "重放不得追加新的 change_log"
    );
}

// ---------------------------------------------------------------------------
// 根留言 / 直接回复感想
// ---------------------------------------------------------------------------

#[tokio::test]
async fn root_message_only_non_owner_and_validated() {
    let e = env();
    // 所有者 → MESSAGE_NOT_ALLOWED
    let (s, b) = post_root(&e, &e.owner_tok, D_WEEK1, "owner shout").await;
    assert_eq!(s, 403);
    assert_eq!(b["code"], json!("MESSAGE_NOT_ALLOWED"));
    // 非所有者 → 201，根消息结构
    let (s, m) = post_root(&e, &e.other_tok, D_WEEK1, "hello").await;
    assert_eq!(s, 201);
    assert_eq!(m["target_type"], json!("entry"));
    assert_eq!(m["depth"], json!(0));
    assert!(m["parent_message_id"].is_null());
    assert_eq!(m["root_message_id"], m["id"], "root_message_id=自身 id");
    assert_eq!(m["author_id"], json!(e.other));
    assert_eq!(m["logical_entry_id"], json!(e.sched.logical_entry_id));
    assert_eq!(m["entry_date"], json!(D_WEEK1));
    // 内容 1..500
    let (s, _) = call(&e.app, "POST", &msgs_uri(&e.sched, D_WEEK1), Some(&e.other_tok), Some(json!({"target_type": "entry", "content": ""}))).await;
    assert_eq!(s, 400);
    let (s, _) = call(&e.app, "POST", &msgs_uri(&e.sched, D_WEEK1), Some(&e.other_tok), Some(json!({"target_type": "entry", "content": "x".repeat(501)}))).await;
    assert_eq!(s, 400);
    // 非法 target_type / 缺 date
    let (s, _) = call(&e.app, "POST", &msgs_uri(&e.sched, D_WEEK1), Some(&e.other_tok), Some(json!({"target_type": "message", "content": "a"}))).await;
    assert_eq!(s, 400);
    let (s, _) = call(
        &e.app,
        "POST",
        &format!("/api/v1/schedules/{}/entries/{}/messages", e.sched.schedule_id, e.sched.logical_entry_id),
        Some(&e.other_tok),
        Some(json!({"target_type": "entry", "content": "a"})),
    )
    .await;
    assert_eq!(s, 400);
    // 日期不匹配课程星期 → 400（留言目标同样是发生实例）
    let (s, _) = post_root(&e, &e.other_tok, D_BAD_WEEKDAY, "bad date").await;
    assert_eq!(s, 400);
}

#[tokio::test]
async fn reflection_target_messages_lifecycle() {
    let e = env();
    // 感想不存在 → 404
    let (s, _) = call(
        &e.app,
        "POST",
        &msgs_uri(&e.sched, D_WEEK1),
        Some(&e.other_tok),
        Some(json!({"target_type": "reflection", "content": "reply"})),
    )
    .await;
    assert_eq!(s, 404);
    // 所有者创建感想后，非所有者可直接回复
    let (_, r) = call(&e.app, "PUT", &refl_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), Some(json!({"content": "ref"}))).await;
    let refl_id = r["id"].as_str().unwrap().to_string();
    let (s, m) = call(
        &e.app,
        "POST",
        &msgs_uri(&e.sched, D_WEEK1),
        Some(&e.other_tok),
        Some(json!({"target_type": "reflection", "content": "nice"})),
    )
    .await;
    assert_eq!(s, 201);
    assert_eq!(m["target_type"], json!("reflection"));
    assert_eq!(m["target_reflection_id"], json!(refl_id));
    assert_eq!(m["depth"], json!(0));
    assert!(m["parent_message_id"].is_null());
    let msg_id = m["id"].as_str().unwrap().to_string();
    // 所有者本人也不能直接回复自己的感想
    let (s, _) = call(
        &e.app,
        "POST",
        &msgs_uri(&e.sched, D_WEEK1),
        Some(&e.owner_tok),
        Some(json!({"target_type": "reflection", "content": "self"})),
    )
    .await;
    assert_eq!(s, 403);
    // 删除感想：禁止新增直接回复，但已有回复线程保留且可继续回复
    call(&e.app, "DELETE", &refl_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), None).await;
    let (s, b) = call(
        &e.app,
        "POST",
        &msgs_uri(&e.sched, D_WEEK1),
        Some(&e.other_tok),
        Some(json!({"target_type": "reflection", "content": "again"})),
    )
    .await;
    assert_eq!(s, 403);
    assert_eq!(b["code"], json!("MESSAGE_NOT_ALLOWED"));
    let (s, rep) = call(
        &e.app,
        "POST",
        &format!("/api/v1/messages/{}/replies", msg_id),
        Some(&e.other2_tok),
        Some(json!({"content": "still ok"})),
    )
    .await;
    assert_eq!(s, 201);
    assert_eq!(rep["depth"], json!(1));
    // 已删除感想的回复线程仍可见（快照保留）
    let (_, g) = call(&e.app, "GET", &msgs_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), None).await;
    assert_eq!(g["total"], json!(1));
}

#[tokio::test]
async fn reply_chain_logical_depth_unlimited() {
    let e = env();
    let (_, root) = post_root(&e, &e.other_tok, D_WEEK1, "r").await;
    let mut parent = root["id"].as_str().unwrap().to_string();
    for depth in 1..=5i64 {
        let token = if depth % 2 == 1 { &e.owner_tok } else { &e.other_tok };
        let (s, m) = call(
            &e.app,
            "POST",
            &format!("/api/v1/messages/{}/replies", parent),
            Some(token),
            Some(json!({"content": format!("d{}", depth)})),
        )
        .await;
        assert_eq!(s, 201, "depth {depth} 应被允许");
        assert_eq!(m["depth"], json!(depth));
        assert_eq!(m["target_type"], json!("message"));
        assert_eq!(m["root_message_id"], json!(parent_root(&root, depth)), "root 恒为线程根");
        assert_eq!(m["parent_message_id"], json!(parent.clone()));
        assert_eq!(m["logical_entry_id"], json!(e.sched.logical_entry_id));
        assert_eq!(m["entry_date"], json!(D_WEEK1));
        parent = m["id"].as_str().unwrap().to_string();
    }
}

fn parent_root(root: &Value, depth: i64) -> Value {
    // depth>=1 的回复 root_message_id 指向线程根（第一条消息自身 id）
    let _ = depth;
    json!(root["id"].as_str().unwrap())
}

#[tokio::test]
async fn get_replies_returns_thread() {
    let e = env();
    let (_, root) = post_root(&e, &e.other_tok, D_WEEK1, "r").await;
    let rid = root["id"].as_str().unwrap().to_string();
    call(&e.app, "POST", &format!("/api/v1/messages/{}/replies", rid), Some(&e.owner_tok), Some(json!({"content": "a"}))).await;
    let (s, b) = call(&e.app, "GET", &format!("/api/v1/messages/{}/replies", rid), Some(&e.other_tok), None).await;
    assert_eq!(s, 200);
    assert_eq!(b["root_message_id"], json!(rid));
    assert_eq!(b["messages"].as_array().unwrap().len(), 2);
    let (s, _) = call(&e.app, "GET", "/api/v1/messages/no-such/replies", Some(&e.other_tok), None).await;
    assert_eq!(s, 404);
}

#[tokio::test]
async fn cross_entry_reply_rejected() {
    let e = env();
    let lid2 = seed_second_entry(&e.state, &e.sched);
    // entry2 上的合法根消息
    let uri2 = format!("/api/v1/schedules/{}/entries/{}/messages?date={}", e.sched.schedule_id, lid2, D_WEEK1);
    let (_, m2) = call(&e.app, "POST", &uri2, Some(&e.other_tok), Some(json!({"target_type": "entry", "content": "b"}))).await;
    assert_eq!(m2["logical_entry_id"], json!(lid2));
    // 种一条损坏消息：logical=entry1，但 parent/root 指向 entry2 的线程（跨课程）
    let bad = uuid::Uuid::new_v4().to_string();
    let now = sched_server::db::now_utc();
    let m2id = m2["id"].as_str().unwrap().to_string();
    {
        let db = e.state.db.lock().unwrap();
        db.execute(
            "INSERT INTO schedule_messages (id, schedule_id, logical_entry_id, entry_date, author_id,
                target_type, target_reflection_id, parent_message_id, root_message_id, depth,
                target_snapshot, link_status, content, created_at, deleted_at, deleted_by, schema_version)
             VALUES (?1,?2,?3,?4,?5,'message',NULL,?6,?6,1,NULL,'active','bad',?7,NULL,NULL,1)",
            rusqlite::params![&bad, &e.sched.schedule_id, &e.sched.logical_entry_id, &D_WEEK1, &e.other, &m2id, &now],
        )
        .unwrap();
    }
    let (s, b) = call(
        &e.app,
        "POST",
        &format!("/api/v1/messages/{}/replies", bad),
        Some(&e.owner_tok),
        Some(json!({"content": "should fail"})),
    )
    .await;
    assert_eq!(s, 403);
    assert_eq!(b["code"], json!("MESSAGE_NOT_ALLOWED"), "父/根/当前必须同 logical+date");
    assert_eq!(count(&e.state, "SELECT COUNT(*) FROM schedule_messages"), 2);
}

// ---------------------------------------------------------------------------
// 删除留言：权限矩阵 + 软删除保留结构
// ---------------------------------------------------------------------------

#[tokio::test]
async fn delete_message_permission_matrix() {
    let e = env();
    let (_, m_other) = post_root(&e, &e.other_tok, D_WEEK1, "by other").await;
    let id_other = m_other["id"].as_str().unwrap().to_string();
    let (_, m_other2) = post_root(&e, &e.other2_tok, D_WEEK1, "by other2").await;
    let id_other2 = m_other2["id"].as_str().unwrap().to_string();

    // 无关用户删他人留言 → PERMISSION_DENIED
    let (s, b) = call(&e.app, "DELETE", &format!("/api/v1/messages/{}", id_other), Some(&e.other2_tok), None).await;
    assert_eq!(s, 403);
    assert_eq!(b["code"], json!("PERMISSION_DENIED"));
    // 所有者治理删他人留言 → 允许
    let (s, d) = call(&e.app, "DELETE", &format!("/api/v1/messages/{}", id_other), Some(&e.owner_tok), None).await;
    assert_eq!(s, 200);
    assert!(d["deleted_at"].is_string());
    assert_eq!(d["deleted_by"], json!(e.owner));
    // 管理员（非所有者）按治理授权删他人留言 → 允许
    let (s, d2) = call(&e.app, "DELETE", &format!("/api/v1/messages/{}", id_other2), Some(&e.admin_tok), None).await;
    assert_eq!(s, 200);
    assert_eq!(d2["deleted_by"], json!(admin_id(&e.state)));
    // 本人删自己的回复（矩阵：删自己的留言/回复双方允许）
    let (_, rep) = call(
        &e.app,
        "POST",
        &format!("/api/v1/messages/{}/replies", id_other),
        Some(&e.other2_tok),
        Some(json!({"content": "reply by other2"})),
    )
    .await;
    assert_eq!(rep["author_id"], json!(e.other2));
    let rep_id = rep["id"].as_str().unwrap().to_string();
    let (s, d3) = call(&e.app, "DELETE", &format!("/api/v1/messages/{}", rep_id), Some(&e.other2_tok), None).await;
    assert_eq!(s, 200);
    assert_eq!(d3["deleted_by"], json!(e.other2));
    // 重复删除已删除留言 → 404
    let (s, _) = call(&e.app, "DELETE", &format!("/api/v1/messages/{}", id_other), Some(&e.owner_tok), None).await;
    assert_eq!(s, 404);
}

#[tokio::test]
async fn reply_idempotency_key_replay() {
    let e = env();
    let (_, root) = post_root(&e, &e.other_tok, D_WEEK1, "r").await;
    let uri = format!("/api/v1/messages/{}/replies", root["id"].as_str().unwrap());
    let (s1, b1) = callh(
        &e.app,
        "POST",
        &uri,
        Some(&e.owner_tok),
        Some(json!({"content": "once"})),
        &[("idempotency-key", "k-reply-1")],
    )
    .await;
    assert_eq!(s1, 201);
    let (s2, b2) = callh(
        &e.app,
        "POST",
        &uri,
        Some(&e.owner_tok),
        Some(json!({"content": "once"})),
        &[("idempotency-key", "k-reply-1")],
    )
    .await;
    assert_eq!(s2, 200, "重放走缓存响应");
    assert_eq!(b2, b1);
    assert_eq!(count(&e.state, "SELECT COUNT(*) FROM schedule_messages"), 2);
    assert_eq!(count(&e.state, "SELECT COUNT(*) FROM change_log WHERE entity = 'schedule_messages'"), 2);
}

#[tokio::test]
async fn soft_delete_keeps_structure_and_allows_reply() {
    let e = env();
    let (_, root) = post_root(&e, &e.other_tok, D_WEEK1, "root").await;
    let rid = root["id"].as_str().unwrap().to_string();
    let (_, child) = call(&e.app, "POST", &format!("/api/v1/messages/{}/replies", rid), Some(&e.other2_tok), Some(json!({"content": "child"}))).await;
    let cid = child["id"].as_str().unwrap().to_string();
    // 本人删自己留言
    let (s, _) = call(&e.app, "DELETE", &format!("/api/v1/messages/{}", rid), Some(&e.other_tok), None).await;
    assert_eq!(s, 200);
    // 已删除父消息仍可回复
    let (s, rep) = call(&e.app, "POST", &format!("/api/v1/messages/{}/replies", rid), Some(&e.owner_tok), Some(json!({"content": "after delete"}))).await;
    assert_eq!(s, 201);
    assert_eq!(rep["parent_message_id"], json!(rid));
    // 线程视图：占位文本 + 子回复保留
    let (_, g) = call(&e.app, "GET", &msgs_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), None).await;
    assert_eq!(g["total"], json!(1));
    let msgs = g["threads"][0]["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 3);
    let deleted = msgs.iter().find(|m| m["message_id"] == json!(rid)).unwrap();
    assert_eq!(deleted["content_display"], json!("该留言已删除"));
    assert_eq!(deleted["is_deleted"], json!(true));
    let kept = msgs.iter().find(|m| m["message_id"] == json!(cid)).unwrap();
    assert_eq!(kept["content_display"], json!("child"));
    assert_eq!(kept["is_deleted"], json!(false));
    // 父子结构保留
    assert_eq!(kept["parent_message_id"], json!(rid));
}

// ---------------------------------------------------------------------------
// 线程排序 / 分页 / 日期隔离
// ---------------------------------------------------------------------------

#[tokio::test]
async fn thread_ordering_and_root_pagination() {
    let e = env();
    let (_, r1) = post_root(&e, &e.other_tok, D_WEEK1, "R1").await;
    let (_, r2) = post_root(&e, &e.other2_tok, D_WEEK1, "R2").await;
    let (r1, r2) = (r1["id"].as_str().unwrap().to_string(), r2["id"].as_str().unwrap().to_string());
    let (_, p) = call(&e.app, "POST", &format!("/api/v1/messages/{}/replies", r1), Some(&e.owner_tok), Some(json!({"content": "P"}))).await;
    let p = p["id"].as_str().unwrap().to_string();
    // 固定时间戳保证排序确定：R1 线程最新活动最晚
    set_created(&e.state, "schedule_messages", &r1, "2026-06-30T00:01:00+00:00");
    set_created(&e.state, "schedule_messages", &r2, "2026-06-30T00:02:00+00:00");
    set_created(&e.state, "schedule_messages", &p, "2026-06-30T00:03:00+00:00");

    let (_, g) = call(&e.app, "GET", &msgs_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), None).await;
    assert_eq!(g["total"], json!(2));
    let order: Vec<&str> = g["threads"].as_array().unwrap().iter().map(|t| t["root_message_id"].as_str().unwrap()).collect();
    assert_eq!(order, vec![r1.as_str(), r2.as_str()], "根线程按最新活动倒序");
    // 线程内 (created_at,id) 正序
    let in_thread: Vec<&str> = g["threads"][0]["messages"].as_array().unwrap().iter()
        .map(|m| m["content_display"].as_str().unwrap())
        .collect();
    assert_eq!(in_thread, vec!["R1", "P"]);

    // 分页以根线程为单位
    let (_, p0) = call(&e.app, "GET", &format!("{}&limit=1&offset=0", msgs_uri(&e.sched, D_WEEK1)), Some(&e.owner_tok), None).await;
    assert_eq!(p0["threads"].as_array().unwrap().len(), 1);
    assert_eq!(p0["threads"][0]["root_message_id"], json!(r1));
    assert_eq!(p0["total"], json!(2));
    let (_, p1) = call(&e.app, "GET", &format!("{}&limit=1&offset=1", msgs_uri(&e.sched, D_WEEK1)), Some(&e.owner_tok), None).await;
    assert_eq!(p1["threads"].as_array().unwrap().len(), 1);
    assert_eq!(p1["threads"][0]["root_message_id"], json!(r2));
    let (_, p2) = call(&e.app, "GET", &format!("{}&limit=1&offset=2", msgs_uri(&e.sched, D_WEEK1)), Some(&e.owner_tok), None).await;
    assert_eq!(p2["threads"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn messages_are_isolated_by_date_instance() {
    let e = env();
    post_root(&e, &e.other_tok, D_WEEK1, "week1 msg").await;
    let (_, g2) = call(&e.app, "GET", &msgs_uri(&e.sched, D_WEEK2), Some(&e.owner_tok), None).await;
    assert_eq!(g2["total"], json!(0), "不同发生实例互不可见");
    let (_, g1) = call(&e.app, "GET", &msgs_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), None).await;
    assert_eq!(g1["total"], json!(1));
}

#[tokio::test]
async fn post_message_idempotency_replay() {
    let e = env();
    let uri = msgs_uri(&e.sched, D_WEEK1);
    let (s1, b1) = callh(
        &e.app,
        "POST",
        &uri,
        Some(&e.other_tok),
        Some(json!({"target_type": "entry", "content": "once"})),
        &[("idempotency-key", "k-msg-1")],
    )
    .await;
    assert_eq!(s1, 201);
    let (s2, b2) = callh(
        &e.app,
        "POST",
        &uri,
        Some(&e.other_tok),
        Some(json!({"target_type": "entry", "content": "once"})),
        &[("idempotency-key", "k-msg-1")],
    )
    .await;
    assert_eq!(s2, 200, "重放走缓存响应");
    assert_eq!(b2, b1);
    assert_eq!(count(&e.state, "SELECT COUNT(*) FROM schedule_messages"), 1);
    assert_eq!(count(&e.state, "SELECT COUNT(*) FROM change_log WHERE entity = 'schedule_messages'"), 1);
}

#[tokio::test]
async fn change_log_written_in_same_transaction() {
    let e = env();
    call(&e.app, "PUT", &refl_uri(&e.sched, D_WEEK1), Some(&e.owner_tok), Some(json!({"content": "log me"}))).await;
    let (_, m) = post_root(&e, &e.other_tok, D_WEEK1, "log msg").await;
    let mid = m["id"].as_str().unwrap().to_string();
    assert_eq!(
        count(&e.state, &format!("SELECT COUNT(*) FROM change_log WHERE entity='schedule_messages' AND entity_id='{}' AND op='upsert'", mid)),
        1
    );
    assert_eq!(count(&e.state, "SELECT COUNT(*) FROM change_log WHERE entity='reflections' AND op='upsert'"), 1);
    // payload 携带 schema_version（供同步游标消费）
    assert_eq!(
        count(&e.state, "SELECT COUNT(*) FROM change_log WHERE entity IN ('reflections','schedule_messages') AND json_extract(payload, '$.schema_version') >= 1"),
        2
    );
}
