//! SPEC-3.0 §6.5 / §6.2 / §11.8 任务专属验收 —— core 讨论纯函数测试。
//!
//! 覆盖：权限矩阵每格、resolve_entry_date 跨月/跨年/周一对齐、
//! 循环父链/孤儿/跨课程父节点报告（不 panic）、视觉 3 层折叠与
//! "回复 @某用户"、影响矩阵 7 行各一例、软删除感想后禁止新直接回复
//! 但可回复已有消息、唯一感想 upsert、投影占位、映射候选与重新关联。

use std::collections::BTreeMap;

use sched_core::discussion::*;
use sched_core::types::*;

// ---------------------------------------------------------------------------
// 测试夹具（真实形态数据）
// ---------------------------------------------------------------------------

/// 2026-03-02 是周一（学期锚点）
const TERM: &str = "2026-03-02";
/// 第 2 周周一的一次课程发生实例
const D1: &str = "2026-03-09";
const L1: &str = "lec-algebra";
const OWNER: &str = "u-owner";

fn entry(id: &str, lid: &str, weekday: i64, s: i64, e: i64, name: &str) -> ScheduleEntry {
    ScheduleEntry {
        id: id.to_string(),
        logical_entry_id: lid.to_string(),
        schedule_id: "sch-1".to_string(),
        weekday,
        start_slot_no: s,
        end_slot_no: e,
        course_name: name.to_string(),
        teacher: Some("丘维声".to_string()),
        location: Some("一教302".to_string()),
        confidence: None,
        extras: None,
        created_at: "2026-02-20T10:00:00Z".to_string(),
        updated_at: "2026-02-20T10:00:00Z".to_string(),
        schema_version: 1,
    }
}

fn weeks(entry_id: &str, nums: &[i64]) -> Vec<ScheduleEntryWeek> {
    nums.iter()
        .map(|&n| ScheduleEntryWeek {
            entry_id: entry_id.to_string(),
            week_no: n,
            schema_version: 1,
        })
        .collect()
}

fn slot(weekday: i64, no: i64, start: &str, end: &str) -> TimeSlot {
    TimeSlot {
        id: format!("slot-{}-{}", weekday, no),
        config_id: "tc-1".to_string(),
        weekday,
        slot_no: no,
        label: format!("第{}节", no),
        start_time: start.to_string(),
        end_time: end.to_string(),
        schema_version: 1,
    }
}

fn refl(id: &str, lid: &str, date: &str, status: LinkStatus) -> Reflection {
    Reflection {
        id: id.to_string(),
        author_id: OWNER.to_string(),
        logical_entry_id: lid.to_string(),
        entry_date: date.to_string(),
        schedule_id_at_creation: "sch-1".to_string(),
        source_entry_revision_id: "rev-a1".to_string(),
        current_entry_revision_id: Some("rev-a1".to_string()),
        entry_snapshot: "{\"course_name\":\"线性代数\",\"start_slot_no\":1,\"weekday\":1}"
            .to_string(),
        link_status: status,
        content: "这周讲了矩阵初等变换，板书太快没记全。".to_string(),
        created_at: "2026-03-09T21:00:00Z".to_string(),
        updated_at: "2026-03-09T21:00:00Z".to_string(),
        deleted_at: None,
        schema_version: 1,
    }
}

fn root_msg(id: &str, author: &str, ttype: TargetType, created: &str) -> ScheduleMessage {
    let is_refl = ttype == TargetType::Reflection;
    ScheduleMessage {
        id: id.to_string(),
        schedule_id: "sch-1".to_string(),
        logical_entry_id: L1.to_string(),
        entry_date: D1.to_string(),
        author_id: author.to_string(),
        target_type: ttype,
        target_reflection_id: if is_refl {
            Some("ref-1".to_string())
        } else {
            None
        },
        parent_message_id: None,
        root_message_id: Some(id.to_string()),
        depth: 0,
        target_snapshot: None,
        link_status: LinkStatus::Active,
        content: "老师您好，请问这节课还点名吗？".to_string(),
        created_at: created.to_string(),
        deleted_at: None,
        deleted_by: None,
        schema_version: 1,
    }
}

fn reply_msg(
    id: &str,
    author: &str,
    parent: &str,
    root: &str,
    depth: i64,
    created: &str,
) -> ScheduleMessage {
    let mut m = root_msg(id, author, TargetType::Message, created);
    m.target_type = TargetType::Message;
    m.target_reflection_id = None;
    m.parent_message_id = Some(parent.to_string());
    m.root_message_id = Some(root.to_string());
    m.depth = depth;
    m.content = "收到，谢谢！".to_string();
    m
}

fn msg_on(id: &str, lid: &str, date: &str, parent: Option<&str>, depth: i64, created: &str) -> ScheduleMessage {
    let mut m = reply_msg(id, "u-carol", parent.unwrap_or(id), id, depth, created);
    m.logical_entry_id = lid.to_string();
    m.entry_date = date.to_string();
    if let Some(p) = parent {
        m.parent_message_id = Some(p.to_string());
        m.root_message_id = Some(p.to_string());
    } else {
        m.parent_message_id = None;
        m.root_message_id = Some(id.to_string());
        m.target_type = TargetType::Entry;
        m.depth = 0;
    }
    m
}

fn actor(id: &str, role: Role) -> DiscussionActor {
    DiscussionActor {
        id: id.to_string(),
        role,
    }
}

fn auth_ctx(
    actor_id: &str,
    role: Role,
    target_author: Option<&str>,
    reflection_alive: bool,
    governance_granted: bool,
) -> DiscussionAuthContext {
    DiscussionAuthContext {
        actor: actor(actor_id, role),
        owner_id: OWNER.to_string(),
        target_author_id: target_author.map(|s| s.to_string()),
        reflection_alive,
        governance_granted,
    }
}

fn names() -> BTreeMap<String, String> {
    [
        (OWNER.to_string(), "所有者小明".to_string()),
        ("u-bob".to_string(), "Bob".to_string()),
        ("u-alice".to_string(), "Alice".to_string()),
        ("u-carol".to_string(), "Carol".to_string()),
        ("u-dave".to_string(), "Dave".to_string()),
        ("u-erin".to_string(), "Erin".to_string()),
        ("u-frank".to_string(), "Frank".to_string()),
    ]
    .into_iter()
    .collect()
}

fn codes(errors: &[sched_core::validate::ValidationError]) -> Vec<(&str, &str)> {
    errors.iter().map(|e| (e.field.as_str(), e.code.as_str())).collect()
}

// ---------------------------------------------------------------------------
// 1 resolve_entry_date —— 跨月 / 跨年 / 周一对齐
// ---------------------------------------------------------------------------

#[test]
fn resolve_aligns_week1_to_monday_when_term_starts_monday() {
    // 2026-03-02 本身是周一
    assert_eq!(resolve_entry_date(TERM, 1, 1).as_deref(), Some("2026-03-02"));
    assert_eq!(resolve_entry_date(TERM, 1, 7).as_deref(), Some("2026-03-08"));
}

#[test]
fn resolve_aligns_week1_to_monday_when_term_starts_thursday() {
    // 2026-03-05 是周四，week1Start 回退到 2026-03-02 周一
    assert_eq!(resolve_entry_date("2026-03-05", 1, 1).as_deref(), Some("2026-03-02"));
    assert_eq!(resolve_entry_date("2026-03-05", 1, 4).as_deref(), Some("2026-03-05"));
}

#[test]
fn resolve_crosses_month_boundary() {
    // 第 5 周周一 = 2026-03-30，周三 = 2026-04-01
    assert_eq!(resolve_entry_date(TERM, 5, 1).as_deref(), Some("2026-03-30"));
    assert_eq!(resolve_entry_date(TERM, 5, 3).as_deref(), Some("2026-04-01"));
}

#[test]
fn resolve_crosses_year_boundary() {
    // 2025-09-01 是周一；第 19 周周三 = 2026-01-07
    assert_eq!(resolve_entry_date("2025-09-01", 19, 3).as_deref(), Some("2026-01-07"));
    // 第 18 周周三仍在旧年 = 2025-12-31
    assert_eq!(resolve_entry_date("2025-09-01", 18, 3).as_deref(), Some("2025-12-31"));
}

#[test]
fn resolve_rejects_out_of_range_week_and_weekday() {
    assert_eq!(resolve_entry_date(TERM, 0, 1), None);
    assert_eq!(resolve_entry_date(TERM, -3, 1), None);
    assert_eq!(resolve_entry_date(TERM, 1, 0), None);
    assert_eq!(resolve_entry_date(TERM, 1, 8), None);
}

#[test]
fn resolve_rejects_bad_date_text() {
    assert_eq!(resolve_entry_date("2026-3-2", 1, 1), None);
    assert_eq!(resolve_entry_date("2026-02-30", 1, 1), None);
    assert_eq!(resolve_entry_date("not-a-date", 1, 1), None);
}

// ---------------------------------------------------------------------------
// 2 validate_reflection_target
// ---------------------------------------------------------------------------

fn spec(weekday: i64, applicable: &[i64]) -> ReflectionTargetSpec {
    ReflectionTargetSpec {
        term_start_date: TERM.to_string(),
        weekday,
        applicable_weeks: applicable.to_vec(),
    }
}

#[test]
fn validate_accepts_matching_instance() {
    // D1 = 2026-03-09 是周一（weekday 1），第 2 周
    let s = spec(1, &[1, 2, 3, 4, 5, 6, 7, 8]);
    assert_eq!(validate_reflection_target(&s, D1, "矩阵变换很有收获。"), Ok(()));
    // 恰 2000 字符仍合法
    assert!(validate_reflection_target(&s, D1, &"抗".repeat(2000)).is_ok());
}

#[test]
fn validate_rejects_weekday_mismatch() {
    let s = spec(1, &[1, 2, 3]);
    // 2026-03-10 是周二，课程 weekday=1
    let errs = validate_reflection_target(&s, "2026-03-10", "不错").unwrap_err();
    assert!(codes(&errs).contains(&("entry_date", "CONSTRAINT_VIOLATION")));
}

#[test]
fn validate_rejects_week_outside_applicable_weeks() {
    let s = spec(1, &[1, 2]);
    // 2026-03-16 是第 3 周周一
    let errs = validate_reflection_target(&s, "2026-03-16", "不错").unwrap_err();
    assert!(codes(&errs).contains(&("applicable_weeks", "CONSTRAINT_VIOLATION")));
}

#[test]
fn validate_rejects_date_before_term_anchor() {
    let s = spec(1, &[1, 2]);
    // 2026-02-23 早于 week1Start 2026-03-02
    let errs = validate_reflection_target(&s, "2026-02-23", "不错").unwrap_err();
    assert!(codes(&errs).contains(&("entry_date", "CONSTRAINT_VIOLATION")));
}

#[test]
fn validate_rejects_bad_content_length() {
    let s = spec(1, &[2]);
    let errs = validate_reflection_target(&s, D1, "").unwrap_err();
    assert!(codes(&errs).contains(&("content", "OUT_OF_RANGE")));
    let errs = validate_reflection_target(&s, D1, &"a".repeat(2001)).unwrap_err();
    assert!(codes(&errs).contains(&("content", "OUT_OF_RANGE")));
}

#[test]
fn validate_rejects_invalid_entry_date_format() {
    let s = spec(1, &[2]);
    let errs = validate_reflection_target(&s, "2026/03/09", "不错").unwrap_err();
    assert!(codes(&errs).contains(&("entry_date", "INVALID_FORMAT")));
}

#[test]
fn validate_collects_all_errors_not_first_stop() {
    let s = spec(1, &[2]);
    // 星期不符 + 内容超长 → 两类错误同时报告
    let errs = validate_reflection_target(&s, "2026-03-10", &"a".repeat(2001)).unwrap_err();
    let c = codes(&errs);
    assert!(c.contains(&("entry_date", "CONSTRAINT_VIOLATION")));
    assert!(c.contains(&("content", "OUT_OF_RANGE")));
    assert_eq!(errs.len(), 2);
}

// ---------------------------------------------------------------------------
// 3 upsert_reflection_for_entry —— §4.3 不变量 2
// ---------------------------------------------------------------------------

#[test]
fn upsert_update_when_alive_reflection_same_key() {
    let existing = vec![refl("ref-1", L1, D1, LinkStatus::Active)];
    assert_eq!(
        upsert_reflection_for_entry(&existing, OWNER, L1, D1),
        UpsertReflectionDecision::Update {
            existing_id: "ref-1".to_string()
        }
    );
}

#[test]
fn upsert_create_when_previous_soft_deleted() {
    let mut gone = refl("ref-1", L1, D1, LinkStatus::Active);
    gone.deleted_at = Some("2026-03-10T08:00:00Z".to_string());
    let existing = vec![gone];
    // 删除后可重建（§6.5）
    assert_eq!(
        upsert_reflection_for_entry(&existing, OWNER, L1, D1),
        UpsertReflectionDecision::Create
    );
}

#[test]
fn upsert_create_on_different_date_or_author() {
    let existing = vec![refl("ref-1", L1, D1, LinkStatus::Active)];
    assert_eq!(
        upsert_reflection_for_entry(&existing, OWNER, L1, "2026-03-16"),
        UpsertReflectionDecision::Create
    );
    assert_eq!(
        upsert_reflection_for_entry(&existing, "u-other", L1, D1),
        UpsertReflectionDecision::Create
    );
}

// ---------------------------------------------------------------------------
// 4 authorize_discussion_action —— 权限矩阵每格一个用例
// ---------------------------------------------------------------------------

#[test]
fn matrix_view_allowed_for_everyone() {
    assert!(authorize_discussion_action(
        &auth_ctx(OWNER, Role::User, None, true, false),
        &DiscussionAction::ViewDiscussion
    ));
    assert!(authorize_discussion_action(
        &auth_ctx("u-bob", Role::User, None, true, false),
        &DiscussionAction::ViewDiscussion
    ));
}

#[test]
fn matrix_reflection_write_only_owner() {
    for action in [
        DiscussionAction::CreateReflection,
        DiscussionAction::UpdateReflection,
        DiscussionAction::DeleteReflection,
        DiscussionAction::RetargetReflection,
    ] {
        assert!(
            authorize_discussion_action(
                &auth_ctx(OWNER, Role::User, Some(OWNER), true, false),
                &action
            ),
            "owner must allow {:?}",
            action
        );
        assert!(
            !authorize_discussion_action(
                &auth_ctx("u-bob", Role::User, Some(OWNER), true, false),
                &action
            ),
            "other must deny {:?}",
            action
        );
    }
}

#[test]
fn matrix_root_message_owner_denied_other_allowed() {
    assert!(!authorize_discussion_action(
        &auth_ctx(OWNER, Role::User, None, true, false),
        &DiscussionAction::PostRootMessage
    ));
    assert!(authorize_discussion_action(
        &auth_ctx("u-bob", Role::User, None, true, false),
        &DiscussionAction::PostRootMessage
    ));
}

#[test]
fn matrix_direct_reflection_reply_owner_denied_other_allowed() {
    assert!(!authorize_discussion_action(
        &auth_ctx(OWNER, Role::User, None, true, false),
        &DiscussionAction::ReplyToReflection
    ));
    assert!(authorize_discussion_action(
        &auth_ctx("u-bob", Role::User, None, true, false),
        &DiscussionAction::ReplyToReflection
    ));
}

#[test]
fn matrix_reply_to_message_allowed_for_both() {
    assert!(authorize_discussion_action(
        &auth_ctx(OWNER, Role::User, Some("u-bob"), true, false),
        &DiscussionAction::ReplyToMessage
    ));
    assert!(authorize_discussion_action(
        &auth_ctx("u-bob", Role::User, Some(OWNER), true, false),
        &DiscussionAction::ReplyToMessage
    ));
}

#[test]
fn matrix_delete_own_message_allowed_for_both() {
    // 所有者删自己的留言
    assert!(authorize_discussion_action(
        &auth_ctx(OWNER, Role::User, Some(OWNER), true, false),
        &DiscussionAction::DeleteOwnMessage
    ));
    // 他人删自己的留言
    assert!(authorize_discussion_action(
        &auth_ctx("u-bob", Role::User, Some("u-bob"), true, false),
        &DiscussionAction::DeleteOwnMessage
    ));
    // 不能拿 DeleteOwnMessage 删别人
    assert!(!authorize_discussion_action(
        &auth_ctx("u-bob", Role::User, Some(OWNER), true, false),
        &DiscussionAction::DeleteOwnMessage
    ));
}

#[test]
fn matrix_delete_others_message_owner_governance() {
    // 所有者治理：允许
    assert!(authorize_discussion_action(
        &auth_ctx(OWNER, Role::User, Some("u-bob"), true, false),
        &DiscussionAction::DeleteOthersMessage
    ));
    // 普通他人：禁止
    assert!(!authorize_discussion_action(
        &auth_ctx("u-carol", Role::User, Some("u-bob"), true, false),
        &DiscussionAction::DeleteOthersMessage
    ));
    // 管理员按治理授权：授权后允许，未授权禁止
    assert!(authorize_discussion_action(
        &auth_ctx("u-admin", Role::Admin, Some("u-bob"), true, true),
        &DiscussionAction::DeleteOthersMessage
    ));
    assert!(!authorize_discussion_action(
        &auth_ctx("u-admin", Role::Admin, Some("u-bob"), true, false),
        &DiscussionAction::DeleteOthersMessage
    ));
    // 目标是自己的记录不走删他人路径
    assert!(!authorize_discussion_action(
        &auth_ctx(OWNER, Role::User, Some(OWNER), true, true),
        &DiscussionAction::DeleteOthersMessage
    ));
}

#[test]
fn matrix_deleted_reflection_blocks_new_direct_reply_but_message_reply_open() {
    // §6.5：软删除感想后禁止新增对该感想的直接回复
    assert!(!authorize_discussion_action(
        &auth_ctx("u-bob", Role::User, None, false, false),
        &DiscussionAction::ReplyToReflection
    ));
    // 但可回复已有消息（感想回复线程中的既有消息）
    assert!(authorize_discussion_action(
        &auth_ctx("u-bob", Role::User, Some("u-carol"), false, false),
        &DiscussionAction::ReplyToMessage
    ));
}

// ---------------------------------------------------------------------------
// 5 build_message_threads —— 排序 + 结构问题报告
// ---------------------------------------------------------------------------

#[test]
fn threads_sorted_by_activity_desc_and_inside_by_created_id() {
    let mut r1 = root_msg("msg-r1", "u-bob", TargetType::Entry, "2026-03-09T10:00:00Z");
    r1.content = "请问这节课用哪本教材？".to_string();
    let a = reply_msg("msg-a", "u-alice", "msg-r1", "msg-r1", 1, "2026-03-09T11:00:00Z");
    let b = reply_msg("msg-b", "u-carol", "msg-a", "msg-r1", 2, "2026-03-09T13:00:00Z");
    let r2 = root_msg("msg-r2", "u-dave", TargetType::Reflection, "2026-03-09T12:00:00Z");
    let msgs = vec![r1, a, b, r2];
    let built = build_message_threads(&msgs);
    assert!(built.issues.is_empty());
    assert_eq!(built.threads.len(), 2);
    // 根线程按最新活动倒序：r1 线程活动到 13:00，r2 只到 12:00
    assert_eq!(built.threads[0].root.id, "msg-r1");
    assert_eq!(built.threads[0].last_activity_at, "2026-03-09T13:00:00Z");
    assert_eq!(built.threads[1].root.id, "msg-r2");
    // 线程内 (created_at, id) 正序：r1 → a → b 结构保留 depth
    assert_eq!(built.threads[0].replies[0].message.id, "msg-a");
    assert_eq!(built.threads[0].replies[0].children[0].message.id, "msg-b");
    assert_eq!(built.threads[0].replies[0].children[0].message.depth, 2);
}

#[test]
fn threads_report_cycle_without_panic() {
    // m1 ↔ m2 互为父（同实例）：循环父链
    let m1 = msg_on("m1", L1, D1, Some("m2"), 1, "2026-03-09T10:00:00Z");
    let m2 = msg_on("m2", L1, D1, Some("m1"), 1, "2026-03-09T11:00:00Z");
    let built = build_message_threads(&[m1, m2]);
    assert!(built.threads.is_empty());
    match &built.issues[..] {
        [ThreadIssue::Cycle { message_ids }] => {
            assert_eq!(message_ids, &vec!["m1".to_string(), "m2".to_string()]);
        }
        other => panic!("expected single cycle issue, got {:?}", other),
    }
}

#[test]
fn threads_report_self_parent_cycle() {
    let m = msg_on("m-self", L1, D1, Some("m-self"), 1, "2026-03-09T10:00:00Z");
    let built = build_message_threads(&[m]);
    assert!(built.threads.is_empty());
    assert!(matches!(
        &built.issues[..],
        [ThreadIssue::Cycle { message_ids } ] if message_ids == &vec!["m-self".to_string()]
    ));
}

#[test]
fn threads_report_orphan_without_panic() {
    let root = root_msg("msg-r1", "u-bob", TargetType::Entry, "2026-03-09T10:00:00Z");
    let orphan = msg_on("msg-x", L1, D1, Some("no-such-parent"), 1, "2026-03-09T11:00:00Z");
    let built = build_message_threads(&[root, orphan]);
    assert_eq!(built.threads.len(), 1);
    assert_eq!(built.threads[0].root.id, "msg-r1");
    assert!(built.issues.contains(&ThreadIssue::OrphanParentMissing {
        message_id: "msg-x".to_string(),
        missing_parent_message_id: "no-such-parent".to_string(),
    }));
}

#[test]
fn threads_report_cross_entry_parent_without_panic() {
    // 父在 (L1, D1)，子声称父但自己在另一日期 → 跨日期父节点（§4.3 不变量 3）
    let parent = root_msg("msg-r1", "u-bob", TargetType::Entry, "2026-03-09T10:00:00Z");
    let child = msg_on("msg-x", L1, "2026-03-16", Some("msg-r1"), 1, "2026-03-09T11:00:00Z");
    let built = build_message_threads(&[parent, child]);
    assert_eq!(built.threads.len(), 1);
    assert!(built.threads[0].replies.is_empty());
    assert!(built.issues.contains(&ThreadIssue::CrossEntryParent {
        message_id: "msg-x".to_string(),
        parent_message_id: "msg-r1".to_string(),
    }));
}

#[test]
fn threads_report_cross_logical_entry_parent() {
    let parent = root_msg("msg-r1", "u-bob", TargetType::Entry, "2026-03-09T10:00:00Z");
    let child = msg_on("msg-y", "lec-english", D1, Some("msg-r1"), 1, "2026-03-09T11:00:00Z");
    let built = build_message_threads(&[parent, child]);
    assert!(built.issues.contains(&ThreadIssue::CrossEntryParent {
        message_id: "msg-y".to_string(),
        parent_message_id: "msg-r1".to_string(),
    }));
}

// ---------------------------------------------------------------------------
// 6 project_message_for_viewer —— 软删除投影
// ---------------------------------------------------------------------------

#[test]
fn projection_replaces_deleted_body_keeps_structure() {
    let root = root_msg("msg-r1", "u-bob", TargetType::Entry, "2026-03-09T10:00:00Z");
    let mut a = reply_msg("msg-a", "u-alice", "msg-r1", "msg-r1", 1, "2026-03-09T11:00:00Z");
    a.deleted_at = Some("2026-03-09T15:00:00Z".to_string());
    a.deleted_by = Some(OWNER.to_string());
    let b = reply_msg("msg-b", "u-carol", "msg-a", "msg-r1", 2, "2026-03-09T12:00:00Z");

    // 线程结构保留：b 仍挂在已删除的 a 之下，可查看与回复
    let built = build_message_threads(&[root, a.clone(), b]);
    assert_eq!(built.threads.len(), 1);
    assert_eq!(built.threads[0].replies[0].message.id, "msg-a");
    assert_eq!(built.threads[0].replies[0].children[0].message.id, "msg-b");

    let pa = project_message_for_viewer(&a);
    assert_eq!(pa.content_display, DELETED_MESSAGE_TEXT);
    assert_eq!(pa.content_display, "该留言已删除");
    assert!(pa.is_deleted);
    assert_eq!(pa.parent_message_id.as_deref(), Some("msg-r1"));
    assert_eq!(pa.depth, 1);
    assert_eq!(pa.author_id, "u-alice");
}

#[test]
fn projection_keeps_alive_content() {
    let root = root_msg("msg-r1", "u-bob", TargetType::Entry, "2026-03-09T10:00:00Z");
    let p = project_message_for_viewer(&root);
    assert!(!p.is_deleted);
    assert_eq!(p.content_display, root.content);
}

// ---------------------------------------------------------------------------
// 7 build_discussion_view_model —— 双板块 + 视觉 3 层折叠
// ---------------------------------------------------------------------------

fn deep_chain() -> Vec<ScheduleMessage> {
    // depth 0..=5 的父子链，作者各不相同
    let n0 = root_msg("n0", "u-bob", TargetType::Entry, "2026-03-09T01:00:00Z");
    let n1 = reply_msg("n1", "u-alice", "n0", "n0", 1, "2026-03-09T02:00:00Z");
    let n2 = reply_msg("n2", "u-bob", "n1", "n0", 2, "2026-03-09T03:00:00Z");
    let n3 = reply_msg("n3", "u-carol", "n2", "n0", 3, "2026-03-09T04:00:00Z");
    let n4 = reply_msg("n4", "u-dave", "n3", "n0", 4, "2026-03-09T05:00:00Z");
    let n5 = reply_msg("n5", "u-erin", "n4", "n0", 5, "2026-03-09T06:00:00Z");
    vec![n0, n1, n2, n3, n4, n5]
}

#[test]
fn view_model_two_sections_separated() {
    // 感想区 = 所有者唯一感想；感想回复只进留言区（双板块分离）
    let r = refl("ref-1", L1, D1, LinkStatus::Active);
    let direct_reply = root_msg("msg-rr", "u-bob", TargetType::Reflection, "2026-03-09T10:00:00Z");
    let follow_up = reply_msg("msg-fu", "u-alice", "msg-rr", "msg-rr", 1, "2026-03-09T11:00:00Z");
    let plain_root = root_msg("msg-pr", "u-carol", TargetType::Entry, "2026-03-09T12:00:00Z");
    let built = build_message_threads(&[direct_reply, follow_up, plain_root]);
    let vm = build_discussion_view_model(&DiscussionViewInput {
        reflection: Some(r.clone()),
        current_snapshot: Some("{\"course_name\":\"线性代数\"}".to_string()),
        threads: built.threads,
        display_names: names(),
    });
    let section = vm.reflection_section.expect("owner reflection section");
    assert_eq!(section.reflection_id, "ref-1");
    assert_eq!(section.content, r.content);
    assert_eq!(section.link_status, LinkStatus::Active);
    assert_eq!(section.author_display_name, "所有者小明");
    // 感想正文不出现在留言区任何节点（不混合时间流）
    for t in &vm.threads {
        for n in &t.nodes {
            assert_ne!(n.content_display, r.content);
        }
    }
    assert_eq!(vm.threads.len(), 2);
}

#[test]
fn view_model_visual_three_level_cap() {
    let built = build_message_threads(&deep_chain());
    assert!(built.issues.is_empty());
    let vm = build_discussion_view_model(&DiscussionViewInput {
        reflection: None,
        current_snapshot: None,
        threads: built.threads,
        display_names: names(),
    });
    let nodes = &vm.threads[0].nodes;
    // 扁平按时间序
    let ids: Vec<&str> = nodes.iter().map(|n| n.message_id.as_str()).collect();
    assert_eq!(ids, vec!["n0", "n1", "n2", "n3", "n4", "n5"]);
    // depth 0..3 正常缩进
    for (i, n) in nodes.iter().take(4).enumerate() {
        assert_eq!(n.depth, i as i64);
        assert_eq!(n.visual_depth, i as i64);
        assert!(!n.flattened);
        assert_eq!(n.reply_to_display_name, None);
    }
    // depth 4/5：视觉停在 3 层、扁平、显示"回复 @父作者"
    let n4 = &nodes[4];
    assert_eq!(n4.depth, 4);
    assert_eq!(n4.visual_depth, MAX_VISUAL_DEPTH);
    assert!(n4.flattened);
    assert_eq!(n4.reply_to_display_name.as_deref(), Some("Carol")); // 父 n3 作者
    assert_eq!(n4.reply_label().as_deref(), Some("回复 @Carol"));
    let n5 = &nodes[5];
    assert_eq!(n5.depth, 5);
    assert_eq!(n5.visual_depth, MAX_VISUAL_DEPTH);
    assert!(n5.flattened);
    assert_eq!(n5.reply_to_display_name.as_deref(), Some("Dave")); // 父 n4 作者
}

#[test]
fn view_model_deleted_reflection_marks_replies_and_section_empty() {
    // 感想已软删除 → 感想区空；既有感想回复线程保留并标注"原感想已删除"
    let mut r = refl("ref-1", L1, D1, LinkStatus::Active);
    r.deleted_at = Some("2026-03-10T09:00:00Z".to_string());
    let direct_reply = root_msg("msg-rr", "u-bob", TargetType::Reflection, "2026-03-09T10:00:00Z");
    let built = build_message_threads(&[direct_reply]);
    let vm = build_discussion_view_model(&DiscussionViewInput {
        reflection: None, // 调用方过滤：未删除感想不存在
        current_snapshot: None,
        threads: built.threads,
        display_names: names(),
    });
    assert!(vm.reflection_section.is_none());
    let node = &vm.threads[0].nodes[0];
    assert_eq!(
        node.reflection_deleted_note.as_deref(),
        Some(DELETED_REFLECTION_NOTE_TEXT)
    );
    assert_eq!(node.reflection_deleted_note.as_deref(), Some("原感想已删除"));
    // 普通根留言不受标注影响
    let plain = root_msg("msg-pr", "u-carol", TargetType::Entry, "2026-03-09T12:00:00Z");
    let built2 = build_message_threads(&[plain]);
    let vm2 = build_discussion_view_model(&DiscussionViewInput {
        reflection: None,
        current_snapshot: None,
        threads: built2.threads,
        display_names: names(),
    });
    assert_eq!(vm2.threads[0].nodes[0].reflection_deleted_note, None);
    let _ = r;
}

#[test]
fn view_model_projects_deleted_message_body() {
    let root = root_msg("msg-r1", "u-bob", TargetType::Entry, "2026-03-09T10:00:00Z");
    let mut a = reply_msg("msg-a", "u-alice", "msg-r1", "msg-r1", 1, "2026-03-09T11:00:00Z");
    a.deleted_at = Some("2026-03-09T15:00:00Z".to_string());
    let built = build_message_threads(&[root, a]);
    let vm = build_discussion_view_model(&DiscussionViewInput {
        reflection: None,
        current_snapshot: None,
        threads: built.threads,
        display_names: names(),
    });
    let node = vm
        .threads[0]
        .nodes
        .iter()
        .find(|n| n.message_id == "msg-a")
        .expect("deleted node stays visible");
    assert_eq!(node.content_display, "该留言已删除");
    assert!(node.is_deleted);
    assert_eq!(node.author_display_name, "Alice");
}

// ---------------------------------------------------------------------------
// 8/9 analyze_discussion_impact + propose_entry_mappings —— §6.2 影响矩阵 7 行
// ---------------------------------------------------------------------------

fn direct_candidate(lid_old: &str, lid_new: &str, ambiguous: bool) -> EntryMappingCandidate {
    EntryMappingCandidate {
        old_logical_entry_id: lid_old.to_string(),
        new_logical_entry_id: Some(lid_new.to_string()),
        confidence: if ambiguous { 0.9 } else { 1.0 },
        ambiguous,
    }
}

fn base_slots() -> Vec<TimeSlot> {
    vec![
        slot(1, 1, "08:00", "08:45"),
        slot(1, 2, "08:55", "09:40"),
        slot(1, 3, "10:00", "10:45"),
        slot(1, 4, "10:55", "11:40"),
    ]
}

fn impact_input(
    new_entries: Vec<ScheduleEntry>,
    new_weeks: Vec<ScheduleEntryWeek>,
    mappings: Vec<EntryMappingCandidate>,
    new_slots: Vec<TimeSlot>,
) -> ImpactAnalysisInput {
    ImpactAnalysisInput {
        term_start_date: TERM.to_string(),
        reflections: vec![refl("ref-1", L1, D1, LinkStatus::Active)],
        old_entries: vec![entry("rev-a1", L1, 1, 1, 2, "线性代数")],
        old_weeks: weeks("rev-a1", &[1, 2, 3, 4, 5, 6, 7, 8]),
        new_entries,
        new_weeks,
        old_time_slots: base_slots(),
        new_time_slots: new_slots,
        mappings,
    }
}

#[test]
fn impact_row1_field_content_change_is_source_changed() {
    // 改课程名/教师/地点，日期与逻辑身份不变 → SOURCE_CHANGED 保留快照
    let mut ne = entry("rev-b1", L1, 1, 1, 2, "线性代数（改）");
    ne.location = Some("三教101".to_string());
    let report = analyze_discussion_impact(&impact_input(
        vec![ne],
        weeks("rev-b1", &[1, 2, 3, 4, 5, 6, 7, 8]),
        vec![direct_candidate(L1, L1, false)],
        base_slots(),
    ));
    assert_eq!(report.source_changed.len(), 1);
    let item = &report.source_changed[0];
    assert_eq!(item.resulting_link_status, LinkStatus::SourceChanged);
    assert_eq!(
        item.reason,
        ImpactReason::SourceFieldChanged {
            fields: vec!["course_name".to_string(), "location".to_string()]
        }
    );
    assert_eq!(item.resulting_current_revision_id.as_deref(), Some("rev-b1"));
    assert!(!report.blocks_auto_publish());
}

#[test]
fn impact_row2_slot_time_shift_same_day_is_source_changed() {
    // 同日调节次/起止时间 → SOURCE_CHANGED，展示新旧时间
    let ne = entry("rev-b1", L1, 1, 3, 4, "线性代数");
    let report = analyze_discussion_impact(&impact_input(
        vec![ne],
        weeks("rev-b1", &[1, 2, 3, 4, 5, 6, 7, 8]),
        vec![direct_candidate(L1, L1, false)],
        base_slots(),
    ));
    assert_eq!(report.source_changed.len(), 1);
    assert_eq!(
        report.source_changed[0].reason,
        ImpactReason::SourceFieldChanged {
            fields: vec!["slot_no".to_string()]
        }
    );
    assert_eq!(report.source_changed[0].resulting_link_status, LinkStatus::SourceChanged);
}

#[test]
fn impact_row3_move_to_other_date_detaches_without_following() {
    // 移动到其他日期 → 原日期感想 DETACHED，不自动跟随
    let ne = entry("rev-b1", L1, 2, 1, 2, "线性代数");
    let report = analyze_discussion_impact(&impact_input(
        vec![ne],
        weeks("rev-b1", &[1, 2, 3, 4, 5, 6, 7, 8]),
        vec![direct_candidate(L1, L1, false)],
        base_slots(),
    ));
    assert_eq!(report.detached.len(), 1);
    let item = &report.detached[0];
    assert_eq!(item.reason, ImpactReason::MovedToOtherDate);
    assert_eq!(item.resulting_link_status, LinkStatus::Detached);
    // 不自动转移：引用未指向新日期的修订
    assert_eq!(item.resulting_current_revision_id, None);
}

#[test]
fn impact_row4_entry_removed_or_week_removed_detaches_and_clears_reference() {
    // 删除课程 → DETACHED，当前修订引用置空
    let report = analyze_discussion_impact(&impact_input(
        vec![],
        vec![],
        vec![],
        base_slots(),
    ));
    assert_eq!(report.detached.len(), 1);
    let item = &report.detached[0];
    assert_eq!(item.reason, ImpactReason::EntryDeleted);
    assert_eq!(item.resulting_current_revision_id, None);
    assert_eq!(item.new_logical_entry_id, None);

    // 移除目标日期教学周（第 2 周被取消）→ DETACHED
    let ne = entry("rev-b1", L1, 1, 1, 2, "线性代数");
    let report2 = analyze_discussion_impact(&impact_input(
        vec![ne],
        weeks("rev-b1", &[1, 3, 5, 7]),
        vec![direct_candidate(L1, L1, false)],
        base_slots(),
    ));
    assert_eq!(report2.detached.len(), 1);
    assert_eq!(report2.detached[0].reason, ImpactReason::WeekRemoved);
    assert_eq!(report2.detached[0].resulting_current_revision_id, None);
}

#[test]
fn impact_row5_clock_config_only_change_is_source_changed() {
    // 仅时间配置调整导致钟点变化 → SOURCE_CHANGED
    let ne = entry("rev-b1", L1, 1, 1, 2, "线性代数");
    let new_slots = vec![
        slot(1, 1, "08:30", "09:15"),
        slot(1, 2, "09:25", "10:10"),
        slot(1, 3, "10:00", "10:45"),
        slot(1, 4, "10:55", "11:40"),
    ];
    let report = analyze_discussion_impact(&impact_input(
        vec![ne],
        weeks("rev-b1", &[1, 2, 3, 4, 5, 6, 7, 8]),
        vec![direct_candidate(L1, L1, false)],
        new_slots,
    ));
    assert_eq!(report.source_changed.len(), 1);
    assert_eq!(report.source_changed[0].reason, ImpactReason::ClockTimesChanged);
    assert_eq!(report.source_changed[0].resulting_link_status, LinkStatus::SourceChanged);
}

#[test]
fn impact_row6_ambiguous_split_merges_block_auto_publish() {
    // 拆分/合并/映射不确定 → 提示影响，未显式重新关联则 DETACHED
    let a = entry("rev-b1", "lec-alg-a", 1, 1, 2, "线性代数A");
    let b = entry("rev-b2", "lec-alg-b", 1, 1, 2, "线性代数B");
    let report = analyze_discussion_impact(&impact_input(
        vec![a, b],
        [weeks("rev-b1", &[1, 2, 3, 4]), weeks("rev-b2", &[5, 6, 7, 8])].concat(),
        vec![
            direct_candidate(L1, "lec-alg-a", true),
            direct_candidate(L1, "lec-alg-b", true),
        ],
        base_slots(),
    ));
    assert!(report.unchanged.is_empty());
    assert!(report.source_changed.is_empty());
    assert!(report.detached.is_empty());
    assert_eq!(report.ambiguous_mappings.len(), 1);
    let item = &report.ambiguous_mappings[0];
    assert_eq!(item.reason, ImpactReason::AmbiguousMapping);
    assert_eq!(item.resulting_link_status, LinkStatus::Detached);
    assert!(report.blocks_auto_publish()); // 上层据此阻断自动发布
}

#[test]
fn impact_row7_unrelated_new_course_leaves_reflection_unchanged() {
    // 新增无关课程 → 不影响既有感想
    let same = entry("rev-b1", L1, 1, 1, 2, "线性代数");
    let unrelated = entry("rev-b2", "lec-art", 4, 5, 6, "美术鉴赏");
    let report = analyze_discussion_impact(&impact_input(
        vec![same, unrelated],
        [weeks("rev-b1", &[1, 2, 3, 4, 5, 6, 7, 8]), weeks("rev-b2", &[1, 2])].concat(),
        vec![direct_candidate(L1, L1, false)],
        base_slots(),
    ));
    assert_eq!(report.unchanged.len(), 1);
    assert_eq!(report.unchanged[0].reason, ImpactReason::NoChange);
    assert_eq!(report.unchanged[0].resulting_link_status, LinkStatus::Active);
    assert!(report.detached.is_empty());
    assert!(report.ambiguous_mappings.is_empty());
}

#[test]
fn propose_direct_mapping_for_same_logical_id() {
    let old = vec![entry("rev-a1", L1, 1, 1, 2, "线性代数")];
    let new = vec![entry("rev-b1", L1, 2, 3, 4, "近世代数")];
    let cands = propose_entry_mappings(&old, &new);
    assert_eq!(
        cands,
        vec![EntryMappingCandidate {
            old_logical_entry_id: L1.to_string(),
            new_logical_entry_id: Some(L1.to_string()),
            confidence: 1.0,
            ambiguous: false,
        }]
    );
}

#[test]
fn propose_high_similarity_single_candidate_is_confident() {
    let old = vec![entry("rev-a1", "lec-old", 1, 1, 2, "线性代数(1)")];
    let new = vec![entry("rev-b1", "lec-new", 1, 1, 2, "线性代数(2)")];
    let cands = propose_entry_mappings(&old, &new);
    assert_eq!(cands.len(), 1);
    assert!(!cands[0].ambiguous);
    assert_eq!(cands[0].new_logical_entry_id.as_deref(), Some("lec-new"));
    assert!(cands[0].confidence >= CONFIDENT_SCORE_FOR_TEST);
}

const CONFIDENT_SCORE_FOR_TEST: f64 = 0.6;

#[test]
fn propose_split_like_candidates_are_ambiguous() {
    // 一门旧课对应两门相似新课（拆分形态）→ 全部标 ambiguous，不自动决定
    let old = vec![entry("rev-a1", "lec-old", 1, 1, 2, "高等数学")];
    let new = vec![
        entry("rev-b1", "lec-a", 1, 1, 2, "高等数学A"),
        entry("rev-b2", "lec-b", 1, 1, 2, "高等数学B"),
    ];
    let cands = propose_entry_mappings(&old, &new);
    assert_eq!(cands.len(), 2);
    assert!(cands.iter().all(|c| c.ambiguous));
    assert_eq!(cands[0].new_logical_entry_id.as_deref(), Some("lec-a"));
    assert_eq!(cands[1].new_logical_entry_id.as_deref(), Some("lec-b"));
}

#[test]
fn propose_no_candidate_without_evidence() {
    // 完全不同课程 → 不产出候选（分析层按未延续 DETACHED 处理）
    let old = vec![entry("rev-a1", "lec-pe", 5, 7, 8, "体育")];
    let new = vec![entry("rev-b1", "lec-art", 2, 1, 2, "美术鉴赏")];
    let cands = propose_entry_mappings(&old, &new);
    assert!(cands.is_empty());
}

// ---------------------------------------------------------------------------
// 10 retarget_reflection —— 显式重新关联
// ---------------------------------------------------------------------------

#[test]
fn retarget_sets_active_and_keeps_history_snapshot() {
    let mut r = refl("ref-1", L1, D1, LinkStatus::Detached);
    r.current_entry_revision_id = None;
    let after =
        retarget_reflection(&r, "lec-algebra-new", "2026-03-16", "2026-03-10T12:00:00Z")
            .expect("valid date");
    assert_eq!(after.logical_entry_id, "lec-algebra-new");
    assert_eq!(after.entry_date, "2026-03-16");
    assert_eq!(after.link_status, LinkStatus::Active);
    assert_eq!(after.updated_at, "2026-03-10T12:00:00Z");
    // 历史保留：创建来源与快照不动（§4.3 不变量 6）
    assert_eq!(after.source_entry_revision_id, "rev-a1");
    assert_eq!(after.schedule_id_at_creation, "sch-1");
    assert_eq!(after.entry_snapshot, r.entry_snapshot);
    assert_eq!(after.id, r.id);
}

#[test]
fn retarget_rejects_invalid_date_without_change() {
    let r = refl("ref-1", L1, D1, LinkStatus::Detached);
    assert_eq!(retarget_reflection(&r, "lec-x", "2026-13-99", "2026-03-10T12:00:00Z"), None);
    assert_eq!(retarget_reflection(&r, "lec-x", "bad", "2026-03-10T12:00:00Z"), None);
}

#[test]
fn retarget_is_owner_only_action() {
    // 授权由矩阵把关：仅所有者可重新关联（§6.5）
    assert!(authorize_discussion_action(
        &auth_ctx(OWNER, Role::User, None, true, false),
        &DiscussionAction::RetargetReflection
    ));
    assert!(!authorize_discussion_action(
        &auth_ctx("u-bob", Role::Admin, None, true, true),
        &DiscussionAction::RetargetReflection
    ));
}

// ---------------------------------------------------------------------------
// 全链路：软删除感想 → 禁新直接回复但可回复已有消息 → 重新关联解锁
// ---------------------------------------------------------------------------

#[test]
fn flow_deleted_reflection_then_retarget_re_enables() {
    let mut r = refl("ref-1", L1, D1, LinkStatus::Active);
    r.deleted_at = Some("2026-03-10T09:00:00Z".to_string());
    // 感想删除后：新直接回复被拒
    assert!(!authorize_discussion_action(
        &auth_ctx("u-bob", Role::User, None, false, false),
        &DiscussionAction::ReplyToReflection
    ));
    // 既有感想回复线程中的消息仍可被回复
    assert!(authorize_discussion_action(
        &auth_ctx("u-bob", Role::User, Some("u-bob"), false, false),
        &DiscussionAction::ReplyToMessage
    ));
    // 重建唯一感想：软删除记录不参与唯一性
    assert_eq!(
        upsert_reflection_for_entry(&[r.clone()], OWNER, L1, D1),
        UpsertReflectionDecision::Create
    );
    // 重新关联（DETACHED 修复路径）：仅所有者，状态归 Active
    let detached = refl("ref-2", L1, D1, LinkStatus::Detached);
    let fixed = retarget_reflection(&detached, L1, D1, "2026-03-11T10:00:00Z").unwrap();
    assert_eq!(fixed.link_status, LinkStatus::Active);
}
