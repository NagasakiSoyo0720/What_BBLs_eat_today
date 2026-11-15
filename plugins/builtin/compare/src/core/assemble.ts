// 主机镜像行 → 比对参与者（纯函数，§8.1）：壳只负责 host.dataQuery，
// 这里把 users / schedules / time_slots / schedule_entries / schedule_entry_weeks
// 组装成 compare:v1 输入。无已发布课表 = has_published_schedule:false（无数据），
// 绝不因「查不到」而制造空闲。

import type { CompareEntry, CompareParticipant, CompareSlot } from "./types";

export interface HostUserRow {
  id: string;
  username?: string;
  display_name?: string;
  status?: string;
}

export interface HostScheduleRow {
  id: string;
  owner_id: string;
  term_name: string;
  term_start_date?: string;
  total_weeks?: number;
  /** null/空 = 未提供作息，只能按节次比对。 */
  time_config_id?: string | null;
  status?: string;
  is_current?: boolean;
  version?: number;
}

export interface HostSlotRow {
  config_id: string;
  weekday: number;
  slot_no: number;
  label?: string;
  start_time: string;
  end_time: string;
}

export interface HostEntryRow {
  id: string;
  schedule_id: string;
  weekday: number;
  start_slot_no: number;
  end_slot_no: number;
  course_name: string;
  teacher?: string | null;
  location?: string | null;
}

export interface HostWeekRow {
  entry_id: string;
  week_no: number;
}

export function isPublishedSchedule(row: HostScheduleRow): boolean {
  return row.status === "published";
}

/** 已发布课表中出现过的学期名（按课表顺序去重）。 */
export function publishedTerms(schedules: readonly HostScheduleRow[]): string[] {
  const out: string[] = [];
  for (const s of schedules) {
    if (!isPublishedSchedule(s)) continue;
    if (typeof s.term_name !== "string" || s.term_name === "") continue;
    if (!out.includes(s.term_name)) out.push(s.term_name);
  }
  return out;
}

/**
 * 某用户在某学期的已发布课表：优先 is_current，其次 version 最大者。
 * 没有则返回 null（该用户在该学期「无数据」）。
 */
export function pickSchedule(
  schedules: readonly HostScheduleRow[],
  userId: string,
  term: string,
): HostScheduleRow | null {
  const candidates = schedules.filter(
    (s) => isPublishedSchedule(s) && s.owner_id === userId && s.term_name === term,
  );
  if (candidates.length === 0) return null;
  const current = candidates.filter((s) => s.is_current === true);
  const pool = current.length > 0 ? current : candidates;
  return pool.reduce((best, s) => ((s.version ?? 0) > (best.version ?? 0) ? s : best));
}

/** 某学期已发布课表声明的最长周数（用于教学周选择上限）。 */
export function termTotalWeeks(schedules: readonly HostScheduleRow[], term: string): number {
  let max = 0;
  for (const s of schedules) {
    if (!isPublishedSchedule(s) || s.term_name !== term) continue;
    const weeks = Number(s.total_weeks ?? 0);
    if (Number.isFinite(weeks) && weeks > max) max = weeks;
  }
  return max;
}

export interface AssembleArgs {
  user_ids: readonly string[];
  users: readonly HostUserRow[];
  schedules: readonly HostScheduleRow[];
  term: string;
  slots_by_config: ReadonlyMap<string, readonly HostSlotRow[]>;
  entries_by_schedule: ReadonlyMap<string, readonly HostEntryRow[]>;
  /** 任意粒度的 schedule_entry_weeks 行（按 entry_id 汇总为 weeks）。 */
  week_rows: readonly HostWeekRow[];
}

function toCompareSlot(row: HostSlotRow): CompareSlot | null {
  if (typeof row?.start_time !== "string" || typeof row?.end_time !== "string") return null;
  return {
    weekday: Number(row.weekday),
    slot_no: Number(row.slot_no),
    label: typeof row.label === "string" ? row.label : undefined,
    start_time: row.start_time,
    end_time: row.end_time,
  };
}

/**
 * 组装参与者：无匹配已发布课表的用户得到 has_published_schedule:false（无数据），
 * 有课表者带入其自身时间配置的 slots 与本周生效的条目。
 */
export function assembleParticipants(args: AssembleArgs): CompareParticipant[] {
  const names = new Map<string, string>();
  for (const u of args.users) {
    const name = u.display_name || u.username || u.id;
    names.set(u.id, name);
  }
  const weeksByEntry = new Map<string, number[]>();
  for (const w of args.week_rows) {
    if (typeof w?.entry_id !== "string") continue;
    const list = weeksByEntry.get(w.entry_id) ?? [];
    list.push(Number(w.week_no));
    weeksByEntry.set(w.entry_id, list);
  }

  return args.user_ids.map((userId) => {
    const displayName = names.get(userId) ?? userId;
    const schedule = pickSchedule(args.schedules, userId, args.term);
    if (!schedule) {
      return {
        user_id: userId,
        display_name: displayName,
        has_published_schedule: false,
        slots: [],
        entries: [],
      };
    }
    const slots = (args.slots_by_config.get(schedule.time_config_id ?? "") ?? [])
      .map(toCompareSlot)
      .filter((s): s is CompareSlot => s !== null);
    const entries = (args.entries_by_schedule.get(schedule.id) ?? []).map(
      (e): CompareEntry => ({
        id: e.id,
        weekday: Number(e.weekday),
        start_slot_no: Number(e.start_slot_no),
        end_slot_no: Number(e.end_slot_no),
        course_name: typeof e.course_name === "string" ? e.course_name : "",
        teacher: e.teacher ?? null,
        location: e.location ?? null,
        weeks: weeksByEntry.get(e.id) ?? [],
      }),
    );
    return {
      user_id: userId,
      display_name: displayName,
      has_published_schedule: true,
      slots,
      entries,
    };
  });
}

/**
 * 比对模式：所有有数据的参与者都有作息 → 分钟；任一缺作息 → 全体按节次。
 *
 * 不能混用：有作息者的「分钟」与无作息者的「节次」不在同一坐标系里。
 */
export function compareMode(participants: readonly CompareParticipant[]): "minutes" | "slots" {
  const active = participants.filter((p) => p.has_published_schedule);
  if (active.length === 0) return "minutes";
  return active.every((p) => p.slots.length > 0) ? "minutes" : "slots";
}

/** 节次模式窗口：从第 1 节到最后一条课程的结束节（半开 +1）。 */
export function slotWindow(participants: readonly CompareParticipant[]): {
  start: number;
  end: number;
} {
  let max = 0;
  for (const p of participants) {
    for (const e of p.entries) {
      const end = Number(e.end_slot_no);
      if (Number.isFinite(end) && end > max) max = end;
    }
  }
  return { start: 1, end: Math.max(max + 1, 2) };
}

/**
 * 把参与者裁剪到某一天：只保留该 weekday 的课程条目（节次表保留，
 * 换算时 findSlot 仍按 weekday 匹配）。比对是单日分钟窗口计算，跨天条目必须隔离。
 */
export function scopeToWeekday(
  participants: readonly CompareParticipant[],
  weekday: number,
): CompareParticipant[] {
  return participants.map((p) => ({
    ...p,
    entries: p.entries.filter((e) => e.weekday === weekday),
  }));
}
