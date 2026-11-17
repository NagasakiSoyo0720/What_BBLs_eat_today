// 严格数据适配层（U3.6 收尾）：Host raw → decoder.ts → LoadedData。
// 不再提供 `s()/n()` 静默兜底；非法行只进 `decodeFailures`，由页面决定如何呈现。
// 课表页已直接走 decoder→VM→RM；本文件服务发布页与配置页。

import type { PluginContext } from "../../../../../frontend/src/registry";
import { classifyWriteResult, type WriteOutcome, type WriteRequest } from "../core/publish";
import type {
  DiscussionRef,
  Schedule,
  ScheduleEntry,
  ScheduleEntryWeek,
  TimeConfig,
  TimeSlot,
  UserRef,
} from "../core/types";
import { entriesWithWeeks } from "../core/query";
import {
  decodeRows,
  decodeUser,
  type DecodeFailure,
  type DiscussionRow,
  type ScheduleEntryRow,
  type TimeSlotRow,
  type UserRow,
  type WeekRow,
} from "./decoder";

export interface LoadedData {
  currentUser: UserRef | null;
  users: UserRef[];
  schedules: Schedule[];
  entries: ScheduleEntry[];
  weeks: ScheduleEntryWeek[];
  configs: TimeConfig[];
  slots: TimeSlot[];
  discussions: DiscussionRef[];
  /** 解码失败清单：页面必须可见，不得静默丢弃。 */
  decodeFailures: DecodeFailure[];
}

export type Row = Record<string, unknown>;

/**
 * 已注销账号不进界面（选人面板、参与人列表）。
 *
 * 必须在 decodeRows 之前过滤：严格解码器只输出白名单字段，`revoked` 会被丢掉，
 * 解码后就再也分不出「已停用」和「已注销」了。服务端已把它们的课表隐藏，
 * 留着只会变成一个永远没有数据的人。
 */
export function withoutRevokedUsers(rows: readonly unknown[]): unknown[] {
  return rows.filter((r) => {
    if (r === null || typeof r !== "object") return true;
    const v = (r as Record<string, unknown>).revoked;
    return !(v === true || v === 1 || v === "1");
  });
}

export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 取当前数据快照；全部实体经严格解码，非法行不进入 LoadedData。 */
export async function loadData(ctx: PluginContext): Promise<LoadedData> {
  const [
    currentRaw,
    usersRaw,
    schedulesRaw,
    entriesRaw,
    weeksRaw,
    configsRaw,
    slotsRaw,
    reflectionsRaw,
    messagesRaw,
  ] = await Promise.all([
    ctx.host.sessionCurrent(),
    ctx.host.dataQuery("users"),
    ctx.host.dataQuery("schedules"),
    ctx.host.dataQuery("schedule_entries"),
    ctx.host.dataQuery("schedule_entry_weeks"),
    ctx.host.dataQuery("time_configs"),
    ctx.host.dataQuery("time_slots"),
    ctx.host.dataQuery("reflections"),
    ctx.host.dataQuery("schedule_messages"),
  ]);

  const current = currentRaw ? decodeUser(currentRaw) : null;
  const users = decodeRows<UserRow>("users", withoutRevokedUsers(usersRaw));
  const schedules = decodeRows<Schedule>("schedules", schedulesRaw);
  const entries = decodeRows<ScheduleEntryRow>("entries", entriesRaw);
  const weeks = decodeRows<WeekRow>("weeks", weeksRaw);
  const configs = decodeRows<TimeConfig>("time_configs", configsRaw);
  const slots = decodeRows<TimeSlotRow>("time_slots", slotsRaw);
  const reflections = decodeRows<DiscussionRow>("reflections", reflectionsRaw);
  const messages = decodeRows<DiscussionRow>("schedule_messages", messagesRaw);

  // 留言行的 logical_entry_id 存的是物理修订 id，需解析回逻辑身份。
  const byRevision = new Map(entries.items.map((e) => [e.id, e.logical_entry_id]));
  const discussions: DiscussionRef[] = [
    ...reflections.items,
    ...messages.items.map((m) => ({
      ...m,
      logical_entry_id: byRevision.get(m.logical_entry_id) ?? m.logical_entry_id,
    })),
  ];

  return {
    currentUser: current?.ok ? current.data : null,
    users: users.items,
    schedules: schedules.items,
    entries: entries.items,
    weeks: weeks.items,
    configs: configs.items,
    slots: slots.items,
    discussions,
    decodeFailures: [
      ...users.failures,
      ...schedules.failures,
      ...entries.failures,
      ...weeks.failures,
      ...configs.failures,
      ...slots.failures,
      ...reflections.failures,
      ...messages.failures,
    ],
  };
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
): ReturnType<typeof entriesWithWeeks> {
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
