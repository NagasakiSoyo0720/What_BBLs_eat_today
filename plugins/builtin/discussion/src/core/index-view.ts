// 感想留言全局索引（纯函数）：把可访问的课程发生实例整理成两组条目。
// 规则：索引是旧文字的权威入口，课程块是否存在都不影响能否看到。
import { buildDiscussionRoute } from "./route";
import type {
  EntryRow,
  InstanceKey,
  MessageRow,
  ReflectionRow,
  ScheduleRow,
  UserRow,
} from "./types";

export type IndexStatus = "ACTIVE" | "SOURCE_CHANGED" | "DETACHED";

export interface DiscussionIndexItem {
  instance: InstanceKey;
  courseName: string;
  coordinates: string;
  ownerName: string;
  status: IndexStatus;
  reflectionExcerpt: string | null;
  messageCount: number;
  latestActivityAt: string;
  href: string;
}

export interface DiscussionIndex {
  reflections: DiscussionIndexItem[];
  messages: DiscussionIndexItem[];
}

export interface DiscussionIndexInput {
  schedules: ReadonlyArray<ScheduleRow>;
  entries: ReadonlyArray<EntryRow>;
  reflections: ReadonlyArray<ReflectionRow>;
  messages: ReadonlyArray<MessageRow>;
  users: ReadonlyArray<UserRow>;
}

const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const DAY_MS = 86_400_000;
const EXCERPT_MAX = 60;

function statusOf(status: string | undefined | null): IndexStatus {
  if (status === "detached") return "DETACHED";
  if (status === "source_changed") return "SOURCE_CHANGED";
  return "ACTIVE";
}

function worse(a: IndexStatus, b: IndexStatus): IndexStatus {
  const rank: Record<IndexStatus, number> = { ACTIVE: 0, SOURCE_CHANGED: 1, DETACHED: 2 };
  return rank[a] >= rank[b] ? a : b;
}

function instanceKeyOf(row: { schedule_id_at_creation?: string; schedule_id?: string; logical_entry_id: string; entry_date: string }): InstanceKey {
  return {
    scheduleId: row.schedule_id_at_creation ?? row.schedule_id ?? "",
    logicalEntryId: row.logical_entry_id,
    entryDate: row.entry_date,
  };
}

function keyOf(instance: InstanceKey): string {
  return `${instance.scheduleId}|${instance.logicalEntryId}|${instance.entryDate}`;
}

function parseYmd(value: string | undefined | null): number | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** 学期起始日为第 1 周周一；日期早于起始日时返回 0（不猜成负数）。 */
function weekNoOf(termStart: string | undefined, entryDate: string): number {
  const start = parseYmd(termStart);
  const day = parseYmd(entryDate);
  if (start === null || day === null) return 0;
  const dow = new Date(start).getUTCDay();
  const monday = start - ((dow + 6) % 7) * DAY_MS;
  return Math.floor((day - monday) / (7 * DAY_MS)) + 1;
}

function weekdayOfDate(entryDate: string): number {
  const day = parseYmd(entryDate);
  if (day === null) return 0;
  const dow = new Date(day).getUTCDay();
  return dow === 0 ? 7 : dow;
}

function snapshotEntry(text: string | null | undefined): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function slotRangeText(start: unknown, end: unknown): string {
  const s = Number(start);
  const e = Number(end);
  if (!Number.isInteger(s) || s <= 0) return "节次未知";
  if (!Number.isInteger(e) || e < s) return `第 ${s} 节`;
  return s === e ? `第 ${s} 节` : `第 ${s}–${e} 节`;
}

interface Anchor {
  courseName: string;
  weekday: number;
  startSlot: unknown;
  endSlot: unknown;
  schedule: ScheduleRow | null;
}

function anchorOf(
  instance: InstanceKey,
  entriesById: Map<string, EntryRow>,
  schedulesById: Map<string, ScheduleRow>,
  snapshot: string | null | undefined,
): Anchor {
  const entry = entriesById.get(instance.logicalEntryId);
  const schedule = schedulesById.get(instance.scheduleId) ?? null;
  if (entry) {
    return {
      courseName: entry.course_name || "未命名课程",
      weekday: entry.weekday,
      startSlot: entry.start_slot_no,
      endSlot: entry.end_slot_no,
      schedule,
    };
  }
  const snap = snapshotEntry(snapshot);
  return {
    courseName: typeof snap?.["course_name"] === "string" ? String(snap["course_name"]) : "原课程已删除或转移",
    weekday:
      typeof snap?.["weekday"] === "number" ? Number(snap["weekday"]) : weekdayOfDate(instance.entryDate),
    startSlot: snap?.["start_slot_no"],
    endSlot: snap?.["end_slot_no"],
    schedule,
  };
}

function coordinatesOf(anchor: Anchor, entryDate: string): string {
  const term = anchor.schedule?.term_name && anchor.schedule.term_name.length > 0 ? anchor.schedule.term_name : "学期未知";
  const week = weekNoOf(anchor.schedule?.term_start_date, entryDate);
  const weekText = week > 0 ? `第 ${week} 周` : "周次未知";
  const weekday =
    anchor.weekday >= 1 && anchor.weekday <= 7 ? WEEKDAY_LABELS[anchor.weekday - 1] : "星期未知";
  const slots = slotRangeText(anchor.startSlot, anchor.endSlot);
  return `${term} · ${weekText} · ${weekday} · ${slots}`;
}

function excerptOf(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT_MAX ? `${flat.slice(0, EXCERPT_MAX)}…` : flat;
}

function latestOf(...values: Array<string | null | undefined>): string {
  let best = "";
  for (const value of values) {
    if (value && value > best) best = value;
  }
  return best;
}

export function buildDiscussionIndex(input: DiscussionIndexInput): DiscussionIndex {
  const entriesById = new Map(input.entries.map((e) => [e.logical_entry_id, e]));
  const schedulesById = new Map(input.schedules.map((s) => [s.id, s]));
  const usersById = new Map(input.users.map((u) => [u.id, u]));

  const ownerNameOf = (schedule: ScheduleRow | null): string => {
    if (!schedule) return "课表不可用";
    const user = usersById.get(schedule.owner_id);
    return user?.display_name || user?.username || schedule.owner_id;
  };

  const reflections: DiscussionIndexItem[] = [];
  for (const row of input.reflections) {
    if (row.deleted_at) continue;
    const instance = { scheduleId: row.schedule_id_at_creation ?? "", logicalEntryId: row.logical_entry_id, entryDate: row.entry_date };
    const anchor = anchorOf(instance, entriesById, schedulesById, row.entry_snapshot);
    reflections.push({
      instance,
      courseName: anchor.courseName,
      coordinates: coordinatesOf(anchor, instance.entryDate),
      ownerName: ownerNameOf(anchor.schedule),
      status: statusOf(row.link_status),
      reflectionExcerpt: excerptOf(row.content),
      messageCount: 0,
      latestActivityAt: latestOf(row.created_at, row.updated_at),
      href: buildDiscussionRoute(instance),
    });
  }

  // 留言按发生实例聚合：一个实例一行，数量与最近活动给出真实值。
  const groups = new Map<string, { instance: InstanceKey; rows: MessageRow[] }>();
  for (const row of input.messages) {
    if (row.deleted_at) continue;
    const instance = instanceKeyOf(row);
    const key = keyOf(instance);
    const group = groups.get(key);
    if (group) group.rows.push(row);
    else groups.set(key, { instance, rows: [row] });
  }

  const messages: DiscussionIndexItem[] = [];
  for (const { instance, rows } of groups.values()) {
    const anchor = anchorOf(instance, entriesById, schedulesById, rows[0].target_snapshot);
    let status = statusOf(rows[0].link_status);
    for (const row of rows) status = worse(status, statusOf(row.link_status));
    const sorted = [...rows].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    messages.push({
      instance,
      courseName: anchor.courseName,
      coordinates: coordinatesOf(anchor, instance.entryDate),
      ownerName: ownerNameOf(anchor.schedule),
      status,
      reflectionExcerpt: sorted[0] ? excerptOf(sorted[0].content) : null,
      messageCount: rows.length,
      latestActivityAt: latestOf(...rows.map((r) => r.created_at)),
      href: buildDiscussionRoute(instance),
    });
  }

  const byLatest = (a: DiscussionIndexItem, b: DiscussionIndexItem): number =>
    b.latestActivityAt.localeCompare(a.latestActivityAt);
  return { reflections: reflections.sort(byLatest), messages: messages.sort(byLatest) };
}
