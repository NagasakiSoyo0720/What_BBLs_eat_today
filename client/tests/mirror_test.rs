//! SPEC-3.0 §5.3 / §5.6 + ADR-MAIN-27 本地镜像验收测试（unit A）。
//!
//! 覆盖验收标准：upsert/delete/重放幂等、白名单外实体忽略、weeks 复合键不互相覆盖、
//! 未知字段保留、apply 失败全批回滚且游标不动、reset 清空归零、
//! query/row_count/stats 正确、sync_state 单行约束、游标仅前进。

use sched_client::mirror::Mirror;
use serde_json::{json, Value};

// ---------------------------------------------------------------------------
// helpers（本任务文件边界内自足，不进 common/mod.rs）
// ---------------------------------------------------------------------------

/// 构造一条 `/sync` 响应里的 change_log 变更（§5.3 声明的形状）。
fn change(seq: i64, entity: &str, entity_id: &str, op: &str, payload: Value) -> Value {
    json!({
        "seq": seq,
        "entity": entity,
        "entityId": entity_id,
        "op": op,
        "payload": payload,
        "createdAt": "2026-03-01T00:00:00Z",
    })
}

/// 一条公开课表行 payload（含 schema_version，§4.2）。
fn schedule_payload(id: &str, term: &str) -> Value {
    json!({
        "id": id,
        "owner_id": "u1",
        "term_name": term,
        "term_start_date": "2026-03-01",
        "term_end_date": "2026-07-05",
        "total_weeks": 20,
        "time_config_id": "tc1",
        "status": "published",
        "is_current": true,
        "version": 1,
        "published_at": "2026-03-02T00:00:00Z",
        "created_at": "2026-03-01T00:00:00Z",
        "updated_at": "2026-03-01T00:00:00Z",
        "schema_version": 1,
    })
}

/// 一条 schedule_entry_weeks 变更（entityId 为 entry_id，week_no 只在 payload 里）。
fn week(seq: i64, entry_id: &str, week_no: i64, op: &str) -> Value {
    change(seq, "schedule_entry_weeks", entry_id, op, json!({
        "entry_id": entry_id,
        "week_no": week_no,
        "schema_version": 1,
    }))
}

fn mem() -> Mirror {
    Mirror::open_memory().unwrap()
}

// ---------------------------------------------------------------------------
// §5.3 upsert / query / row_count / stats
// ---------------------------------------------------------------------------

#[test]
fn open_memory_starts_with_zero_cursor() {
    let m = mem();
    assert_eq!(m.cursor().unwrap(), 0);
    assert_eq!(m.row_count("schedules").unwrap(), 0);
    assert!(m.query("schedules").unwrap().is_empty());
}

#[test]
fn upsert_is_stored_and_readable_offline() {
    // §11.3 断网可读缓存的存储前提：apply 后 query 直接命中本地行，不经任何网络。
    let mut m = mem();
    let batch = vec![
        change(1, "schedules", "s1", "upsert", schedule_payload("s1", "2026春")),
        change(2, "reflections", "r1", "upsert", json!({"id": "r1", "content": "感想", "schema_version": 1})),
        change(3, "schedule_messages", "m1", "upsert", json!({"id": "m1", "content": "留言", "schema_version": 1})),
        change(4, "update_proposals", "p1", "upsert", json!({"id": "p1", "status": "voting", "schema_version": 1})),
        change(5, "vote_events", "v1", "upsert", json!({"id": "v1", "new_ballot": "approve", "schema_version": 1})),
    ];
    m.apply_changes(&batch).unwrap();

    assert_eq!(m.row_count("schedules").unwrap(), 1);
    let rows = m.query("schedules").unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["term_name"], json!("2026春"));
    assert_eq!(rows[0]["id"], json!("s1"));
    // 五类实体各一行（公开课表、感想、留言、提案、记名投票记录）
    for e in ["reflections", "schedule_messages", "update_proposals", "vote_events"] {
        assert_eq!(m.row_count(e).unwrap(), 1, "{e}");
    }
}

#[test]
fn upsert_overwrites_by_primary_key() {
    let mut m = mem();
    m.apply_changes(&[change(1, "schedules", "s1", "upsert", schedule_payload("s1", "旧学期"))])
        .unwrap();
    m.apply_changes(&[change(2, "schedules", "s1", "upsert", schedule_payload("s1", "新学期"))])
        .unwrap();
    let rows = m.query("schedules").unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["term_name"], json!("新学期"));
    assert_eq!(m.row_count("schedules").unwrap(), 1);
}

#[test]
fn delete_removes_row_and_missing_row_is_noop() {
    let mut m = mem();
    m.apply_changes(&[change(1, "reflections", "r1", "upsert", json!({"id": "r1", "schema_version": 1}))])
        .unwrap();
    // delete 不存在的行：no-op，不报错（幂等）
    m.apply_changes(&[change(2, "reflections", "ghost", "delete", json!({"id": "ghost"}))])
        .unwrap();
    assert_eq!(m.row_count("reflections").unwrap(), 1);

    m.apply_changes(&[change(3, "reflections", "r1", "delete", json!({"id": "r1"}))])
        .unwrap();
    assert_eq!(m.row_count("reflections").unwrap(), 0);
    // 重复 delete 同一行仍为 no-op
    m.apply_changes(&[change(4, "reflections", "r1", "delete", json!({"id": "r1"}))])
        .unwrap();
    assert_eq!(m.row_count("reflections").unwrap(), 0);
}

#[test]
fn replaying_same_batch_is_idempotent() {
    // 崩溃重放（游标未前进即重拉）结果不变。
    let mut m = mem();
    let batch = vec![
        change(1, "schedules", "s1", "upsert", schedule_payload("s1", "2026春")),
        change(2, "schedule_entries", "e1", "upsert", json!({"id": "e1", "course_name": "高数", "schema_version": 1})),
        change(3, "schedule_entries", "e2", "delete", json!({"id": "e2"})),
    ];
    m.apply_changes(&batch).unwrap();
    let before = m.stats().unwrap();
    m.apply_changes(&batch).unwrap();
    m.apply_changes(&batch).unwrap();
    assert_eq!(before, m.stats().unwrap());
    assert_eq!(m.row_count("schedules").unwrap(), 1);
    assert_eq!(m.row_count("schedule_entries").unwrap(), 1);
}

#[test]
fn mixed_batch_upsert_and_delete_applied_together() {
    let mut m = mem();
    m.apply_changes(&[
        change(1, "schedules", "s1", "upsert", schedule_payload("s1", "A")),
        change(2, "schedules", "s2", "upsert", schedule_payload("s2", "B")),
    ])
    .unwrap();
    m.apply_changes(&[
        change(3, "schedules", "s1", "delete", json!({"id": "s1"})),
        change(4, "schedules", "s3", "upsert", schedule_payload("s3", "C")),
    ])
    .unwrap();
    let names: Vec<String> = m
        .query("schedules")
        .unwrap()
        .iter()
        .map(|r| r["term_name"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(names, vec!["B".to_string(), "C".to_string()]);
}

// ---------------------------------------------------------------------------
// §5.1 白名单
// ---------------------------------------------------------------------------

#[test]
fn non_whitelisted_entities_are_ignored_without_error() {
    let mut m = mem();
    let batch = vec![
        change(1, "sessions", "sess1", "upsert", json!({"id": "sess1"})),
        change(2, "login_events", "le1", "upsert", json!({"id": "le1"})),
        change(3, "change_log", "9", "upsert", json!({"seq": 9})),
        change(4, "plugin_records", "pr1", "upsert", json!({"id": "pr1"})),
        change(5, "schedules", "s1", "upsert", schedule_payload("s1", "2026春")),
    ];
    m.apply_changes(&batch).unwrap(); // 不报错
    assert_eq!(m.row_count("sessions").unwrap(), 0);
    assert_eq!(m.row_count("login_events").unwrap(), 0);
    assert_eq!(m.row_count("change_log").unwrap(), 0);
    assert_eq!(m.row_count("plugin_records").unwrap(), 0);
    assert!(m.query("sessions").unwrap().is_empty());
    // 同批白名单内实体正常应用
    assert_eq!(m.row_count("schedules").unwrap(), 1);
}

// ---------------------------------------------------------------------------
// ADR-MAIN-27 复合键
// ---------------------------------------------------------------------------

#[test]
fn schedule_entry_weeks_use_composite_key_and_do_not_collide() {
    let mut m = mem();
    // 同一 entry 的多个周行共享 entityId：必须靠 payload 的 week_no 区分
    let batch = (1..=5).map(|w| week(w, "e1", w, "upsert")).collect::<Vec<_>>();
    m.apply_changes(&batch).unwrap();
    // 另一个 entry 的同名周次也不互相覆盖
    m.apply_changes(&[week(6, "e2", 1, "upsert"), week(7, "e2", 2, "upsert")])
        .unwrap();
    assert_eq!(m.row_count("schedule_entry_weeks").unwrap(), 7);

    let mut pairs: Vec<(String, i64)> = m
        .query("schedule_entry_weeks")
        .unwrap()
        .iter()
        .map(|r| (r["entry_id"].as_str().unwrap().to_string(), r["week_no"].as_i64().unwrap()))
        .collect();
    pairs.sort();
    assert_eq!(
        pairs,
        vec![
            ("e1".into(), 1),
            ("e1".into(), 2),
            ("e1".into(), 3),
            ("e1".into(), 4),
            ("e1".into(), 5),
            ("e2".into(), 1),
            ("e2".into(), 2),
        ]
    );

    // 重放同一批：行数不变
    m.apply_changes(&batch).unwrap();
    assert_eq!(m.row_count("schedule_entry_weeks").unwrap(), 7);

    // delete 只精确移除该 entry 的那一周（服务器 delete payload 带 entry_id + week_no）
    m.apply_changes(&[week(8, "e1", 3, "delete")]).unwrap();
    assert_eq!(m.row_count("schedule_entry_weeks").unwrap(), 6);
    let weeks_of_e1: Vec<i64> = m
        .query("schedule_entry_weeks")
        .unwrap()
        .iter()
        .filter(|r| r["entry_id"] == json!("e1"))
        .map(|r| r["week_no"].as_i64().unwrap())
        .collect();
    assert_eq!(weeks_of_e1, vec![1, 2, 4, 5]);
    // 其它 entry 的同名周未受牵连
    assert!(m
        .query("schedule_entry_weeks")
        .unwrap()
        .iter()
        .any(|r| r["entry_id"] == json!("e2") && r["week_no"] == json!(1)));
}

#[test]
fn other_composite_entities_key_off_entity_id() {
    // votes / proposal_electorate 的 entityId 已由服务器写成 "{proposal}:{user}" 复合形态
    let mut m = mem();
    m.apply_changes(&[
        change(1, "votes", "p1:u1", "upsert", json!({"proposal_id": "p1", "user_id": "u1", "ballot": "approve", "schema_version": 1})),
        change(2, "votes", "p1:u2", "upsert", json!({"proposal_id": "p1", "user_id": "u2", "ballot": "reject", "schema_version": 1})),
    ])
    .unwrap();
    assert_eq!(m.row_count("votes").unwrap(), 2);
}

// ---------------------------------------------------------------------------
// ADR-7 未知字段保留
// ---------------------------------------------------------------------------

#[test]
fn unknown_payload_fields_are_preserved_verbatim() {
    let mut m = mem();
    let payload = json!({
        "id": "s1",
        "term_name": "2026春",
        "schema_version": 1,
        "future_field": {"nested": [1, 2, 3]},
        "another_new_one": "hello",
    });
    m.apply_changes(&[change(1, "schedules", "s1", "upsert", payload.clone())])
        .unwrap();
    let rows = m.query("schedules").unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0], payload, "未知字段必须原样保留（镜像不裁剪 schema）");
    assert_eq!(rows[0]["future_field"]["nested"][2], json!(3));
    assert_eq!(rows[0]["schema_version"], json!(1));
}

// ---------------------------------------------------------------------------
// §5.3 失败原子性 + 游标
// ---------------------------------------------------------------------------

#[test]
fn bad_batch_rolls_back_entirely_and_cursor_does_not_move() {
    let mut m = mem();
    m.apply_changes(&[change(1, "schedules", "s1", "upsert", schedule_payload("s1", "2026春"))])
        .unwrap();
    m.set_cursor(1).unwrap();
    let before = m.query("schedules").unwrap();

    // 前两条合法、第三条缺 op —— 全批必须失败
    let bad = vec![
        change(2, "schedules", "s2", "upsert", schedule_payload("s2", "B")),
        week(3, "e1", 1, "upsert"),
        json!({"seq": 4, "entity": "schedules", "entityId": "s3", "payload": schedule_payload("s3", "C")}),
    ];
    let err = m.apply_changes(&bad).unwrap_err();
    assert!(err.contains("op"), "error should name the offending field: {err}");
    assert!(err.contains("seq=4"), "error should carry seq context: {err}");

    // 全批回滚：合法的前两条也没留下
    assert_eq!(m.query("schedules").unwrap(), before);
    assert_eq!(m.row_count("schedules").unwrap(), 1);
    assert_eq!(m.row_count("schedule_entry_weeks").unwrap(), 0);
    // 游标不动（调用方在未 Ok 的批次上不会 set_cursor）
    assert_eq!(m.cursor().unwrap(), 1);
}

#[test]
fn unknown_op_and_missing_payload_fail_the_batch() {
    let mut m = mem();
    let e1 = m
        .apply_changes(&[change(1, "schedules", "s1", "rename", schedule_payload("s1", "A"))])
        .unwrap_err();
    assert!(e1.contains("unknown op"), "{e1}");
    let e2 = m.apply_changes(&[json!({"seq": 2, "entity": "schedules", "entityId": "s1", "op": "upsert"})]).unwrap_err();
    assert!(e2.contains("payload"), "{e2}");
    assert_eq!(m.row_count("schedules").unwrap(), 0);
}

#[test]
fn cursor_moves_forward_only() {
    let mut m = mem();
    assert_eq!(m.cursor().unwrap(), 0);
    m.set_cursor(10).unwrap();
    assert_eq!(m.cursor().unwrap(), 10);
    m.set_cursor(42).unwrap();
    assert_eq!(m.cursor().unwrap(), 42);
    // 回退请求被忽略（策略见 mirror.rs 模块头），返回 Ok，游标保持高水位
    m.set_cursor(7).unwrap();
    assert_eq!(m.cursor().unwrap(), 42);
    m.set_cursor(42).unwrap();
    assert_eq!(m.cursor().unwrap(), 42);
    // 负数游标是编程错误
    assert!(m.set_cursor(-1).is_err());
}

// ---------------------------------------------------------------------------
// §5.6 重新同步
// ---------------------------------------------------------------------------

#[test]
fn reset_clears_rows_and_zeroes_cursor() {
    let mut m = mem();
    m.apply_changes(&[
        change(1, "schedules", "s1", "upsert", schedule_payload("s1", "A")),
        change(2, "reflections", "r1", "upsert", json!({"id": "r1", "schema_version": 1})),
        week(3, "e1", 1, "upsert"),
    ])
    .unwrap();
    m.set_cursor(3).unwrap();
    m.set_sync_meta("https://example.test", "aa".repeat(32).as_str(), "2026-03-01T00:00:00Z")
        .unwrap();

    m.reset().unwrap();
    assert_eq!(m.cursor().unwrap(), 0, "游标归零后下一轮 since=0 全量重拉");
    assert!(m.query("schedules").unwrap().is_empty());
    let stats = m.stats().unwrap();
    assert_eq!(stats.as_object().unwrap().values().filter(|v| **v != json!(0)).count(), 0);

    // 连接配置不属于镜像数据，重新同步不该丢掉
    let meta = m.sync_meta().unwrap();
    assert_eq!(meta["server_url"], json!("https://example.test"));
    assert_eq!(meta["cursor"], json!(0));

    // reset 后可以正常重放全量
    m.apply_changes(&[change(4, "schedules", "s1", "upsert", schedule_payload("s1", "A"))])
        .unwrap();
    assert_eq!(m.row_count("schedules").unwrap(), 1);
}

// ---------------------------------------------------------------------------
// stats / sync_meta
// ---------------------------------------------------------------------------

#[test]
fn stats_reports_every_whitelisted_entity_with_row_counts() {
    let mut m = mem();
    m.apply_changes(&[
        change(1, "users", "u1", "upsert", json!({"id": "u1", "username": "alice", "schema_version": 1})),
        change(2, "users", "u2", "upsert", json!({"id": "u2", "username": "bob", "schema_version": 1})),
        change(3, "schedules", "s1", "upsert", schedule_payload("s1", "A")),
        week(4, "e1", 1, "upsert"),
        week(5, "e1", 2, "upsert"),
    ])
    .unwrap();
    let stats = m.stats().unwrap();
    let obj = stats.as_object().unwrap();
    // 逐键可直接与 /api/v1/sync/stats 比较：白名单实体全部在场
    assert_eq!(obj.len(), sched_client::mirror::SYNC_WHITELIST.len());
    for e in sched_client::mirror::SYNC_WHITELIST {
        assert!(obj.contains_key(*e), "stats missing {e}");
    }
    assert_eq!(obj["users"], json!(2));
    assert_eq!(obj["schedules"], json!(1));
    assert_eq!(obj["schedule_entry_weeks"], json!(2));
    assert_eq!(obj["reflections"], json!(0), "空实体也报 0，便于对账");
    assert_eq!(obj["vote_events"], json!(0));
    // 白名单外实体不出现在 map 里
    assert!(!obj.contains_key("sessions"));
}

#[test]
fn stats_matches_per_entity_row_count() {
    let mut m = mem();
    m.apply_changes(&[
        change(1, "time_configs", "tc1", "upsert", json!({"id": "tc1", "schema_version": 1})),
        change(2, "time_slots", "ts1", "upsert", json!({"id": "ts1", "schema_version": 1})),
        change(3, "time_slots", "ts2", "upsert", json!({"id": "ts2", "schema_version": 1})),
    ])
    .unwrap();
    let stats = m.stats().unwrap();
    for e in ["time_configs", "time_slots"] {
        assert_eq!(stats[e], json!(m.row_count(e).unwrap()), "{e}");
    }
}

#[test]
fn sync_meta_round_trip_and_defaults() {
    let mut m = mem();
    let fresh = m.sync_meta().unwrap();
    assert_eq!(fresh["cursor"], json!(0));
    assert_eq!(fresh["last_sync_at"], Value::Null, "§4.2 last_sync_at 默认 NULL");

    m.set_cursor(17).unwrap();
    m.set_sync_meta("https://sched.example:8443", "deadbeef".repeat(4).as_str(), "2026-03-05T10:00:00Z")
        .unwrap();
    let meta = m.sync_meta().unwrap();
    assert_eq!(
        meta,
        json!({
            "cursor": 17,
            "server_url": "https://sched.example:8443",
            "last_sync_at": "2026-03-05T10:00:00Z",
            "cert_fingerprint": "deadbeefdeadbeefdeadbeefdeadbeef",
        })
    );
    // 元数据更新与游标互不干扰
    assert_eq!(m.cursor().unwrap(), 17);
}

// ---------------------------------------------------------------------------
// §5.3 崩溃安全：apply 成功才落盘、游标持久化在文件库上可恢复
// ---------------------------------------------------------------------------

#[test]
fn applied_changes_and_cursor_survive_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("data").join("mirror.db");

    {
        let mut m = Mirror::open(&path).unwrap();
        m.apply_changes(&[
            change(1, "schedules", "s1", "upsert", schedule_payload("s1", "2026春")),
            change(2, "reflections", "r1", "upsert", json!({"id": "r1", "content": "感想", "schema_version": 1})),
        ])
        .unwrap();
        m.set_cursor(2).unwrap();
        m.set_sync_meta("https://h", "ff".repeat(32).as_str(), "2026-03-01T00:00:00Z")
            .unwrap();
    }

    let mut m = Mirror::open(&path).unwrap();
    assert_eq!(m.cursor().unwrap(), 2, "已应用批次的游标必须持久化");
    assert_eq!(m.row_count("schedules").unwrap(), 1);
    assert_eq!(m.query("reflections").unwrap()[0]["content"], json!("感想"));
    assert_eq!(m.sync_meta().unwrap()["server_url"], json!("https://h"));

    // 半批崩溃语义等价于 Err 返回：重开后没有部分写入
    let before_stats = m.stats().unwrap();
    let broken = vec![
        change(3, "schedules", "s9", "upsert", schedule_payload("s9", "X")),
        json!({"seq": 4, "entity": "reflections"}),
    ];
    assert!(m.apply_changes(&broken).is_err());
    assert_eq!(m.stats().unwrap(), before_stats);
    assert_eq!(m.cursor().unwrap(), 2);
}

#[test]
fn sync_state_table_is_single_row() {
    // §4.2 CHECK(id=1)：任何其他行必须被拒绝
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mirror.db");
    let mut m = Mirror::open(&path).unwrap();
    m.set_cursor(5).unwrap();
    drop(m);

    let raw = rusqlite::Connection::open(&path).unwrap();
    let rows: i64 = raw
        .query_row("SELECT COUNT(*) FROM sync_state", [], |r| r.get(0))
        .unwrap();
    assert_eq!(rows, 1);
    assert!(raw
        .execute("INSERT INTO sync_state (id, cursor) VALUES (2, 99)", [])
        .is_err());
    // 游标只能经单行表读写
    let cursor: i64 = raw
        .query_row("SELECT cursor FROM sync_state WHERE id = 1", [], |r| r.get(0))
        .unwrap();
    assert_eq!(cursor, 5);

    // 重复 open 幂等：不重建表、不清数据
    drop(raw);
    let m2 = Mirror::open(&path).unwrap();
    assert_eq!(m2.cursor().unwrap(), 5);
}
