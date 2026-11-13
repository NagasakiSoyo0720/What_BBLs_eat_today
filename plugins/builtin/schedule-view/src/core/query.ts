// 课表查询 pure core（§6.2 查询）：所有者/学期/教学周/星期或日期范围/关键字，
// 默认当前版本，所有者可切历史；按开始分钟/结束分钟/课程名稳定排序。

import { entryOccursInRange, formatWeekRanges } from "./dates";
import { formatHhmm, resolveEntryInterval, slotLabelRange } from "./time";
import type {
  EntryWithWeeks,
  Schedule,
  ScheduleEntry,
  ScheduleEntryWeek,
  TimeConfig,
  TimeSlot,
} from "./types";

export interface ScheduleData {
  schedules: readonly Schedule[];
  entries: readonly ScheduleEntry[];
  weeks: readonly ScheduleEntryWeek[];
  configs?: readonly TimeConfig[];
  slots?: readonly TimeSlot[];
}

export interface DateRange {
  startDate: string;
  endDate: string;
}

export interface ScheduleQueryFilters {
  ownerId?: string;
  termName?: string;
  scheduleId?: string;
  weekNo?: number | null;
  weekday?: number | null;
  dateRange?: DateRange | null;
  keyword?: string;
}

export interface ScheduleQueryView {
  /** 查看者可见的课表（已发布；本人另含草稿/历史）。 */
  visibleSchedules: Schedule[];
  /** 当前选中课表（默认当前发布版本）。 */
  selected: Schedule | null;
  /** 所有者可切的历史版本；他人仅见已发布/归档（不含草稿）。 */
  versions: Schedule[];
  /** 选中课表下过滤后的条目，按星期、开始分钟、结束分钟、课程名稳定排序。 */
  entries: EntryWithWeeks[];
  /** 选中课表全部条目（未过滤），用于计数与等价列表。 */
  allEntries: EntryWithWeeks[];
  /** 所有者/学期是否存在已发布课表；false 表示"无数据"，不是空闲。 */
  hasPublished: boolean;
  /** 所有者在该学期尚无任何已发布课表。 */
  noPublishedData: boolean;
  availableWeeks: number[];
  terms: string[];
}

export function canViewSchedule(schedule: Schedule, viewerId: string): boolean {
  // 已发布与归档公开可读；草稿仅所有者（§5.5）。
  if (schedule.status === "published" || schedule.status === "archived") return true;
  return schedule.owner_id === viewerId;
}

export function visibleSchedules(
  schedules: readonly Schedule[],
  viewerId: string,
): Schedule[] {
  return schedules.filter((s) => canViewSchedule(s, viewerId));
}

export function ownerHasPublished(
  schedules: readonly Schedule[],
  ownerId: string,
  termName?: string,
): boolean {
  return schedules.some(
    (s) =>
      s.owner_id === ownerId &&
      s.status === "published" &&
      (termName === undefined || s.term_name === termName),
  );
}

function versionRank(s: Schedule): [number, string, string] {
  return [s.version, s.updated_at ?? "", s.id];
}

/** 历史版本：版本号倒序（同号按更新时间/ID 倒序），确定性。 */
export function versionsFor(
  schedules: readonly Schedule[],
  ownerId: string,
  termName: string,
  viewerId: string,
): Schedule[] {
  const isOwner = ownerId === viewerId;
  return schedules
    .filter(
      (s) =>
        s.owner_id === ownerId &&
        s.term_name === termName &&
        (isOwner || s.status === "published") &&
        canViewSchedule(s, viewerId),
    )
    .sort((a, b) => {
      const ra = versionRank(a);
      const rb = versionRank(b);
      if (ra[0] !== rb[0]) return rb[0] - ra[0];
      if (ra[1] !== rb[1]) return ra[1] < rb[1] ? 1 : -1;
      return ra[2] < rb[2] ? 1 : ra[2] > rb[2] ? -1 : 0;
    });
}

/** 默认当前版本：is_current 的已发布版本；否则最新已发布；本人再否则最新草稿。 */
export function defaultScheduleFor(
  schedules: readonly Schedule[],
  ownerId: string,
  termName: string,
  viewerId: string,
): Schedule | null {
  const versions = versionsFor(schedules, ownerId, termName, viewerId);
  const current = versions.find((s) => s.status === "published" && s.is_current);
  if (current) return current;
  const published = versions.find((s) => s.status === "published");
  if (published) return published;
  if (ownerId === viewerId) {
    return versions.find((s) => s.status === "draft") ?? null;
  }
  return null;
}

export function uniqueTerms(
  schedules: readonly Schedule[],
  ownerId: string,
  viewerId: string,
): string[] {
  const terms = new Set<string>();
  for (const s of schedules) {
    if (s.owner_id !== ownerId) continue;
    if (!canViewSchedule(s, viewerId)) continue;
    if (s.status === "archived" && ownerId !== viewerId) continue;
    terms.add(s.term_name);
  }
  return [...terms].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function weeksMap(weeks: readonly ScheduleEntryWeek[]): Map<string, number[]> {
  const map = new Map<string, number[]>();
  for (const w of weeks) {
    const list = map.get(w.entry_id) ?? [];
    list.push(w.week_no);
    map.set(w.entry_id, list);
  }
  for (const [key, list] of map) {
    map.set(key, [...new Set(list)].sort((a, b) => a - b));
  }
  return map;
}

/** 课表条目 + 教学周（优先使用行内 weeks，否则按 entry_id 关联）。 */
export function entriesWithWeeks(
  entries: readonly ScheduleEntry[],
  weeks: readonly ScheduleEntryWeek[],
  scheduleId?: string,
): EntryWithWeeks[] {
  const map = weeksMap(weeks);
  return entries
    .filter((e) => scheduleId === undefined || e.schedule_id === scheduleId)
    .map((e) => ({
      ...e,
      weeks: e.weeks && e.weeks.length > 0 ? [...e.weeks].sort((a, b) => a - b) : (map.get(e.id) ?? []),
    }));
}

function haystack(entry: EntryWithWeeks, slots: readonly TimeSlot[]): string {
  const parts = [
    entry.course_name,
    entry.teacher ?? "",
    entry.location ?? "",
    `第${entry.start_slot_no}节`,
    `第${entry.end_slot_no}节`,
    slotLabelRange(slots, entry.weekday, entry.start_slot_no, entry.end_slot_no),
    formatWeekRanges(entry.weeks),
  ];
  return parts.join(" ").toLocaleLowerCase();
}

/** 条目过滤：教学周、星期、日期范围、关键字（课程名/教师/地点/节次名）。 */
export function filterEntries(
  entries: readonly EntryWithWeeks[],
  schedule: Pick<Schedule, "term_start_date" | "total_weeks"> | null,
  filters: ScheduleQueryFilters,
  slots: readonly TimeSlot[] = [],
): EntryWithWeeks[] {
  const keyword = filters.keyword?.trim().toLocaleLowerCase() ?? "";
  const weekNo =
    filters.weekNo === null || filters.weekNo === undefined ? null : Number(filters.weekNo);
  const weekday =
    filters.weekday === null || filters.weekday === undefined ? null : Number(filters.weekday);
  return entries.filter((entry) => {
    if (weekday !== null && entry.weekday !== weekday) return false;
    if (weekNo !== null) {
      if (!Number.isInteger(weekNo) || weekNo < 1) return false;
      if (!entry.weeks.includes(weekNo)) return false;
    }
    if (filters.dateRange) {
      if (!schedule) return false;
      if (
        !entryOccursInRange(
          schedule.term_start_date,
          entry.weekday,
          entry.weeks,
          filters.dateRange.startDate,
          filters.dateRange.endDate,
        )
      ) {
        return false;
      }
    }
    if (keyword !== "" && !haystack(entry, slots).includes(keyword)) return false;
    return true;
  });
}

/**
 * 稳定排序：开始分钟 → 结束分钟 → 课程名 → 逻辑条目 ID。
 * 无法换算的条目排在末尾（仍以课程名/ID 确定顺序）。
 */
export function compareEntries(
  a: EntryWithWeeks,
  b: EntryWithWeeks,
  slots: readonly TimeSlot[],
): number {
  const ia = resolveEntryInterval(a, slots);
  const ib = resolveEntryInterval(b, slots);
  const sa = ia ? ia.startMinute : Number.POSITIVE_INFINITY;
  const sb = ib ? ib.startMinute : Number.POSITIVE_INFINITY;
  if (sa !== sb) return sa - sb;
  const ea = ia ? ia.endMinute : Number.POSITIVE_INFINITY;
  const eb = ib ? ib.endMinute : Number.POSITIVE_INFINITY;
  if (ea !== eb) return ea - eb;
  if (a.course_name !== b.course_name) return a.course_name < b.course_name ? -1 : 1;
  if (a.logical_entry_id !== b.logical_entry_id) {
    return a.logical_entry_id < b.logical_entry_id ? -1 : 1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 单日排序（用于窄窗卡片列表与等价列表）。 */
export function sortEntriesByTime(
  entries: readonly EntryWithWeeks[],
  slots: readonly TimeSlot[],
): EntryWithWeeks[] {
  return [...entries].sort((a, b) => compareEntries(a, b, slots));
}

/** 一周列表排序：星期 → 开始分钟 → 结束分钟 → 课程名。 */
export function sortEntriesByWeekday(
  entries: readonly EntryWithWeeks[],
  slots: readonly TimeSlot[],
): EntryWithWeeks[] {
  return [...entries].sort((a, b) => {
    if (a.weekday !== b.weekday) return a.weekday - b.weekday;
    return compareEntries(a, b, slots);
  });
}

export function groupByWeekday(
  entries: readonly EntryWithWeeks[],
): Map<number, EntryWithWeeks[]> {
  const out = new Map<number, EntryWithWeeks[]>();
  for (let w = 1; w <= 7; w += 1) out.set(w, []);
  for (const e of entries) {
    const list = out.get(e.weekday);
    if (list) list.push(e);
  }
  return out;
}

/** 计算查询视图；选表优先级：显式 scheduleId → 默认当前版本。 */
export function buildQueryView(
  data: ScheduleData,
  viewerId: string,
  filters: ScheduleQueryFilters,
): ScheduleQueryView {
  const ownerId = filters.ownerId ?? viewerId;
  const visible = visibleSchedules(data.schedules, viewerId);
  const terms = uniqueTerms(data.schedules, ownerId, viewerId);
  const termName = filters.termName ?? terms[0] ?? "";
  const versions = termName ? versionsFor(data.schedules, ownerId, termName, viewerId) : [];
  const explicit = filters.scheduleId
    ? versions.find((s) => s.id === filters.scheduleId) ?? null
    : null;
  const selected =
    explicit ??
    (termName ? defaultScheduleFor(data.schedules, ownerId, termName, viewerId) : null);
  const allEntries = selected
    ? sortEntriesByWeekday(
        entriesWithWeeks(data.entries, data.weeks, selected.id),
        data.slots ?? [],
      )
    : [];
  const filtered = selected
    ? filterEntries(allEntries, selected, filters, data.slots ?? [])
    : [];
  const hasPublished = termName ? ownerHasPublished(data.schedules, ownerId, termName) : false;
  const availableWeeks: number[] = [];
  if (selected) {
    for (let w = 1; w <= selected.total_weeks; w += 1) availableWeeks.push(w);
  }
  return {
    visibleSchedules: visible,
    selected,
    versions,
    entries: sortEntriesByWeekday(filtered, data.slots ?? []),
    allEntries,
    hasPublished,
    noPublishedData: !hasPublished,
    availableWeeks,
    terms: ownerId === viewerId ? terms : terms.filter((t) => ownerHasPublished(data.schedules, ownerId, t)),
  };
}

/** 时段字符串（用于卡片）："08:00–09:40"；无法换算返回 "—"。 */
export function entryTimeRangeText(
  entry: EntryWithWeeks,
  slots: readonly TimeSlot[],
): string {
  const interval = resolveEntryInterval(entry, slots);
  if (!interval) return "—";
  const a = formatHhmm(interval.startMinute);
  const b = formatHhmm(interval.endMinute);
  return a && b ? `${a}–${b}` : "—";
}

/** 查询是否存在任何过滤条件（决定是否显示"清除筛选"）。 */
export function hasActiveFilters(filters: ScheduleQueryFilters): boolean {
  return Boolean(
    filters.termName ||
      filters.scheduleId ||
      (filters.weekNo !== null && filters.weekNo !== undefined) ||
      (filters.weekday !== null && filters.weekday !== undefined) ||
      filters.dateRange ||
      (filters.keyword && filters.keyword.trim() !== ""),
  );
}
