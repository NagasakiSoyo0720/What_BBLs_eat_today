// 课表呈现状态（纯函数）：偏好、周次夹取、有序参与者。
// 不读 Host、不读时钟、不碰 DOM；存储键已版本化，避免读取旧的四形态状态。

export type Axis = "minutes" | "slots";

export interface SchedulePreference {
  termName: string;
  weekNo: number;
  participantIds: string[];
}

/** 与旧 view-state:v1（含 zoom/form/mobile）隔离：新键只存学期、周次和有序参与者。 */
export const VIEW_STATE_KEY = "view-state:v2";
export const MAX_PARTICIPANTS = 6;

export function emptyPreference(currentUserId: string): SchedulePreference {
  return { termName: "", weekNo: 1, participantIds: currentUserId ? [currentUserId] : [] };
}

/** 只恢复结构完整的偏好；任何字段缺失都退回空偏好，不做静默补值。 */
export function decodePreference(raw: unknown): SchedulePreference | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const termName = typeof obj["termName"] === "string" ? obj["termName"] : null;
  const weekNo = typeof obj["weekNo"] === "number" && Number.isFinite(obj["weekNo"]) ? obj["weekNo"] : null;
  const ids = Array.isArray(obj["participantIds"])
    ? obj["participantIds"].filter((v): v is string => typeof v === "string" && v.length > 0)
    : null;
  if (termName === null || weekNo === null || ids === null) return null;
  return { termName, weekNo, participantIds: ids.slice(0, MAX_PARTICIPANTS) };
}

export function encodePreference(pref: SchedulePreference): Record<string, unknown> {
  return {
    termName: pref.termName,
    weekNo: pref.weekNo,
    participantIds: pref.participantIds.slice(0, MAX_PARTICIPANTS),
  };
}

/**
 * 周次夹取：返回值恒为 `[1, max(1, floor(totalWeeks))]` 内的整数。
 * totalWeeks 非有限（NaN/±Infinity）时按 1 处理；非整数上界先向下取整，
 * 不允许把小数上界透出成小数周次。
 */
export function clampWeek(weekNo: number, totalWeeks: number): number {
  const max = Number.isFinite(totalWeeks) ? Math.max(1, Math.floor(totalWeeks)) : 1;
  if (!Number.isFinite(weekNo)) return 1;
  return Math.min(max, Math.max(1, Math.round(weekNo)));
}

/** 取消中间的人后，后面的序号前移（有序列表，不是集合）。 */
export function toggleParticipant(ids: ReadonlyArray<string>, userId: string): string[] {
  if (ids.includes(userId)) return ids.filter((id) => id !== userId);
  if (ids.length >= MAX_PARTICIPANTS) return [...ids];
  return [...ids, userId];
}

/** 历史学期只允许单人：保留第一个参与者，其余不动（由调用方决定是否切换学期）。 */
export function singleParticipant(ids: ReadonlyArray<string>, userId: string): string[] {
  if (ids.length === 0) return [userId];
  return [ids[0]];
}

const DAY_MS = 86_400_000;

/** 本机时区的 ISO 时间：本周/今天按用户当地时间判定，用 UTC 会在地日界处错一周。 */
export function formatLocalIso(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/**
 * 严格解析 `YYYY-MM-DD`：非法日历日（如 2026-13-01、2026-02-30）返回 null。
 * 只靠 `Date.UTC` 会把非法月/日静默进位成合法日期，必须再用 UTC 分量回读校验。
 */
function parseYmd(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  const parsed = new Date(ms);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

/** 所在周的周一（毫秒时间戳）：星期偏移是天数，必须乘 DAY_MS。 */
function mondayOf(dayNumber: number): number {
  const dow = new Date(dayNumber).getUTCDay();
  return dayNumber - ((dow + 6) % 7) * DAY_MS;
}

/** 由本地时间与学期起始日推出教学周；0 表示学期还没开始。 */
export function deriveCurrentWeek(nowIso: string, termStart: string): number | null {
  const today = parseYmd(nowIso);
  const start = parseYmd(termStart);
  if (today === null || start === null) return null;
  const diff = Math.floor((today - mondayOf(start)) / DAY_MS);
  if (diff < 0) return 0;
  return Math.floor(diff / 7) + 1;
}
