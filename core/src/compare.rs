//! SPEC-3.0 §6.4 —— 课表比对全套纯函数（compare:v1）。
//!
//! 区间标准：半开区间 `[start, end)`。
//! 08:45 结束与 08:45 开始首尾相接不算冲突。
//! 冲突判定：正时长交集 `max(a.start, b.start) < min(a.end, b.end)`。
//! 两种模式：`minutes` 按各自时间配置换算真实分钟；`slots` 为缺作息时的降级，
//! 统一用节次半开区间 `[start_slot_no, end_slot_no + 1)`，禁止分钟与节次混算。
//!
//! 无数据规则（ADR-MAIN-8）：无已发布课表的参与者**不参与计算**——
//! 本模块函数输入只含有数据参与者；无数据者由上层记录
//! `no_data_user_ids` 并在 UI 标“无数据”，绝不当作空闲。
//! 有课表但当天无课 = 忙碌区间为空 = 真实空闲。
//!
//! 全部函数无副作用、无 IO、无时钟自取。

use serde::{Deserialize, Serialize};

use crate::types::{ScheduleEntry, ScheduleEntryWeek, TimeSlot};

// ---------------------------------------------------------------------------
// 区间类型
// ---------------------------------------------------------------------------

/// 分钟粒度半开区间 `[start, end)`，附可回溯的来源条目 id 集合。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MinuteInterval {
    pub start: i64,
    pub end: i64,
    pub source_entry_ids: Vec<String>,
}

/// 两两冲突明细：两位参与者、交集区间、各自涉及的课程条目。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PairwiseConflict {
    pub user_a: String,
    pub user_b: String,
    pub start: i64,
    pub end: i64,
    pub source_entry_ids_a: Vec<String>,
    pub source_entry_ids_b: Vec<String>,
}

/// 时间轴分段类型（§6.4）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SegmentKind {
    AllFree,
    PartialBusy,
    AllBusy,
}

/// 共享时间轴上的一段：`[start, end)` 内忙碌人群恒定。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimelineSegment {
    pub start: i64,
    pub end: i64,
    pub kind: SegmentKind,
    pub busy_user_ids: Vec<String>,
}

// ---------------------------------------------------------------------------
// 钟点换算
// ---------------------------------------------------------------------------

/// `"HH:mm"` → 自 00:00 起的分钟数；非法格式返回 `None`。
fn parse_hhmm(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 5 || b[2] != b':' {
        return None;
    }
    let digit = |c: u8| -> Option<i64> {
        if c.is_ascii_digit() {
            Some((c - b'0') as i64)
        } else {
            None
        }
    };
    let (h1, h2) = (digit(b[0])?, digit(b[1])?);
    let (m1, m2) = (digit(b[3])?, digit(b[4])?);
    let hour = h1 * 10 + h2;
    let minute = m1 * 10 + m2;
    if hour > 23 || minute > 59 {
        return None;
    }
    Some(hour * 60 + minute)
}

/// 在 slots 中查找 (weekday, slot_no) 的节次。
fn find_slot<'a>(slots: &'a [TimeSlot], weekday: i64, slot_no: i64) -> Option<&'a TimeSlot> {
    slots
        .iter()
        .find(|s| s.weekday == weekday && s.slot_no == slot_no)
}

// ---------------------------------------------------------------------------
// 步骤 1：按教学周过滤 + 真实分钟换算
// ---------------------------------------------------------------------------

/// 将某用户的课程条目换算为其真实分钟区间（compare:v1 第一步）。
///
/// - 按 `entry_weeks` 过滤教学周：`week_no` 不在条目生效周内的条目跳过；
/// - 按该用户自己的 `slots` 将 `start_slot_no`/`end_slot_no` 换算成真实分钟
///   （区间 = 起始节次的 start_time 至 结束节次的 end_time）；
/// - 缺节次（该 weekday 下无对应 slot_no，或钟点非法）的条目跳过；
/// - 换算后 `end <= start` 的条目跳过（防御性，正常数据不会出现）。
///
/// 输出按 `(start, end, source_entry_ids)` 排序，保证确定性。
pub fn to_minute_intervals(
    entries: &[ScheduleEntry],
    slots: &[TimeSlot],
    week_no: i64,
    entry_weeks: &[ScheduleEntryWeek],
) -> Vec<MinuteInterval> {
    let mut out: Vec<MinuteInterval> = entries
        .iter()
        .filter(|e| {
            entry_weeks
                .iter()
                .any(|w| w.entry_id == e.id && w.week_no == week_no)
        })
        .filter_map(|e| {
            let start_slot = find_slot(slots, e.weekday, e.start_slot_no)?;
            let end_slot = find_slot(slots, e.weekday, e.end_slot_no)?;
            let start = parse_hhmm(&start_slot.start_time)?;
            let end = parse_hhmm(&end_slot.end_time)?;
            if end <= start {
                return None;
            }
            Some(MinuteInterval {
                start,
                end,
                source_entry_ids: vec![e.id.clone()],
            })
        })
        .collect();
    out.sort_by(|a, b| {
        (&a.start, &a.end, &a.source_entry_ids).cmp(&(&b.start, &b.end, &b.source_entry_ids))
    });
    out
}

/// 节次模式换算（§6.4 `slots`）：缺作息时**不依赖时间配置**，
/// 直接把条目映射为节次半开区间 `[start_slot_no, end_slot_no + 1)`。
/// 第 1-2 节 = `[1,3)`，与「第 3 节开始」不相接。
pub fn to_slot_intervals(
    entries: &[ScheduleEntry],
    week_no: i64,
    entry_weeks: &[ScheduleEntryWeek],
) -> Vec<MinuteInterval> {
    let mut out: Vec<MinuteInterval> = entries
        .iter()
        .filter(|e| {
            entry_weeks
                .iter()
                .any(|w| w.entry_id == e.id && w.week_no == week_no)
        })
        .filter_map(|e| {
            let start = e.start_slot_no;
            let end = e.end_slot_no + 1;
            if end <= start {
                return None;
            }
            Some(MinuteInterval {
                start,
                end,
                source_entry_ids: vec![e.id.clone()],
            })
        })
        .collect();
    out.sort_by(|a, b| {
        (&a.start, &a.end, &a.source_entry_ids).cmp(&(&b.start, &b.end, &b.source_entry_ids))
    });
    out
}

// ---------------------------------------------------------------------------
// 步骤 2：区间合并
// ---------------------------------------------------------------------------

/// 区间 id 并集：合并、去重、按字典序稳定排序（compare:v1 契约）。
fn union_ids(a: &[String], b: &[String]) -> Vec<String> {
    let mut v: Vec<String> = Vec::with_capacity(a.len() + b.len());
    for x in a.iter().chain(b.iter()) {
        if !v.contains(x) {
            v.push(x.clone());
        }
    }
    v.sort();
    v
}

/// 按开始时间排序后合并：重叠与首尾相接（`next.start <= cur.end`）均合并。
///
/// 合并区间的 `source_entry_ids` 取并集（去重、字典序稳定排序），
/// 供展示层回溯原始课程项（展示保留原始课程项，不受合并影响）。
///
/// 输出为满足不变量的规范集：两两不重叠且不相接、按 start 升序。
pub fn merge_intervals(intervals: &[MinuteInterval]) -> Vec<MinuteInterval> {
    let mut sorted: Vec<&MinuteInterval> = intervals.iter().collect();
    sorted.sort_by(|a, b| (&a.start, &a.end, &a.source_entry_ids).cmp(&(&b.start, &b.end, &b.source_entry_ids)));
    let mut out: Vec<MinuteInterval> = Vec::new();
    for iv in sorted {
        if iv.end <= iv.start {
            continue; // 忽略零/负时长区间
        }
        match out.last_mut() {
            Some(cur) if iv.start <= cur.end => {
                if iv.end > cur.end {
                    cur.end = iv.end;
                }
                cur.source_entry_ids = union_ids(&cur.source_entry_ids, &iv.source_entry_ids);
            }
            _ => out.push(iv.clone()),
        }
    }
    out
}

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

type UserBusy<'a> = &'a [(String, Vec<MinuteInterval>)];

/// 规范化某用户区间集（排序合并，丢弃 id 信息——id 在交集结果中置空）。
fn normalize(intervals: &[MinuteInterval]) -> Vec<MinuteInterval> {
    merge_intervals(intervals)
        .into_iter()
        .map(|iv| MinuteInterval {
            start: iv.start,
            end: iv.end,
            source_entry_ids: vec![],
        })
        .collect()
}

/// 裁剪到半开窗口 `[ws, we)`。
fn clip(intervals: &[MinuteInterval], ws: i64, we: i64) -> Vec<MinuteInterval> {
    intervals
        .iter()
        .filter_map(|iv| {
            let s = iv.start.max(ws);
            let e = iv.end.min(we);
            if e > s {
                Some(MinuteInterval {
                    start: s,
                    end: e,
                    source_entry_ids: iv.source_entry_ids.clone(),
                })
            } else {
                None
            }
        })
        .collect()
}

/// 两个规范区间集（升序、两两不相交）的交集，结果 source_entry_ids 置空。
fn intersect_sets(a: &[MinuteInterval], b: &[MinuteInterval]) -> Vec<MinuteInterval> {
    let mut out = Vec::new();
    let (mut i, mut j) = (0usize, 0usize);
    while i < a.len() && j < b.len() {
        let s = a[i].start.max(b[j].start);
        let e = a[i].end.min(b[j].end);
        if e > s {
            out.push(MinuteInterval {
                start: s,
                end: e,
                source_entry_ids: vec![],
            });
        }
        if a[i].end <= b[j].end {
            i += 1;
        } else {
            j += 1;
        }
    }
    out
}

/// 全员忙碌并集（各自规范化后取并集再合并），裁剪到窗口。
fn busy_union(busy_by_user: UserBusy, ws: i64, we: i64) -> Vec<MinuteInterval> {
    let mut all: Vec<MinuteInterval> = Vec::new();
    for (_, intervals) in busy_by_user.iter() {
        all.extend(normalize(intervals));
    }
    let merged = merge_intervals(&all);
    clip(&merged, ws, we)
        .into_iter()
        .map(|iv| MinuteInterval {
            start: iv.start,
            end: iv.end,
            source_entry_ids: vec![],
        })
        .collect()
}

/// 规范集 `busy` 在窗口 `[ws, we)` 内的补集。
fn complement(busy: &[MinuteInterval], ws: i64, we: i64) -> Vec<MinuteInterval> {
    let mut out = Vec::new();
    let mut cursor = ws;
    for iv in busy {
        if iv.start > cursor {
            out.push(MinuteInterval {
                start: cursor,
                end: iv.start.min(we),
                source_entry_ids: vec![],
            });
        }
        cursor = cursor.max(iv.end);
        if cursor >= we {
            break;
        }
    }
    if we > cursor {
        out.push(MinuteInterval {
            start: cursor,
            end: we,
            source_entry_ids: vec![],
        });
    }
    out.retain(|iv| iv.end > iv.start);
    out
}

// ---------------------------------------------------------------------------
// 步骤 3：两两冲突
// ---------------------------------------------------------------------------

/// 两两求正时长交集：`max(a.start, b.start) < min(a.end, b.end)`。
///
/// 输入为各用户已合并忙碌区间（busyByUser）；无数据参与者不在输入中。
/// 冲突按 `(user_a, user_b, start, end)` 稳定排序。
/// 输入列表中靠前的用户充当 `user_a`（每对只报一次）。
pub fn find_pairwise_conflicts(
    busy_by_user: &[(String, Vec<MinuteInterval>)],
) -> Vec<PairwiseConflict> {
    let mut out = Vec::new();
    for i in 0..busy_by_user.len() {
        for j in (i + 1)..busy_by_user.len() {
            // 字典序小者为 user_a：输出与输入顺序无关（跨语言夹具一致性，ADR-MAIN-9）
            let ((user_a, a), (user_b, b)) = if busy_by_user[i].0 <= busy_by_user[j].0 {
                (&busy_by_user[i], &busy_by_user[j])
            } else {
                (&busy_by_user[j], &busy_by_user[i])
            };
            // merge_intervals 规范化结构同时保留 source_entry_ids（供回溯）
            let na = merge_intervals(a);
            let nb = merge_intervals(b);
            for x in na.iter() {
                for y in nb.iter() {
                    let s = x.start.max(y.start);
                    let e = x.end.min(y.end);
                    if e > s {
                        out.push(PairwiseConflict {
                            user_a: user_a.clone(),
                            user_b: user_b.clone(),
                            start: s,
                            end: e,
                            source_entry_ids_a: x.source_entry_ids.clone(),
                            source_entry_ids_b: y.source_entry_ids.clone(),
                        });
                    }
                }
            }
        }
    }
    out.sort_by(|p, q| {
        (&p.user_a, &p.user_b, p.start, p.end).cmp(&(&q.user_a, &q.user_b, q.start, q.end))
    });
    out
}

// ---------------------------------------------------------------------------
// 步骤 4：共同忙碌 / 共同空闲
// ---------------------------------------------------------------------------

/// 全员忙碌交集，裁剪到窗口 `[window_start, window_end)`。
///
/// `source_entry_ids` 置空（交集区间跨越多个来源，回溯以两两冲突与
/// 各用户 busyByUser 为准）。空输入或非法窗口返回空集。
pub fn find_common_busy(
    busy_by_user: &[(String, Vec<MinuteInterval>)],
    window_start: i64,
    window_end: i64,
) -> Vec<MinuteInterval> {
    if window_start >= window_end || busy_by_user.is_empty() {
        return vec![];
    }
    let mut acc = vec![MinuteInterval {
        start: window_start,
        end: window_end,
        source_entry_ids: vec![],
    }];
    for (_, intervals) in busy_by_user.iter() {
        acc = intersect_sets(&acc, &normalize(intervals));
        if acc.is_empty() {
            break;
        }
    }
    acc
}

/// 共同空闲 = 窗口内全员忙碌并集的补集，过滤时长小于
/// `min_free_minutes` 的区间（阈值 0 表示不过滤）。
pub fn find_common_free(
    busy_by_user: &[(String, Vec<MinuteInterval>)],
    window_start: i64,
    window_end: i64,
    min_free_minutes: i64,
) -> Vec<MinuteInterval> {
    if window_start >= window_end {
        return vec![];
    }
    let union = busy_union(busy_by_user, window_start, window_end);
    let mut free = complement(&union, window_start, window_end);
    free.retain(|iv| iv.end - iv.start >= min_free_minutes);
    free
}

// ---------------------------------------------------------------------------
// 步骤 5：时间轴分段
// ---------------------------------------------------------------------------

/// 以所有区间端点（裁剪到窗口后）切分共享时间轴，逐段分类：
/// 无人忙碌 → `ALL_FREE`；全体忙碌 → `ALL_BUSY`；其余 → `PARTIAL_BUSY`。
///
/// `busy_user_ids` 按用户 id 字典序排序，保证与输入顺序无关的确定性。
/// 无任何参与者时整窗为 `ALL_FREE` 单段（无 busy_user_ids 可标）。
pub fn build_timeline_segments(
    busy_by_user: &[(String, Vec<MinuteInterval>)],
    window_start: i64,
    window_end: i64,
) -> Vec<TimelineSegment> {
    if window_start >= window_end {
        return vec![];
    }
    let mut points: Vec<i64> = vec![window_start, window_end];
    let mut per_user: Vec<(String, Vec<MinuteInterval>)> = Vec::new();
    for (user, intervals) in busy_by_user.iter() {
        let clipped = clip(&normalize(intervals), window_start, window_end);
        for iv in clipped.iter() {
            points.push(iv.start);
            points.push(iv.end);
        }
        per_user.push((user.clone(), clipped));
    }
    points.sort_unstable();
    points.dedup();

    let user_count = per_user.len();
    let mut ids: Vec<String> = per_user.iter().map(|(u, _)| u.clone()).collect();
    ids.sort();

    let mut out = Vec::new();
    for w in points.windows(2) {
        let (s, e) = (w[0], w[1]);
        if e <= s {
            continue;
        }
        let busy: Vec<String> = ids
            .iter()
            .filter(|id| {
                per_user
                    .iter()
                    .find(|(u, _)| u == *id)
                    .map(|(_, ivs)| ivs.iter().any(|iv| iv.start <= s && e <= iv.end))
                    .unwrap_or(false)
            })
            .cloned()
            .collect();
        let kind = if busy.is_empty() {
            SegmentKind::AllFree
        } else if busy.len() == user_count {
            SegmentKind::AllBusy
        } else {
            SegmentKind::PartialBusy
        };
        out.push(TimelineSegment {
            start: s,
            end: e,
            kind,
            busy_user_ids: busy,
        });
    }
    out
}
