//! SPEC-3.0 §6.2 / §3.3 / §7.7 —— 时间与课表纯函数。
//!
//! 无副作用、无 IO、无时钟自取（时间一律作参数注入）、无属性式条件编译。
//! 时间计算统一使用"自 00:00 起的分钟整数"（§7.7-2：禁止浮点小时）。
//!
//! - [`parse_hhmm`]：`HH:mm` 钟点文本 → 分钟整数
//! - [`validate_time_config`]：节次时间配置校验，返回**全部**错误
//! - [`resolve_entry_interval`]：课程条目 → 当日真实起止分钟区间
//! - [`calculate_durations`]：elapsedMinutes（跨度含课间）与
//!   teachingMinutes（Σ 覆盖教学节次时长；两者相等时界面只显示一个时长）
//! - [`clone_time_config`]：被已发布课表引用的配置修改时复制为新版本，
//!   历史课表不受影响（§6.2）

use std::collections::BTreeMap;

use crate::types::{ScheduleEntry, TimeConfig, TimeSlot};
use crate::validate::ValidationError;

// ---------------------------------------------------------------------------
// 错误构造（复用 validate.rs 的稳定错误码集合）
// ---------------------------------------------------------------------------

fn err(field: &str, code: &str, message: String) -> ValidationError {
    ValidationError {
        field: field.to_string(),
        code: code.to_string(),
        message,
    }
}

// ---------------------------------------------------------------------------
// HH:mm 解析（§7.7-2：课程钟点 HH:mm，计算转分钟整数）
// ---------------------------------------------------------------------------

/// 解析零填充 `HH:mm` 钟点为"自 00:00 起分钟整数"。
///
/// 合法：恰 5 字符、`b[2] == ':'`、四位数字、hour 00..=23、minute 00..=59。
/// 非法格式（含单位数小时如 `9:00`、越界如 `24:00`/`08:60`）返回 `None`。
pub fn parse_hhmm(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 5 || b[2] != b':' {
        return None;
    }
    if !(b[0].is_ascii_digit()
        && b[1].is_ascii_digit()
        && b[3].is_ascii_digit()
        && b[4].is_ascii_digit())
    {
        return None;
    }
    let hour = i64::from((b[0] - b'0') * 10 + (b[1] - b'0'));
    let minute = i64::from((b[3] - b'0') * 10 + (b[4] - b'0'));
    if hour > 23 || minute > 59 {
        return None;
    }
    Some(hour * 60 + minute)
}

// ---------------------------------------------------------------------------
// 节次时间配置校验（§6.2 validateTimeConfig）
// ---------------------------------------------------------------------------

/// 一天内参与结构检查的节次（已带分钟区间时才进入重叠检查）。
struct DaySlot {
    label: String,
    slot_no: i64,
    start: Option<i64>,
    end: Option<i64>,
}

/// 校验节次时间配置，返回**全部**错误（收集式，非首错即停）。
///
/// 规则（§6.2）：
/// 1. 输入不能为空；至少一天有有效节次（weekday 1..=7 且该天有节次）。
/// 2. weekday 在 1..=7（周一至周日分别配置）。
/// 3. 每节 `end_time > start_time`，不跨日（分钟整数直接比较）。
/// 4. 每节时间必须是合法零填充 `HH:mm`。
/// 5. 同日 `slot_no` 从 1 连续递增、不重复（每天 0～30 节）。
/// 6. 同日 `label` 不重复。
/// 7. 同日任意两节时间区间不重叠；允许首尾相接（前节 end == 后节 start）。
pub fn validate_time_config(slots: &[TimeSlot]) -> Vec<ValidationError> {
    let mut errors = Vec::new();

    if slots.is_empty() {
        errors.push(err(
            "$record",
            "CONSTRAINT_VIOLATION",
            "time config must contain at least one valid slot, got empty input"
                .to_string(),
        ));
        return errors;
    }

    // 按星期分组（weekday 原值入组，越界值另行报告）
    let mut days: BTreeMap<i64, Vec<DaySlot>> = BTreeMap::new();

    for slot in slots {
        if !(1..=7).contains(&slot.weekday) {
            errors.push(err(
                "weekday",
                "OUT_OF_RANGE",
                format!(
                    "weekday must be between 1 and 7, got {} (slot label '{}')",
                    slot.weekday, slot.label
                ),
            ));
        }

        let start = parse_hhmm(&slot.start_time);
        let end = parse_hhmm(&slot.end_time);

        if start.is_none() {
            errors.push(err(
                "start_time",
                "INVALID_FORMAT",
                format!(
                    "start_time must be zero-padded HH:mm, got '{}' (weekday {} slot_no {})",
                    slot.start_time, slot.weekday, slot.slot_no
                ),
            ));
        }
        if end.is_none() {
            errors.push(err(
                "end_time",
                "INVALID_FORMAT",
                format!(
                    "end_time must be zero-padded HH:mm, got '{}' (weekday {} slot_no {})",
                    slot.end_time, slot.weekday, slot.slot_no
                ),
            ));
        }

        // end_time > start_time，不跨日
        if let (Some(s), Some(e)) = (start, end) {
            if e <= s {
                errors.push(err(
                    "end_time",
                    "CONSTRAINT_VIOLATION",
                    format!(
                        "end_time '{}' must be later than start_time '{}' on weekday {} slot_no {} (no cross-midnight slots)",
                        slot.end_time, slot.start_time, slot.weekday, slot.slot_no
                    ),
                ));
            }
        }

        days.entry(slot.weekday).or_default().push(DaySlot {
            label: slot.label.clone(),
            slot_no: slot.slot_no,
            start,
            end,
        });
    }

    // 至少一天有有效节次（weekday 在 1..=7 且该天有节次）
    let has_valid_day = days.keys().any(|w| (1..=7).contains(w));
    if !has_valid_day {
        errors.push(err(
            "$record",
            "CONSTRAINT_VIOLATION",
            "time config must have at least one weekday (1..=7) with slots"
                .to_string(),
        ));
    }

    for (weekday, day) in &days {
        validate_day_slot_numbers(*weekday, day, &mut errors);
        validate_day_labels(*weekday, day, &mut errors);
        validate_day_no_overlap(*weekday, day, &mut errors);
    }

    errors
}

/// 同日 slot_no：不重复，且从 1 连续递增（去重后必须恰为 1..=n）。
fn validate_day_slot_numbers(
    weekday: i64,
    day: &[DaySlot],
    errors: &mut Vec<ValidationError>,
) {
    let mut seen: Vec<i64> = Vec::with_capacity(day.len());
    for s in day {
        if seen.contains(&s.slot_no) {
            errors.push(err(
                "slot_no",
                "CONSTRAINT_VIOLATION",
                format!(
                    "duplicate slot_no {} on weekday {} (label '{}')",
                    s.slot_no, weekday, s.label
                ),
            ));
        } else {
            seen.push(s.slot_no);
        }
    }
    seen.sort_unstable();
    let mut expected = 1i64;
    for &no in &seen {
        if no != expected {
            errors.push(err(
                "slot_no",
                "CONSTRAINT_VIOLATION",
                format!(
                    "slot_no on weekday {} must increase continuously from 1; expected {}, found {}",
                    weekday, expected, no
                ),
            ));
            // 一次报告首个断档点即可，避免连锁误报
            return;
        }
        expected += 1;
    }
}

/// 同日 label 不重复。
fn validate_day_labels(
    weekday: i64,
    day: &[DaySlot],
    errors: &mut Vec<ValidationError>,
) {
    let mut seen: Vec<&str> = Vec::with_capacity(day.len());
    for s in day {
        if seen.contains(&s.label.as_str()) {
            errors.push(err(
                "label",
                "CONSTRAINT_VIOLATION",
                format!(
                    "duplicate label '{}' on weekday {} (slot_no {})",
                    s.label, weekday, s.slot_no
                ),
            ));
        } else {
            seen.push(s.label.as_str());
        }
    }
}

/// 同日任意两节不重叠；允许首尾相接。
///
/// 按 start 升序扫描，若后节 start < 前节最大 end 则重叠。
/// end 未解析的节次不参与（其格式错误已单独报告）。
fn validate_day_no_overlap(
    weekday: i64,
    day: &[DaySlot],
    errors: &mut Vec<ValidationError>,
) {
    let mut intervals: Vec<(i64, i64, &str)> = day
        .iter()
        .filter_map(|s| match (s.start, s.end) {
            (Some(a), Some(b)) if b > a => Some((a, b, s.label.as_str())),
            _ => None,
        })
        .collect();
    // (start, end) 升序，保证同 start 时短区间在前，判定确定
    intervals.sort_unstable();
    // 锚点 = 已扫描节次中 end 最大者（可能完全包含后续节次）
    let mut anchor: Option<(i64, &str)> = None;
    for (start, end, label) in intervals {
        if let Some((pe, pe_label)) = anchor {
            if start < pe {
                errors.push(err(
                    "start_time",
                    "CONSTRAINT_VIOLATION",
                    format!(
                        "slot '{}' starting at minute {} overlaps slot '{}' (ends at minute {}) on weekday {}; touching endpoints are allowed",
                        label, start, pe_label, pe, weekday
                    ),
                ));
            }
        }
        anchor = Some(match anchor {
            Some((pe, pe_label)) if pe >= end => (pe, pe_label),
            _ => (end, label),
        });
    }
}

// ---------------------------------------------------------------------------
// 区间换算与时长（§6.2 resolveEntryInterval / calculateDurations）
// ---------------------------------------------------------------------------

/// 课程条目当日的真实起止分钟区间。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EntryInterval {
    pub start_minute: i64,
    pub end_minute: i64,
}

fn find_slot<'a>(
    slots: &'a [TimeSlot],
    weekday: i64,
    slot_no: i64,
) -> Option<&'a TimeSlot> {
    slots
        .iter()
        .find(|s| s.weekday == weekday && s.slot_no == slot_no)
}

/// 将条目换算为当日真实起止分钟：
/// `start_minute` = 起始节（weekday + start_slot_no）的 `start_time`，
/// `end_minute` = 结束节（weekday + end_slot_no）的 `end_time`。
///
/// 所需节次缺失或时间文本非法时返回 `None`。
pub fn resolve_entry_interval(
    entry: &ScheduleEntry,
    slots: &[TimeSlot],
) -> Option<EntryInterval> {
    let start_slot = find_slot(slots, entry.weekday, entry.start_slot_no)?;
    let end_slot = find_slot(slots, entry.weekday, entry.end_slot_no)?;
    let start_minute = parse_hhmm(&start_slot.start_time)?;
    let end_minute = parse_hhmm(&end_slot.end_time)?;
    Some(EntryInterval {
        start_minute,
        end_minute,
    })
}

/// 条目时长：`elapsed_minutes` 为真实时间跨度（含课间休息），
/// `teaching_minutes` 为覆盖节次（start_slot_no..=end_slot_no）时长之和。
///
/// 任一覆盖节次缺失或时间非法时返回 `None`。
/// 两者相等（单节或无课间连排）时界面只显示一个时长（§6.2）。
pub fn calculate_durations(
    entry: &ScheduleEntry,
    slots: &[TimeSlot],
) -> Option<Durations> {
    let interval = resolve_entry_interval(entry, slots)?;
    let mut teaching_minutes = 0i64;
    for no in entry.start_slot_no..=entry.end_slot_no {
        let slot = find_slot(slots, entry.weekday, no)?;
        let start = parse_hhmm(&slot.start_time)?;
        let end = parse_hhmm(&slot.end_time)?;
        teaching_minutes += end - start;
    }
    Some(Durations {
        elapsed_minutes: interval.end_minute - interval.start_minute,
        teaching_minutes,
    })
}

/// [`calculate_durations`] 的返回值。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Durations {
    /// 真实时间跨度（分钟），含课间休息
    pub elapsed_minutes: i64,
    /// 授课时长（分钟）= Σ 覆盖教学节次各自时长
    pub teaching_minutes: i64,
}

// ---------------------------------------------------------------------------
// 配置版本复制（§6.2 cloneTimeConfig）
// ---------------------------------------------------------------------------

/// 将被引用配置的修改复制为新版本：新 `id`/`version`/`created_at` 注入，
/// 节次逐条复制并按 `new_slot_ids`（与 `slots` 同序等长）替换 `id`，
/// `config_id` 指向新配置；历史课表仍指向旧配置，不受影响。
///
/// 契约：`new_slot_ids.len()` 必须等于 `slots.len()` 且按位置一一对应，
/// 内部以 `assert_eq!` 校验——调用方（壳层/服务器写路径）负责构造正确。
pub fn clone_time_config(
    config: &TimeConfig,
    slots: &[TimeSlot],
    new_config_id: &str,
    new_version: i64,
    new_slot_ids: &[String],
    new_created_at: &str,
) -> (TimeConfig, Vec<TimeSlot>) {
    // 契约：新节次 id 与旧节次同序等长
    assert_eq!(
        slots.len(),
        new_slot_ids.len(),
        "new_slot_ids must be the same length as slots, in order"
    );

    let new_config = TimeConfig {
        id: new_config_id.to_string(),
        user_id: config.user_id.clone(),
        name: config.name.clone(),
        version: new_version,
        created_at: new_created_at.to_string(),
        schema_version: config.schema_version,
    };

    let new_slots = slots
        .iter()
        .zip(new_slot_ids)
        .map(|(slot, id)| TimeSlot {
            id: id.clone(),
            config_id: new_config_id.to_string(),
            weekday: slot.weekday,
            slot_no: slot.slot_no,
            label: slot.label.clone(),
            start_time: slot.start_time.clone(),
            end_time: slot.end_time.clone(),
            schema_version: slot.schema_version,
        })
        .collect();

    (new_config, new_slots)
}
