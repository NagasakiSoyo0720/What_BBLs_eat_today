// 第四步：字段映射（§6.3）。启发式识别星期/节次/周次/课程/教师/地点。
// 纯函数：不读时间配置存储，节次对应的真实时间由传入的 slots 做纯计算。
import type {
  FieldRow,
  MapResult,
  NormalizedText,
  TimeSlotLike,
  UnmappedLine,
} from "./types";

const WEEKDAY_CHARS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 7,
  天: 7,
  "1": 1,
  "2": 2,
  "3": 3,
  "4": 4,
  "5": 5,
  "6": 6,
  "7": 7,
};

const WEEKDAY_LABELS = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];

export function weekdayLabel(weekday: number | null): string {
  if (weekday === null || weekday < 1 || weekday > 7) return "未识别";
  return WEEKDAY_LABELS[weekday];
}

export interface WeekdayMatch {
  weekday: number;
  matchedText: string;
  index: number;
}

export function parseWeekday(text: string): WeekdayMatch | null {
  const m = /(?:星期|周|礼拜)\s*([一二三四五六日天1-7])/.exec(text);
  if (!m) return null;
  const weekday = WEEKDAY_CHARS[m[1]];
  if (!weekday) return null;
  return { weekday, matchedText: m[0], index: m.index };
}

// ---------------------------------------------------------------------------
// 节次
// ---------------------------------------------------------------------------

export interface SlotParse {
  start: number | null;
  end: number | null;
  matchedText: string | null;
  /** 无“节”字标记、按纯数字区间推断所得。 */
  inferred: boolean;
  invalidReason: string | null;
}

interface SlotPattern {
  re: RegExp;
  range: boolean;
}

const SLOT_PATTERNS: SlotPattern[] = [
  { re: /第\s*(\d{1,2})\s*[-~—–至到～]\s*(\d{1,2})\s*节/, range: true },
  { re: /(\d{1,2})\s*[-~—–至到～]\s*(\d{1,2})\s*节/, range: true },
  { re: /节次\s*:?\s*(\d{1,2})\s*[-~—–至到～]\s*(\d{1,2})/, range: true },
  { re: /第\s*(\d{1,2})\s*节/, range: false },
  { re: /节次\s*:?\s*(\d{1,2})/, range: false },
  { re: /(\d{1,2})\s*节/, range: false },
];

function judgeSlotRange(start: number, end: number): string | null {
  if (start < 1 || start > 30) return `起始节次 ${start} 超出 1–30`;
  if (end < 1 || end > 30) return `结束节次 ${end} 超出 1–30`;
  if (start > end) return `起始节次 ${start} 大于结束节次 ${end}`;
  return null;
}

export function parseSlotRange(text: string): SlotParse {
  for (const pattern of SLOT_PATTERNS) {
    const m = pattern.re.exec(text);
    if (!m) continue;
    const start = Number(m[1]);
    const end = pattern.range && m[2] ? Number(m[2]) : start;
    return {
      start,
      end,
      matchedText: m[0],
      inferred: false,
      invalidReason: judgeSlotRange(start, end),
    };
  }

  // 无“节”字时的保守推断：仅当存在星期、且没有周次标记、且区间 ≤ 12 时，
  // 把独立的“1-2”形式视作节次；推断结果会在 warnings 中标注。
  const hasWeekday = parseWeekday(text) !== null;
  const hasWeeks = parseWeeks(text, undefined).hasSpec;
  if (hasWeekday && !hasWeeks) {
    for (const token of text.split(/[\s|,;、]+/)) {
      const m = /^(\d{1,2})(?:[-~—–](\d{1,2}))?$/.exec(token.trim());
      if (!m) continue;
      const start = Number(m[1]);
      const end = m[2] ? Number(m[2]) : start;
      if (start >= 1 && start <= 12 && end >= 1 && end <= 12 && start <= end) {
        return {
          start,
          end,
          matchedText: token,
          inferred: true,
          invalidReason: null,
        };
      }
    }
  }

  return { start: null, end: null, matchedText: null, inferred: false, invalidReason: null };
}

// ---------------------------------------------------------------------------
// 周次
// ---------------------------------------------------------------------------

const WEEK_RANGE_RE = /(\d{1,2})\s*[-~—–至到～]\s*(\d{1,2})\s*(?:单|双)?\s*周/g;
const WEEK_LIST_RE = /((?:\d{1,2}\s*[,、]\s*)+\d{1,2})\s*(?:单|双)?\s*周/g;
const WEEK_SINGLE_RE = /(\d{1,2})\s*(?:单|双)?\s*周/g;
const ODD_EVEN_RE = /(?:[（(]\s*(单|双)\s*[)）])|(?:单周|双周)/;

export interface WeeksParse {
  weeks: number[];
  matchedText: string | null;
  parity: "odd" | "even" | null;
  outOfRange: number[];
  hasSpec: boolean;
}

function uniqueSorted(values: number[]): number[] {
  return Array.from(new Set(values)).sort((a, b) => a - b);
}

function expandRange(start: number, end: number): number[] {
  const out: number[] = [];
  for (let w = start; w <= end; w += 1) out.push(w);
  return out;
}

/**
 * 支持：1-16周 / 第1-16周 / 1,3,5周 / 第1,3,5周 / 1-16周(单) / 1-16单周 / 单周。
 * “单周/双周”在没有区间时，需要 totalWeeks 才能展开；否则不伪造周次。
 */
export function parseWeeks(text: string, totalWeeks?: number): WeeksParse {
  let weeks: number[] = [];
  let matchedText: string | null = null;
  let hasSpec = false;

  WEEK_RANGE_RE.lastIndex = 0;
  const range = WEEK_RANGE_RE.exec(text);
  if (range) {
    hasSpec = true;
    matchedText = range[0];
    weeks = expandRange(Number(range[1]), Number(range[2]));
  } else {
    WEEK_LIST_RE.lastIndex = 0;
    const list = WEEK_LIST_RE.exec(text);
    if (list) {
      hasSpec = true;
      matchedText = list[0];
      weeks = list[1].split(/[,、]/).map((s) => Number(s.trim()));
    } else {
      WEEK_SINGLE_RE.lastIndex = 0;
      const single = WEEK_SINGLE_RE.exec(text);
      if (single) {
        hasSpec = true;
        matchedText = single[0];
        weeks = [Number(single[1])];
      }
    }
  }

  const parityMatch = ODD_EVEN_RE.exec(text);
  const parity = parityMatch ? (parityMatch[1] === "双" || parityMatch[0] === "双周" ? "even" : "odd") : null;

  if (!hasSpec && parity !== null && totalWeeks && totalWeeks > 0) {
    hasSpec = true;
    matchedText = parityMatch ? parityMatch[0] : null;
    weeks = expandRange(1, totalWeeks);
  }

  if (parity === "odd") weeks = weeks.filter((w) => w % 2 === 1);
  if (parity === "even") weeks = weeks.filter((w) => w % 2 === 0);

  weeks = uniqueSorted(weeks.filter((w) => Number.isInteger(w) && w > 0));
  const outOfRange = totalWeeks && totalWeeks > 0 ? weeks.filter((w) => w > totalWeeks) : [];

  return { weeks, matchedText, parity, outOfRange, hasSpec };
}

/** 去掉行内的周次标记，避免数字被误判为课程/教师。 */
function stripWeekSpecs(text: string): string {
  return text
    .replace(WEEK_RANGE_RE, " ")
    .replace(WEEK_LIST_RE, " ")
    .replace(WEEK_SINGLE_RE, " ")
    .replace(ODD_EVEN_RE, " ");
}

// ---------------------------------------------------------------------------
// 课程名 / 教师 / 地点
// ---------------------------------------------------------------------------

const TEACHER_MARK_RE = /(?:(?:任课教师|授课教师|主讲教师|教师)\s*:?|老师\s*:)\s*([^\s|,;、]+)/;
const LOCATION_MARK_RE = /(?:上课地点|上课教室|地点|教室)\s*:?\s*([^\s|,;、]+)/;
const COURSE_MARK_RE = /(?:课程名称|课程名)\s*:?\s*([^\s|,;、]+)/;

const LOCATION_TOKEN_RE = /(楼|室|馆|校区|教室|机房|阶梯|实验中心|报告厅|栋|座|场|^[A-Za-z]{1,3}\d{2,4}[A-Za-z]?$|^(?:教|综|图|实|北|南|东|西)[A-Za-z]?\d{1,4})/;
const TEACHER_SUFFIX_RE = /^(.{1,4})(老师|教师|教授|讲师)$/;

export interface CourseFields {
  courseName: string;
  teacher: string | null;
  location: string | null;
  teacherInferred: boolean;
  locationInferred: boolean;
}

function splitTokens(text: string): string[] {
  return text
    .split(/[\s|,;、]+/)
    .map((t) => t.replace(/^[()\[\]{}]+|[()\[\]{}]+$/g, "").trim())
    .filter((t) => t.length > 0);
}

function isNumericNoise(token: string): boolean {
  return /^[\d.~—–-]+$/.test(token);
}

export function extractCourseFields(text: string): CourseFields {
  let rest = text;

  const teacherMark = TEACHER_MARK_RE.exec(rest);
  const locationMark = LOCATION_MARK_RE.exec(rest);
  const courseMark = COURSE_MARK_RE.exec(rest);

  let teacher: string | null = teacherMark ? teacherMark[1] : null;
  let location: string | null = locationMark ? locationMark[1] : null;
  let courseName = courseMark ? courseMark[1] : "";

  for (const mark of [teacherMark, locationMark, courseMark]) {
    if (mark) rest = rest.replace(mark[0], " ");
  }

  let tokens = splitTokens(rest).filter((t) => !isNumericNoise(t));

  // 显式“课程：xxx”只需再补教师/地点。
  if (courseName) {
    tokens = tokens.filter((t) => t !== courseName);
  } else {
    const courseIndex = tokens.findIndex((t) => !LOCATION_TOKEN_RE.test(t) && !TEACHER_SUFFIX_RE.test(t));
    if (courseIndex >= 0) {
      courseName = tokens[courseIndex];
      tokens = tokens.filter((_, i) => i !== courseIndex);
    }
  }

  let teacherInferred = false;
  if (!teacher) {
    const suffix = tokens.find((t) => TEACHER_SUFFIX_RE.test(t));
    if (suffix) {
      const m = TEACHER_SUFFIX_RE.exec(suffix);
      teacher = m ? m[1] : suffix;
      tokens = tokens.filter((t) => t !== suffix);
    }
  }

  let locationInferred = false;
  if (!location) {
    const token = tokens.find((t) => LOCATION_TOKEN_RE.test(t));
    if (token) {
      location = token;
      locationInferred = true;
      tokens = tokens.filter((t) => t !== token);
    }
  }

  if (!teacher) {
    // 位置推断：课程之后剩下的第一个 2–4 字中文/英文名视作教师。
    const candidate = tokens.find((t) => /^[\u4e00-\u9fa5A-Za-z·.]{2,12}$/.test(t));
    if (candidate) {
      teacher = candidate;
      teacherInferred = true;
    }
  }

  return {
    courseName: courseName.trim(),
    teacher: teacher ? teacher.trim() : null,
    location: location ? location.trim() : null,
    teacherInferred,
    locationInferred,
  };
}

// ---------------------------------------------------------------------------
// 行 → 行块 → 课程行
// ---------------------------------------------------------------------------

interface Block {
  lineNo: number;
  texts: string[];
}

function blockReason(line: string): string {
  if (parseSlotRange(line).start !== null) return "缺少星期信息，无法确定上课日";
  if (parseWeeks(line, undefined).hasSpec) return "缺少星期与节次信息";
  return "未识别为课程行（可能是页眉、页脚或说明文字）";
}

/**
 * 把规范化后的文本行映射为课程行。
 * - 有星期标记的行开启新块；
 * - 无星期但含节次/周次的行并入上一块（处理换行折断）；
 * - 其余行进入 unmapped，原样返回，UI 必须全部展示。
 */
export function mapFields(
  normalized: NormalizedText,
  options: { totalWeeks?: number } = {},
): MapResult {
  const blocks: Block[] = [];
  const unmapped: UnmappedLine[] = [];

  for (let i = 0; i < normalized.lines.length; i += 1) {
    const line = normalized.lines[i];
    const lineNo = i + 1;
    const weekday = parseWeekday(line);
    if (weekday) {
      blocks.push({ lineNo, texts: [line] });
      continue;
    }
    const slot = parseSlotRange(line);
    const weeks = parseWeeks(line, options.totalWeeks);
    if (blocks.length > 0 && (slot.start !== null || weeks.hasSpec)) {
      blocks[blocks.length - 1].texts.push(line);
      continue;
    }
    unmapped.push({ lineNo, rawText: line, reason: blockReason(line) });
  }

  const rows: FieldRow[] = [];
  for (const block of blocks) {
    const rawText = block.texts.join(" ");
    const weekday = parseWeekday(rawText);
    const slot = parseSlotRange(rawText);
    const weeks = parseWeeks(rawText, options.totalWeeks);
    const fields = extractCourseFields(
      stripWeekSpecs(
        rawText
          .replace(weekday?.matchedText ?? "", " ")
          .replace(slot.matchedText ?? "", " "),
      ),
    );

    if (!fields.courseName && slot.start === null && !weeks.hasSpec) {
      unmapped.push({
        lineNo: block.lineNo,
        rawText,
        reason: "只识别到星期，缺少课程名与节次",
      });
      continue;
    }

    const warnings: string[] = [];
    if (slot.inferred) warnings.push("节次无“节”字标记，按数字区间推断");
    if (slot.invalidReason) warnings.push(slot.invalidReason);
    if (weeks.outOfRange.length > 0) {
      warnings.push(`周次超出学期总周数：${weeks.outOfRange.join(", ")}`);
    }

    const lowConfidenceFields: string[] = [];
    let confidence = 0;

    if (weekday) confidence += 0.25;
    else lowConfidenceFields.push("weekday");

    if (slot.start !== null && slot.end !== null) {
      confidence += 0.3;
      if (slot.inferred || slot.invalidReason) lowConfidenceFields.push("slots");
    } else {
      lowConfidenceFields.push("slots");
    }

    if (weeks.hasSpec && weeks.weeks.length > 0) {
      confidence += 0.2;
    } else {
      lowConfidenceFields.push("weeks");
    }

    if (fields.courseName) confidence += 0.25;
    else lowConfidenceFields.push("courseName");

    if (fields.teacherInferred) {
      confidence -= 0.05;
      lowConfidenceFields.push("teacher");
    }
    if (fields.locationInferred) {
      confidence -= 0.05;
      lowConfidenceFields.push("location");
    }
    if (slot.inferred) confidence -= 0.05;

    confidence = Math.round(Math.max(0, Math.min(1, confidence)) * 100) / 100;

    rows.push({
      lineNo: block.lineNo,
      rawText,
      weekday: weekday ? weekday.weekday : null,
      startSlotNo: slot.start,
      endSlotNo: slot.end,
      courseName: fields.courseName,
      teacher: fields.teacher,
      location: fields.location,
      weeks: weeks.weeks,
      weeksSpecified: weeks.hasSpec,
      confidence,
      lowConfidenceFields: Array.from(new Set(lowConfidenceFields)),
      warnings,
    });
  }

  rows.sort((a, b) => a.lineNo - b.lineNo);
  unmapped.sort((a, b) => a.lineNo - b.lineNo);
  return { rows, unmapped };
}

// ---------------------------------------------------------------------------
// 节次 → 真实时间（由绑定时间配置提供输入）
// ---------------------------------------------------------------------------

export interface ResolvedTimes {
  startTime: string | null;
  endTime: string | null;
  missingSlots: number[];
}

export function resolveTimes(
  slots: TimeSlotLike[],
  weekday: number | null,
  startSlotNo: number | null,
  endSlotNo: number | null,
): ResolvedTimes {
  if (weekday === null || startSlotNo === null || endSlotNo === null) {
    return { startTime: null, endTime: null, missingSlots: [] };
  }
  const missingSlots: number[] = [];
  let startTime: string | null = null;
  let endTime: string | null = null;
  for (let no = startSlotNo; no <= endSlotNo; no += 1) {
    const slot = slots.find((s) => s.weekday === weekday && s.slot_no === no);
    if (!slot) {
      missingSlots.push(no);
      continue;
    }
    if (no === startSlotNo) startTime = slot.start_time;
    if (no === endSlotNo) endTime = slot.end_time;
  }
  return { startTime, endTime, missingSlots };
}

export function formatTimeRange(times: ResolvedTimes): string {
  if (!times.startTime || !times.endTime) return "时间配置缺失";
  return `${times.startTime}–${times.endTime}`;
}
