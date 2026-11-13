//! validate_record 验收测试：每个实体至少 1 个合法用例；
//! 覆盖 MISSING_FIELD / TYPE_ERROR / OUT_OF_RANGE / INVALID_ENUM /
//! INVALID_FORMAT / CONSTRAINT_VIOLATION / UNKNOWN_ENTITY 全部错误码；
//! 未知字段忽略；错误全量收集。

use sched_core::validate::{validate_record, ValidationError};
use serde_json::{json, Value};

fn codes(errors: &[ValidationError]) -> Vec<&str> {
    errors.iter().map(|e| e.code.as_str()).collect()
}

fn fields(errors: &[ValidationError]) -> Vec<&str> {
    errors.iter().map(|e| e.field.as_str()).collect()
}

fn reject(entity: &str, payload: &Value) -> Vec<ValidationError> {
    validate_record(entity, payload)
        .expect_err("payload must be rejected")
}

fn assert_rejected_with(
    entity: &str,
    payload: &Value,
    want_code: &str,
    want_field: &str,
) {
    let errors = reject(entity, payload);
    assert!(
        errors
            .iter()
            .any(|e| e.code == want_code && e.field == want_field),
        "expected {} on {} for entity {}, got {:?}",
        want_code,
        want_field,
        entity,
        errors
    );
}

// ---------------------------------------------------------------------------
// 合法夹具（真实形态内容）
// ---------------------------------------------------------------------------

fn valid_users() -> Value {
    json!({
        "id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "username": "liu_yang2024",
        "display_name": "刘洋",
        "password_hash": "$2b$12$Kj8fQ2mZxT9vBcR7sLeGu.q3WxHyNpA4dKfMsZT8rCV1bE6uJoWi",
        "role": "user",
        "status": "active",
        "avatar_text": null,
        "created_at": "2026-03-01T08:00:00Z",
        "schema_version": 1
    })
}

fn valid_sessions() -> Value {
    json!({
        "id": "9c1d2e34-56f7-48a9-bc0d-e1f234567890",
        "user_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "token_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "created_at": "2026-03-01T08:00:00Z",
        "last_seen_at": "2026-03-02T08:00:00Z",
        "revoked": true,
        "schema_version": 1
    })
}

fn valid_login_events() -> Value {
    json!({
        "id": "b7e4f2a1-0d3c-49b5-a6e8-1f2d3c4b5a69",
        "user_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "created_at": "2026-03-01T08:00:00Z",
        "source_ip": null,
        "schema_version": 1
    })
}

fn valid_time_configs() -> Value {
    json!({
        "id": "d4c3b2a1-9f8e-47d6-c5b4-a39281706f5e",
        "user_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "name": "2026春季作息",
        "version": 2,
        "created_at": "2026-03-01T08:00:00Z",
        "schema_version": 1
    })
}

fn valid_time_slots() -> Value {
    json!({
        "id": "a1b2c3d4-e5f6-4708-9a1b-c2d3e4f50617",
        "config_id": "d4c3b2a1-9f8e-47d6-c5b4-a39281706f5e",
        "weekday": 1,
        "slot_no": 1,
        "label": "第1节",
        "start_time": "08:00",
        "end_time": "08:45",
        "schema_version": 1
    })
}

fn valid_schedules() -> Value {
    json!({
        "id": "f0e1d2c3-b4a5-4968-8776-655443322110",
        "owner_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "term_name": "2025-2026学年第二学期",
        "term_start_date": "2026-03-02",
        "term_end_date": "2026-07-12",
        "total_weeks": 19,
        "time_config_id": "d4c3b2a1-9f8e-47d6-c5b4-a39281706f5e",
        "status": "draft",
        "is_current": false,
        "version": 1,
        "published_at": null,
        "created_at": "2026-03-01T08:00:00Z",
        "updated_at": "2026-03-01T08:00:00Z",
        "schema_version": 1
    })
}

fn valid_entry_identities() -> Value {
    json!({
        "id": "12345678-9abc-4def-a0b1-c2d3e4f5a6b7",
        "owner_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "term_key": "2026Spring",
        "created_at": "2026-03-01T08:00:00Z",
        "retired_at": null,
        "schema_version": 1
    })
}

fn valid_schedule_entries() -> Value {
    json!({
        "id": "7a6b5c4d-3e2f-410a-bb9c-8d7e6f5a4b3c",
        "logical_entry_id": "12345678-9abc-4def-a0b1-c2d3e4f5a6b7",
        "schedule_id": "f0e1d2c3-b4a5-4968-8776-655443322110",
        "weekday": 2,
        "start_slot_no": 3,
        "end_slot_no": 4,
        "course_name": "高等数学",
        "teacher": "张明理",
        "location": "教一-305",
        "confidence": 0.97,
        "created_at": "2026-03-01T08:00:00Z",
        "updated_at": "2026-03-02T08:00:00Z",
        "schema_version": 1
    })
}

#[test]
fn entry_slot_numbers_within_1_to_30() {
    let mut ok = valid_schedule_entries();
    ok["start_slot_no"] = json!(1);
    ok["end_slot_no"] = json!(30);
    assert!(validate_record("schedule_entries", &ok).is_ok());

    for bad in [0, 31] {
        let mut p = valid_schedule_entries();
        p["start_slot_no"] = json!(bad);
        p["end_slot_no"] = json!(30.max(bad));
        let errs = validate_record("schedule_entries", &p).unwrap_err();
        assert!(errs
            .iter()
            .any(|e| e.field == "start_slot_no" && e.code == "OUT_OF_RANGE"));
    }

    let mut p = valid_schedule_entries();
    p["start_slot_no"] = json!(1);
    p["end_slot_no"] = json!(31);
    let errs = validate_record("schedule_entries", &p).unwrap_err();
    assert!(errs
        .iter()
        .any(|e| e.field == "end_slot_no" && e.code == "OUT_OF_RANGE"));
}

fn valid_entry_weeks() -> Value {
    json!({
        "entry_id": "7a6b5c4d-3e2f-410a-bb9c-8d7e6f5a4b3c",
        "week_no": 5,
        "schema_version": 1
    })
}

fn valid_reflections() -> Value {
    json!({
        "id": "e5d4c3b2-a109-4876-9543-21fedcba9876",
        "author_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "logical_entry_id": "12345678-9abc-4def-a0b1-c2d3e4f5a6b7",
        "entry_date": "2026-03-03",
        "schedule_id_at_creation": "f0e1d2c3-b4a5-4968-8776-655443322110",
        "source_entry_revision_id": "7a6b5c4d-3e2f-410a-bb9c-8d7e6f5a4b3c",
        "current_entry_revision_id": null,
        "entry_snapshot": "{\"course_name\":\"高等数学\"}",
        "link_status": "active",
        "content": "这节高等数学讲极限的epsilon-δ定义，收获很大。",
        "created_at": "2026-03-01T08:00:00Z",
        "updated_at": "2026-03-01T08:00:00Z",
        "deleted_at": null,
        "schema_version": 1
    })
}

fn valid_messages() -> Value {
    json!({
        "id": "aa11bb22-cc33-4dd4-9ee5-ff6677889900",
        "schedule_id": "f0e1d2c3-b4a5-4968-8776-655443322110",
        "logical_entry_id": "12345678-9abc-4def-a0b1-c2d3e4f5a6b7",
        "entry_date": "2026-03-03",
        "author_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "target_type": "entry",
        "target_reflection_id": null,
        "parent_message_id": null,
        "root_message_id": null,
        "depth": 0,
        "target_snapshot": null,
        "link_status": "active",
        "content": "周二的高等数学课换到教一-305上了，别走错教室。",
        "created_at": "2026-03-01T08:00:00Z",
        "deleted_at": null,
        "deleted_by": null,
        "schema_version": 1
    })
}

fn valid_proposals() -> Value {
    json!({
        "id": "bb22cc33-dd44-45ee-8f66-778899aabb00",
        "title": "发布课表导入插件 1.2.0",
        "reason": "修复截图识别周次错位的问题。",
        "package_name": "sched-import-1.2.0.pkg",
        "package_sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
        "proposer_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "electorate_size": 7,
        "threshold": 4,
        "status": "voting",
        "created_at": "2026-03-01T08:00:00Z",
        "decided_at": null,
        "schema_version": 1
    })
}

fn valid_electorate() -> Value {
    json!({
        "proposal_id": "bb22cc33-dd44-45ee-8f66-778899aabb00",
        "user_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "schema_version": 1
    })
}

fn valid_votes() -> Value {
    json!({
        "proposal_id": "bb22cc33-dd44-45ee-8f66-778899aabb00",
        "user_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "ballot": "approve",
        "updated_at": "2026-03-01T08:00:00Z",
        "schema_version": 1
    })
}

fn valid_vote_events() -> Value {
    json!({
        "id": "cc33dd44-ee55-4f66-a778-899aabbccdde",
        "proposal_id": "bb22cc33-dd44-45ee-8f66-778899aabb00",
        "user_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "previous_ballot": null,
        "new_ballot": "approve",
        "created_at": "2026-03-01T08:00:00Z",
        "schema_version": 1
    })
}

fn valid_change_log() -> Value {
    json!({
        "seq": 42,
        "entity": "schedule_entries",
        "entity_id": "7a6b5c4d-3e2f-410a-bb9c-8d7e6f5a4b3c",
        "op": "upsert",
        "payload": {
            "id": "7a6b5c4d-3e2f-410a-bb9c-8d7e6f5a4b3c",
            "course_name": "高等数学",
            "schema_version": 1
        },
        "actor_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "created_at": "2026-03-01T08:00:00Z"
    })
}

fn valid_sync_state() -> Value {
    json!({
        "id": 1,
        "cursor": 0,
        "server_url": "https://sched.internal.example.com:8443",
        "last_sync_at": null,
        "cert_fingerprint": "SHA256:3b:1f:0c:9a:d2:e4:57:68:79:8a:9b:0c:1d:2e:3f:40"
    })
}

fn valid_plugin_records() -> Value {
    json!({
        "id": "dd44ee55-ff66-4778-9889-aabbccddeeff",
        "plugin_id": "awa.sched.importer",
        "version": "1.2.0",
        "author": "阿瓦软件",
        "devGuideVersion": "DEV-GUIDE-3.0",
        "status": "installed",
        "installed_at": "2026-03-01T08:00:00Z",
        "uninstalled_at": null
    })
}

macro_rules! mutate {
    ($base:expr, $key:literal, $val:expr) => {{
        let mut v = $base;
        v[$key] = $val;
        v
    }};
}

// ---------------------------------------------------------------------------
// 合法用例：18 个实体全部通过
// ---------------------------------------------------------------------------

#[test]
fn all_eighteen_entities_accept_valid_records() {
    let cases: Vec<(&str, Value)> = vec![
        ("users", valid_users()),
        ("sessions", valid_sessions()),
        ("login_events", valid_login_events()),
        ("time_configs", valid_time_configs()),
        ("time_slots", valid_time_slots()),
        ("schedules", valid_schedules()),
        ("schedule_entry_identities", valid_entry_identities()),
        ("schedule_entries", valid_schedule_entries()),
        ("schedule_entry_weeks", valid_entry_weeks()),
        ("reflections", valid_reflections()),
        ("schedule_messages", valid_messages()),
        ("update_proposals", valid_proposals()),
        ("proposal_electorate", valid_electorate()),
        ("votes", valid_votes()),
        ("vote_events", valid_vote_events()),
        ("change_log", valid_change_log()),
        ("sync_state", valid_sync_state()),
        ("plugin_records", valid_plugin_records()),
    ];
    assert_eq!(cases.len(), 18);
    for (entity, payload) in &cases {
        if let Err(errors) = validate_record(entity, payload) {
            panic!("entity {} should pass, got {:?}", entity, errors);
        }
    }
}

#[test]
fn optional_fields_may_be_absent_or_null() {
    // source_ip / avatar_text 等可空列：省略与 null 都合法
    let mut ev = valid_login_events();
    ev.as_object_mut().unwrap().remove("source_ip");
    validate_record("login_events", &ev).expect("absent optional column is valid");

    // confidence 省略也合法（REAL NULL）
    let mut entry = valid_schedule_entries();
    entry.as_object_mut().unwrap().remove("confidence");
    validate_record("schedule_entries", &entry).expect("absent confidence is valid");
}

// ---------------------------------------------------------------------------
// MISSING_FIELD / TYPE_ERROR
// ---------------------------------------------------------------------------

#[test]
fn missing_required_field_rejected() {
    let mut u = valid_users();
    u.as_object_mut().unwrap().remove("password_hash");
    assert_rejected_with("users", &u, "MISSING_FIELD", "password_hash");

    let mut s = valid_schedules();
    s.as_object_mut().unwrap().remove("term_name");
    assert_rejected_with("schedules", &s, "MISSING_FIELD", "term_name");
}

#[test]
fn explicit_null_on_required_field_is_type_error() {
    let mut u = valid_users();
    u["username"] = json!(null);
    assert_rejected_with("users", &u, "TYPE_ERROR", "username");
}

#[test]
fn wrong_scalar_types_rejected() {
    assert_rejected_with(
        "time_slots",
        &mutate!(valid_time_slots(), "weekday", json!("星期一")),
        "TYPE_ERROR",
        "weekday",
    );
    assert_rejected_with(
        "schedule_entries",
        &mutate!(valid_schedule_entries(), "confidence", json!("0.97")),
        "TYPE_ERROR",
        "confidence",
    );
    assert_rejected_with(
        "sessions",
        &mutate!(valid_sessions(), "revoked", json!(0)),
        "TYPE_ERROR",
        "revoked",
    );
    assert_rejected_with(
        "schedules",
        &mutate!(valid_schedules(), "is_current", json!("yes")),
        "TYPE_ERROR",
        "is_current",
    );
    assert_rejected_with(
        "change_log",
        &mutate!(valid_change_log(), "payload", json!("not-an-object")),
        "TYPE_ERROR",
        "payload",
    );
    // 整数列不接受小数值
    assert_rejected_with(
        "schedules",
        &mutate!(valid_schedules(), "total_weeks", json!(19.5)),
        "TYPE_ERROR",
        "total_weeks",
    );
}

#[test]
fn non_object_payload_rejected() {
    let errors = reject("users", &json!([valid_users()]));
    assert_eq!(codes(&errors), vec!["TYPE_ERROR"]);
    assert_eq!(fields(&errors), vec!["$record"]);
}

// ---------------------------------------------------------------------------
// INVALID_ENUM
// ---------------------------------------------------------------------------

#[test]
fn invalid_enum_values_rejected() {
    assert_rejected_with(
        "users",
        &mutate!(valid_users(), "role", json!("superuser")),
        "INVALID_ENUM",
        "role",
    );
    assert_rejected_with(
        "users",
        &mutate!(valid_users(), "status", json!("ACTIVE")),
        "INVALID_ENUM",
        "status",
    );
    assert_rejected_with(
        "schedules",
        &mutate!(valid_schedules(), "status", json!("open")),
        "INVALID_ENUM",
        "status",
    );
    assert_rejected_with(
        "reflections",
        &mutate!(valid_reflections(), "link_status", json!("sourceChanged")),
        "INVALID_ENUM",
        "link_status",
    );
    assert_rejected_with(
        "update_proposals",
        &mutate!(valid_proposals(), "status", json!("closed")),
        "INVALID_ENUM",
        "status",
    );
    assert_rejected_with(
        "votes",
        &mutate!(valid_votes(), "ballot", json!("yes")),
        "INVALID_ENUM",
        "ballot",
    );
    assert_rejected_with(
        "schedule_messages",
        &mutate!(valid_messages(), "target_type", json!("Entry")),
        "INVALID_ENUM",
        "target_type",
    );
    assert_rejected_with(
        "change_log",
        &mutate!(valid_change_log(), "op", json!("insert")),
        "INVALID_ENUM",
        "op",
    );
}

// ---------------------------------------------------------------------------
// OUT_OF_RANGE（范围 + 长度）
// ---------------------------------------------------------------------------

#[test]
fn integer_range_checks() {
    assert_rejected_with(
        "time_slots",
        &mutate!(valid_time_slots(), "weekday", json!(8)),
        "OUT_OF_RANGE",
        "weekday",
    );
    assert_rejected_with(
        "time_slots",
        &mutate!(valid_time_slots(), "weekday", json!(0)),
        "OUT_OF_RANGE",
        "weekday",
    );
    assert_rejected_with(
        "time_slots",
        &mutate!(valid_time_slots(), "slot_no", json!(31)),
        "OUT_OF_RANGE",
        "slot_no",
    );
    assert_rejected_with(
        "schedule_entries",
        &mutate!(valid_schedule_entries(), "weekday", json!(9)),
        "OUT_OF_RANGE",
        "weekday",
    );
    assert_rejected_with(
        "schedule_entry_weeks",
        &mutate!(valid_entry_weeks(), "week_no", json!(0)),
        "OUT_OF_RANGE",
        "week_no",
    );
    assert_rejected_with(
        "schedule_messages",
        &mutate!(valid_messages(), "depth", json!(-1)),
        "OUT_OF_RANGE",
        "depth",
    );
    assert_rejected_with(
        "update_proposals",
        &mutate!(valid_proposals(), "electorate_size", json!(0)),
        "OUT_OF_RANGE",
        "electorate_size",
    );
    assert_rejected_with(
        "update_proposals",
        &mutate!(valid_proposals(), "threshold", json!(0)),
        "OUT_OF_RANGE",
        "threshold",
    );
}

#[test]
fn schema_version_must_be_present_and_at_least_one() {
    let mut r = valid_reflections();
    r["schema_version"] = json!(0);
    assert_rejected_with("reflections", &r, "OUT_OF_RANGE", "schema_version");

    let mut s = valid_schedules();
    s.as_object_mut().unwrap().remove("schema_version");
    assert_rejected_with("schedules", &s, "MISSING_FIELD", "schema_version");

    // change_log 无独立列，但 payload 内必须含 schema_version >= 1
    let mut c = valid_change_log();
    c["payload"].as_object_mut().unwrap().remove("schema_version");
    assert_rejected_with(
        "change_log",
        &c,
        "MISSING_FIELD",
        "payload.schema_version",
    );
    let mut c2 = valid_change_log();
    c2["payload"]["schema_version"] = json!(0);
    assert_rejected_with("change_log", &c2, "OUT_OF_RANGE", "payload.schema_version");
}

#[test]
fn username_structural_limits() {
    assert_rejected_with(
        "users",
        &mutate!(valid_users(), "username", json!("")),
        "OUT_OF_RANGE",
        "username",
    );
    let too_long = "a".repeat(65);
    assert_rejected_with(
        "users",
        &mutate!(valid_users(), "username", json!(too_long)),
        "OUT_OF_RANGE",
        "username",
    );
    // 恰好 64 字符合法
    let exact = "刘".repeat(64);
    let ok = mutate!(valid_users(), "username", json!(exact));
    validate_record("users", &ok).expect("64-char username must pass");
}

#[test]
fn content_length_limits_count_unicode_chars() {
    // reflections 2000 上限：2001 个汉字应被拒（按字符数而非字节数）
    let too_long = "极限定义".repeat(501); // 2004 chars
    let mut r = valid_reflections();
    r["content"] = json!(too_long);
    assert_eq!(too_long.chars().count(), 2004);
    assert_rejected_with("reflections", &r, "OUT_OF_RANGE", "content");

    // 恰好 2000 字符合法
    let exact = "数".repeat(2000);
    r["content"] = json!(exact);
    validate_record("reflections", &r).expect("2000-char reflection must pass");

    // 空内容非法
    r["content"] = json!("");
    assert_rejected_with("reflections", &r, "OUT_OF_RANGE", "content");

    // schedule_messages 500 上限
    let mut m = valid_messages();
    m["content"] = json!("换".repeat(501));
    assert_rejected_with("schedule_messages", &m, "OUT_OF_RANGE", "content");
    m["content"] = json!("换".repeat(500));
    validate_record("schedule_messages", &m).expect("500-char message must pass");
}

// ---------------------------------------------------------------------------
// INVALID_FORMAT / CONSTRAINT_VIOLATION
// ---------------------------------------------------------------------------

#[test]
fn hhmm_format_and_ordering() {
    assert_rejected_with(
        "time_slots",
        &mutate!(valid_time_slots(), "start_time", json!("8:00")),
        "INVALID_FORMAT",
        "start_time",
    );
    assert_rejected_with(
        "time_slots",
        &mutate!(valid_time_slots(), "end_time", json!("08:60")),
        "INVALID_FORMAT",
        "end_time",
    );
    assert_rejected_with(
        "time_slots",
        &mutate!(valid_time_slots(), "start_time", json!("24:00")),
        "INVALID_FORMAT",
        "start_time",
    );
    // end_time 必须晚于 start_time（字典序即可，均为零填充）
    let mut earlier = valid_time_slots();
    earlier["start_time"] = json!("08:45");
    earlier["end_time"] = json!("08:00");
    assert_rejected_with(
        "time_slots",
        &earlier,
        "CONSTRAINT_VIOLATION",
        "end_time",
    );
    // 相等同样违规
    let mut equal = valid_time_slots();
    equal["start_time"] = json!("08:45");
    equal["end_time"] = json!("08:45");
    assert_rejected_with("time_slots", &equal, "CONSTRAINT_VIOLATION", "end_time");
}

#[test]
fn slot_no_ordering_in_entries() {
    let mut e = valid_schedule_entries();
    e["start_slot_no"] = json!(5);
    e["end_slot_no"] = json!(3);
    assert_rejected_with(
        "schedule_entries",
        &e,
        "CONSTRAINT_VIOLATION",
        "end_slot_no",
    );
    // start == end 合法
    let mut same = valid_schedule_entries();
    same["start_slot_no"] = json!(3);
    same["end_slot_no"] = json!(3);
    validate_record("schedule_entries", &same).expect("single-slot entry must pass");
}

#[test]
fn message_consistency_rules() {
    // entry/reflection 目标：parent_message_id 必须为 null 且 depth = 0
    let mut m = valid_messages();
    m["parent_message_id"] = json!("aa11bb22-cc33-4dd4-9ee5-ff6677889900");
    assert_rejected_with(
        "schedule_messages",
        &m,
        "CONSTRAINT_VIOLATION",
        "parent_message_id",
    );
    let mut m2 = valid_messages();
    m2["target_type"] = json!("reflection");
    m2["depth"] = json!(1);
    assert_rejected_with("schedule_messages", &m2, "CONSTRAINT_VIOLATION", "depth");

    // message 回复：parent_message_id 必填
    let mut reply = valid_messages();
    reply["target_type"] = json!("message");
    reply["parent_message_id"] = json!("aa11bb22-cc33-4dd4-9ee5-ff6677889900");
    reply["root_message_id"] = json!("aa11bb22-cc33-4dd4-9ee5-ff6677889900");
    reply["depth"] = json!(1);
    validate_record("schedule_messages", &reply).expect("valid reply must pass");

    let mut bad_reply = reply.clone();
    bad_reply["parent_message_id"] = json!(null);
    bad_reply["depth"] = json!(0);
    let errors = reject("schedule_messages", &bad_reply);
    assert!(codes(&errors).contains(&"CONSTRAINT_VIOLATION"));
    assert!(fields(&errors).contains(&"parent_message_id"));
    assert!(fields(&errors).contains(&"depth"));
}

#[test]
fn sync_state_single_row_constraint() {
    assert_rejected_with(
        "sync_state",
        &mutate!(valid_sync_state(), "id", json!(2)),
        "CONSTRAINT_VIOLATION",
        "id",
    );
}

// ---------------------------------------------------------------------------
// UNKNOWN_ENTITY / 未知字段忽略 / 错误全量收集
// ---------------------------------------------------------------------------

#[test]
fn unknown_entity_returns_single_unknown_code() {
    let errors = reject("homeworks", &valid_users());
    assert_eq!(codes(&errors), vec!["UNKNOWN_ENTITY"]);
    assert_eq!(errors[0].field, "homeworks");
    // 大小写敏感：表名必须精确
    let errors = reject("Users", &valid_users());
    assert_eq!(codes(&errors), vec!["UNKNOWN_ENTITY"]);
}

#[test]
fn unknown_fields_are_ignored_and_record_still_passes() {
    let mut u = valid_users();
    u["future_flag"] = json!(true);
    u["nested_extra"] = json!({"a": [1, 2, 3]});
    validate_record("users", &u).expect("ADR-7: unknown fields must be ignored");

    let mut s = valid_sync_state();
    s["unknown_local_column"] = json!("x");
    validate_record("sync_state", &s).expect("unknown fields ignored in local tables too");
}

#[test]
fn validator_collects_all_errors_not_first_fail() {
    let mut bad = valid_users();
    let obj = bad.as_object_mut().unwrap();
    obj.remove("display_name");
    obj["role"] = json!("root");
    obj["created_at"] = json!(12345);
    obj["schema_version"] = json!(0);
    let errors = reject("users", &bad);
    let cols = codes(&errors);
    assert!(cols.contains(&"MISSING_FIELD"), "{:?}", errors);
    assert!(cols.contains(&"INVALID_ENUM"), "{:?}", errors);
    assert!(cols.contains(&"TYPE_ERROR"), "{:?}", errors);
    assert!(cols.contains(&"OUT_OF_RANGE"), "{:?}", errors);
    assert_eq!(errors.len(), 4);
}
