// effect shell 数据加载（§8.1）：只经 host 取数、只调用 pure core 归一化。
import type { PluginContext } from "../../../../../frontend/src/registry";
import { classifyWriteResult, type WriteOutcome, type WriteRequest } from "../core/publish";
import type {
  DiscussionRef,
  EntryWithWeeks,
  Schedule,
  ScheduleEntry,
  ScheduleEntryWeek,
  TimeConfig,
  TimeSlot,
  UserRef,
} from "../core/types";
import { entriesWithWeeks } from "../core/query";

export interface LoadedData {
  currentUser: UserRef | null;
  users: UserRef[];
  schedules: Schedule[];
  entries: ScheduleEntry[];
  weeks: ScheduleEntryWeek[];
  configs: TimeConfig[];
  slots: TimeSlot[];
  discussions: DiscussionRef[];
}

export type Row = Record<string, unknown>;

function rec(value: unknown): Row {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
}

function s(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function n(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function b(value: unknown): boolean {
  return value === true || value === 1;
}

export function normalizeUser(raw: unknown): UserRef {
  const r = rec(raw);
  return {
    id: s(r["id"]),
    username: s(r["username"]),
    display_name: s(r["display_name"] ?? r["displayName"] ?? r["username"]),
    role: s(r["role"]),
    status: s(r["status"]),
  };
}

export function normalizeSchedule(raw: unknown): Schedule {
  const r = rec(raw);
  const status = s(r["status"], "draft");
  return {
    id: s(r["id"]),
    owner_id: s(r["owner_id"]),
    term_name: s(r["term_name"]),
    term_start_date: s(r["term_start_date"]),
    term_end_date: s(r["term_end_date"]),
    total_weeks: n(r["total_weeks"], 1),
    time_config_id: s(r["time_config_id"]),
    status: status === "published" || status === "archived" ? status : "draft",
    is_current: b(r["is_current"]),
    version: n(r["version"], 1),
    published_at: typeof r["published_at"] === "string" ? r["published_at"] : null,
    created_at: s(r["created_at"]),
    updated_at: s(r["updated_at"]),
    schema_version: n(r["schema_version"], 1),
  };
}

export function normalizeEntry(raw: unknown): ScheduleEntry {
  const r = rec(raw);
  const weeks = Array.isArray(r["weeks"])
    ? r["weeks"].filter((w): w is number => typeof w === "number")
    : undefined;
  return {
    id: s(r["id"]),
    logical_entry_id: s(r["logical_entry_id"]),
    schedule_id: s(r["schedule_id"]),
    weekday: n(r["weekday"]),
    start_slot_no: n(r["start_slot_no"]),
    end_slot_no: n(r["end_slot_no"]),
    course_name: s(r["course_name"]),
    teacher: typeof r["teacher"] === "string" ? r["teacher"] : null,
    location: typeof r["location"] === "string" ? r["location"] : null,
    confidence: typeof r["confidence"] === "number" ? r["confidence"] : null,
    weeks,
    created_at: s(r["created_at"]),
    updated_at: s(r["updated_at"]),
  };
}

export function normalizeWeek(raw: unknown): ScheduleEntryWeek {
  const r = rec(raw);
  return {
    entry_id: s(r["entry_id"]),
    week_no: n(r["week_no"]),
    schema_version: n(r["schema_version"], 1),
  };
}

export function normalizeConfig(raw: unknown): TimeConfig {
  const r = rec(raw);
  return {
    id: s(r["id"]),
    user_id: s(r["user_id"]),
    name: s(r["name"]),
    version: n(r["version"], 1),
    created_at: s(r["created_at"]),
    schema_version: n(r["schema_version"], 1),
  };
}

export function normalizeSlot(raw: unknown): TimeSlot {
  const r = rec(raw);
  return {
    id: s(r["id"]),
    config_id: s(r["config_id"]),
    weekday: n(r["weekday"]),
    slot_no: n(r["slot_no"]),
    label: s(r["label"]),
    start_time: s(r["start_time"]),
    end_time: s(r["end_time"]),
    schema_version: n(r["schema_version"], 1),
  };
}

export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 取当前数据快照；所有实体一次取回（6 人规模，客户端过滤）。 */
export async function loadData(ctx: PluginContext): Promise<LoadedData> {
  const currentRaw = await ctx.host.sessionCurrent();
  const currentUser = currentRaw ? normalizeUser(currentRaw) : null;
  const [usersRaw, schedulesRaw, entriesRaw, weeksRaw, configsRaw, slotsRaw, reflectionsRaw, messagesRaw] =
    await Promise.all([
      ctx.host.dataQuery("users"),
      ctx.host.dataQuery("schedules"),
      ctx.host.dataQuery("schedule_entries"),
      ctx.host.dataQuery("schedule_entry_weeks"),
      ctx.host.dataQuery("time_configs"),
      ctx.host.dataQuery("time_slots"),
      ctx.host.dataQuery("reflections"),
      ctx.host.dataQuery("schedule_messages"),
    ]);
  const entries = (entriesRaw as unknown[]).map(normalizeEntry);
  return {
    currentUser,
    users: (usersRaw as unknown[]).map(normalizeUser),
    schedules: (schedulesRaw as unknown[]).map(normalizeSchedule),
    entries,
    weeks: (weeksRaw as unknown[]).map(normalizeWeek),
    configs: (configsRaw as unknown[]).map(normalizeConfig),
    slots: (slotsRaw as unknown[]).map(normalizeSlot),
    discussions: buildDiscussions(reflectionsRaw as unknown[], messagesRaw as unknown[], entries),
  };
}

/**
 * 感想与留言同规则分析（§6.2）：感想 logical_entry_id 即逻辑身份；
 * 留言行的 logical_entry_id 是物理修订 id，需解析回逻辑身份。
 */
export function buildDiscussions(
  reflectionsRaw: readonly unknown[],
  messagesRaw: readonly unknown[],
  entries: readonly ScheduleEntry[],
): DiscussionRef[] {
  const byRevision = new Map(entries.map((e) => [e.id, e.logical_entry_id]));
  const out: DiscussionRef[] = [];
  const seen = new Set<string>();
  for (const raw of reflectionsRaw) {
    const r = rec(raw);
    if (r["deleted_at"] !== null && r["deleted_at"] !== undefined) continue;
    const id = s(r["id"]);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      logical_entry_id: s(r["logical_entry_id"]),
      entry_date: s(r["entry_date"]),
      current_entry_revision_id:
        typeof r["current_entry_revision_id"] === "string"
          ? r["current_entry_revision_id"]
          : null,
      link_status: s(r["link_status"]),
    });
  }
  for (const raw of messagesRaw) {
    const r = rec(raw);
    if (r["deleted_at"] !== null && r["deleted_at"] !== undefined) continue;
    const id = s(r["id"]);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const revision = s(r["logical_entry_id"]);
    out.push({
      id,
      logical_entry_id: byRevision.get(revision) ?? revision,
      entry_date: s(r["entry_date"]),
      current_entry_revision_id: revision || null,
      link_status: s(r["link_status"]),
    });
  }
  return out;
}

export async function sendWrite(ctx: PluginContext, request: WriteRequest): Promise<WriteOutcome> {
  try {
    const result = await ctx.host.dataWrite(request.method, request.path, request.body ?? null);
    return classifyWriteResult(result);
  } catch (error) {
    // A-4：传输失败必须说"未送达"，不能落进"未知错误"让用户以为已保存。
    const raw = error instanceof Error ? error.message : String(error);
    const offline = /transport|tls|dns|timed out|connect/i.test(raw);
    return classifyWriteResult({
      status: 0,
      body: { code: offline ? "OFFLINE" : "HOST_UNAVAILABLE", message: raw },
    });
  }
}

export function scheduleEntries(
  data: LoadedData,
  scheduleId: string,
): EntryWithWeeks[] {
  return entriesWithWeeks(data.entries, data.weeks, scheduleId);
}

export function configSlots(data: LoadedData, configId: string | null): TimeSlot[] {
  if (!configId) return [];
  return data.slots.filter((s) => s.config_id === configId);
}

export function userLabel(user: UserRef): string {
  return user.display_name || user.username || user.id;
}

export function userById(data: LoadedData, id: string): UserRef | undefined {
  return data.users.find((u) => u.id === id);
}

export function currentUserId(data: LoadedData): string {
  return data.currentUser?.id ?? "";
}
