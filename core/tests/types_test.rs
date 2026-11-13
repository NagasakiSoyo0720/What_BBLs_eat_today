//! types.rs 验收测试：18 个实体类型 serde 往返一致、JSON 键 snake_case、
//! 枚举 CHECK 值正确、未知字段忽略（ADR-7）。

use sched_core::types::*;
use serde_json::json;

fn roundtrip<T>(value: serde_json::Value) -> serde_json::Value
where
    T: serde::de::DeserializeOwned + serde::Serialize,
{
    let parsed: T = serde_json::from_value(value.clone())
        .expect("deserialize from contract-shaped JSON must succeed");
    let emitted = serde_json::to_value(&parsed).expect("serialize must succeed");
    assert_eq!(emitted, value, "serde round-trip must be identical");
    emitted
}

fn ts(minute_offset: &str) -> String {
    format!("2026-03-0{}T08:00:00Z", minute_offset)
}

// ---------------------------------------------------------------------------
// 身份表
// ---------------------------------------------------------------------------

#[test]
fn user_roundtrip_and_snake_case_keys() {
    let emitted = roundtrip::<User>(json!({
        "id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "username": "liu_yang2024",
        "display_name": "刘洋",
        "password_hash": "$2b$12$Kj8fQ2mZxT9vBcR7sLeGu.q3WxHyNpA4dKfMsZT8rCV1bE6uJoWi",
        "role": "user",
        "status": "active",
        "avatar_text": null,
        "created_at": ts("1"),
        "schema_version": SCHEMA_VERSION
    }));
    let keys: Vec<&str> = emitted.as_object().unwrap().keys().map(|k| k.as_str()).collect();
    assert!(keys.contains(&"display_name"));
    assert!(keys.contains(&"password_hash"));
    assert!(keys.contains(&"schema_version"));
}

#[test]
fn session_roundtrip_bool_flag_serializes_as_true_false() {
    roundtrip::<Session>(json!({
        "id": "9c1d2e34-56f7-48a9-bc0d-e1f234567890",
        "user_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "token_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "created_at": ts("1"),
        "last_seen_at": ts("2"),
        "revoked": false,
        "schema_version": SCHEMA_VERSION
    }));
}

#[test]
fn login_event_roundtrip() {
    roundtrip::<LoginEvent>(json!({
        "id": "b7e4f2a1-0d3c-49b5-a6e8-1f2d3c4b5a69",
        "user_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "created_at": ts("1"),
        "source_ip": "192.168.16.25",
        "schema_version": SCHEMA_VERSION
    }));
}

// ---------------------------------------------------------------------------
// 课表数据表
// ---------------------------------------------------------------------------

#[test]
fn time_config_roundtrip() {
    roundtrip::<TimeConfig>(json!({
        "id": "d4c3b2a1-9f8e-47d6-c5b4-a39281706f5e",
        "user_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "name": "2026春季作息",
        "version": 2,
        "created_at": ts("1"),
        "schema_version": SCHEMA_VERSION
    }));
}

#[test]
fn time_slot_roundtrip_keeps_hhmm_as_text() {
    let emitted = roundtrip::<TimeSlot>(json!({
        "id": "a1b2c3d4-e5f6-4708-9a1b-c2d3e4f50617",
        "config_id": "d4c3b2a1-9f8e-47d6-c5b4-a39281706f5e",
        "weekday": 1,
        "slot_no": 1,
        "label": "第1节",
        "start_time": "08:00",
        "end_time": "08:45",
        "schema_version": SCHEMA_VERSION
    }));
    assert_eq!(emitted["start_time"], json!("08:00"));
    assert_eq!(emitted["end_time"], json!("08:45"));
}

#[test]
fn schedule_roundtrip() {
    roundtrip::<Schedule>(json!({
        "id": "f0e1d2c3-b4a5-4968-8776-655443322110",
        "owner_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "term_name": "2025-2026学年第二学期",
        "term_start_date": "2026-03-02",
        "term_end_date": "2026-07-12",
        "total_weeks": 19,
        "time_config_id": "d4c3b2a1-9f8e-47d6-c5b4-a39281706f5e",
        "status": "published",
        "is_current": true,
        "version": 3,
        "published_at": ts("1"),
        "created_at": ts("1"),
        "updated_at": ts("2"),
        "schema_version": SCHEMA_VERSION
    }));
}

#[test]
fn schedule_entry_identity_roundtrip() {
    roundtrip::<ScheduleEntryIdentity>(json!({
        "id": "12345678-9abc-4def-a0b1-c2d3e4f5a6b7",
        "owner_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "term_key": "2026Spring",
        "created_at": ts("1"),
        "retired_at": null,
        "schema_version": SCHEMA_VERSION
    }));
}

#[test]
fn schedule_entry_roundtrip() {
    roundtrip::<ScheduleEntry>(json!({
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
        "created_at": ts("1"),
        "updated_at": ts("2"),
        "schema_version": SCHEMA_VERSION
    }));
}

#[test]
fn schedule_entry_week_composite_key_has_no_id() {
    let emitted = roundtrip::<ScheduleEntryWeek>(json!({
        "entry_id": "7a6b5c4d-3e2f-410a-bb9c-8d7e6f5a4b3c",
        "week_no": 5,
        "schema_version": SCHEMA_VERSION
    }));
    assert!(!emitted.as_object().unwrap().contains_key("id"));
}

// ---------------------------------------------------------------------------
// 讨论数据表
// ---------------------------------------------------------------------------

#[test]
fn reflection_roundtrip_link_status_snake_case() {
    let emitted = roundtrip::<Reflection>(json!({
        "id": "e5d4c3b2-a109-4876-9543-21fedcba9876",
        "author_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "logical_entry_id": "12345678-9abc-4def-a0b1-c2d3e4f5a6b7",
        "entry_date": "2026-03-03",
        "schedule_id_at_creation": "f0e1d2c3-b4a5-4968-8776-655443322110",
        "source_entry_revision_id": "7a6b5c4d-3e2f-410a-bb9c-8d7e6f5a4b3c",
        "current_entry_revision_id": "7a6b5c4d-3e2f-410a-bb9c-8d7e6f5a4b3c",
        "entry_snapshot": "{\"course_name\":\"高等数学\",\"teacher\":\"张明理\",\"location\":\"教一-305\"}",
        "link_status": "source_changed",
        "content": "这节高等数学讲极限的epsilon-δ定义，张明理老师的板书比课本更清晰，推荐预习第1.3节。",
        "created_at": ts("1"),
        "updated_at": ts("2"),
        "deleted_at": null,
        "schema_version": SCHEMA_VERSION
    }));
    assert_eq!(emitted["link_status"], json!("source_changed"));
}

#[test]
fn schedule_message_roundtrip() {
    roundtrip::<ScheduleMessage>(json!({
        "id": "aa11bb22-cc33-4dd4-9ee5-ff6677889900",
        "schedule_id": "f0e1d2c3-b4a5-4968-8776-655443322110",
        "logical_entry_id": "12345678-9abc-4def-a0b1-c2d3e4f5a6b7",
        "entry_date": "2026-03-03",
        "author_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "target_type": "reflection",
        "target_reflection_id": "e5d4c3b2-a109-4876-9543-21fedcba9876",
        "parent_message_id": null,
        "root_message_id": null,
        "depth": 0,
        "target_snapshot": null,
        "link_status": "active",
        "content": "同感，教一-305的多媒体投影也清楚多了。",
        "created_at": ts("1"),
        "deleted_at": null,
        "deleted_by": null,
        "schema_version": SCHEMA_VERSION
    }));
}

// ---------------------------------------------------------------------------
// 治理数据表
// ---------------------------------------------------------------------------

#[test]
fn update_proposal_roundtrip() {
    roundtrip::<UpdateProposal>(json!({
        "id": "bb22cc33-dd44-45ee-8f66-778899aabb00",
        "title": "发布课表导入插件 1.2.0",
        "reason": "修复截图识别周次错位的问题，请各方审核。",
        "package_name": "sched-import-1.2.0.pkg",
        "package_sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
        "proposer_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "electorate_size": 7,
        "threshold": 4,
        "status": "voting",
        "created_at": ts("1"),
        "decided_at": null,
        "schema_version": SCHEMA_VERSION
    }));
}

#[test]
fn proposal_electorate_composite_key_has_no_id() {
    let emitted = roundtrip::<ProposalElectorate>(json!({
        "proposal_id": "bb22cc33-dd44-45ee-8f66-778899aabb00",
        "user_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "schema_version": SCHEMA_VERSION
    }));
    assert!(!emitted.as_object().unwrap().contains_key("id"));
}

#[test]
fn vote_composite_key_and_ballot_roundtrip() {
    let emitted = roundtrip::<Vote>(json!({
        "proposal_id": "bb22cc33-dd44-45ee-8f66-778899aabb00",
        "user_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "ballot": "approve",
        "updated_at": ts("1"),
        "schema_version": SCHEMA_VERSION
    }));
    assert_eq!(emitted["ballot"], json!("approve"));
    assert!(!emitted.as_object().unwrap().contains_key("id"));
}

#[test]
fn vote_event_first_vote_has_null_previous_ballot() {
    roundtrip::<VoteEvent>(json!({
        "id": "cc33dd44-ee55-4f66-a778-899aabbccdde",
        "proposal_id": "bb22cc33-dd44-45ee-8f66-778899aabb00",
        "user_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "previous_ballot": null,
        "new_ballot": "abstain",
        "created_at": ts("1"),
        "schema_version": SCHEMA_VERSION
    }));
}

// ---------------------------------------------------------------------------
// 同步基础设施 / 客户端本地表
// ---------------------------------------------------------------------------

#[test]
fn change_log_payload_is_free_form_json_and_has_no_top_level_schema_column() {
    let emitted = roundtrip::<ChangeLogEntry>(json!({
        "seq": 42,
        "entity": "schedule_entries",
        "entity_id": "7a6b5c4d-3e2f-410a-bb9c-8d7e6f5a4b3c",
        "op": "upsert",
        "payload": {
            "id": "7a6b5c4d-3e2f-410a-bb9c-8d7e6f5a4b3c",
            "course_name": "高等数学",
            "schema_version": SCHEMA_VERSION
        },
        "actor_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "created_at": ts("1")
    }));
    assert!(!emitted.as_object().unwrap().contains_key("schema_version"));
}

#[test]
fn sync_state_local_table_roundtrip() {
    let emitted = roundtrip::<SyncState>(json!({
        "id": 1,
        "cursor": 0,
        "server_url": "https://sched.internal.example.com:8443",
        "last_sync_at": null,
        "cert_fingerprint": "SHA256:3b:1f:0c:9a:d2:e4:57:68:79:8a:9b:0c:1d:2e:3f:40"
    }));
    assert!(!emitted.as_object().unwrap().contains_key("schema_version"));
}

#[test]
fn plugin_record_local_table_roundtrip() {
    let emitted = roundtrip::<PluginRecord>(json!({
        "id": "dd44ee55-ff66-4778-9889-aabbccddeeff",
        "plugin_id": "awa.sched.importer",
        "version": "1.2.0",
        "author": "阿瓦软件",
        "devGuideVersion": "DEV-GUIDE-3.0",
        "status": "installed",
        "installed_at": ts("1"),
        "uninstalled_at": null
    }));
    assert!(emitted.as_object().unwrap().contains_key("devGuideVersion"));
}

// ---------------------------------------------------------------------------
// 常量与枚举 CHECK 值
// ---------------------------------------------------------------------------

#[test]
fn schema_version_constant_is_one() {
    assert_eq!(SCHEMA_VERSION, 1);
}

#[test]
fn enum_serde_values_match_sql_check_literals() {
    fn ser<T: serde::Serialize>(v: &T) -> String {
        serde_json::to_value(v).unwrap().as_str().unwrap().to_string()
    }
    assert_eq!(ser(&Role::User), "user");
    assert_eq!(ser(&Role::Admin), "admin");
    assert_eq!(ser(&UserStatus::Active), "active");
    assert_eq!(ser(&UserStatus::Disabled), "disabled");
    assert_eq!(ser(&ScheduleStatus::Draft), "draft");
    assert_eq!(ser(&ScheduleStatus::Published), "published");
    assert_eq!(ser(&ScheduleStatus::Archived), "archived");
    assert_eq!(ser(&LinkStatus::Active), "active");
    assert_eq!(ser(&LinkStatus::SourceChanged), "source_changed");
    assert_eq!(ser(&LinkStatus::Detached), "detached");
    assert_eq!(ser(&ProposalStatus::Voting), "voting");
    assert_eq!(ser(&ProposalStatus::Approved), "approved");
    assert_eq!(ser(&ProposalStatus::Rejected), "rejected");
    assert_eq!(ser(&ProposalStatus::Withdrawn), "withdrawn");
    assert_eq!(ser(&Ballot::Approve), "approve");
    assert_eq!(ser(&Ballot::Reject), "reject");
    assert_eq!(ser(&Ballot::Abstain), "abstain");
    assert_eq!(ser(&TargetType::Entry), "entry");
    assert_eq!(ser(&TargetType::Reflection), "reflection");
    assert_eq!(ser(&TargetType::Message), "message");
    assert_eq!(ser(&ChangeOp::Upsert), "upsert");
    assert_eq!(ser(&ChangeOp::Delete), "delete");
}

#[test]
fn unknown_fields_are_ignored_per_adr7() {
    let mut raw = serde_json::json!({
        "id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "username": "liu_yang2024",
        "display_name": "刘洋",
        "password_hash": "x",
        "role": "admin",
        "status": "disabled",
        "avatar_text": null,
        "created_at": ts("1"),
        "schema_version": SCHEMA_VERSION,
        "future_column_v9": "应被忽略",
        "another_new_field": {"nested": true}
    });
    let obj = raw.as_object_mut().unwrap();
    obj.insert("_experimental".to_string(), json!(null));
    let parsed: User =
        serde_json::from_value(raw).expect("unknown fields must be ignored (ADR-7)");
    assert_eq!(parsed.role, Role::Admin);
    assert_eq!(parsed.status, UserStatus::Disabled);
}

#[test]
fn deleted_at_is_optional_timestamp_text() {
    let parsed: Reflection = serde_json::from_value(json!({
        "id": "e5d4c3b2-a109-4876-9543-21fedcba9876",
        "author_id": "3f2a7c91-8b45-4e6d-9a12-5c7e0b1d4f68",
        "logical_entry_id": "12345678-9abc-4def-a0b1-c2d3e4f5a6b7",
        "entry_date": "2026-03-03",
        "schedule_id_at_creation": "f0e1d2c3-b4a5-4968-8776-655443322110",
        "source_entry_revision_id": "7a6b5c4d-3e2f-410a-bb9c-8d7e6f5a4b3c",
        "current_entry_revision_id": null,
        "entry_snapshot": "{}",
        "link_status": "detached",
        "content": "已删除的感想存档。",
        "created_at": ts("1"),
        "updated_at": ts("2"),
        "deleted_at": ts("3"),
        "schema_version": SCHEMA_VERSION
    }))
    .expect("reflection with deleted_at set must deserialize");
    assert_eq!(parsed.deleted_at.as_deref(), Some("2026-03-03T08:00:00Z"));
    assert_eq!(parsed.link_status, LinkStatus::Detached);
}
