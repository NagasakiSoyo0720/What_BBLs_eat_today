// ViewModel 构建（纯函数，§8.1/§6.4）：列布局、段分类、文字标签。
// 只产出可 JSON 化的数据；颜色只给 token 变量名（身份色六对），不产出具体色值。
// 关键展示规则：
// - 每段忙碌/空闲都有「图标语义 + 文字标签」，不依赖颜色传达信息；
// - 无数据参与者单独成列并标「无数据」，不参与空闲口径；
// - 全部参与者无数据时不产出任何「空闲」声明（防止把无数据当空闲）。

import { findSlot, formatHhmm, parseHhmm, toMinuteIntervals, toSlotIntervals } from "./intervals";
import type {
  CompareEntry,
  CompareInput,
  CompareParticipant,
  CompareResult,
  MinuteInterval,
  SegmentKind,
} from "./types";

export const MIN_PARTICIPANTS = 2;
export const MAX_PARTICIPANTS = 6;
export const MIN_FREE_OPTIONS: readonly number[] = [0, 15, 30, 45, 60];
export const DEFAULT_MIN_FREE_MINUTES = 30;

const WEEKDAY_NAMES: readonly string[] = [
  "",
  "周一",
  "周二",
  "周三",
  "周四",
  "周五",
  "周六",
  "周日",
];

export function weekdayLabel(weekday: number): string {
  return WEEKDAY_NAMES[weekday] ?? `第 ${weekday} 天`;
}

const PERSON_COUNT = 6;

export interface CompareBlockView {
  entry_id: string;
  course_name: string;
  teacher: string;
  start: number;
  end: number;
  time_label: string;
  top_pct: number;
  height_pct: number;
  conflict: boolean;
  conflict_with: string[];
  conflict_label: string;
}

export interface CompareColumnView {
  user_id: string;
  display_name: string;
  has_data: boolean;
  color_index: number;
  color_fg_var: string;
  color_bg_var: string;
  blocks: CompareBlockView[];
  entry_count: number;
  conflict_count: number;
  outside_count: number;
  busy_label: string;
  no_data_label: string;
}

export interface CompareSegmentView {
  start: number;
  end: number;
  kind: SegmentKind;
  label: string;
  time_label: string;
  busy_user_ids: string[];
  busy_names: string[];
  left_pct: number;
  width_pct: number;
  aria_label: string;
}

export interface CompareIntervalView {
  start: number;
  end: number;
  time_label: string;
  duration_label: string;
  aria_label: string;
}

export interface CompareFreeSlotView extends CompareIntervalView {
  duration_minutes: number;
}

export interface RulerTickView {
  minute: number;
  text: string;
  top_pct: number;
}

export interface CompareNoDataView {
  user_id: string;
  display_name: string;
  label: string;
}

export interface CompareNarrowView {
  participants: CompareColumnView[];
  free_slots: CompareFreeSlotView[];
  free_note: string;
}

export interface CompareDayView {
  weekday: number;
  weekday_label: string;
  week_label: string;
  window_start: number;
  window_end: number;
  window_label: string;
  threshold_minutes: number;
  threshold_label: string;
  title: string;
  summary: string;
  ruler_ticks: RulerTickView[];
  columns: CompareColumnView[];
  segments: CompareSegmentView[];
  common_busy: CompareIntervalView[];
  common_free: CompareFreeSlotView[];
  no_data: CompareNoDataView[];
  narrow: CompareNarrowView;
  data_participants: number;
  total_participants: number;
  conflict_count: number;
}

export interface CompareViewOptions {
  /** 教学周文案（如「第 3 周」），用于标题。 */
  week_label?: string;
  weekday?: number;
  /** 兜底显示名（参与者自身未带 display_name 时）。 */
  display_names?: Record<string, string>;
}

/** 时长文案：90 → 「1 小时 30 分钟」；用于共同空闲等数字信息（.tnum）。 */
export function formatDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "0 分钟";
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours === 0) return `${rest} 分钟`;
  if (rest === 0) return `${hours} 小时`;
  return `${hours} 小时 ${rest} 分钟`;
}

export function formatTimeRange(start: number, end: number): string {
  return `${formatHhmm(start)}–${formatHhmm(end)}`;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function percentOf(minute: number, windowStart: number, span: number): number {
  return round4(((minute - windowStart) / span) * 100);
}

function buildRulerTicks(
  windowStart: number,
  windowEnd: number,
  span: number,
  mode: "minutes" | "slots" = "minutes",
): RulerTickView[] {
  if (mode === "slots") {
    const ticks: RulerTickView[] = [];
    for (let slot = Math.max(1, windowStart); slot <= windowEnd; slot += 1) {
      ticks.push({
        minute: slot,
        text: `第${slot}节`,
        top_pct: percentOf(slot, windowStart, span),
      });
    }
    return ticks;
  }
  const minutes: number[] = [];
  if (windowEnd > windowStart) {
    const push = (m: number) => {
      if (m >= windowStart && m <= windowEnd && !minutes.includes(m)) minutes.push(m);
    };
    push(windowStart);
    const firstHour = Math.ceil(windowStart / 60) * 60;
    for (let m = firstHour; m < windowEnd; m += 60) push(m);
    push(windowEnd);
  }
  return minutes
    .sort((a, b) => a - b)
    .map((minute) => ({
      minute,
      text: formatHhmm(minute),
      top_pct: percentOf(minute, windowStart, span),
    }));
}

interface ConflictIndex {
  byUser: Map<string, Map<string, Set<string>>>;
  count: number;
}

function buildConflictIndex(result: CompareResult): ConflictIndex {
  const byUser = new Map<string, Map<string, Set<string>>>();
  let count = 0;
  const add = (userId: string, entryIds: readonly string[], otherUserId: string) => {
    let perEntry = byUser.get(userId);
    if (!perEntry) {
      perEntry = new Map();
      byUser.set(userId, perEntry);
    }
    for (const entryId of entryIds) {
      let others = perEntry.get(entryId);
      if (!others) {
        others = new Set();
        perEntry.set(entryId, others);
      }
      others.add(otherUserId);
    }
  };
  for (const c of result.pairwise_conflicts) {
    count += 1;
    add(c.user_a, c.source_entry_ids_a, c.user_b);
    add(c.user_b, c.source_entry_ids_b, c.user_a);
  }
  return { byUser, count };
}

function segmentLabel(kind: SegmentKind, busyCount: number, total: number): string {
  if (kind === "ALL_FREE") return total <= 1 ? "空闲" : "全员空闲";
  if (kind === "ALL_BUSY") return total <= 1 ? "忙碌" : "全员忙碌";
  return `${busyCount}/${total} 人忙碌`;
}

/**
 * 构建单日比对视图。data 参与者为 0 时（全部无数据）不产出任何空闲/忙碌声明，
 * 只给 columns 与 no_data，避免「无数据」被读成「空闲」。
 */
export function buildCompareView(
  result: CompareResult,
  input: CompareInput,
  options: CompareViewOptions = {},
): CompareDayView {
  const participants = input.participants ?? [];
  const mode = input.mode === "slots" ? "slots" : "minutes";
  const timeLabelOf = (start: number, end: number): string =>
    mode === "slots"
      ? end - 1 > start
        ? `第 ${start}–${end - 1} 节`
        : `第 ${start} 节`
      : formatTimeRange(start, end);
  const durationLabelOf = (value: number): string =>
    mode === "slots" ? `${value} 节` : formatDuration(value);
  const weekLabel = options.week_label ?? `第 ${input.week_no} 周`;
  const weekday = options.weekday ?? 0;
  const dayLabel = weekday > 0 ? weekdayLabel(weekday) : "当日";

  const names = new Map<string, string>();
  participants.forEach((p) => {
    const fallback = options.display_names?.[p.user_id];
    names.set(p.user_id, p.display_name || fallback || p.user_id);
  });
  const nameOf = (userId: string) => names.get(userId) ?? userId;

  const windowStart = Number(input.window?.start_minute ?? 0);
  const windowEnd = Number(input.window?.end_minute ?? 0);
  const span = windowEnd > windowStart ? windowEnd - windowStart : 1;
  const threshold = Number(input.min_free_minutes ?? 0);

  const conflicts = buildConflictIndex(result);

  const columns: CompareColumnView[] = [];
  let dataParticipants = 0;

  participants.forEach((p: CompareParticipant, index: number) => {
    const colorIndex = (index % PERSON_COUNT) + 1;
    const base: CompareColumnView = {
      user_id: p.user_id,
      display_name: nameOf(p.user_id),
      has_data: p.has_published_schedule,
      color_index: colorIndex,
      color_fg_var: `var(--person-${colorIndex}-fg)`,
      color_bg_var: `var(--person-${colorIndex}-bg)`,
      blocks: [],
      entry_count: 0,
      conflict_count: 0,
      outside_count: 0,
      busy_label: "无数据",
      no_data_label: p.has_published_schedule ? "" : "无数据",
    };
    if (!p.has_published_schedule) {
      columns.push(base);
      return;
    }
    dataParticipants += 1;

    const entryById = new Map<string, CompareEntry>();
    for (const entry of p.entries) entryById.set(entry.id, entry);
    const intervals =
      mode === "slots"
        ? toSlotIntervals(p.entries, Number(input.week_no))
        : toMinuteIntervals(p.entries, p.slots, Number(input.week_no));
    base.entry_count = intervals.length;

    const blocks: CompareBlockView[] = [];
    const conflictIds = conflicts.byUser.get(p.user_id);
    let outside = 0;
    for (const iv of intervals) {
      const entryId = iv.source_entry_ids[0] ?? "";
      if (iv.end <= windowStart || iv.start >= windowEnd) {
        outside += 1;
        continue;
      }
      const start = Math.max(iv.start, windowStart);
      const end = Math.min(iv.end, windowEnd);
      const entry = entryById.get(entryId);
      const others = Array.from(conflictIds?.get(entryId) ?? []).map(nameOf).sort();
      blocks.push({
        entry_id: entryId,
        course_name: entry?.course_name || "未命名课程",
        teacher: entry?.teacher ?? "",
        start: iv.start,
        end: iv.end,
        time_label: timeLabelOf(iv.start, iv.end),
        top_pct: percentOf(start, windowStart, span),
        height_pct: percentOf(end, windowStart, span) - percentOf(start, windowStart, span),
        conflict: others.length > 0,
        conflict_with: others,
        conflict_label: others.length > 0 ? `冲突：${others.join("、")}` : "",
      });
    }
    blocks.sort((a, b) => a.start - b.start || a.end - b.end);
    base.blocks = blocks;
    base.outside_count = outside;
    base.conflict_count = blocks.filter((b) => b.conflict).length;
    base.busy_label =
      intervals.length === 0 ? "无课" : `${intervals.length} ${mode === "slots" ? "节" : "节课"}`;
    columns.push(base);
  });

  const hasAnyData = dataParticipants > 0;

  const segments: CompareSegmentView[] = hasAnyData
    ? result.timeline_segments.map((seg) => {
        const busyNames = seg.busy_user_ids.map(nameOf);
        const label = segmentLabel(seg.kind, seg.busy_user_ids.length, dataParticipants);
        const timeLabel = timeLabelOf(seg.start, seg.end);
        return {
          start: seg.start,
          end: seg.end,
          kind: seg.kind,
          label,
          time_label: timeLabel,
          busy_user_ids: [...seg.busy_user_ids],
          busy_names: busyNames,
          left_pct: percentOf(seg.start, windowStart, span),
          width_pct: percentOf(seg.end, windowStart, span) - percentOf(seg.start, windowStart, span),
          aria_label:
            label + " " + timeLabel + (busyNames.length > 0 ? `（${busyNames.join("、")}）` : ""),
        };
      })
    : [];

  const toIntervalView = (iv: MinuteInterval): CompareIntervalView => {
    const timeLabel = timeLabelOf(iv.start, iv.end);
    const durationLabel = durationLabelOf(iv.end - iv.start);
    return {
      start: iv.start,
      end: iv.end,
      time_label: timeLabel,
      duration_label: durationLabel,
      aria_label: `${timeLabel}，${durationLabel}`,
    };
  };

  const commonBusy: CompareIntervalView[] = hasAnyData
    ? result.common_busy.map(toIntervalView)
    : [];

  const commonFree: CompareFreeSlotView[] = hasAnyData
    ? result.common_free.map((iv) => ({ ...toIntervalView(iv), duration_minutes: iv.end - iv.start }))
    : [];

  const noData: CompareNoDataView[] = columns
    .filter((c) => !c.has_data)
    .map((c) => ({ user_id: c.user_id, display_name: c.display_name, label: "无数据" }));

  const freeNote = commonFree.length > 0
    ? `共 ${commonFree.length} 段达到 ${durationLabelOf(threshold)}`
    : `没有达到 ${durationLabelOf(threshold)}的共同空闲`;

  const windowLabel = timeLabelOf(windowStart, windowEnd);
  const summary = hasAnyData
    ? `冲突 ${conflicts.count} 处 ・ 共同忙碌 ${commonBusy.length} 段 ・ 共同空闲 ${commonFree.length} 段`
    : "所选参与者均无已发布课表，不产生空闲结论";

  return {
    weekday,
    weekday_label: dayLabel,
    week_label: weekLabel,
    window_start: windowStart,
    window_end: windowEnd,
    window_label: windowLabel,
    threshold_minutes: threshold,
    threshold_label: `最短空闲 ${durationLabelOf(threshold)}`,
    title: `${dayLabel} · ${windowLabel}`,
    summary,
    ruler_ticks: buildRulerTicks(windowStart, windowEnd, span, mode),
    columns,
    segments,
    common_busy: commonBusy,
    common_free: commonFree,
    no_data: noData,
    narrow: {
      participants: columns,
      free_slots: commonFree,
      free_note: freeNote,
    },
    data_participants: dataParticipants,
    total_participants: participants.length,
    conflict_count: conflicts.count,
  };
}

/**
 * 默认比较窗口 = 所选用户在该日（或该日范围）有效节次的最早开始至最晚结束。
 * 只看已发布课表且当周生效的条目；无任何有效节次返回 null（壳给可调整的兜底窗口）。
 */
export function computeDefaultWindowRange(
  participants: readonly CompareParticipant[],
  weekNo: number,
  weekdays: readonly number[],
): { start_minute: number; end_minute: number } | null {
  let earliest = Number.POSITIVE_INFINITY;
  let latest = Number.NEGATIVE_INFINITY;
  for (const p of participants) {
    if (!p.has_published_schedule) continue;
    for (const entry of p.entries) {
      if (!weekdays.includes(entry.weekday)) continue;
      if (!Array.isArray(entry.weeks) || !entry.weeks.includes(weekNo)) continue;
      const startSlot = findSlot(p.slots, entry.weekday, entry.start_slot_no);
      const endSlot = findSlot(p.slots, entry.weekday, entry.end_slot_no);
      if (!startSlot || !endSlot) continue;
      const start = parseHhmm(startSlot.start_time);
      const end = parseHhmm(endSlot.end_time);
      if (start === null || end === null || end <= start) continue;
      if (start < earliest) earliest = start;
      if (end > latest) latest = end;
    }
  }
  if (!Number.isFinite(earliest) || !Number.isFinite(latest) || latest <= earliest) return null;
  return { start_minute: earliest, end_minute: latest };
}

export function computeDefaultWindow(
  participants: readonly CompareParticipant[],
  weekNo: number,
  weekday: number,
): { start_minute: number; end_minute: number } | null {
  return computeDefaultWindowRange(participants, weekNo, [weekday]);
}

/** 学期第几周：纯计算（today 作参数注入，禁止自取时钟）。 */
export function currentWeekOfTerm(termStartDate: string, today: string): number {
  const start = isoToDayNumber(termStartDate);
  const now = isoToDayNumber(today);
  if (start === null || now === null) return 1;
  const diff = now - start;
  if (diff < 0) return 1;
  return Math.floor(diff / 7) + 1;
}

function isoToDayNumber(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000);
}
