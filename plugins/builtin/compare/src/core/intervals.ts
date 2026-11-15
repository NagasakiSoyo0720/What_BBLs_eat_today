// 区间换算 / 合并 / 交集（§6.4，compare:v1 前半程）。
// 全部为纯函数：无 DOM、无 host、无 fetch、无 Date.now、无 Math.random。
// 语义与 core/src/compare.rs 逐函数对齐（黄金夹具逐字段一致，ADR-MAIN-9）：
// - 半开区间 [start, end)；08:45 结束与 08:45 开始首尾相接不算冲突；
// - 正时长交集 max(a.start,b.start) < min(a.end,b.end)；
// - 每人每周课程先按开始排序再合并重叠/首尾相接，合并保留 sourceEntryIds；
// - 各用户用自己的时间配置换算真实分钟，禁止按「第几节」编号比较。

import type { CompareEntry, CompareSlot, MinuteInterval } from "./types";

/** "HH:mm" → 自 00:00 起的分钟数；非法格式返回 null。 */
export function parseHhmm(text: string): number | null {
  if (typeof text !== "string" || text.length !== 5 || text.charCodeAt(2) !== 58 /* ':' */) {
    return null;
  }
  const digit = (code: number): number => (code >= 48 && code <= 57 ? code - 48 : -1);
  const h1 = digit(text.charCodeAt(0));
  const h2 = digit(text.charCodeAt(1));
  const m1 = digit(text.charCodeAt(3));
  const m2 = digit(text.charCodeAt(4));
  if (h1 < 0 || h2 < 0 || m1 < 0 || m2 < 0) return null;
  const hour = h1 * 10 + h2;
  const minute = m1 * 10 + m2;
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

export function formatHhmm(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** 在节次表中查找 (weekday, slot_no)；找不到返回 undefined。 */
export function findSlot(
  slots: readonly CompareSlot[],
  weekday: number,
  slotNo: number,
): CompareSlot | undefined {
  return slots.find((s) => s.weekday === weekday && s.slot_no === slotNo);
}

/** source_entry_ids 的字典序比较（与 Rust Vec<String> 排序一致，用于确定性排序）。 */
function compareIdLists(a: readonly string[], b: readonly string[]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return a.length - b.length;
}

function compareIntervals(a: MinuteInterval, b: MinuteInterval): number {
  if (a.start !== b.start) return a.start - b.start;
  if (a.end !== b.end) return a.end - b.end;
  return compareIdLists(a.source_entry_ids, b.source_entry_ids);
}

/**
 * 步骤 1：按教学周过滤 + 按该用户自己的节次时间换算真实分钟。
 * 缺节次、钟点非法、end<=start 的条目一律跳过（防御性，正常数据不会出现）。
 * 输出按 (start, end, source_entry_ids) 排序，保证确定性。
 */
export function toMinuteIntervals(
  entries: readonly CompareEntry[],
  slots: readonly CompareSlot[],
  weekNo: number,
): MinuteInterval[] {
  const out: MinuteInterval[] = [];
  for (const entry of entries) {
    if (!Array.isArray(entry.weeks) || !entry.weeks.includes(weekNo)) continue;
    const startSlot = findSlot(slots, entry.weekday, entry.start_slot_no);
    const endSlot = findSlot(slots, entry.weekday, entry.end_slot_no);
    if (!startSlot || !endSlot) continue;
    const start = parseHhmm(startSlot.start_time);
    const end = parseHhmm(endSlot.end_time);
    if (start === null || end === null || end <= start) continue;
    out.push({ start, end, source_entry_ids: [entry.id] });
  }
  out.sort(compareIntervals);
  return out;
}

/**
 * 节次模式换算：不依赖时间配置，直接把条目映射为「节次半开区间」。
 * `[start_slot_no, end_slot_no + 1)`：第 1-2 节 = [1,3)，与「第 3 节开始」不相接。
 */
export function toSlotIntervals(
  entries: readonly CompareEntry[],
  weekNo: number,
): MinuteInterval[] {
  const out: MinuteInterval[] = [];
  for (const entry of entries) {
    if (!Array.isArray(entry.weeks) || !entry.weeks.includes(weekNo)) continue;
    const start = Number(entry.start_slot_no);
    const end = Number(entry.end_slot_no) + 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    out.push({ start, end, source_entry_ids: [entry.id] });
  }
  out.sort(compareIntervals);
  return out;
}

/** 条目 id 并集：去重、字典序稳定排序（比较契约）。 */
export function unionIds(a: readonly string[], b: readonly string[]): string[] {
  return Array.from(new Set([...a, ...b])).sort();
}

/**
 * 步骤 2：按开始排序后合并——重叠与首尾相接（next.start <= cur.end）均合并。
 * 合并区间保留 source_entry_ids 并集，供展示层回溯原始课程项。
 * 输出两两不重叠且不相接、按 start 升序。
 */
export function mergeIntervals(intervals: readonly MinuteInterval[]): MinuteInterval[] {
  const sorted = [...intervals].sort(compareIntervals);
  const out: MinuteInterval[] = [];
  for (const iv of sorted) {
    if (iv.end <= iv.start) continue; // 忽略零/负时长区间
    const cur = out.length > 0 ? out[out.length - 1] : undefined;
    if (cur && iv.start <= cur.end) {
      if (iv.end > cur.end) cur.end = iv.end;
      cur.source_entry_ids = unionIds(cur.source_entry_ids, iv.source_entry_ids);
    } else {
      out.push({ start: iv.start, end: iv.end, source_entry_ids: [...iv.source_entry_ids] });
    }
  }
  return out;
}

/** 合并并丢弃来源 id（内部集合运算用）。 */
export function normalizeIntervals(intervals: readonly MinuteInterval[]): MinuteInterval[] {
  return mergeIntervals(intervals).map((iv) => ({
    start: iv.start,
    end: iv.end,
    source_entry_ids: [],
  }));
}

/** 裁剪到半开窗口 [windowStart, windowEnd)，保留来源 id。 */
export function clipToWindow(
  intervals: readonly MinuteInterval[],
  windowStart: number,
  windowEnd: number,
): MinuteInterval[] {
  const out: MinuteInterval[] = [];
  for (const iv of intervals) {
    const start = Math.max(iv.start, windowStart);
    const end = Math.min(iv.end, windowEnd);
    if (end > start) out.push({ start, end, source_entry_ids: [...iv.source_entry_ids] });
  }
  return out;
}

/**
 * 两个规范区间集（升序、两两不相交）的交集；结果 source_entry_ids 置空。
 * 正时长交集：max(start) < min(end)。
 */
export function intersectIntervalSets(
  a: readonly MinuteInterval[],
  b: readonly MinuteInterval[],
): MinuteInterval[] {
  const out: MinuteInterval[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const start = Math.max(a[i].start, b[j].start);
    const end = Math.min(a[i].end, b[j].end);
    if (end > start) out.push({ start, end, source_entry_ids: [] });
    if (a[i].end <= b[j].end) i += 1;
    else j += 1;
  }
  return out;
}

/** 全员忙碌并集（各自规范化后取并集再合并），裁剪到窗口，来源 id 置空。 */
export function busyUnion(
  busyByUser: ReadonlyArray<readonly [string, readonly MinuteInterval[]]>,
  windowStart: number,
  windowEnd: number,
): MinuteInterval[] {
  const all: MinuteInterval[] = [];
  for (const [, intervals] of busyByUser) all.push(...normalizeIntervals(intervals));
  return clipToWindow(mergeIntervals(all), windowStart, windowEnd).map((iv) => ({
    start: iv.start,
    end: iv.end,
    source_entry_ids: [],
  }));
}

/** 规范集 busy 在窗口 [windowStart, windowEnd) 内的补集。 */
export function complement(
  busy: readonly MinuteInterval[],
  windowStart: number,
  windowEnd: number,
): MinuteInterval[] {
  const out: MinuteInterval[] = [];
  let cursor = windowStart;
  for (const iv of busy) {
    if (iv.start > cursor) {
      out.push({ start: cursor, end: Math.min(iv.start, windowEnd), source_entry_ids: [] });
    }
    cursor = Math.max(cursor, iv.end);
    if (cursor >= windowEnd) break;
  }
  if (windowEnd > cursor) {
    out.push({ start: cursor, end: windowEnd, source_entry_ids: [] });
  }
  return out.filter((iv) => iv.end > iv.start);
}
