// 时间换算 pure core（镜像 core/src/time.rs；§7.7-2 分钟整数，禁止浮点小时）。
// 无 IO、不读取系统时钟、无宿主 API。

import type { EntryWithWeeks, ScheduleEntry, TimeSlot } from "./types";
import { formatWeekRanges } from "./dates";

/** 解析零填充 HH:mm → 自 00:00 起分钟整数；非法格式/越界返回 null。 */
export function parseHhmm(value: string): number | null {
  if (typeof value !== "string" || value.length !== 5 || value[2] !== ":") return null;
  for (const i of [0, 1, 3, 4]) {
    const c = value.charCodeAt(i);
    if (c < 48 || c > 57) return null;
  }
  const hour = (value.charCodeAt(0) - 48) * 10 + (value.charCodeAt(1) - 48);
  const minute = (value.charCodeAt(3) - 48) * 10 + (value.charCodeAt(4) - 48);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

/** 分钟整数 → 零填充 HH:mm（输入越界时返回 null）。 */
export function formatHhmm(minutes: number): string | null {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1439) return null;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function findSlot(
  slots: readonly TimeSlot[],
  weekday: number,
  slotNo: number,
): TimeSlot | undefined {
  return slots.find((s) => s.weekday === weekday && s.slot_no === slotNo);
}

export interface EntryInterval {
  startMinute: number;
  endMinute: number;
}

/**
 * 未绑定作息时的换算结果（ADR-14 / §6.3）：节次仍然有效，只是没有钟点。
 * 与「节次缺失/时间文本非法」的 null（无效）严格区分。
 */
export interface UnresolvedInterval {
  kind: "unresolved";
  startSlotNo: number;
  endSlotNo: number;
}

export interface Durations {
  elapsedMinutes: number;
  teachingMinutes: number;
}

export interface UnresolvedDurations {
  kind: "unresolved";
}

export type IntervalEntry = Pick<
  ScheduleEntry,
  "weekday" | "start_slot_no" | "end_slot_no"
>;

/**
 * 条目 → 当日真实起止分钟：起点=起始节 start_time，终点=结束节 end_time。
 * - `slots === null`：课表未提供作息 → 返回 `{kind:"unresolved"}`，**不是**无效；
 * - 节次缺失或时间文本非法 → 返回 null（无效/覆盖不足）。
 */
export function resolveEntryInterval(
  entry: IntervalEntry,
  slots: readonly TimeSlot[],
): EntryInterval | null;
export function resolveEntryInterval(entry: IntervalEntry, slots: null): UnresolvedInterval;
export function resolveEntryInterval(
  entry: IntervalEntry,
  slots: readonly TimeSlot[] | null,
): EntryInterval | UnresolvedInterval | null {
  if (slots === null) {
    return {
      kind: "unresolved",
      startSlotNo: entry.start_slot_no,
      endSlotNo: entry.end_slot_no,
    };
  }
  const startSlot = findSlot(slots, entry.weekday, entry.start_slot_no);
  const endSlot = findSlot(slots, entry.weekday, entry.end_slot_no);
  if (!startSlot || !endSlot) return null;
  const startMinute = parseHhmm(startSlot.start_time);
  const endMinute = parseHhmm(endSlot.end_time);
  if (startMinute === null || endMinute === null) return null;
  return { startMinute, endMinute };
}

/**
 * elapsedMinutes（真实跨度，含课间）与 teachingMinutes（Σ 覆盖节次时长）。
 * 未提供作息时返回 `{kind:"unresolved"}`——不编造时长；覆盖缺失/非法返回 null。
 */
export function calculateDurations(
  entry: IntervalEntry,
  slots: readonly TimeSlot[],
): Durations | null;
export function calculateDurations(entry: IntervalEntry, slots: null): UnresolvedDurations;
export function calculateDurations(
  entry: IntervalEntry,
  slots: readonly TimeSlot[] | null,
): Durations | UnresolvedDurations | null {
  if (slots === null) return { kind: "unresolved" };
  const interval = resolveEntryInterval(entry, slots);
  if (!interval) return null;
  let teachingMinutes = 0;
  for (let no = entry.start_slot_no; no <= entry.end_slot_no; no += 1) {
    const slot = findSlot(slots, entry.weekday, no);
    if (!slot) return null;
    const start = parseHhmm(slot.start_time);
    const end = parseHhmm(slot.end_time);
    if (start === null || end === null) return null;
    teachingMinutes += end - start;
  }
  return {
    elapsedMinutes: interval.endMinute - interval.startMinute,
    teachingMinutes,
  };
}

export interface DurationDisplay {
  text: string;
  dual: boolean;
}

/**
 * 时长展示（§6.2）：相等时只显示一个时长；否则
 * "跨度 90 分钟，授课 80 分钟" 式双显示。
 */
export function formatDurations(durations: Durations): DurationDisplay {
  if (durations.elapsedMinutes === durations.teachingMinutes) {
    return { text: `${durations.elapsedMinutes} 分钟`, dual: false };
  }
  return {
    text: `跨度 ${durations.elapsedMinutes} 分钟，授课 ${durations.teachingMinutes} 分钟`,
    dual: true,
  };
}

/** 条目时长展示；无法换算时返回 null。 */
export function entryDurationDisplay(
  entry: IntervalEntry,
  slots: readonly TimeSlot[],
): DurationDisplay | null {
  const d = calculateDurations(entry, slots);
  return d ? formatDurations(d) : null;
}

/** "08:00–09:40" 起止文本；无法换算时返回 null。 */
export function formatInterval(entry: IntervalEntry, slots: readonly TimeSlot[]): string | null {
  const interval = resolveEntryInterval(entry, slots);
  if (!interval) return null;
  const a = formatHhmm(interval.startMinute);
  const b = formatHhmm(interval.endMinute);
  return a && b ? `${a}–${b}` : null;
}

/**
 * 覆盖节次的显示名："第1节–第2节"；若单节只给一个名称。
 * 节次缺失时退化为 "第N节"。
 */
export function slotLabelRange(
  slots: readonly TimeSlot[],
  weekday: number,
  startSlotNo: number,
  endSlotNo: number,
): string {
  const start = findSlot(slots, weekday, startSlotNo);
  const end = findSlot(slots, weekday, endSlotNo);
  const startLabel = start?.label ?? `第${startSlotNo}节`;
  if (startSlotNo === endSlotNo) return startLabel;
  const endLabel = end?.label ?? `第${endSlotNo}节`;
  return `${startLabel}–${endLabel}`;
}

export interface TeachingSegment {
  kind: "teaching";
  slotNo: number;
  label: string;
  startMinute: number;
  endMinute: number;
}

export interface BreakSegment {
  kind: "break";
  startMinute: number;
  endMinute: number;
}

export type EntrySegment = TeachingSegment | BreakSegment;

/**
 * 条目内部的教学/课间分段：课间不建节次，但两节之间的空白要可见。
 * 返回按时间升序的分段；无法换算返回空数组。
 */
export function entrySegments(
  entry: IntervalEntry,
  slots: readonly TimeSlot[],
): EntrySegment[] {
  const segments: EntrySegment[] = [];
  let previousEnd: number | null = null;
  for (let no = entry.start_slot_no; no <= entry.end_slot_no; no += 1) {
    const slot = findSlot(slots, entry.weekday, no);
    if (!slot) return [];
    const start = parseHhmm(slot.start_time);
    const end = parseHhmm(slot.end_time);
    if (start === null || end === null) return [];
    if (previousEnd !== null && start > previousEnd) {
      segments.push({ kind: "break", startMinute: previousEnd, endMinute: start });
    }
    segments.push({
      kind: "teaching",
      slotNo: slot.slot_no,
      label: slot.label,
      startMinute: start,
      endMinute: end,
    });
    previousEnd = end;
  }
  return segments;
}

/** "周一" … "周日"；越界返回 "星期?"。 */
export function weekdayLabel(weekday: number): string {
  const labels = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  return labels[weekday - 1] ?? "星期?";
}

/** 一周视图的星期表头短名："一" … "日"。 */
export function weekdayShort(weekday: number): string {
  return ["一", "二", "三", "四", "五", "六", "日"][weekday - 1] ?? "?";
}

/** 条目摘要文本（列表/卡片副标题，不含 HTML）。 */
export function entryMetaText(entry: EntryWithWeeks): string {
  const parts: string[] = [];
  if (entry.teacher) parts.push(entry.teacher);
  if (entry.location) parts.push(entry.location);
  parts.push(`第${entry.start_slot_no}${
    entry.end_slot_no !== entry.start_slot_no ? `–${entry.end_slot_no}` : ""
  }节`);
  parts.push(`教学周 ${formatWeekRanges(entry.weeks)}`);
  return parts.join(" ・ ");
}
