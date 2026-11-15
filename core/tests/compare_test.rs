//! SPEC-3.0 §6.4 / §3.3 比对纯函数测试 + 黄金夹具（compare:v1）。
//!
//! 五个夹具用 `include_str!` 编译期嵌入（无运行时文件 IO），
//! 反序列化后跑完整流水线：
//! to_minute_intervals → merge_intervals → find_pairwise_conflicts /
//! find_common_busy / find_common_free / build_timeline_segments，
//! 逐项断言 expected。同一批 JSON 夹具阶段四将由前端 TS 复用。

use std::collections::BTreeMap;

use serde::Deserialize;

use sched_core::compare::{
    build_timeline_segments, find_common_busy, find_common_free, find_pairwise_conflicts,
    merge_intervals, to_minute_intervals, to_slot_intervals, MinuteInterval, PairwiseConflict,
    SegmentKind, TimelineSegment,
};
use sched_core::types::{ScheduleEntry, ScheduleEntryWeek, TimeSlot};

// ---------------------------------------------------------------------------
// 夹具 schema（加载器）
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct FixtureFile {
    name: String,
    #[serde(rename = "description")]
    _description: String,
    input: FixtureInput,
    expected: Expected,
}

#[derive(Debug, Deserialize)]
struct FixtureInput {
    /// "minutes"（默认）或 "slots"（V3.2 §6.4）。
    #[serde(default)]
    mode: Option<String>,
    week_no: i64,
    window: Window,
    min_free_minutes: i64,
    participants: Vec<Participant>,
}

#[derive(Debug, Deserialize)]
struct Window {
    start_minute: i64,
    end_minute: i64,
}

#[derive(Debug, Deserialize)]
struct Participant {
    user_id: String,
    has_published_schedule: bool,
    slots: Vec<SlotJson>,
    entries: Vec<EntryJson>,
}

#[derive(Debug, Deserialize)]
struct SlotJson {
    weekday: i64,
    slot_no: i64,
    label: String,
    start_time: String,
    end_time: String,
}

#[derive(Debug, Deserialize)]
struct EntryJson {
    id: String,
    weekday: i64,
    start_slot_no: i64,
    end_slot_no: i64,
    course_name: String,
    #[serde(default)]
    teacher: Option<String>,
    weeks: Vec<i64>,
}

#[derive(Debug, Deserialize)]
struct Expected {
    no_data_user_ids: Vec<String>,
    busy_by_user: BTreeMap<String, Vec<MinuteInterval>>,
    pairwise_conflicts: Vec<PairwiseConflict>,
    common_busy: Vec<MinuteInterval>,
    common_free: Vec<MinuteInterval>,
    timeline_segments: Vec<TimelineSegment>,
}

const TS_2026_SPRING: &str = "2026-02-20T00:00:00Z";

fn build_slots(user_id: &str, slots: &[SlotJson]) -> Vec<TimeSlot> {
    slots
        .iter()
        .map(|s| TimeSlot {
            id: format!("ts-{}-{}-{}", user_id, s.weekday, s.slot_no),
            config_id: format!("cfg-{}", user_id),
            weekday: s.weekday,
            slot_no: s.slot_no,
            label: s.label.clone(),
            start_time: s.start_time.clone(),
            end_time: s.end_time.clone(),
            schema_version: 1,
        })
        .collect()
}

fn build_entries(user_id: &str, entries: &[EntryJson]) -> Vec<ScheduleEntry> {
    entries
        .iter()
        .map(|e| ScheduleEntry {
            id: e.id.clone(),
            logical_entry_id: format!("l-{}", e.id),
            schedule_id: format!("sch-{}", user_id),
            weekday: e.weekday,
            start_slot_no: e.start_slot_no,
            end_slot_no: e.end_slot_no,
            course_name: e.course_name.clone(),
            teacher: e.teacher.clone(),
            location: None,
            confidence: None,
            extras: None,
            created_at: TS_2026_SPRING.to_string(),
            updated_at: TS_2026_SPRING.to_string(),
            schema_version: 1,
        })
        .collect()
}

fn build_entry_weeks(entries: &[EntryJson]) -> Vec<ScheduleEntryWeek> {
    entries
        .iter()
        .flat_map(|e| {
            e.weeks.iter().map(move |w| ScheduleEntryWeek {
                entry_id: e.id.clone(),
                week_no: *w,
                schema_version: 1,
            })
        })
        .collect()
}

/// 完整流水线，逐项断言 expected。
fn run_fixture(json: &str) {
    let fx: FixtureFile =
        serde_json::from_str(json).unwrap_or_else(|e| panic!("夹具解析失败: {}", e));

    let mut busy: Vec<(String, Vec<MinuteInterval>)> = Vec::new();
    let mut no_data: Vec<String> = Vec::new();
    for p in &fx.input.participants {
        // ADR-MAIN-8：无已发布课表者不进入计算
        if !p.has_published_schedule {
            no_data.push(p.user_id.clone());
            continue;
        }
        let slots = build_slots(&p.user_id, &p.slots);
        let entries = build_entries(&p.user_id, &p.entries);
        let entry_weeks = build_entry_weeks(&p.entries);
        // §6.4：slots 模式用节次整数区间；minutes 模式用真实钟点。
        let raw = match fx.input.mode.as_deref().unwrap_or("minutes") {
            "slots" => to_slot_intervals(&entries, fx.input.week_no, &entry_weeks),
            _ => to_minute_intervals(&entries, &slots, fx.input.week_no, &entry_weeks),
        };
        let merged = merge_intervals(&raw);
        busy.push((p.user_id.clone(), merged));
    }

    assert_eq!(no_data, fx.expected.no_data_user_ids, "[{}]", fx.name);
    for uid in &no_data {
        assert!(
            !fx.expected.busy_by_user.contains_key(uid),
            "无数据参与者 {} 不得出现在 busy_by_user（无数据 ≠ 空闲）",
            uid
        );
    }

    let actual_busy: BTreeMap<String, Vec<MinuteInterval>> =
        busy.iter().cloned().collect();
    assert_eq!(actual_busy, fx.expected.busy_by_user, "[{}]", fx.name);

    let ws = fx.input.window.start_minute;
    let we = fx.input.window.end_minute;

    let conflicts = find_pairwise_conflicts(&busy);
    assert_eq!(conflicts, fx.expected.pairwise_conflicts, "[{}]", fx.name);

    let common_busy = find_common_busy(&busy, ws, we);
    assert_eq!(common_busy, fx.expected.common_busy, "[{}]", fx.name);

    let common_free = find_common_free(&busy, ws, we, fx.input.min_free_minutes);
    assert_eq!(common_free, fx.expected.common_free, "[{}]", fx.name);

    let segments = build_timeline_segments(&busy, ws, we);
    assert_eq!(segments, fx.expected.timeline_segments, "[{}]", fx.name);
}

// ---------------------------------------------------------------------------
// 五个黄金夹具（§6.4 必含用例）
// ---------------------------------------------------------------------------

#[test]
fn fixture_three_heterogeneous_configs() {
    run_fixture(include_str!("../../fixtures/compare/three-heterogeneous-configs.json"));
}

#[test]
fn fixture_boundary_adjacent() {
    run_fixture(include_str!("../../fixtures/compare/boundary-adjacent.json"));
}

#[test]
fn fixture_common_free_threshold() {
    run_fixture(include_str!("../../fixtures/compare/common-free-threshold.json"));
}

#[test]
fn fixture_no_data_versus_empty_day() {
    run_fixture(include_str!("../../fixtures/compare/no-data-versus-empty-day.json"));
}

#[test]
fn fixture_overlapping_entries_merged() {
    run_fixture(include_str!("../../fixtures/compare/overlapping-entries-merged.json"));
}

// V3.2 slots 黄金夹具（与前端同一文件；U6.1a/U6.1b）。
#[test]
fn fixture_slots_adjacent_no_conflict() {
    run_fixture(include_str!("../../fixtures/compare/slots-adjacent-no-conflict.json"));
}

#[test]
fn fixture_slots_one_user_without_config() {
    run_fixture(include_str!("../../fixtures/compare/slots-one-user-without-config.json"));
}

#[test]
fn fixture_slots_threshold_filter() {
    run_fixture(include_str!("../../fixtures/compare/slots-threshold-filter.json"));
}

#[test]
fn fixture_slots_merge_overlaps() {
    run_fixture(include_str!("../../fixtures/compare/slots-merge-overlaps.json"));
}

// ---------------------------------------------------------------------------
// 补充单元测试：夹具未直接覆盖的边界
// ---------------------------------------------------------------------------

fn iv(start: i64, end: i64, ids: &[&str]) -> MinuteInterval {
    MinuteInterval {
        start,
        end,
        source_entry_ids: ids.iter().map(|s| s.to_string()).collect(),
    }
}

fn slot(weekday: i64, slot_no: i64, start: &str, end: &str) -> TimeSlot {
    TimeSlot {
        id: format!("ts-{}-{}", weekday, slot_no),
        config_id: "cfg-chen".to_string(),
        weekday,
        slot_no,
        label: format!("第{}节", slot_no),
        start_time: start.to_string(),
        end_time: end.to_string(),
        schema_version: 1,
    }
}

fn entry(id: &str, weekday: i64, from: i64, to: i64, course: &str) -> ScheduleEntry {
    ScheduleEntry {
        id: id.to_string(),
        logical_entry_id: format!("l-{}", id),
        schedule_id: "sch-chen".to_string(),
        weekday,
        start_slot_no: from,
        end_slot_no: to,
        course_name: course.to_string(),
        teacher: Some("张明理".to_string()),
        location: None,
        confidence: None,
        extras: None,
        created_at: TS_2026_SPRING.to_string(),
        updated_at: TS_2026_SPRING.to_string(),
        schema_version: 1,
    }
}

fn week(entry_id: &str, week_no: i64) -> ScheduleEntryWeek {
    ScheduleEntryWeek {
        entry_id: entry_id.to_string(),
        week_no,
        schema_version: 1,
    }
}

#[test]
fn to_minute_intervals_skips_inactive_week_and_missing_slot() {
    let slots = vec![slot(1, 1, "08:00", "08:45"), slot(1, 2, "08:55", "09:40")];
    let entries = vec![
        entry("e-active", 1, 1, 2, "高等数学"),
        entry("e-other-week", 1, 1, 1, "大学英语"),
        // 引用不存在的第 5 节（本配置只有两节）→ 跳过
        entry("e-missing-slot", 1, 1, 5, "线性代数"),
        // weekday 3 没有任何节次 → 跳过
        entry("e-other-day", 3, 1, 2, "体育"),
    ];
    let weeks = vec![
        week("e-active", 3),
        week("e-other-week", 5),
        week("e-missing-slot", 3),
        week("e-other-day", 3),
    ];
    let out = to_minute_intervals(&entries, &slots, 3, &weeks);
    assert_eq!(out, vec![iv(480, 580, &["e-active"])]);
}

#[test]
fn merge_touching_and_overlap_unions_and_dedups_source_ids() {
    let input = vec![
        iv(540, 600, &["e-b", "e-dup"]),
        iv(480, 540, &["e-a", "e-dup"]),
        iv(500, 560, &["e-a"]),
        iv(700, 750, &[]),
    ];
    let merged = merge_intervals(&input);
    assert_eq!(
        merged,
        vec![
            // 480..600：首尾相接 + 重叠合并，id 并集去重、字典序
            iv(480, 600, &["e-a", "e-b", "e-dup"]),
            iv(700, 750, &[]),
        ]
    );
    // 幂等：再合并一次不变
    assert_eq!(merge_intervals(&merged), merged);
}

#[test]
fn adjacent_intervals_across_users_never_conflict() {
    // 08:45 结束 vs 08:45 开始的纯函数级验证（夹具 2 的直接对应）
    let busy = vec![
        ("u-zhang".to_string(), vec![iv(480, 525, &["e-a"])]),
        ("u-li".to_string(), vec![iv(525, 570, &["e-b"])]),
    ];
    assert_eq!(find_pairwise_conflicts(&busy), vec![]);
    assert_eq!(find_common_busy(&busy, 480, 600), vec![]);
    assert_eq!(find_common_free(&busy, 480, 600, 0), vec![iv(570, 600, &[])]);
}

#[test]
fn single_user_pipeline() {
    let busy = vec![("u-chen".to_string(), vec![iv(480, 580, &["e-1"])])];
    assert_eq!(find_pairwise_conflicts(&busy), vec![]);
    // 单人：共同忙碌 = 自己忙碌 ∩ 窗口
    assert_eq!(
        find_common_busy(&busy, 480, 600),
        vec![iv(480, 580, &[])]
    );
    // 窗口裁剪：忙碌区间越界部分不出现
    assert_eq!(
        find_common_busy(&busy, 500, 700),
        vec![iv(500, 580, &[])]
    );
    assert_eq!(
        find_common_free(&busy, 480, 600, 15),
        vec![iv(580, 600, &[])] // 20 分钟 ≥ 15 保留
    );
    let segs = build_timeline_segments(&busy, 480, 600);
    assert_eq!(
        segs,
        vec![
            TimelineSegment {
                start: 480,
                end: 580,
                kind: SegmentKind::AllBusy,
                busy_user_ids: vec!["u-chen".to_string()]
            },
            TimelineSegment {
                start: 580,
                end: 600,
                kind: SegmentKind::AllFree,
                busy_user_ids: vec![]
            },
        ]
    );
}

#[test]
fn empty_inputs_and_window_edges() {
    // 空输入：无共同忙碌；补集 = 整窗空闲
    let empty: Vec<(String, Vec<MinuteInterval>)> = vec![];
    assert_eq!(find_pairwise_conflicts(&empty), vec![]);
    assert_eq!(find_common_busy(&empty, 480, 600), vec![]);
    assert_eq!(find_common_free(&empty, 480, 600, 30), vec![iv(480, 600, &[])]);
    // 非法/零长窗口一律空
    assert_eq!(find_common_busy(&empty, 600, 600), vec![]);
    assert_eq!(find_common_free(&empty, 600, 480, 0), vec![]);
    assert!(build_timeline_segments(&empty, 600, 600).is_empty());
    // 全员空闲：整窗单段 ALL_FREE
    let all_free = vec![("u-chen".to_string(), vec![]), ("u-li".to_string(), vec![])];
    assert_eq!(
        build_timeline_segments(&all_free, 480, 600),
        vec![TimelineSegment {
            start: 480,
            end: 600,
            kind: SegmentKind::AllFree,
            busy_user_ids: vec![]
        }]
    );
    // 忙碌区间完全在窗口外
    let outside = vec![("u-chen".to_string(), vec![iv(800, 900, &["e-x"])])];
    assert_eq!(find_common_busy(&outside, 480, 600), vec![]);
    assert_eq!(find_common_free(&outside, 480, 600, 0), vec![iv(480, 600, &[])]);
    assert_eq!(
        build_timeline_segments(&outside, 480, 600),
        vec![TimelineSegment {
            start: 480,
            end: 600,
            kind: SegmentKind::AllFree,
            busy_user_ids: vec![]
        }]
    );
}

#[test]
fn free_threshold_zero_and_60() {
    let busy = vec![
        ("u-chen".to_string(), vec![iv(480, 540, &["e-1"])]),
        ("u-li".to_string(), vec![iv(600, 660, &["e-2"])]),
    ];
    // 补集 = [540,600) 60 分钟 + [660,720) 60 分钟
    assert_eq!(
        find_common_free(&busy, 480, 720, 0),
        vec![iv(540, 600, &[]), iv(660, 720, &[])]
    );
    // 阈值 60：恰好等于阈值保留（过滤的是"小于阈值"）
    assert_eq!(
        find_common_free(&busy, 480, 720, 60),
        vec![iv(540, 600, &[]), iv(660, 720, &[])]
    );
    // 阈值 61：全部过滤
    assert_eq!(find_common_free(&busy, 480, 720, 61), vec![]);
    // 短碎片仅在阈值 0 时保留
    let busy2 = vec![
        ("u-chen".to_string(), vec![iv(480, 540, &["e-1"])]),
        ("u-li".to_string(), vec![iv(550, 600, &["e-2"])]),
    ];
    assert_eq!(
        find_common_free(&busy2, 480, 600, 0),
        vec![iv(540, 550, &[])]
    );
    assert_eq!(find_common_free(&busy2, 480, 600, 15), vec![]);
}

#[test]
fn pairwise_conflicts_sorted_and_traceable() {
    // ADR-MAIN-9：user_id 字典序小者为 user_a，输出与输入顺序无关；
    // 未合并的输入区间在函数内部先规范化。
    let busy = vec![
        ("u-zhao".to_string(), vec![iv(500, 560, &["e-z1"]), iv(650, 700, &["e-z2"])]),
        (
            "u-qian".to_string(),
            vec![iv(480, 520, &["e-q1"]), iv(510, 600, &["e-q2"])],
        ),
    ];
    let conflicts = find_pairwise_conflicts(&busy);
    assert_eq!(
        conflicts,
        vec![
            // u-qian 字典序小充当 user_a；其侧基于合并后区间 480..600
            PairwiseConflict {
                user_a: "u-qian".to_string(),
                user_b: "u-zhao".to_string(),
                start: 500,
                end: 560,
                source_entry_ids_a: vec!["e-q1".to_string(), "e-q2".to_string()],
                source_entry_ids_b: vec!["e-z1".to_string()],
            },
            // 650..700 与 u-qian 无交集 → 不出现
        ]
    );
}

// ---------------------------------------------------------------------------
// §6.4 slots 模式（无作息降级）：与 TS 侧 toSlotIntervals 同口径
// ---------------------------------------------------------------------------

fn slot_entry(id: &str, start: i64, end: i64, weeks: &[i64]) -> ScheduleEntry {
    ScheduleEntry {
        id: id.to_string(),
        logical_entry_id: format!("l-{id}"),
        schedule_id: "sch-1".to_string(),
        weekday: 1,
        start_slot_no: start,
        end_slot_no: end,
        course_name: format!("课程{id}"),
        teacher: None,
        location: None,
        confidence: None,
        extras: None,
        created_at: TS_2026_SPRING.to_string(),
        updated_at: TS_2026_SPRING.to_string(),
        schema_version: 1,
    }
}

fn weeks_of(entries: &[(&str, &[i64])]) -> Vec<ScheduleEntryWeek> {
    entries
        .iter()
        .flat_map(|(id, ws)| {
            ws.iter().map(move |w| ScheduleEntryWeek {
                entry_id: (*id).to_string(),
                week_no: *w,
                schema_version: 1,
            })
        })
        .collect()
}

#[test]
fn slot_intervals_are_half_open_and_week_filtered() {
    let entries = vec![slot_entry("e-a", 1, 2, &[3]), slot_entry("e-b", 5, 7, &[4])];
    let weeks = weeks_of(&[("e-a", &[3]), ("e-b", &[4])]);
    let out = to_slot_intervals(&entries, 3, &weeks);
    assert_eq!(out, vec![iv(1, 3, &["e-a"])]);
}

#[test]
fn slot_mode_adjacent_periods_do_not_conflict() {
    // 第 1-2 节 = [1,3)，第 3-4 节 = [3,5)：首尾相接不算冲突。
    let a = vec![("u-a".to_string(), merge_intervals(&to_slot_intervals(
        &[slot_entry("e-a", 1, 2, &[3])], 3, &weeks_of(&[("e-a", &[3])]),
    )))];
    let b = vec![("u-b".to_string(), merge_intervals(&to_slot_intervals(
        &[slot_entry("e-b", 3, 4, &[3])], 3, &weeks_of(&[("e-b", &[3])]),
    )))];
    let mut busy = a;
    busy.extend(b);
    assert!(find_pairwise_conflicts(&busy).is_empty());
    // 第 2-3 节与第 1-2 节重叠 1 节。
    let c = vec![("u-c".to_string(), merge_intervals(&to_slot_intervals(
        &[slot_entry("e-c", 2, 3, &[3])], 3, &weeks_of(&[("e-c", &[3])]),
    )))];
    let mut overlapped = busy;
    overlapped.extend(c);
    let conflicts = find_pairwise_conflicts(&overlapped);
    assert!(conflicts.iter().any(|c| c.start == 2 && c.end == 3));
}

#[test]
fn slot_mode_common_free_uses_period_units() {
    let busy = vec![
        ("u-a".to_string(), vec![iv(1, 3, &["e-a"])]),
        ("u-b".to_string(), vec![iv(3, 4, &["e-b"])]),
    ];
    // 窗口 [1,6)：补集 [4,6) 两节；阈值 2 节保留，3 节过滤。
    assert_eq!(find_common_free(&busy, 1, 6, 0), vec![iv(4, 6, &[])]);
    assert_eq!(find_common_free(&busy, 1, 6, 2), vec![iv(4, 6, &[])]);
    assert_eq!(find_common_free(&busy, 1, 6, 3), vec![]);
}
