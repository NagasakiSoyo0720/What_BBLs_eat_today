// 学期、参与者与列（纯函数）：只读 DomainData，不猜发布日期，不把未发布者当作可选。
import type { DomainData, ScheduleEntryRow, UserRow } from "../decoder";
import type { Schedule } from "../../core/types";
import { MAX_PARTICIPANTS, type Axis } from "./state";

export interface TermOption {
  termName: string;
  isCurrent: boolean;
  uploadedAt: string | null;
  courseCount: number;
}

export interface ParticipantOption {
  userId: string;
  displayName: string;
  available: boolean;
  /** 不可选的具体原因；可选时为 null。 */
  reason: string | null;
}

export interface ParticipantColumn {
  userId: string;
  displayName: string;
  order: number;
  scheduleId: string | null;
  available: boolean;
  axis: Axis;
}

export interface CourseBlock {
  logicalEntryId: string;
  scheduleId: string;
  courseName: string;
  teacher: string | null;
  location: string | null;
  weekday: number;
  startSlotNo: number;
  endSlotNo: number;
  weeks: number[];
  startMinute: number | null;
  endMinute: number | null;
}

function publishedOf(domain: DomainData, ownerId: string, termName: string): Schedule | null {
  const mine = domain.schedules.filter(
    (s) => s.owner_id === ownerId && s.term_name === termName && s.status === "published",
  );
  return mine.find((s) => s.is_current) ?? mine[0] ?? null;
}

/** 本人当前学期：取 is_current 的已发布课表，其次是最新上传的一份。 */
export function currentTermOf(domain: DomainData, userId: string): string {
  const mine = domain.schedules.filter((s) => s.owner_id === userId && s.status === "published");
  const current = mine.find((s) => s.is_current) ?? mine[0];
  return current?.term_name ?? "";
}

export function hasPublished(domain: DomainData, userId: string, termName: string): boolean {
  return publishedOf(domain, userId, termName) !== null;
}

export function scheduleOf(domain: DomainData, userId: string, termName: string): Schedule | null {
  return publishedOf(domain, userId, termName);
}

/** 学期选项来自当前用户名下的已发布课表，本学期置顶，其余按上传时间倒序。 */
export function termOptions(domain: DomainData, userId: string): TermOption[] {
  const current = currentTermOf(domain, userId);
  const byTerm = new Map<string, Schedule>();
  for (const s of domain.schedules) {
    if (s.owner_id !== userId || s.status !== "published") continue;
    const existing = byTerm.get(s.term_name);
    if (!existing || (s.is_current && !existing.is_current)) byTerm.set(s.term_name, s);
  }
  const options: TermOption[] = [];
  for (const [termName, schedule] of byTerm) {
    options.push({
      termName,
      isCurrent: termName === current,
      uploadedAt: schedule.published_at ?? schedule.updated_at ?? null,
      courseCount: domain.entries.filter((e) => e.schedule_id === schedule.id).length,
    });
  }
  options.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return (b.uploadedAt ?? "").localeCompare(a.uploadedAt ?? "");
  });
  return options;
}

export function userById(domain: DomainData, userId: string): UserRow | null {
  return domain.users.find((u) => u.id === userId) ?? null;
}

export function displayNameOf(domain: DomainData, userId: string): string {
  const user = userById(domain, userId);
  return user?.display_name || user?.username || "未命名用户";
}

/**
 * 参与者候选：同一学期里所有账号都列出，未发布者置灰并给出原因。
 * 未发布者永远不可选（D-60），不因为界面上还有空位就放宽。
 */
export function participantOptions(domain: DomainData, termName: string): ParticipantOption[] {
  return domain.users
    .filter((u) => u.status === "active")
    .map((u) => {
      const available = hasPublished(domain, u.id, termName);
      return {
        userId: u.id,
        displayName: u.display_name || u.username,
        available,
        reason: available ? null : `该学期没有已发布课表`,
      };
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName, "zh-CN"));
}

export function axisOfSchedule(domain: DomainData, schedule: Schedule | null): Axis {
  if (!schedule || !schedule.time_config_id) return "slots";
  const config = domain.configs.find((c) => c.id === schedule.time_config_id);
  if (!config) return "slots";
  const slots = domain.slots.filter((s) => s.config_id === config.id);
  return slots.length > 0 ? "minutes" : "slots";
}

function slotTimeMap(
  domain: DomainData,
  schedule: Schedule | null,
): Map<number, { start: number; end: number }> {
  const map = new Map<number, { start: number; end: number }>();
  if (!schedule?.time_config_id) return map;
  for (const slot of domain.slots) {
    if (slot.config_id !== schedule.time_config_id) continue;
    if (map.has(slot.slot_no)) continue;
    const start = toMinutes(slot.start_time);
    const end = toMinutes(slot.end_time);
    if (start === null || end === null || end <= start) continue;
    map.set(slot.slot_no, { start, end });
  }
  return map;
}

function toMinutes(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h > 23 || min > 59) return null;
  return h * 60 + min;
}

function weeksOf(domain: DomainData, entry: ScheduleEntryRow): number[] {
  return domain.weeks
    .filter((w) => w.entry_id === entry.id)
    .map((w) => w.week_no)
    .sort((a, b) => a - b);
}

export function blockOf(domain: DomainData, entry: ScheduleEntryRow, schedule: Schedule): CourseBlock {
  const times = slotTimeMap(domain, schedule);
  const start = times.get(entry.start_slot_no)?.start ?? null;
  const end = times.get(entry.end_slot_no)?.end ?? null;
  return {
    logicalEntryId: entry.logical_entry_id,
    scheduleId: schedule.id,
    courseName: entry.course_name,
    teacher: entry.teacher,
    location: entry.location,
    weekday: entry.weekday,
    startSlotNo: entry.start_slot_no,
    endSlotNo: entry.end_slot_no,
    weeks: weeksOf(domain, entry),
    startMinute: start,
    endMinute: end,
  };
}

/** 某参与者在某周的全部课程块（含当前周是否上课的判断交给调用方）。 */
export function blocksOf(domain: DomainData, schedule: Schedule): CourseBlock[] {
  return domain.entries
    .filter((e) => e.schedule_id === schedule.id)
    .map((e) => blockOf(domain, e, schedule))
    .filter((b) => b.weekday >= 1 && b.weekday <= 7);
}

export function isEntryInWeek(block: CourseBlock, weekNo: number): boolean {
  return block.weeks.length === 0 ? true : block.weeks.includes(weekNo);
}

/**
 * 列解析：保持有序参与者顺序；不可用者保留列头与原因（X-11），不静默丢弃。
 * 历史学期只取第一位参与者。
 */
export function buildColumns(
  domain: DomainData,
  termName: string,
  participantIds: ReadonlyArray<string>,
  currentTerm: string,
): ParticipantColumn[] {
  const ids = termName !== currentTerm ? participantIds.slice(0, 1) : participantIds.slice(0, MAX_PARTICIPANTS);
  return ids.map((userId, index) => {
    const schedule = publishedOf(domain, userId, termName);
    const axis: Axis = axisOfSchedule(domain, schedule);
    return {
      userId,
      displayName: displayNameOf(domain, userId),
      order: index + 1,
      scheduleId: schedule?.id ?? null,
      available: schedule !== null,
      axis,
    };
  });
}
