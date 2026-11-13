//! SPEC-3.0 §5 同步读路径测试（阶段二 unit E）。
//!
//! 写入路由属其他并行单元，故本文件直接经 `db::append_change_log` 造变更日志，
//! 保证与并行单元解耦（spec 0.2）。payload 一律取真实整行，与写入端口径一致。

mod common;

use common::*;
use sched_server::state::AppState;
use serde_json::{json, Value};
use axum::http::StatusCode;

// ---------------------------------------------------------------------------
// 测试助手（本文件内定义，禁改 common/mod.rs）
// ---------------------------------------------------------------------------

fn log_change(
    state: &AppState,
    entity: &str,
    entity_id: &str,
    op: &str,
    payload: &Value,
    actor: Option<&str>,
) -> i64 {
    let db = state.db.lock().unwrap();
    sched_server::db::append_change_log(&db, entity, entity_id, op, payload, actor).unwrap()
}

/// 整行 → payload JSON（列名即键，ADR-MAIN-14）。
fn row_payload(state: &AppState, table: &str, id: &str) -> Value {
    let db = state.db.lock().unwrap();
    let id_ref: &str = id;
    sched_server::db::row_to_json_opt(&db, &format!("SELECT * FROM {table} WHERE id = ?1"), &[&id_ref])
        .unwrap()
        .expect("row exists")
}

/// 真实整行的 upsert 变更。
fn log_row(state: &AppState, entity: &str, id: &str, actor: &str) -> i64 {
    let payload = row_payload(state, entity, id);
    log_change(state, entity, id, "upsert", &payload, Some(actor))
}

struct SchedSeed {
    schedule_id: String,
    config_id: String,
    identity_id: String,
    entry_id: String,
    slot_ids: Vec<String>,
    week_payloads: Vec<Value>,
}

/// 课表 + 作息 + 逻辑条目 + 条目 + 生效周；status 为 'draft' 或 'published'。
fn seed_schedule(state: &AppState, owner_id: &str, status: &str, term_name: &str) -> SchedSeed {
    let db = state.db.lock().unwrap();
    let now = sched_server::db::now_utc();
    let config_id = uuid::Uuid::new_v4().to_string();
    let schedule_id = uuid::Uuid::new_v4().to_string();
    let identity_id = uuid::Uuid::new_v4().to_string();
    let entry_id = uuid::Uuid::new_v4().to_string();

    db.execute(
        "INSERT INTO time_configs (id, user_id, name, version, created_at, schema_version)
         VALUES (?1, ?2, ?3, 1, ?4, 1)",
        rusqlite::params![config_id, owner_id, format!("{term_name}作息"), now],
    )
    .unwrap();

    let mut slot_ids = Vec::new();
    for (slot_no, label, start, end) in [(1u8, "第1节", "08:00", "08:45"), (2, "第2节", "08:55", "09:40")] {
        let id = uuid::Uuid::new_v4().to_string();
        db.execute(
            "INSERT INTO time_slots (id, config_id, weekday, slot_no, label, start_time, end_time, schema_version)
             VALUES (?1, ?2, 1, ?3, ?4, ?5, ?6, 1)",
            rusqlite::params![id, config_id, slot_no as i64, label, start, end],
        )
        .unwrap();
        slot_ids.push(id);
    }

    let (is_current, published_at) = if status == "published" { (1i64, now.clone()) } else { (0, String::new()) };
    db.execute(
        "INSERT INTO schedules (id, owner_id, term_name, term_start_date, term_end_date, total_weeks,
                                time_config_id, status, is_current, version, published_at, created_at, updated_at, schema_version)
         VALUES (?1, ?2, ?3, '2026-03-02', '2026-06-21', 16, ?4, ?5, ?6, 1, ?7, ?8, ?8, 1)",
        rusqlite::params![
            schedule_id, owner_id, term_name, config_id, status, is_current,
            if published_at.is_empty() { None } else { Some(&published_at) },
            now
        ],
    )
    .unwrap();
    db.execute(
        "INSERT INTO schedule_entry_identities (id, owner_id, term_key, created_at, schema_version)
         VALUES (?1, ?2, ?3, ?4, 1)",
        rusqlite::params![identity_id, owner_id, term_name, now],
    )
    .unwrap();
    db.execute(
        "INSERT INTO schedule_entries (id, logical_entry_id, schedule_id, weekday, start_slot_no, end_slot_no,
                                      course_name, teacher, location, created_at, updated_at, schema_version)
         VALUES (?1, ?2, ?3, 1, 1, 2, ?4, '张明理', '教一-305', ?5, ?5, 1)",
        rusqlite::params![entry_id, identity_id, schedule_id, format!("{term_name}课"), now],
    )
    .unwrap();

    let mut week_payloads = Vec::new();
    for week_no in 1..=4i64 {
        db.execute(
            "INSERT INTO schedule_entry_weeks (entry_id, week_no, schema_version) VALUES (?1, ?2, 1)",
            rusqlite::params![entry_id, week_no],
        )
        .unwrap();
        week_payloads.push(json!({ "entry_id": entry_id, "week_no": week_no, "schema_version": 1 }));
    }

    SchedSeed { schedule_id, config_id, identity_id, entry_id, slot_ids, week_payloads }
}

/// 把一堂课表（含作息、条目、周、逻辑条目）的全部变更写入日志。
fn log_schedule_chain(state: &AppState, s: &SchedSeed, actor: &str) {
    log_row(state, "time_configs", &s.config_id, actor);
    for slot in &s.slot_ids {
        log_row(state, "time_slots", slot, actor);
    }
    log_row(state, "schedules", &s.schedule_id, actor);
    log_row(state, "schedule_entry_identities", &s.identity_id, actor);
    log_row(state, "schedule_entries", &s.entry_id, actor);
    for (i, wp) in s.week_payloads.iter().enumerate() {
        log_change(state, "schedule_entry_weeks", &s.entry_id, "upsert", wp, Some(actor));
        let _ = i;
    }
}

fn seed_reflection(state: &AppState, author: &str, logical_id: &str, schedule_id: &str, entry_id: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = sched_server::db::now_utc();
    let db = state.db.lock().unwrap();
    db.execute(
        "INSERT INTO reflections (id, author_id, logical_entry_id, entry_date, schedule_id_at_creation,
                                 source_entry_revision_id, entry_snapshot, link_status, content,
                                 created_at, updated_at, schema_version)
         VALUES (?1, ?2, ?3, '2026-03-02', ?4, ?5, '{}', 'active', '很有收获', ?6, ?6, 1)",
        rusqlite::params![id, author, logical_id, schedule_id, entry_id, now],
    )
    .unwrap();
    id
}

fn seed_message(state: &AppState, author: &str, schedule_id: &str, logical_id: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = sched_server::db::now_utc();
    let db = state.db.lock().unwrap();
    db.execute(
        "INSERT INTO schedule_messages (id, schedule_id, logical_entry_id, entry_date, author_id, target_type,
                                       link_status, content, created_at, depth, schema_version)
         VALUES (?1, ?2, ?3, '2026-03-02', ?4, 'entry', 'active', '时间冲突吗', ?5, 0, 1)",
        rusqlite::params![id, schedule_id, logical_id, author, now],
    )
    .unwrap();
    id
}

/// 提案 + 投票权人 + 一票 + 一条流水；返回提案 id。
fn seed_proposal(state: &AppState, proposer: &str, electors: &[String]) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = sched_server::db::now_utc();
    let db = state.db.lock().unwrap();
    db.execute(
        "INSERT INTO update_proposals (id, title, reason, package_name, package_sha256, proposer_id,
                                      electorate_size, threshold, status, created_at, schema_version)
         VALUES (?1, '升级插件', '修复导出', 'sched-export', 'aa', ?2, ?3, 2, 'voting', ?4, 1)",
        rusqlite::params![id, proposer, electors.len() as i64, now],
    )
    .unwrap();
    for e in electors {
        db.execute(
            "INSERT INTO proposal_electorate (proposal_id, user_id, schema_version) VALUES (?1, ?2, 1)",
            rusqlite::params![id, e],
        )
        .unwrap();
        db.execute(
            "INSERT INTO votes (proposal_id, user_id, ballot, updated_at, schema_version)
             VALUES (?1, ?2, 'approve', ?3, 1)",
            rusqlite::params![id, e, now],
        )
        .unwrap();
        db.execute(
            "INSERT INTO vote_events (id, proposal_id, user_id, previous_ballot, new_ballot, created_at, schema_version)
             VALUES (?1, ?2, ?3, NULL, 'approve', ?4, 1)",
            rusqlite::params![uuid::Uuid::new_v4().to_string(), id, e, now],
        )
        .unwrap();
    }
    id
}

struct FullFixture {
    pub owner: String,
    pub other: String,
    pub admin: String,
    /// 公开课表（other 所有）
    pub public: SchedSeed,
    /// 草稿课表（owner 所有）
    pub draft: SchedSeed,
    pub reflection_id: String,
    pub message_id: String,
    pub proposal_id: String,
}

/// 覆盖全部 13 类白名单实体 + 白名单外实体的完整场景。
fn seed_full(state: &AppState) -> FullFixture {
    let admin = admin_id(state);
    let owner = seed_user(state, "林同学", "user");
    let other = seed_user(state, "郭同学", "user");
    let public = seed_schedule(state, &other, "published", "2026春公开");
    let draft = seed_schedule(state, &owner, "draft", "2026春草稿");

    // 白名单：users（payload 含 password_hash，读路径须剥离）
    log_row(state, "users", &owner, &admin);
    log_row(state, "users", &other, &admin);
    log_schedule_chain(state, &public, &other);
    log_schedule_chain(state, &draft, &owner);

    let reflection_id = seed_reflection(state, &other, &public.identity_id, &public.schedule_id, &public.entry_id);
    log_row(state, "reflections", &reflection_id, &other);
    let message_id = seed_message(state, &owner, &public.schedule_id, &public.identity_id);
    log_row(state, "schedule_messages", &message_id, &owner);

    let proposal_id = seed_proposal(state, &admin, &[owner.clone(), other.clone()]);
    log_row(state, "update_proposals", &proposal_id, &admin);
    {
        let now = sched_server::db::now_utc();
        for e in [&owner, &other] {
            log_change(
                state,
                "proposal_electorate",
                &format!("{proposal_id}:{e}"),
                "upsert",
                &json!({ "proposal_id": proposal_id, "user_id": e, "schema_version": 1 }),
                Some(&admin),
            );
            log_change(
                state,
                "votes",
                &format!("{proposal_id}:{e}"),
                "upsert",
                &json!({ "proposal_id": proposal_id, "user_id": e, "ballot": "approve", "updated_at": now, "schema_version": 1 }),
                Some(e),
            );
        }
        let ev = row_payload_first(state, "vote_events", &proposal_id);
        log_change(
            state,
            "vote_events",
            ev["id"].as_str().unwrap(),
            "upsert",
            &ev,
            Some(&owner),
        );
    }

    // 白名单外：永不同步（§5.1）
    log_change(state, "sessions", "sess-1", "upsert", &json!({"id": "sess-1", "token_hash": "secret"}), Some(&admin));
    log_change(state, "login_events", "ev-1", "upsert", &json!({"id": "ev-1"}), Some(&admin));
    log_change(state, "change_log", "9", "upsert", &json!({"seq": 9}), Some(&admin));

    FullFixture { owner, other, admin, public, draft, reflection_id, message_id, proposal_id }
}

fn row_payload_first(state: &AppState, table: &str, proposal_id: &str) -> Value {
    let db = state.db.lock().unwrap();
    let pid = proposal_id.to_string();
    sched_server::db::rows_to_json(
        &db,
        &format!("SELECT * FROM {table} WHERE proposal_id = ?1 LIMIT 1"),
        &[&pid],
    )
    .unwrap()
    .into_iter()
    .next()
    .expect("row exists")
}

fn changes_of(body: &Value) -> Vec<Value> {
    body.get("changes").and_then(Value::as_array).cloned().unwrap_or_default()
}

fn entities_in(body: &Value) -> Vec<String> {
    changes_of(body).iter().filter_map(|c| c["entity"].as_str().map(str::to_string)).collect()
}

fn seqs_in(body: &Value) -> Vec<i64> {
    changes_of(body).iter().filter_map(|c| c["seq"].as_i64()).collect()
}

fn keys_of(body: &Value) -> Vec<String> {
    body.as_object().map(|m| m.keys().cloned().collect()).unwrap_or_default()
}

// ---------------------------------------------------------------------------
// §5.2 握手
// ---------------------------------------------------------------------------

#[tokio::test]
async fn hello_is_public_and_declares_schema_range() {
    let (app, _state) = test_app();
    let (status, body) = call(&app, "GET", "/api/v1/hello", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["serverVersion"], json!("3.0.0"));
    assert_eq!(body["schemaMin"], json!(1));
    assert_eq!(body["schemaMax"], json!(1));
    assert_eq!(body["devGuideVersion"], json!("DEV-GUIDE-3.0"));
    assert_eq!(body["pluginGuideVersion"], json!("PLUGIN-GUIDE-3.0"));
    let t = body["serverTime"].as_str().unwrap();
    assert!(t.contains('T') && t.ends_with('Z'), "expected RFC3339 UTC, got {t}");
}

// ---------------------------------------------------------------------------
// §5.3 拉取
// ---------------------------------------------------------------------------

#[tokio::test]
async fn sync_requires_authentication() {
    let (app, _state) = test_app();
    let (status, body) = call(&app, "GET", "/api/v1/sync?since=0", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body["code"], json!("AUTH_REQUIRED"));
}

#[tokio::test]
async fn sync_since_zero_covers_every_whitelisted_entity_in_seq_order() {
    let (app, state) = test_app();
    let f = seed_full(&state);
    let tok = seed_session(&state, &f.admin);

    let (status, body) = call(&app, "GET", "/api/v1/sync?since=0", Some(&tok), None).await;
    assert_eq!(status, StatusCode::OK);
    let ents = entities_in(&body);
    for expected in [
        "users",
        "time_configs",
        "time_slots",
        "schedules",
        "schedule_entries",
        "schedule_entry_weeks",
        "schedule_entry_identities",
        "reflections",
        "schedule_messages",
        "update_proposals",
        "proposal_electorate",
        "votes",
        "vote_events",
    ] {
        assert!(ents.contains(&expected.to_string()), "missing entity {expected}");
    }
    // 白名单外实体被忽略
    for banned in ["sessions", "login_events", "change_log", "idempotency_keys"] {
        assert!(!ents.contains(&banned.to_string()), "non-whitelisted {banned} leaked");
    }
    // seq 有序（§5.3 按 seq 有序）
    let s = seqs_in(&body);
    assert!(s.windows(2).all(|w| w[0] < w[1]), "seqs not strictly ascending: {s:?}");
    // 每条变更的字段形状
    for c in changes_of(&body) {
        assert_eq!(
            keys_of(&c).into_iter().collect::<std::collections::BTreeSet<_>>(),
            ["createdAt", "entity", "entityId", "op", "payload", "seq"]
                .into_iter()
                .map(str::to_string)
                .collect::<std::collections::BTreeSet<_>>()
        );
    }
}

#[tokio::test]
async fn sync_never_exposes_password_hash() {
    let (app, state) = test_app();
    let f = seed_full(&state);
    let tok = seed_session(&state, &f.admin);
    let (_, body) = call(&app, "GET", "/api/v1/sync?since=0", Some(&tok), None).await;
    let user_changes: Vec<Value> = changes_of(&body)
        .into_iter()
        .filter(|c| c["entity"] == json!("users"))
        .collect();
    // 引导管理员 + seed_full 的两个用户 = 3 条 users 变更
    assert_eq!(user_changes.len(), 3);
    for c in user_changes {
        assert!(c["payload"].get("password_hash").is_none(), "password_hash leaked: {:?}", c["payload"]);
        assert!(c["payload"].get("username").is_some());
        assert_eq!(c["payload"]["schema_version"], json!(1));
    }
}

#[tokio::test]
async fn sync_limit_is_clamped_and_defaulted() {
    let (app, state) = test_app();
    let tok = admin_token(&state);
    let mut seqs = Vec::new();
    for i in 0..3i64 {
        seqs.push(log_change(&state, "time_configs", &format!("c{i}"), "upsert", &json!({"i": i, "schema_version": 1}), None));
    }

    // limit=0 → 钳到下界 1
    let (_, body) = call(&app, "GET", "/api/v1/sync?since=0&limit=0", Some(&tok), None).await;
    assert_eq!(changes_of(&body).len(), 1);
    assert_eq!(body["hasMore"], json!(true));
    assert_eq!(body["cursor"], json!(1)); // 首条为引导管理员（seq 1）

    // 超上界 → 钳到 500（本批仅 3 条，故全部返回）
    let (_, body) = call(&app, "GET", "/api/v1/sync?since=0&limit=5000", Some(&tok), None).await;
    assert_eq!(changes_of(&body).len(), 4); // 引导管理员 + 3 条 time_configs
    assert_eq!(body["hasMore"], json!(false));
    assert_eq!(body["cursor"], json!(seqs[2]));

    // 缺省 limit=500
    let (_, body) = call(&app, "GET", "/api/v1/sync?since=0", Some(&tok), None).await;
    assert_eq!(changes_of(&body).len(), 4); // 引导管理员 + 3 条 time_configs
    assert_eq!(body["hasMore"], json!(false));

    // 非数字 → 回落缺省，不报错
    let (status, body) = call(&app, "GET", "/api/v1/sync?since=0&limit=abc", Some(&tok), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(changes_of(&body).len(), 4); // 引导管理员 + 3 条 time_configs
}

#[tokio::test]
async fn sync_cursor_pagination_walks_whole_log_with_hasmore() {
    let (app, state) = test_app();
    let tok = admin_token(&state);
    for i in 0..5i64 {
        log_change(&state, "time_slots", &format!("s{i}"), "upsert", &json!({"i": i, "schema_version": 1}), None);
    }
    let all: Vec<i64> = {
        let db = state.db.lock().unwrap();
        sched_server::db::rows_to_json(&db, "SELECT seq FROM change_log ORDER BY seq", &[])
            .unwrap()
            .into_iter()
            .filter_map(|r| r["seq"].as_i64())
            .collect()
    };
    assert_eq!(all.len(), 6); // 引导管理员 + 5 条 time_slots

    let mut cursor = 0i64;
    let mut got: Vec<i64> = Vec::new();
    let mut rounds = 0;
    loop {
        rounds += 1;
        let (_, body) = call(&app, "GET", &format!("/api/v1/sync?since={cursor}&limit=2"), Some(&tok), None).await;
        got.extend(seqs_in(&body));
        cursor = body["cursor"].as_i64().unwrap();
        if body["hasMore"].as_bool().unwrap() == false {
            break;
        }
        assert!(rounds < 10, "pagination did not terminate");
    }
    assert_eq!(got, all, "paged pull must deliver every change exactly once, in order");

    // 追平后的极小空响应：不含 changes 键
    let (_, body) = call(&app, "GET", &format!("/api/v1/sync?since={cursor}&limit=2"), Some(&tok), None).await;
    assert_eq!(keys_of(&body), vec!["cursor".to_string(), "hasMore".to_string()]);
    assert_eq!(body["cursor"], json!(cursor));
    assert_eq!(body["hasMore"], json!(false));
}

#[tokio::test]
async fn sync_empty_response_is_minimal_and_cursor_never_regresses() {
    let (app, state) = test_app();
    let tok = admin_token(&state);

    // change_log 无记录 → cursor = since
    let (_, body) = call(&app, "GET", "/api/v1/sync?since=7", Some(&tok), None).await;
    assert_eq!(keys_of(&body), vec!["cursor".to_string(), "hasMore".to_string()]);
    assert_eq!(body["cursor"], json!(7));
    assert_eq!(body["hasMore"], json!(false));

    // 仅有白名单外记录 → 无 changes，但游标必须越过被忽略的记录（避免重复拉取）
    let seq = log_change(&state, "sessions", "sess-1", "upsert", &json!({"id": "sess-1"}), None);
    // since=1 跳过引导管理员记录（seq 1），使本批仅含白名单外记录
    let (_, body) = call(&app, "GET", "/api/v1/sync?since=1", Some(&tok), None).await;
    assert_eq!(keys_of(&body), vec!["cursor".to_string(), "hasMore".to_string()]);
    assert_eq!(body["cursor"], json!(seq));

    // since 超过末尾：游标不回退
    let (_, body) = call(&app, "GET", &format!("/api/v1/sync?since={}", seq + 100), Some(&tok), None).await;
    assert_eq!(body["cursor"], json!(seq + 100));
}

// ---------------------------------------------------------------------------
// §5.5 草稿例外
// ---------------------------------------------------------------------------

#[tokio::test]
async fn drafts_are_visible_only_to_owner_with_include_drafts() {
    let (app, state) = test_app();
    let f = seed_full(&state);
    let owner_tok = seed_session(&state, &f.owner);
    let other_tok = seed_session(&state, &f.other);

    let draft_ids = [
        f.draft.schedule_id.clone(),
        f.draft.identity_id.clone(),
        f.draft.entry_id.clone(),
    ];
    let is_draft_change = |c: &Value| -> bool {
        let e = c["entity"].as_str().unwrap_or_default();
        let id = c["entityId"].as_str().unwrap_or_default();
        matches!(e, "schedules" | "schedule_entries" | "schedule_entry_weeks" | "schedule_entry_identities")
            && (draft_ids.contains(&id.to_string()) || e == "schedule_entry_weeks" && id == f.draft.entry_id)
    };

    // 他人（无 includeDrafts）：草稿链路完全不可见
    let (_, body) = call(&app, "GET", "/api/v1/sync?since=0", Some(&other_tok), None).await;
    assert!(changes_of(&body).iter().any(|c| c["entityId"] == json!(f.public.schedule_id)));
    for c in changes_of(&body) {
        assert!(!is_draft_change(&c), "draft change leaked to another user: {c:?}");
    }

    // 他人（includeDrafts=1）：他人草稿仍跳过
    let (_, body) = call(&app, "GET", "/api/v1/sync?since=0&includeDrafts=1", Some(&other_tok), None).await;
    for c in changes_of(&body) {
        assert!(!is_draft_change(&c), "draft change leaked with includeDrafts to another user: {c:?}");
    }

    // 本人（缺省）：本人草稿也跳过
    let (_, body) = call(&app, "GET", "/api/v1/sync?since=0", Some(&owner_tok), None).await;
    for c in changes_of(&body) {
        assert!(!is_draft_change(&c), "own draft returned without includeDrafts: {c:?}");
    }

    // 本人（includeDrafts=1）：草稿链路可见（schedules/identities/entries/weeks 各 1+1+1+4）
    let (_, body) = call(&app, "GET", "/api/v1/sync?since=0&includeDrafts=1", Some(&owner_tok), None).await;
    let mine: Vec<Value> = changes_of(&body).into_iter().filter(|c| is_draft_change(c)).collect();
    assert_eq!(mine.len(), 7, "expected schedule+identity+entry+4 weeks, got {mine:?}");
    for e in ["schedules", "schedule_entry_identities", "schedule_entries", "schedule_entry_weeks"] {
        assert!(mine.iter().any(|c| c["entity"] == json!(e)), "missing own draft entity {e}");
    }
    // 本人草稿的作息配置属白名单非草稿实体，照常可见
    assert!(changes_of(&body).iter().any(|c| c["entityId"] == json!(f.draft.config_id)));

    // 公开课表对所有人可见（含草稿所有者）
    assert!(changes_of(&body).iter().any(|c| c["entity"] == json!("reflections") && c["entityId"] == json!(f.reflection_id)));
    assert!(changes_of(&body).iter().any(|c| c["entity"] == json!("update_proposals") && c["entityId"] == json!(f.proposal_id)));
    assert!(changes_of(&body).iter().any(|c| c["entity"] == json!("schedule_messages") && c["entityId"] == json!(f.message_id)));
}

#[tokio::test]
async fn discarded_draft_delete_reaches_only_the_owner() {
    let (app, state) = test_app();
    let owner = seed_user(&state, "沈同学", "user");
    let other = seed_user(&state, "韩同学", "user");
    let s = seed_schedule(&state, &owner, "draft", "2026春待弃");
    let owner_tok = seed_session(&state, &owner);
    let other_tok = seed_session(&state, &other);

    // 草稿期变更
    let p_sched = row_payload(&state, "schedules", &s.schedule_id);
    let p_entry = row_payload(&state, "schedule_entries", &s.entry_id);
    log_change(&state, "schedules", &s.schedule_id, "upsert", &p_sched, Some(&owner));
    log_change(&state, "schedule_entries", &s.entry_id, "upsert", &p_entry, Some(&owner));

    // 放弃草稿：删行 + delete 变更（§5.3 delete 仅用于草稿放弃）
    {
        let db = state.db.lock().unwrap();
        db.execute("DELETE FROM schedule_entry_weeks WHERE entry_id = ?1", rusqlite::params![s.entry_id]).unwrap();
        db.execute("DELETE FROM schedule_entries WHERE id = ?1", rusqlite::params![s.entry_id]).unwrap();
        db.execute("DELETE FROM schedule_entry_identities WHERE id = ?1", rusqlite::params![s.identity_id]).unwrap();
        db.execute("DELETE FROM schedules WHERE id = ?1", rusqlite::params![s.schedule_id]).unwrap();
    }
    let d1 = log_change(&state, "schedules", &s.schedule_id, "delete", &p_sched, Some(&owner));
    let d2 = log_change(&state, "schedule_entries", &s.entry_id, "delete", &p_entry, Some(&owner));

    let (_, body) = call(&app, "GET", "/api/v1/sync?since=0&includeDrafts=1", Some(&other_tok), None).await;
    let ids: Vec<String> = changes_of(&body).iter().filter_map(|c| c["entityId"].as_str().map(str::to_string)).collect();
    assert!(!ids.contains(&s.schedule_id), "discarded draft id leaked to another user");
    assert!(!ids.contains(&s.entry_id), "discarded draft entry leaked to another user");

    let (_, body) = call(&app, "GET", "/api/v1/sync?since=0&includeDrafts=1", Some(&owner_tok), None).await;
    let got = seqs_in(&body);
    assert!(got.contains(&d1) && got.contains(&d2), "owner must receive draft-abandon deletes, got {got:?}");
    let ops: Vec<String> = changes_of(&body).into_iter().filter_map(|c| c["op"].as_str().map(str::to_string)).collect();
    assert_eq!(ops.iter().filter(|o| **o == "delete").count(), 2);
}

// ---------------------------------------------------------------------------
// §5.4 payload 透传 / stats 口径 / gzip
// ---------------------------------------------------------------------------

#[tokio::test]
async fn payload_is_passed_through_with_schema_version() {
    let (app, state) = test_app();
    let f = seed_full(&state);
    let tok = seed_session(&state, &f.other);
    let (_, body) = call(&app, "GET", "/api/v1/sync?since=0", Some(&tok), None).await;
    let sched = changes_of(&body)
        .into_iter()
        .find(|c| c["entity"] == json!("schedules") && c["entityId"] == json!(f.public.schedule_id))
        .unwrap();
    assert_eq!(sched["payload"]["schema_version"], json!(1));
    assert_eq!(sched["payload"]["status"], json!("published"));
    assert_eq!(sched["payload"]["is_current"], json!(true), "ADR-MAIN-14 bool 映射经 payload 保持");
    assert_eq!(sched["op"], json!("upsert"));
    assert!(sched["createdAt"].as_str().unwrap().ends_with('Z'));
}

#[tokio::test]
async fn stats_counts_public_scope_only() {
    let (app, state) = test_app();
    let f = seed_full(&state);
    let tok = seed_session(&state, &f.owner);
    let (status, body) = call(&app, "GET", "/api/v1/sync/stats", Some(&tok), None).await;
    assert_eq!(status, StatusCode::OK);
    let mut keys = keys_of(&body);
    keys.sort();
    let mut expected = sched_server::routes::sync::SYNC_WHITELIST.to_vec();
    expected.sort();
    assert_eq!(keys, expected, "stats must cover exactly the whitelist");

    assert_eq!(body["users"], json!(3)); // admin + 林 + 郭
    assert_eq!(body["time_configs"], json!(2));
    assert_eq!(body["time_slots"], json!(4));
    assert_eq!(body["schedules"], json!(1), "draft schedule excluded from public scope");
    assert_eq!(body["schedule_entries"], json!(1));
    assert_eq!(body["schedule_entry_weeks"], json!(4));
    assert_eq!(body["schedule_entry_identities"], json!(1));
    assert_eq!(body["reflections"], json!(1));
    assert_eq!(body["schedule_messages"], json!(1));
    assert_eq!(body["update_proposals"], json!(1));
    assert_eq!(body["proposal_electorate"], json!(2));
    assert_eq!(body["votes"], json!(2));
    assert_eq!(body["vote_events"], json!(2));
}

#[tokio::test]
async fn stats_requires_authentication() {
    let (app, _state) = test_app();
    let (status, body) = call(&app, "GET", "/api/v1/sync/stats", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body["code"], json!("AUTH_REQUIRED"));
}

#[tokio::test]
async fn invisible_changes_do_not_starve_a_page() {
    // CR-10：先截断后过滤会让一页全是他人草稿；服务端应继续扫描直到凑满可见变更。
    let (app, state) = test_app();
    let owner = seed_user(&state, "陆同学", "user");
    let viewer = seed_user(&state, "苏同学", "user");
    let s = seed_schedule(&state, &owner, "draft", "2026春草稿");
    let viewer_tok = seed_session(&state, &viewer);

    // seq N：他人草稿（对 viewer 不可见）；seq N+1：公开配置。
    let draft_seq = log_change(
        &state,
        "schedules",
        &s.schedule_id,
        "upsert",
        &row_payload(&state, "schedules", &s.schedule_id),
        Some(&owner),
    );
    let visible_seq = log_change(
        &state,
        "time_configs",
        "public-config",
        "upsert",
        &json!({"id": "public-config", "name": "公开作息", "schema_version": 1}),
        None,
    );

    let (_, body) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sync?since={}&limit=1&includeDrafts=1",
            draft_seq - 1
        ),
        Some(&viewer_tok),
        None,
    )
    .await;
    let changes = changes_of(&body);
    assert_eq!(changes.len(), 1, "must fill the page with the visible change: {body}");
    assert_eq!(changes[0]["seq"], json!(visible_seq));
    assert_eq!(body["cursor"], json!(visible_seq), "cursor advances past invisible rows");
    assert_eq!(body["hasMore"], json!(false), "no further rows exist: {body}");

    // 再记一条草稿变更，用来验证"整页都不可见"时游标仍越过这些行。
    let second_draft_seq = log_change(
        &state,
        "schedules",
        &s.schedule_id,
        "upsert",
        &row_payload(&state, "schedules", &s.schedule_id),
        Some(&owner),
    );

    // 没有可见变更时仍不泄漏，且游标越过全部被过滤的行。
    let (_, body) = call(
        &app,
        "GET",
        &format!("/api/v1/sync?since={}&limit=1", visible_seq),
        Some(&viewer_tok),
        None,
    )
    .await;
    assert_eq!(keys_of(&body), vec!["cursor".to_string(), "hasMore".to_string()]);
    assert_eq!(body["cursor"], json!(second_draft_seq));
    assert_eq!(body["hasMore"], json!(false));
}

#[tokio::test]
async fn sync_and_hello_responses_are_gzipped_when_accepted() {
    let (app, state) = test_app();
    let f = seed_full(&state);
    let tok = seed_session(&state, &f.admin);
    for uri in ["/api/v1/sync?since=0", "/api/v1/hello", "/api/v1/sync/stats"] {
        let req = axum::http::Request::builder()
            .method("GET")
            .uri(uri)
            .header("cookie", format!("session={tok}"))
            .header("accept-encoding", "gzip")
            .body(axum::body::Body::empty())
            .unwrap();
        let resp = tower::ServiceExt::oneshot(app.clone(), req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "{uri}");
        assert_eq!(
            resp.headers().get("content-encoding").map(|v| v.to_str().unwrap()),
            Some("gzip"),
            "{uri} not compressed"
        );
    }
}
