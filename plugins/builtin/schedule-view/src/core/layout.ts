// 周视图布局模型 pure core（§6.2 视图 / ADR-MAIN-33）。
// 线性比例定位：top = (startMinute − viewportStart) × pxPerMinute；
// height = elapsedMinutes × pxPerMinute。缩放只改 pxPerMinute（垂直维度），
// 不钳制最小高度（不得压扁长课）；短课用透明扩展热区 + 列表等价物。

import {
  calculateDurations,
  entrySegments,
  formatDurations,
  formatHhmm,
  resolveEntryInterval,
  slotLabelRange,
  weekdayLabel,
} from "./time";
import type { EntryWithWeeks, TimeSlot } from "./types";

export const DEFAULT_PX_PER_MINUTE = 1.0;
export const PX_PER_MINUTE_MIN = 0.8;
export const PX_PER_MINUTE_MAX = 1.2;
export const ZOOM_LEVELS: readonly number[] = [0.8, 0.9, 1.0, 1.1, 1.2];
export const DEFAULT_MIN_HIT_HEIGHT_PX = 24;

export function clampPxPerMinute(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PX_PER_MINUTE;
  return Math.min(PX_PER_MINUTE_MAX, Math.max(PX_PER_MINUTE_MIN, value));
}

export function zoomLevelIndex(pxPerMinute: number): number {
  const clamped = clampPxPerMinute(pxPerMinute);
  let best = 0;
  for (let i = 1; i < ZOOM_LEVELS.length; i += 1) {
    if (Math.abs(ZOOM_LEVELS[i] - clamped) < Math.abs(ZOOM_LEVELS[best] - clamped)) best = i;
  }
  return best;
}

export function positionByMinute(
  minute: number,
  viewportStartMinute: number,
  pxPerMinute: number,
): number {
  return (minute - viewportStartMinute) * pxPerMinute;
}

export function heightByMinutes(elapsedMinutes: number, pxPerMinute: number): number {
  return elapsedMinutes * pxPerMinute;
}

export interface LayoutSegment {
  kind: "teaching" | "break";
  /** 相对课程块顶部（px）。 */
  topPx: number;
  heightPx: number;
  startMinute: number;
  endMinute: number;
  label: string | null;
  slotNo: number | null;
}

export interface PositionedEntry {
  entry: EntryWithWeeks;
  weekday: number;
  startMinute: number;
  endMinute: number;
  elapsedMinutes: number;
  teachingMinutes: number;
  /** 相对时间轴顶部（px）。 */
  topPx: number;
  heightPx: number;
  /** 透明热区（短课扩展；普通课等于自身）。 */
  hitTopPx: number;
  hitHeightPx: number;
  hitExpanded: boolean;
  lane: number;
  laneCount: number;
  leftPct: number;
  widthPct: number;
  conflict: boolean;
  segments: LayoutSegment[];
  durationText: string;
  dualDuration: boolean;
  timeRange: string;
  slotLabel: string;
  weekdayLabel: string;
}

export interface RulerTick {
  minute: number;
  topPx: number;
  label: string;
}

export interface WeekLayoutOptions {
  weekdays?: readonly number[];
  pxPerMinute?: number;
  viewportStartMinute?: number;
  viewportEndMinute?: number;
  minHitHeightPx?: number;
  tickMinutes?: number;
}

export interface WeekLayout {
  weekdays: number[];
  pxPerMinute: number;
  viewportStartMinute: number;
  viewportEndMinute: number;
  totalHeightPx: number;
  minHitHeightPx: number;
  ticks: RulerTick[];
  entries: PositionedEntry[];
  byWeekday: Map<number, PositionedEntry[]>;
  conflictGroups: number;
  /** 是否存在短课热区扩展（UI 提示"列表等价"）。 */
  hasExpandedHit: boolean;
}

/** 从节次与条目换算出时间轴范围（跨星期取最早开始/最晚结束）。 */
export function resolveViewport(
  entries: readonly EntryWithWeeks[],
  slots: readonly TimeSlot[],
  weekdays: readonly number[],
  overrideStart?: number,
  overrideEnd?: number,
): { startMinute: number; endMinute: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  const visible = new Set(weekdays);
  for (const slot of slots) {
    if (!visible.has(slot.weekday)) continue;
    const a = parseClock(slot.start_time);
    const b = parseClock(slot.end_time);
    if (a !== null && b !== null && b > a) {
      min = Math.min(min, a);
      max = Math.max(max, b);
    }
  }
  for (const entry of entries) {
    if (!visible.has(entry.weekday)) continue;
    const interval = resolveEntryInterval(entry, slots);
    if (!interval || interval.endMinute <= interval.startMinute) continue;
    min = Math.min(min, interval.startMinute);
    max = Math.max(max, interval.endMinute);
  }
  let start = overrideStart ?? (Number.isFinite(min) ? min : 8 * 60);
  let end = overrideEnd ?? (Number.isFinite(max) ? max : 18 * 60);
  if (!Number.isFinite(start)) start = 8 * 60;
  if (!Number.isFinite(end)) end = 18 * 60;
  if (end <= start) end = start + 60;
  return { startMinute: start, endMinute: end };
}

function parseClock(text: string): number | null {
  if (text.length !== 5 || text[2] !== ":") return null;
  const h = Number(text.slice(0, 2));
  const m = Number(text.slice(3, 5));
  if (!Number.isInteger(h) || !Number.isInteger(m) || h > 23 || m > 59) return null;
  return h * 60 + m;
}

function comparePositioned(a: PositionedEntry, b: PositionedEntry): number {
  return (
    a.startMinute - b.startMinute ||
    a.endMinute - b.endMinute ||
    (a.entry.course_name < b.entry.course_name
      ? -1
      : a.entry.course_name > b.entry.course_name
        ? 1
        : 0) ||
    (a.entry.logical_entry_id < b.entry.logical_entry_id ? -1 : 1)
  );
}

/**
 * 构建周视图布局。同用户（同一课表）同日重叠课程在同一列内水平错开；
 * 严格重叠才算冲突（08:45 结束 / 08:45 开始首尾相接不冲突）。
 */
export function buildWeekLayout(
  entries: readonly EntryWithWeeks[],
  slots: readonly TimeSlot[],
  options: WeekLayoutOptions = {},
): WeekLayout {
  const weekdays = [...(options.weekdays ?? [1, 2, 3, 4, 5, 6, 7])]
    .filter((w) => w >= 1 && w <= 7)
    .sort((a, b) => a - b);
  const pxPerMinute = clampPxPerMinute(options.pxPerMinute ?? DEFAULT_PX_PER_MINUTE);
  const viewport = resolveViewport(
    entries,
    slots,
    weekdays,
    options.viewportStartMinute,
    options.viewportEndMinute,
  );
  const totalHeightPx = heightByMinutes(
    viewport.endMinute - viewport.startMinute,
    pxPerMinute,
  );
  const minHitHeightPx = Math.max(0, options.minHitHeightPx ?? DEFAULT_MIN_HIT_HEIGHT_PX);
  const visible = new Set(weekdays);
  const positioned: PositionedEntry[] = [];

  for (const entry of entries) {
    if (!visible.has(entry.weekday)) continue;
    const interval = resolveEntryInterval(entry, slots);
    if (!interval || interval.endMinute <= interval.startMinute) continue;
    const elapsedMinutes = interval.endMinute - interval.startMinute;
    const heightPx = heightByMinutes(elapsedMinutes, pxPerMinute);
    const topPx = positionByMinute(interval.startMinute, viewport.startMinute, pxPerMinute);
    const durations = calculateDurations(entry, slots);
    const teachingMinutes = durations ? durations.teachingMinutes : 0;
    const display = durations ? formatDurations(durations) : { text: "时长不可用", dual: false };
    const segments = buildSegments(entry, slots, interval.startMinute, pxPerMinute);
    let hitTopPx = topPx;
    let hitHeightPx = heightPx;
    if (heightPx < minHitHeightPx) {
      hitHeightPx = Math.min(minHitHeightPx, Math.max(totalHeightPx, heightPx));
      hitTopPx = topPx - (hitHeightPx - heightPx) / 2;
      if (hitTopPx < 0) hitTopPx = 0;
      if (hitTopPx + hitHeightPx > totalHeightPx) {
        hitTopPx = Math.max(0, totalHeightPx - hitHeightPx);
      }
    }
    const a = formatHhmm(interval.startMinute) ?? "--:--";
    const b = formatHhmm(interval.endMinute) ?? "--:--";
    positioned.push({
      entry,
      weekday: entry.weekday,
      startMinute: interval.startMinute,
      endMinute: interval.endMinute,
      elapsedMinutes,
      teachingMinutes,
      topPx,
      heightPx,
      hitTopPx,
      hitHeightPx,
      hitExpanded: hitHeightPx > heightPx + 0.01,
      lane: 0,
      laneCount: 1,
      leftPct: 0,
      widthPct: 100,
      conflict: false,
      segments,
      durationText: display.text,
      dualDuration: display.dual,
      timeRange: `${a}–${b}`,
      slotLabel: slotLabelRange(slots, entry.weekday, entry.start_slot_no, entry.end_slot_no),
      weekdayLabel: weekdayLabel(entry.weekday),
    });
  }

  let conflictGroups = 0;
  for (const weekday of weekdays) {
    const day = positioned.filter((p) => p.weekday === weekday).sort(comparePositioned);
    let group: PositionedEntry[] = [];
    let groupMaxEnd = Number.NEGATIVE_INFINITY;
    const flush = (): void => {
      if (group.length === 0) return;
      const laneEnds: number[] = [];
      for (const item of group) {
        let lane = laneEnds.findIndex((end) => end <= item.startMinute);
        if (lane === -1) {
          lane = laneEnds.length;
          laneEnds.push(item.endMinute);
        } else {
          laneEnds[lane] = item.endMinute;
        }
        item.lane = lane;
      }
      const laneCount = Math.max(1, laneEnds.length);
      let groupHasConflict = false;
      for (const item of group) {
        // 严格重叠才冲突；同一连通分量内被桥接但实际不相交的课程不标冲突。
        const conflicting = group.some(
          (other) =>
            other !== item &&
            other.startMinute < item.endMinute &&
            item.startMinute < other.endMinute,
        );
        item.conflict = conflicting;
        if (conflicting) groupHasConflict = true;
      }
      if (groupHasConflict) conflictGroups += 1;
      for (const item of group) {
        item.laneCount = laneCount;
        item.leftPct = (item.lane / laneCount) * 100;
        item.widthPct = 100 / laneCount;
      }
      group = [];
      groupMaxEnd = Number.NEGATIVE_INFINITY;
    };
    for (const item of day) {
      if (group.length > 0 && item.startMinute >= groupMaxEnd) flush();
      group.push(item);
      groupMaxEnd = Math.max(groupMaxEnd, item.endMinute);
    }
    flush();
  }

  const ticks = buildTimeRuler(
    viewport.startMinute,
    viewport.endMinute,
    pxPerMinute,
    options.tickMinutes ?? 60,
  );
  const all = [...positioned].sort(
    (a, b) => a.weekday - b.weekday || comparePositioned(a, b),
  );
  const byWeekday = new Map<number, PositionedEntry[]>();
  for (const weekday of weekdays) byWeekday.set(weekday, []);
  for (const item of all) byWeekday.get(item.weekday)?.push(item);
  return {
    weekdays,
    pxPerMinute,
    viewportStartMinute: viewport.startMinute,
    viewportEndMinute: viewport.endMinute,
    totalHeightPx,
    minHitHeightPx,
    ticks,
    entries: all,
    byWeekday,
    conflictGroups,
    hasExpandedHit: all.some((p) => p.hitExpanded),
  };
}

function buildSegments(
  entry: EntryWithWeeks,
  slots: readonly TimeSlot[],
  entryStartMinute: number,
  pxPerMinute: number,
): LayoutSegment[] {
  return entrySegments(entry, slots).map((seg) => ({
    kind: seg.kind,
    topPx: (seg.startMinute - entryStartMinute) * pxPerMinute,
    heightPx: (seg.endMinute - seg.startMinute) * pxPerMinute,
    startMinute: seg.startMinute,
    endMinute: seg.endMinute,
    label: seg.kind === "teaching" ? seg.label : null,
    slotNo: seg.kind === "teaching" ? seg.slotNo : null,
  }));
}

export function buildTimeRuler(
  viewportStartMinute: number,
  viewportEndMinute: number,
  pxPerMinute: number,
  stepMinutes = 60,
): RulerTick[] {
  if (stepMinutes <= 0) return [];
  const ticks: RulerTick[] = [];
  const first = Math.ceil(viewportStartMinute / stepMinutes) * stepMinutes;
  for (let minute = first; minute <= viewportEndMinute; minute += stepMinutes) {
    const label = formatHhmm(minute);
    if (!label) continue;
    ticks.push({
      minute,
      topPx: (minute - viewportStartMinute) * pxPerMinute,
      label,
    });
  }
  return ticks;
}

export interface MobileCard {
  entry: EntryWithWeeks;
  weekday: number;
  weekdayLabel: string;
  startTime: string;
  timeRange: string;
  slotLabel: string;
  durationText: string;
  dualDuration: boolean;
  conflict: boolean;
  /** 小型比例条相对当日时间轴的位置/宽度（%）。 */
  barLeftPct: number;
  barWidthPct: number;
}

/** 窄窗卡片：按开始时间排序；含节次、起止、时长、小型比例条。 */
export function buildMobileCards(layout: WeekLayout, weekday: number): MobileCard[] {
  const span = layout.viewportEndMinute - layout.viewportStartMinute;
  const items = [...(layout.byWeekday.get(weekday) ?? [])].sort(comparePositioned);
  return items.map((item) => ({
    entry: item.entry,
    weekday,
    weekdayLabel: item.weekdayLabel,
    startTime: formatHhmm(item.startMinute) ?? "--:--",
    timeRange: item.timeRange,
    slotLabel: item.slotLabel,
    durationText: item.durationText,
    dualDuration: item.dualDuration,
    conflict: item.conflict,
    barLeftPct: span > 0 ? ((item.startMinute - layout.viewportStartMinute) / span) * 100 : 0,
    barWidthPct: span > 0 ? (item.elapsedMinutes / span) * 100 : 0,
  }));
}
