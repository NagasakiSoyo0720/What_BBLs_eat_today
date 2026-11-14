//! SPEC-3.0 §11.7/§11.12 —— time 模块纯函数测试（阶段一 子B）。
//!
//! 覆盖：parse_hhmm 边界、validate_time_config 全错误类别、
//! resolve_entry_interval / calculate_durations 换算与时长（含课间）、
//! clone_time_config 版本复制。测试数据使用真实形态。

use sched_core::time::{
    calculate_durations, clone_time_config, parse_hhmm, resolve_entry_interval,
    validate_time_config, Durations, EntryInterval,
};
use sched_core::types::{ScheduleEntry, TimeConfig, TimeSlot};
use sched_core::validate::ValidationError;

// ---------------------------------------------------------------------------
// 构造助手（真实形态数据）
// ---------------------------------------------------------------------------

fn slot(config_id: &str, weekday: i64, slot_no: i64, label: &str, start: &str, end: &str) -> TimeSlot {
    TimeSlot {
        id: format!("slot-{}-{}", weekday, slot_no),
        config_id: config_id.to_string(),
        weekday,
        slot_no,
        label: label.to_string(),
        start_time: start.to_string(),
        end_time: end.to_string(),
        schema_version: 1,
    }
}

fn entry(weekday: i64, start_slot_no: i64, end_slot_no: i64) -> ScheduleEntry {
    ScheduleEntry {
        id: "e-1".to_string(),
        logical_entry_id: "le-1".to_string(),
        schedule_id: "sch-1".to_string(),
        weekday,
        start_slot_no,
        end_slot_no,
        course_name: "高等数学".to_string(),
        teacher: Some("张明理".to_string()),
        location: Some("教一-305".to_string()),
        confidence: None,
        extras: None,
        created_at: "2026-09-01T00:00:00Z".to_string(),
        updated_at: "2026-09-01T00:00:00Z".to_string(),
        schema_version: 1,
    }
}

/// 周一至周五常规三天：每天 3 节，08:00-08:45 / 09:00-09:45 / 10:00-10:45，
/// 课间休息（08:45-09:00、09:45-10:00）不建为节次。
fn weekday_slots(config_id: &str) -> Vec<TimeSlot> {
    let mut v = Vec::new();
    for w in 1..=5 {
        v.push(slot(config_id, w, 1, "第1节", "08:00", "08:45"));
        v.push(slot(config_id, w, 2, "第2节", "09:00", "09:45"));
        v.push(slot(config_id, w, 3, "第3节", "10:00", "10:45"));
    }
    v
}

fn codes(errors: &[ValidationError], field: &str) -> Vec<String> {
    errors
        .iter()
        .filter(|e| e.field == field)
        .map(|e| e.code.clone())
        .collect()
}

fn has_message_containing(errors: &[ValidationError], needle: &str) -> bool {
    errors.iter().any(|e| e.message.contains(needle))
}

// ---------------------------------------------------------------------------
// parse_hhmm 边界
// ---------------------------------------------------------------------------

#[test]
fn parse_hhmm_boundaries() {
    assert_eq!(parse_hhmm("00:00"), Some(0));
    assert_eq!(parse_hhmm("23:59"), Some(1439));
    assert_eq!(parse_hhmm("08:15"), Some(495));
    assert_eq!(parse_hhmm("12:00"), Some(720));
}

#[test]
fn parse_hhmm_rejects_invalid() {
    // 单位数小时（未零填充）
    assert_eq!(parse_hhmm("9:00"), None);
    assert_eq!(parse_hhmm("8:5"), None);
    // 越界
    assert_eq!(parse_hhmm("24:00"), None);
    assert_eq!(parse_hhmm("08:60"), None);
    // 形状非法
    assert_eq!(parse_hhmm(""), None);
    assert_eq!(parse_hhmm("0815"), None);
    assert_eq!(parse_hhmm("08:15:30"), None);
    assert_eq!(parse_hhmm("ab:cd"), None);
    assert_eq!(parse_hhmm(" 8:15"), None);
    assert_eq!(parse_hhmm("-1:00"), None);
}

// ---------------------------------------------------------------------------
// validate_time_config —— 合法配置
// ---------------------------------------------------------------------------

#[test]
fn validate_accepts_wellformed_config() {
    assert!(validate_time_config(&weekday_slots("cfg-1")).is_empty());
}

#[test]
fn validate_allows_touching_endpoints() {
    // 首尾相接合法：第2节 start == 第1节 end
    let slots = vec![
        slot("cfg-1", 1, 1, "第1节", "08:00", "09:00"),
        slot("cfg-1", 1, 2, "第2节", "09:00", "10:00"),
    ];
    assert!(validate_time_config(&slots).is_empty());
}

// ---------------------------------------------------------------------------
// validate_time_config —— 全错误类别
// ---------------------------------------------------------------------------

#[test]
fn validate_rejects_empty_input() {
    let errors = validate_time_config(&[]);
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0].field, "$record");
    assert_eq!(errors[0].code, "CONSTRAINT_VIOLATION");
}

#[test]
fn validate_rejects_end_not_after_start() {
    // end < start（不得跨日/倒置）与 end == start 均非法
    let slots = vec![
        slot("cfg-1", 1, 1, "第1节", "22:00", "07:30"),
        slot("cfg-1", 2, 1, "第1节", "08:00", "08:00"),
    ];
    let errors = validate_time_config(&slots);
    assert_eq!(codes(&errors, "end_time"), ["CONSTRAINT_VIOLATION", "CONSTRAINT_VIOLATION"]);
    assert!(has_message_containing(&errors, "no cross-midnight"));
}

#[test]
fn validate_rejects_slot_no_gap() {
    // 序号断档：1,2,4
    let slots = vec![
        slot("cfg-1", 1, 1, "第1节", "08:00", "08:45"),
        slot("cfg-1", 1, 2, "第2节", "09:00", "09:45"),
        slot("cfg-1", 1, 4, "第4节", "10:00", "10:45"),
    ];
    let errors = validate_time_config(&slots);
    assert_eq!(codes(&errors, "slot_no"), ["CONSTRAINT_VIOLATION"]);
    assert!(has_message_containing(&errors, "continuously from 1"));
}

#[test]
fn validate_rejects_slot_no_not_starting_at_one() {
    let slots = vec![
        slot("cfg-1", 1, 2, "第2节", "08:00", "08:45"),
        slot("cfg-1", 1, 3, "第3节", "09:00", "09:45"),
    ];
    let errors = validate_time_config(&slots);
    assert_eq!(codes(&errors, "slot_no"), ["CONSTRAINT_VIOLATION"]);
}

#[test]
fn validate_rejects_duplicate_slot_no() {
    let slots = vec![
        slot("cfg-1", 1, 1, "第1节", "08:00", "08:45"),
        slot("cfg-1", 1, 1, "第2节", "09:00", "09:45"),
    ];
    let errors = validate_time_config(&slots);
    assert!(has_message_containing(&errors, "duplicate slot_no 1"));
    assert_eq!(codes(&errors, "slot_no").len(), 1);
}

#[test]
fn validate_rejects_duplicate_label() {
    let slots = vec![
        slot("cfg-1", 1, 1, "上午", "08:00", "08:45"),
        slot("cfg-1", 1, 2, "上午", "09:00", "09:45"),
    ];
    let errors = validate_time_config(&slots);
    assert_eq!(codes(&errors, "label"), ["CONSTRAINT_VIOLATION"]);
    assert!(has_message_containing(&errors, "duplicate label '上午'"));
}

#[test]
fn validate_rejects_overlapping_slots() {
    // 08:30-09:30 与 09:00-09:45 重叠（非首尾相接）
    let slots = vec![
        slot("cfg-1", 1, 1, "第1节", "08:30", "09:30"),
        slot("cfg-1", 1, 2, "第2节", "09:00", "09:45"),
    ];
    let errors = validate_time_config(&slots);
    assert_eq!(codes(&errors, "start_time"), ["CONSTRAINT_VIOLATION"]);
    assert!(has_message_containing(&errors, "overlaps"));
}

#[test]
fn validate_rejects_out_of_range_weekday() {
    // weekday 0 与 8 越界；且无任何 1..=7 有效天 → 附带"至少一天"错误
    let slots = vec![
        slot("cfg-1", 0, 1, "第1节", "08:00", "08:45"),
        slot("cfg-1", 8, 1, "第1节", "08:00", "08:45"),
    ];
    let errors = validate_time_config(&slots);
    assert_eq!(codes(&errors, "weekday"), ["OUT_OF_RANGE", "OUT_OF_RANGE"]);
    assert!(has_message_containing(&errors, "at least one weekday"));
}

#[test]
fn validate_rejects_malformed_time_format() {
    let slots = vec![slot("cfg-1", 1, 1, "第1节", "8:00", "08a45")];
    let errors = validate_time_config(&slots);
    assert_eq!(codes(&errors, "start_time"), ["INVALID_FORMAT"]);
    assert_eq!(codes(&errors, "end_time"), ["INVALID_FORMAT"]);
}

#[test]
fn validate_collects_all_errors_not_first_failure() {
    // 一天同时触发：序号断档 + label 重复 + 重叠 + end<=start
    let slots = vec![
        slot("cfg-1", 1, 1, "第1节", "08:00", "08:45"),
        slot("cfg-1", 1, 1, "第1节", "09:00", "08:30"),
        slot("cfg-1", 1, 5, "第5节", "10:00", "10:45"),
    ];
    let errors = validate_time_config(&slots);
    assert!(errors.len() >= 3, "expected multiple errors, got {:?}", errors);
    assert!(has_message_containing(&errors, "duplicate slot_no"));
    assert!(has_message_containing(&errors, "duplicate label"));
    assert!(has_message_containing(&errors, "later than start_time"));
}

// ---------------------------------------------------------------------------
// resolve_entry_interval
// ---------------------------------------------------------------------------

#[test]
fn resolve_interval_multi_slot_span() {
    // 周一第1~3节：08:00 起，10:45 止
    let slots = weekday_slots("cfg-1");
    let iv = resolve_entry_interval(&entry(1, 1, 3), &slots);
    assert_eq!(iv, Some(EntryInterval { start_minute: 8 * 60, end_minute: 10 * 60 + 45 }));
}

#[test]
fn resolve_interval_single_slot() {
    let slots = weekday_slots("cfg-1");
    let iv = resolve_entry_interval(&entry(3, 2, 2), &slots);
    assert_eq!(iv, Some(EntryInterval { start_minute: 540, end_minute: 585 }));
}

#[test]
fn resolve_interval_missing_slot_returns_none() {
    let slots = weekday_slots("cfg-1");
    // 第 4 节不存在
    assert_eq!(resolve_entry_interval(&entry(1, 1, 4), &slots), None);
    // 周六没有任何节次
    assert_eq!(resolve_entry_interval(&entry(6, 1, 2), &slots), None);
    // 起始节缺失
    assert_eq!(resolve_entry_interval(&entry(2, 0, 2), &slots), None);
}

// ---------------------------------------------------------------------------
// calculate_durations
// ---------------------------------------------------------------------------

#[test]
fn durations_span_includes_breaks() {
    // 周一 1~3 节：elapsed = 10:45 − 08:00 = 165（含两次课间）
    // teaching = 45×3 = 135
    let slots = weekday_slots("cfg-1");
    let d = calculate_durations(&entry(1, 1, 3), &slots);
    assert_eq!(
        d,
        Some(Durations { elapsed_minutes: 165, teaching_minutes: 135 })
    );
    let d = d.unwrap();
    assert_ne!(d.elapsed_minutes, d.teaching_minutes);
}

#[test]
fn durations_single_slot_elapsed_equals_teaching() {
    let slots = weekday_slots("cfg-1");
    let d = calculate_durations(&entry(2, 1, 1), &slots).unwrap();
    assert_eq!(d.elapsed_minutes, 45);
    assert_eq!(d.teaching_minutes, 45);
}

#[test]
fn durations_equal_when_adjacent_slots_without_break() {
    // 首尾相接两节连排：elapsed == teaching
    let slots = vec![
        slot("cfg-1", 5, 1, "第1节", "14:00", "14:45"),
        slot("cfg-1", 5, 2, "第2节", "14:45", "15:30"),
    ];
    let d = calculate_durations(&entry(5, 1, 2), &slots).unwrap();
    assert_eq!(d.elapsed_minutes, d.teaching_minutes);
    assert_eq!(d.elapsed_minutes, 90);
}

#[test]
fn durations_missing_covered_slot_returns_none() {
    let slots = weekday_slots("cfg-1");
    // 跨 1~4 节，第 4 节缺失
    assert_eq!(calculate_durations(&entry(1, 1, 4), &slots), None);
    // 单节缺失
    assert_eq!(calculate_durations(&entry(7, 1, 1), &slots), None);
}

#[test]
fn durations_different_slot_lengths_sum_per_slot() {
    // 不同节次时长不同：35/45/50 分钟
    let slots = vec![
        slot("cfg-1", 1, 1, "第1节", "08:00", "08:35"),
        slot("cfg-1", 1, 2, "第2节", "08:45", "09:30"),
        slot("cfg-1", 1, 3, "第3节", "09:40", "10:30"),
    ];
    let d = calculate_durations(&entry(1, 1, 3), &slots).unwrap();
    assert_eq!(d.teaching_minutes, 35 + 45 + 50);
    assert_eq!(d.elapsed_minutes, (10 * 60 + 30) - (8 * 60));
}

// ---------------------------------------------------------------------------
// clone_time_config
// ---------------------------------------------------------------------------

fn base_config() -> TimeConfig {
    TimeConfig {
        id: "cfg-old".to_string(),
        user_id: "u-zhang".to_string(),
        name: "2026秋季作息".to_string(),
        version: 1,
        created_at: "2026-08-20T00:00:00Z".to_string(),
        schema_version: 1,
    }
}

#[test]
fn clone_produces_new_version_without_touching_original() {
    let config = base_config();
    let slots = weekday_slots("cfg-old");
    let original_config = config.clone();
    let original_slots = slots.clone();
    let new_slot_ids: Vec<String> =
        (0..slots.len()).map(|i| format!("slot-new-{}", i)).collect();

    let (new_config, new_slots) = clone_time_config(
        &config,
        &slots,
        "cfg-new",
        2,
        &new_slot_ids,
        "2026-09-15T00:00:00Z",
    );

    // 原配置与原节次不受影响
    assert_eq!(config, original_config);
    assert_eq!(slots, original_slots);

    // 新 id / version / created_at 注入，user_id、name、schema_version 保留
    assert_eq!(new_config.id, "cfg-new");
    assert_eq!(new_config.version, 2);
    assert_eq!(new_config.created_at, "2026-09-15T00:00:00Z");
    assert_eq!(new_config.user_id, "u-zhang");
    assert_eq!(new_config.name, "2026秋季作息");
    assert_eq!(new_config.schema_version, 1);

    // 节次逐条复制：id 按序替换、config_id 指向新配置，其余字段不变
    assert_eq!(new_slots.len(), slots.len());
    for (old, new) in slots.iter().zip(&new_slots) {
        assert_eq!(new.config_id, "cfg-new");
        assert_eq!(new.weekday, old.weekday);
        assert_eq!(new.slot_no, old.slot_no);
        assert_eq!(new.label, old.label);
        assert_eq!(new.start_time, old.start_time);
        assert_eq!(new.end_time, old.end_time);
        assert_eq!(new.schema_version, old.schema_version);
    }
    let ids: Vec<&str> = new_slots.iter().map(|s| s.id.as_str()).collect();
    assert_eq!(ids.first().copied(), Some("slot-new-0"));
    assert_eq!(ids.last().copied(), Some("slot-new-14"));
    // 新配置整体仍然合法（纯复制不破坏节次结构）
    assert!(validate_time_config(&new_slots).is_empty());
}

#[test]
#[should_panic(expected = "new_slot_ids must be the same length as slots")]
fn clone_panics_on_length_mismatch() {
    let config = base_config();
    let slots = weekday_slots("cfg-old");
    clone_time_config(
        &config,
        &slots,
        "cfg-new",
        2,
        &["slot-new-0".to_string()],
        "2026-09-15T00:00:00Z",
    );
}
