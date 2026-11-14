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
/** 紧贴「周」字前后 4 个字符内的奇偶标记。 */
const TRAILING_PARITY_RE = /^\s*[（(]\s*(单|双)\s*[)）]/;
const LEADING_PARITY_RE = /^\s*[（(]\s*(单|双)\s*[)）]/;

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

/** 逗号列表里的单段：`3-4` / `6` / 两者混排。 */
function parseWeekList(text: string): number[] {
  const out: number[] = [];
  for (const piece of text.split(/[,、]/)) {
    const trimmed = piece.trim();
    if (trimmed === "") continue;
    const range = /^(\d{1,2})\s*[-~—–至到～]\s*(\d{1,2})$/.exec(trimmed);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (start <= end) out.push(...expandRange(start, end));
      continue;
    }
    const single = /^(\d{1,2})$/.exec(trimmed);
    if (single) out.push(Number(single[1]));
  }
  return out;
}

export interface WeekSpan {
  weeks: number[];
  parity: "odd" | "even" | null;
  matched: string;
}

/**
 * B-2：按「周」字逐个切段，奇偶标记只作用于紧邻的那一段。
 *
 * 旧实现先收集全部周次、再统一用格子里任意一个 `(单)/(双)` 过滤，
 * 于是 `3-4周,6-15周(单)` 的第 4 周被误删——它是前半学期每周都上的课。
 * 现在 `(单)` 只紧邻 `6-15周`，因此结果是 {3,4,7,9,11,13,15}。
 */
export function collectWeekSpans(text: string): WeekSpan[] {
  const spans: WeekSpan[] = [];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "周") continue;
    // `单周` / `双周`：标记在「周」前，数字在标记之前。
    let cursor = index;
    let parity: "odd" | "even" | null = null;
    const prev = text[index - 1];
    if (prev === "单" || prev === "双") {
      parity = prev === "单" ? "odd" : "even";
      cursor = index - 1;
    }
    const window = text.slice(0, cursor);
    const tail = /((?:\d{1,2}\s*[-~—–至到～]\s*\d{1,2}|\d{1,2})(?:\s*[,、]\s*(?:\d{1,2}\s*[-~—–至到～]\s*\d{1,2}|\d{1,2}))*)\s*$/.exec(
      window,
    );
    if (!tail || tail[1].trim() === "") continue;
    const start = cursor - tail[0].length;
    // B-6：`09:40` 这类时间戳里的数字不是周次（前一位是冒号即排除）。
    if (start > 0 && text[start - 1] === ":") continue;
    const upcoming = LEADING_PARITY_RE.exec(text.slice(index + 1, index + 6));
    if (upcoming) parity = upcoming[1] === "单" ? "odd" : "even";
    spans.push({ weeks: parseWeekList(tail[1]), parity, matched: text.slice(start, index + 1) });
  }
  return spans;
}

/**
 * 支持：1-16周 / 第1-16周 / 1,3,5周 / 1-16周(单) / 1-8双周 / 单周 / 3-4周,6-15周(单)。
 * 「单周/双周」在没有数字时，需要 totalWeeks 才能展开；否则不伪造周次。
 */
export function parseWeeks(text: string, totalWeeks?: number): WeeksParse {
  const spans = collectWeekSpans(text);
  if (spans.length === 0) {
    // 裸「单周/双周」：整格生效，必须靠总周数展开。
    const bare = ODD_EVEN_RE.exec(text);
    if (!bare) {
      return { weeks: [], matchedText: null, parity: null, outOfRange: [], hasSpec: false };
    }
    const parity: "odd" | "even" = bare[0].includes("双") ? "even" : "odd";
    if (!totalWeeks || totalWeeks <= 0) {
      return { weeks: [], matchedText: bare[0], parity, outOfRange: [], hasSpec: false };
    }
    const weeks = expandRange(1, totalWeeks).filter((w) => (parity === "odd" ? w % 2 === 1 : w % 2 === 0));
    return { weeks, matchedText: bare[0], parity, outOfRange: [], hasSpec: true };
  }

  let weeks: number[] = [];
  let parity: "odd" | "even" | null = null;
  for (const span of spans) {
    let part = span.weeks;
    if (span.parity === "odd") part = part.filter((w) => w % 2 === 1);
    if (span.parity === "even") part = part.filter((w) => w % 2 === 0);
    weeks.push(...part);
    if (span.parity) parity = span.parity;
  }
  weeks = uniqueSorted(weeks.filter((w) => Number.isInteger(w) && w > 0));
  const outOfRange = totalWeeks && totalWeeks > 0 ? weeks.filter((w) => w > totalWeeks) : [];
  return {
    weeks,
    matchedText: spans.map((s) => s.matched).join(","),
    parity,
    outOfRange,
    hasSpec: weeks.length > 0,
  };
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

/**
 * 教师字段的噪声词：教务 PDF 里 `教师:` 常被折行拆开（"教"／"师:张楠楠"），
 * 断开的残句会让"教学班组成""课程性质"这类字段名被误当成教师名。
 * 宁可留空并标低置信，也不能把字段名当成人名写进课表。
 */
const TEACHER_NOISE_RE = /(教学班|班级|校区|场地|学分|学时|人数|课程|性质|简介|组成|时间|地点|教师|备注)/;

/** 课程名不能是这种"字段片段"（如 `时:36`、`区/场地`），否则会伪造出一门课。 */
export function isFieldFragment(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "") return true;
  if (/[A-Za-z\u4e00-\u9fa5]{0,3}[:：]/.test(trimmed) && [...trimmed].length <= 8) return true;
  if (/^[/:：·]+$/.test(trimmed)) return true;
  return false;
}

export interface CourseFields {
  courseName: string;
  teacher: string | null;
  location: string | null;
  teacherInferred: boolean;
  locationInferred: boolean;
}

/**
 * 只剥离「整体包裹」的括号：`（选修）` → `选修`。
 * 旧实现无条件删掉首尾括号，把 `高等数学A(上)` 削成 `高等数学A(上`——
 * 课程名被自己切断，还顺带触发"括号不配对"的截断告警。
 */
function trimWrappingParens(token: string): string {
  let text = token.trim();
  const pairs: Array<[string, string]> = [
    ["(", ")"],
    ["[", "]"],
    ["{", "}"],
  ];
  for (const [open, close] of pairs) {
    while (text.length > 1 && text.startsWith(open) && text.endsWith(close)) {
      text = text.slice(1, -1).trim();
    }
  }
  return text;
}

function splitTokens(text: string): string[] {
  return text
    .split(/[\s|,;、]+/)
    .map(trimWrappingParens)
    .filter((t) => t.length > 0);
}

function isNumericNoise(token: string): boolean {
  return /^[\d.~—–-]+$/.test(token);
}

/**
 * 单元格多行文本的字段提取（B-1 第三点）。
 *
 * 单行时行为与旧实现完全一致；多行时先按行认「教师: / 地点: / 课程名:」标记，
 * 再把剩下的内容交给同一个 token 逻辑。这样「教师」和「课程名」不会因为
 * PDF 把两者折成上下两行而互换（旧实现把所有行打平后按位置猜）。
 */
export function extractCourseFields(text: string): CourseFields {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (lines.length <= 1) return extractFromOneLine(text);

  let teacher: string | null = null;
  let location: string | null = null;
  let courseName = "";
  const rest: string[] = [];
  for (const line of lines) {
    let remaining = line;
    const t = TEACHER_MARK_RE.exec(line);
    if (t && !teacher) {
      teacher = t[1];
      remaining = remaining.replace(t[0], " ");
    }
    const l = LOCATION_MARK_RE.exec(line);
    if (l && !location) {
      location = l[1];
      remaining = remaining.replace(l[0], " ");
    }
    const c = COURSE_MARK_RE.exec(line);
    if (c && courseName === "") {
      courseName = c[1];
      remaining = remaining.replace(c[0], " ");
    }
    if (remaining.trim() !== "") rest.push(remaining);
  }

  const inner = extractFromOneLine(rest.join(" "));
  const cleanedTeacher = cleanTeacher(teacher ?? inner.teacher, teacher === null);
  return {
    courseName: (courseName || inner.courseName).trim(),
    teacher: cleanedTeacher.value,
    location: location ?? inner.location,
    teacherInferred: teacher ? false : inner.teacherInferred || cleanedTeacher.dropped,
    locationInferred: location ? false : inner.locationInferred,
  };
}

/** 过滤明显不是人名的"教师"值（字段名残句、超长串）。 */
function cleanTeacher(
  value: string | null,
  inferred: boolean,
): { value: string | null; dropped: boolean } {
  if (value === null) return { value: null, dropped: false };
  const trimmed = value.trim();
  if (trimmed === "") return { value: null, dropped: false };
  if (TEACHER_NOISE_RE.test(trimmed) || [...trimmed].length > 6) {
    return { value: null, dropped: inferred };
  }
  return { value: trimmed, dropped: false };
}

function extractFromOneLine(text: string): CourseFields {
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

  const cleaned = cleanTeacher(teacher ? teacher.trim() : null, teacherInferred);
  return {
    courseName: courseName.trim(),
    teacher: cleaned.value,
    location: location ? location.trim() : null,
    teacherInferred: teacherInferred || cleaned.dropped,
    locationInferred,
  };
}

// ---------------------------------------------------------------------------
// B-3：截断检测
// ---------------------------------------------------------------------------

export interface TruncationReport {
  truncated: boolean;
  reasons: string[];
}

/**
 * 截断检测：PDF 折行/文本框裁剪会把字段切成半截，而旧实现照样给出 90% 置信度。
 * 只认这几种高可信信号，避免把正常的长课程名也标成截断。
 */
export function detectTruncation(fields: CourseFields, rawText: string): TruncationReport {
  const reasons: string[] = [];
  const opens = (rawText.match(/[（(]/g) ?? []).length;
  const closes = (rawText.match(/[）)]/g) ?? []).length;
  if (opens > closes) reasons.push("括号不配对，疑似被折行截断");
  if (/[（(][^）)]*$/.test(fields.courseName)) reasons.push("课程名以未闭合括号结尾");
  if (fields.teacher !== null && [...fields.teacher].length <= 1) reasons.push("教师只有一个字");
  if (fields.location !== null && /^(?:.{0,4}校区|校区)$/.test(fields.location)) {
    reasons.push("地点只剩校区名");
  }
  return { truncated: reasons.length > 0, reasons };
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
 * B-5：表头行判定。全角「星期一」经 NFKC 后是普通文本，落进线性映射会被当成
 * 一条"周一的课"（课程名＝星期四/星期五…），必须整行跳过。
 */
export function isHeaderLikeLine(line: string): boolean {
  const weekdayHits = (line.match(/(?:星期|周|礼拜)\s*[一二三四五六日天]/g) ?? []).length;
  if (weekdayHits >= 2) return true;
  if (/^(?:节次|时间|课程表|课表|星期|上午|下午|晚上|备注)$/.test(line.trim())) return true;
  if (/^(?:节次|时间|课程|星期)[:：]?\s*$/.test(line.trim())) return true;
  return false;
}

/**
 * 把规范化后的文本行映射为课程行。
 * - 表头行整行跳过（B-5）；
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
    if (isHeaderLikeLine(line)) continue;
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

    // B-3：截断必须自曝，不能一边给出高置信度一边丢字段。
    const truncation = detectTruncation(fields, rawText);
    if (truncation.truncated) {
      confidence -= 0.15;
      lowConfidenceFields.push("truncated");
      warnings.push(...truncation.reasons);
    }
    if (fields.teacher && fields.teacher.length <= 1) lowConfidenceFields.push("teacher");
    if (fields.location && fields.location.length <= 1) lowConfidenceFields.push("location");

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
