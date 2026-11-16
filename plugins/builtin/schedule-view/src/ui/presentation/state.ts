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

export function clampWeek(weekNo: number, totalWeeks: number): number {
  const max = Math.max(1, totalWeeks);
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

function parseYmd(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function mondayOf(dayNumber: number): number {
  const dow = new Date(dayNumber).getUTCDay();
  return dayNumber - ((dow + 6) % 7);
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
