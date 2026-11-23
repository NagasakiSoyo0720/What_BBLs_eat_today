// 学期、参与者与列（纯函数）：只读 DomainData，不猜发布日期，不把未发布者当作可选。
// 两态：单人学期视图按 termName 取 published；多人呈现态按「每人最新非空课表」取列。
import type { DomainData, ScheduleEntryRow, UserRow } from "../decoder";
import type { Schedule } from "../../core/types";
import { resolveEntryDate } from "../../core/dates";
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

/** 发布/更新时间：published_at 优先，空则 updated_at，再空则 created_at。 */
function recencyOf(schedule: Schedule): string {
  for (const value of [schedule.published_at, schedule.updated_at, schedule.created_at]) {
    if (typeof value === "string" && value.length > 0) return value;
  }
  return "";
}

/**
 * 「最新」的确定性排序：时间降序 → version 降序 → id 降序。
 * 时间按 ISO 字符串比较（同格式可比），不读系统时钟。
 */
function byRecencyDesc(a: Schedule, b: Schedule): number {
  const at = recencyOf(a);
  const bt = recencyOf(b);
  if (at !== bt) return at < bt ? 1 : -1;
  const av = a.version ?? 0;
  const bv = b.version ?? 0;
  if (av !== bv) return bv - av;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** 非空课表：entries 中至少有一条属于它；不看 total_weeks、周次数量或 is_current。 */
export function isNonEmptySchedule(domain: DomainData, schedule: Schedule): boolean {
  return domain.entries.some((e) => e.schedule_id === schedule.id);
}

/**
 * 某人「最新非空课表」：已发布或已归档、且非空，按 byRecencyDesc 取第一条。
 * 必须包含 archived——最新发布为空的人只能靠归档版本显示；必须排除 draft。
 */
export function latestNonEmptyScheduleOf(domain: DomainData, ownerId: string): Schedule | null {
  const candidates = domain.schedules.filter(
    (s) =>
      s.owner_id === ownerId &&
      (s.status === "published" || s.status === "archived") &&
      isNonEmptySchedule(domain, s),
  );
  if (candidates.length === 0) return null;
  return [...candidates].sort(byRecencyDesc)[0] ?? null;
}

/**
 * 本人当前学期：只看已发布的课表；优先 is_current，其次最近发布的。
 * is_current 是「每人每学期」的标志，同一人可能多个为真，所以必须再按发布时间定顺序。
 */
export function currentTermOf(domain: DomainData, userId: string): string {
  const published = domain.schedules.filter((s) => s.owner_id === userId && s.status === "published");
  if (published.length === 0) return "";
  const current = published.filter((s) => s.is_current);
  const pool = current.length > 0 ? current : published;
  const latest = [...pool].sort(byRecencyDesc)[0];
  return latest?.term_name ?? "";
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
 * 参与者候选：所有 active 账号都列出，不可用者置灰并给出原因，不静默隐藏。
 * 单人学期视图按同学期已发布判断（D-60：未发布者不可选）；
 * 多人呈现态统一按「是否存在最新非空课表」判断，自己也用同一规则。
 */
export function participantOptions(
  domain: DomainData,
  termName: string,
  multiMode = false,
): ParticipantOption[] {
  return domain.users
    .filter((u) => u.status === "active")
    .map((u) => {
      const available = multiMode
        ? latestNonEmptyScheduleOf(domain, u.id) !== null
        : hasPublished(domain, u.id, termName);
      return {
        userId: u.id,
        displayName: u.display_name || u.username,
        available,
        reason: available
          ? null
          : multiMode
            ? "还没有非空的已发布课表"
            : `该学期没有已发布课表`,
      };
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName, "zh-CN"));
}

/** 多人呈现态判定：只要参与者里出现任何非本人，就统一按每人最新非空取列。 */
export function isMultiMode(participantIds: ReadonlyArray<string>, ownerId: string): boolean {
  return participantIds.some((id) => id !== ownerId);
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
 * 单人学期视图：历史学期只取第一位参与者，按 termName 取 published。
 * 多人呈现态：所有人（含自己）都取「最新非空课表」，与学期名和日期无关，
 * 因此不做历史裁列，也不按 termName 过滤。
 */
export function buildColumns(
  domain: DomainData,
  termName: string,
  participantIds: ReadonlyArray<string>,
  currentTerm: string,
  multiMode = false,
): ParticipantColumn[] {
  if (multiMode) {
    return participantIds.slice(0, MAX_PARTICIPANTS).map((userId, index) => {
      const schedule = latestNonEmptyScheduleOf(domain, userId);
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

export function scheduleOfColumn(domain: DomainData, column: ParticipantColumn): Schedule | null {
  if (!column.scheduleId) return null;
  return domain.schedules.find((s) => s.id === column.scheduleId) ?? null;
}

/** 多人呈现态的周数上限：所有可用列 total_weeks 的最大值；没有可用列时为 1。 */
export function totalWeeksOfColumns(
  domain: DomainData,
  columns: ReadonlyArray<ParticipantColumn>,
): number {
  let max = 1;
  for (const column of columns) {
    if (!column.available) continue;
    const schedule = scheduleOfColumn(domain, column);
    if (!schedule) continue;
    max = Math.max(max, schedule.total_weeks);
  }
  return max;
}

/** 多人呈现态的阶段：只要有一列可用就进入 ready，全不可用才是空态。 */
export function multiPhaseOf(columns: ReadonlyArray<ParticipantColumn>): "ready" | "empty" {
  return columns.some((c) => c.available) ? "ready" : "empty";
}

/**
 * 多人呈现态的静态学期标签（只展示、不切换）：
 * 1. 含自己且自己列可用 → 自己实际被选中那份课表的 term_name（可能是旧学期）；
 * 2. 不含自己且只有一位他人 → 这位他人实际被选中那份课表的 term_name；
 * 3. 不含自己且多位他人 → 不显示；
 * 4. 自己列不可用 → 不显示（不拿别的学期名冒充）。
 */
export function multiTermLabelOf(
  domain: DomainData,
  columns: ReadonlyArray<ParticipantColumn>,
  ownerId: string,
): string | null {
  const self = columns.find((c) => c.userId === ownerId);
  if (self) {
    if (!self.available) return null;
    return scheduleOfColumn(domain, self)?.term_name ?? null;
  }
  if (columns.length !== 1) return null;
  const only = columns[0];
  if (!only.available) return null;
  return scheduleOfColumn(domain, only)?.term_name ?? null;
}

export type DiscussionTarget =
  | { kind: "route"; scheduleId: string; logicalEntryId: string; entryDate: string }
  | { kind: "no-date" }
  | { kind: "none" };

/**
 * 讨论深链的目标解析（§4.8）：只有单列显示时可点，被点条目必须属于那一列的课表，
 * 日期必须用该条目所属 schedule 自己的 term_start_date 计算——不借用本人课表的月份。
 * 找不到条目/课表返回 none（静默），日期算不出返回 no-date（提示不跳转）。
 */
export function resolveDiscussionTarget(
  domain: DomainData,
  columns: ReadonlyArray<ParticipantColumn>,
  logicalEntryId: string,
  weekNo: number,
): DiscussionTarget {
  if (columns.length !== 1) return { kind: "none" };
  const schedule = columns[0].available ? scheduleOfColumn(domain, columns[0]) : null;
  if (!schedule) return { kind: "none" };
  const entry = domain.entries.find(
    (e) => e.schedule_id === schedule.id && e.logical_entry_id === logicalEntryId,
  );
  if (!entry) return { kind: "none" };
  const weeks = domain.weeks
    .filter((w) => w.entry_id === entry.id)
    .map((w) => w.week_no)
    .sort((a, b) => a - b);
  const instanceWeek = weeks.includes(weekNo) ? weekNo : (weeks[0] ?? weekNo);
  const entryDate = resolveEntryDate(schedule.term_start_date ?? "", instanceWeek, entry.weekday);
  if (!entryDate) return { kind: "no-date" };
  return {
    kind: "route",
    scheduleId: schedule.id,
    logicalEntryId: entry.logical_entry_id,
    entryDate,
  };
}
