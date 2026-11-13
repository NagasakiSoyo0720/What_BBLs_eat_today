// 日期与教学周换算（§7.7-2：日历计算用整数日，不取系统时钟）。
// 纯函数：不读取系统时钟、不依赖本地时区；1970-01-01 为星期四的民用历算法。

export interface IsoDate {
  year: number;
  month: number;
  day: number;
}

const DAY_MS = 86_400_000;

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeap(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

/** 严格解析 YYYY-MM-DD（含真实日历日期，如 2026-02-30 返回 null）。 */
export function parseIsoDate(value: string): IsoDate | null {
  if (typeof value !== "string" || value.length !== 10) return null;
  if (value[4] !== "-" || value[7] !== "-") return null;
  for (let i = 0; i < 10; i += 1) {
    if (i === 4 || i === 7) continue;
    const c = value.charCodeAt(i);
    if (c < 48 || c > 57) return null;
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

export function formatIsoDate(date: IsoDate): string {
  return `${String(date.year).padStart(4, "0")}-${String(date.month).padStart(2, "0")}-${String(
    date.day,
  ).padStart(2, "0")}`;
}

/** 自 1970-01-01 起的整数日（Howard Hinnant civil_from_days 的逆）。 */
export function daysFromCivil(date: IsoDate): number {
  let y = date.year;
  const m = date.month;
  const d = date.day;
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (m + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export function civilFromDays(days: number): IsoDate {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { year: m <= 2 ? y + 1 : y, month: m, day: d };
}

export function addDays(date: IsoDate, n: number): IsoDate {
  return civilFromDays(daysFromCivil(date) + n);
}

/** 周一=1 … 周日=7。 */
export function weekdayOfDate(date: IsoDate): number {
  return (((daysFromCivil(date) + 3) % 7) + 7) % 7 + 1;
}

/** term_start_date 所在周的周一（与 core week1_start 一致）。 */
export function week1Start(termStartDate: string): IsoDate | null {
  const start = parseIsoDate(termStartDate);
  if (!start) return null;
  return addDays(start, -(weekdayOfDate(start) - 1));
}

/** 日期相对 week1Start 的 (weekday, week_no)；早于周一返回 null。 */
export function locateInstance(
  termStartDate: string,
  date: string,
): { weekday: number; weekNo: number } | null {
  const w1 = week1Start(termStartDate);
  const target = parseIsoDate(date);
  if (!w1 || !target) return null;
  const diff = daysFromCivil(target) - daysFromCivil(w1);
  if (diff < 0) return null;
  return { weekday: weekdayOfDate(target), weekNo: Math.floor(diff / 7) + 1 };
}

/** 第 weekNo 周 weekday 的日期（与 core resolve_entry_date 一致）。 */
export function resolveEntryDate(
  termStartDate: string,
  weekNo: number,
  weekday: number,
): string | null {
  if (!Number.isInteger(weekNo) || weekNo < 1) return null;
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) return null;
  const w1 = week1Start(termStartDate);
  if (!w1) return null;
  return formatIsoDate(addDays(w1, (weekNo - 1) * 7 + (weekday - 1)));
}

/** 该条目（某星期 + 周集合）是否在日期闭区间 [rangeStart, rangeEnd] 内发生。 */
export function entryOccursInRange(
  termStartDate: string,
  weekday: number,
  weeks: readonly number[],
  rangeStart: string,
  rangeEnd: string,
): boolean {
  const from = parseIsoDate(rangeStart);
  const to = parseIsoDate(rangeEnd);
  if (!from || !to) return false;
  if (daysFromCivil(from) > daysFromCivil(to)) return false;
  for (const weekNo of weeks) {
    const date = resolveEntryDate(termStartDate, weekNo, weekday);
    if (!date) continue;
    const d = parseIsoDate(date);
    if (!d) continue;
    const days = daysFromCivil(d);
    if (days >= daysFromCivil(from) && days <= daysFromCivil(to)) return true;
  }
  return false;
}

/** 周序号列表落在 1..totalWeeks 且去重升序。 */
export function normalizeWeeks(weeks: readonly number[], totalWeeks?: number): number[] {
  const seen = new Set<number>();
  for (const w of weeks) {
    if (!Number.isInteger(w)) continue;
    if (w < 1) continue;
    if (totalWeeks !== undefined && w > totalWeeks) continue;
    seen.add(w);
  }
  return [...seen].sort((a, b) => a - b);
}

/** 教学周集合的紧凑文本：1,2,3,5 → "1-3,5"。 */
export function formatWeekRanges(weeks: readonly number[]): string {
  const ws = [...new Set(weeks)].filter((w) => Number.isInteger(w) && w >= 1).sort((a, b) => a - b);
  if (ws.length === 0) return "无";
  const parts: string[] = [];
  let runStart = ws[0];
  let prev = ws[0];
  for (let i = 1; i < ws.length; i += 1) {
    const w = ws[i];
    if (w === prev + 1) {
      prev = w;
      continue;
    }
    parts.push(runStart === prev ? String(runStart) : `${runStart}-${prev}`);
    runStart = w;
    prev = w;
  }
  parts.push(runStart === prev ? String(runStart) : `${runStart}-${prev}`);
  return parts.join(",");
}

/** 解析 "1-8,10" 教学周文本；非法片段跳过，返回升序去重数组。 */
export function parseWeekRanges(text: string, totalWeeks?: number): number[] {
  const out: number[] = [];
  for (const raw of text.split(/[,，\s]+/)) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^(\d+)(?:\s*[-–~]\s*(\d+))?$/.exec(part);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < a) continue;
    for (let w = a; w <= b; w += 1) {
      if (totalWeeks !== undefined && w > totalWeeks) break;
      out.push(w);
    }
  }
  return normalizeWeeks(out, totalWeeks);
}

/** 将分钟整数转 24h 文本（用于测试辅助与展示，不参与时区）。 */
export function minutesToClock(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export { DAY_MS };
