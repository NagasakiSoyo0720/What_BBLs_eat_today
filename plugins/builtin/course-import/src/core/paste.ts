// D-3 / D-5：粘贴通道（pure core）。
//
// 存在理由：程序不可能覆盖所有学校的版面。解析失败时，用户还得在 5 分钟内
// 把课表弄进系统，否则"发布给同学"这件事就断在最后一步。
// 三条通道同权：原文永不离开本机，只有用户主动粘贴的文本进入这里。
//
// 支持三种输入（自动识别）：
//   1. JSON：`[{weekday, start_slot, end_slot, course_name, teacher, location, weeks}]`
//      —— 就是 agent 的输出契约，weeks 必须是整数数组（不接受 "1-16" 字符串）。
//   2. Markdown 表格：带 `星期/节次/课程` 表头，单元格写法同教务。
//   3. 一行一门课：复用 mapFields 的文本文法（`周一 第1-2节 高数 1-16周 6B-302 邓镇国`）。

import { mapFields, parseSlotRange, parseWeekday, parseWeeks, weekdayLabel } from "./fields";
import type { FieldRow } from "./types";

export type PasteFormat = "json" | "markdown" | "lines" | "edu-grid" | "empty";

export interface PasteIssue {
  /** 1 起的行号（JSON 用数组下标 + 1）。 */
  lineNo: number;
  message: string;
  /** 出错原文片段，便于定位。 */
  snippet: string;
}

export interface PasteResult {
  format: PasteFormat;
  /** 可直接交给 createDraft 的解析行。 */
  rows: FieldRow[];
  issues: PasteIssue[];
}

const JSON_EXAMPLE = `[{"weekday":1,"start_slot":1,"end_slot":2,"course_name":"高等数学A(上)",
  "teacher":"邓镇国","location":"6B-302","weeks":[3,4,6,7,8]}]`;

const LINE_EXAMPLE = `周一 第1-2节 高等数学A(上) 6B-302 邓镇国 1-16周
周三 第3-4节 大学物理 6B-201 李明 1-8周(单)`;

function detectFormat(text: string): PasteFormat {
  const trimmed = text.trim();
  if (trimmed === "") return "empty";
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) return "json";
  if (/\|/.test(text)) return "markdown";
  return "lines";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && /^\d{1,2}$/.test(value.trim())) return Number(value.trim());
  return null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** weeks 只接受整数数组；字符串一律报错，避免"周次再解析错一次"（对应 B-2）。 */
function weeksOf(value: unknown, lineNo: number, issues: PasteIssue[]): number[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    issues.push({
      lineNo,
      message: 'weeks 必须是整数数组（如 [1,2,3]），不接受 "1-16" 这类字符串',
      snippet: JSON.stringify(value),
    });
    return null;
  }
  const out: number[] = [];
  for (const item of value) {
    const n = num(item);
    if (n === null || n < 1 || n > 60) {
      issues.push({ lineNo, message: `weeks 里有非法周次：${JSON.stringify(item)}`, snippet: JSON.stringify(value) });
      return null;
    }
    out.push(n);
  }
  return Array.from(new Set(out)).sort((a, b) => a - b);
}

function rowOf(input: {
  lineNo: number;
  rawText: string;
  weekday: number | null;
  start: number | null;
  end: number | null;
  courseName: string;
  teacher: string | null;
  location: string | null;
  weeks: number[];
  weeksSpecified: boolean;
  confidence: number;
  lowConfidenceFields: string[];
  warnings: string[];
}): FieldRow {
  return {
    lineNo: input.lineNo,
    rawText: input.rawText,
    weekday: input.weekday,
    startSlotNo: input.start,
    endSlotNo: input.end,
    courseName: input.courseName,
    teacher: input.teacher,
    location: input.location,
    weeks: input.weeks,
    weeksSpecified: input.weeksSpecified,
    confidence: input.confidence,
    lowConfidenceFields: input.lowConfidenceFields,
    warnings: input.warnings,
  };
}

function parseJson(text: string): PasteResult {
  const issues: PasteIssue[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      format: "json",
      rows: [],
      issues: [
        {
          lineNo: 1,
          message: `JSON 语法错误：${error instanceof Error ? error.message : String(error)}。正例：${JSON_EXAMPLE}`,
          snippet: text.slice(0, 80),
        },
      ],
    };
  }
  const list = Array.isArray(parsed) ? parsed : asRecord(parsed)?.["entries"];
  if (!Array.isArray(list)) {
    return {
      format: "json",
      rows: [],
      issues: [{ lineNo: 1, message: `需要一个条目数组。正例：${JSON_EXAMPLE}`, snippet: text.slice(0, 80) }],
    };
  }

  const rows: FieldRow[] = [];
  list.forEach((item, index) => {
    const lineNo = index + 1;
    const rec = asRecord(item);
    if (!rec) {
      issues.push({ lineNo, message: "条目不是对象", snippet: JSON.stringify(item).slice(0, 80) });
      return;
    }
    const weekday = num(rec["weekday"] ?? rec["weekday_no"]);
    const start = num(rec["start_slot"] ?? rec["start_slot_no"]);
    const end = num(rec["end_slot"] ?? rec["end_slot_no"]);
    const courseName = str(rec["course_name"] ?? rec["courseName"]);
    const weeks = weeksOf(rec["weeks"], lineNo, issues);
    if (weekday === null || weekday < 1 || weekday > 7) {
      issues.push({ lineNo, message: "weekday 必须是 1–7", snippet: JSON.stringify(rec).slice(0, 80) });
      return;
    }
    if (start === null || end === null || start < 1 || end > 30 || start > end) {
      issues.push({ lineNo, message: "start_slot/end_slot 必须是 1–30 且 start ≤ end", snippet: JSON.stringify(rec).slice(0, 80) });
      return;
    }
    if (!courseName) {
      issues.push({ lineNo, message: "course_name 不能为空", snippet: JSON.stringify(rec).slice(0, 80) });
      return;
    }
    if (weeks === null) return;
    rows.push(
      rowOf({
        lineNo,
        rawText: JSON.stringify(rec),
        weekday,
        start,
        end,
        courseName,
        teacher: str(rec["teacher"]),
        location: str(rec["location"]),
        weeks,
        weeksSpecified: weeks.length > 0,
        confidence: 1,
        lowConfidenceFields: weeks.length === 0 ? ["weeks"] : [],
        warnings: weeks.length === 0 ? ["没有周次：发布前必须补"] : [],
      }),
    );
  });
  return { format: "json", rows, issues };
}

/**
 * 节次列的宽容解析：表格里常写 `3-4` 或 `3` 而不带"节"字；
 * 因为已经确定这是节次列，补这一层上下文比全局放宽 parseSlotRange 更安全。
 */
function slotCell(text: string): { start: number | null; end: number | null } {
  const parsed = parseSlotRange(text);
  if (parsed.start !== null) return { start: parsed.start, end: parsed.end };
  const range = /^(\d{1,2})\s*[-–—~～至到]\s*(\d{1,2})$/.exec(text.trim());
  if (range) return { start: Number(range[1]), end: Number(range[2]) };
  const single = /^(\d{1,2})$/.exec(text.trim());
  if (single) return { start: Number(single[1]), end: Number(single[1]) };
  return { start: null, end: null };
}

/** Markdown 表格：只认含「星期/周」表头且分隔行合法的表。 */
function parseMarkdownTable(text: string, totalWeeks?: number): PasteResult {
  const issues: PasteIssue[] = [];
  const lines = text.split(/\r?\n/);
  const tableLines: Array<{ lineNo: number; cells: string[] }> = [];
  lines.forEach((line, index) => {
    if (!line.trim().startsWith("|")) return;
    const cells = line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) return;
    tableLines.push({ lineNo: index + 1, cells });
  });
  if (tableLines.length < 2) {
    return { format: "markdown", rows: [], issues: [{ lineNo: 1, message: "没找到表格：至少需要表头 + 一行数据", snippet: text.slice(0, 80) }] };
  }

  const header = tableLines[0].cells;
  const findCol = (...names: string[]): number =>
    header.findIndex((cell) => names.some((name) => cell.includes(name)));
  const colWeekday = findCol("星期", "周");
  const colSlot = findCol("节次", "节");
  const colCourse = findCol("课程");
  const colTeacher = findCol("教师", "老师");
  const colLocation = findCol("地点", "教室");
  const colWeeks = findCol("周次", "教学周");
  if (colCourse < 0) {
    return { format: "markdown", rows: [], issues: [{ lineNo: tableLines[0].lineNo, message: "表头缺少「课程」列", snippet: header.join(" | ") }] };
  }

  const rows: FieldRow[] = [];
  for (const line of tableLines.slice(1)) {
    const cell = (index: number): string => (index >= 0 ? (line.cells[index] ?? "") : "");
    const weekdayText = cell(colWeekday);
    const weekday = weekdayText ? (parseWeekday(weekdayText)?.weekday ?? (/^[1-7]$/.test(weekdayText) ? Number(weekdayText) : null)) : null;
    const slot = slotCell(cell(colSlot));
    const courseName = cell(colCourse);
    if (!courseName) {
      issues.push({ lineNo: line.lineNo, message: "缺少课程名", snippet: line.cells.join(" | ") });
      continue;
    }
    if (weekday === null) {
      issues.push({ lineNo: line.lineNo, message: "星期列无法识别（写「周一」或 1–7）", snippet: line.cells.join(" | ") });
      continue;
    }
    if (slot.start === null || slot.end === null) {
      issues.push({ lineNo: line.lineNo, message: "节次列无法识别（写「第1-2节」或「1-2」）", snippet: line.cells.join(" | ") });
      continue;
    }
    const weeksParse = parseWeeks(cell(colWeeks), totalWeeks);
    rows.push(
      rowOf({
        lineNo: line.lineNo,
        rawText: line.cells.join(" | "),
        weekday,
        start: slot.start,
        end: slot.end,
        courseName,
        teacher: cell(colTeacher) || null,
        location: cell(colLocation) || null,
        weeks: weeksParse.weeks,
        weeksSpecified: weeksParse.hasSpec,
        confidence: weeksParse.hasSpec ? 0.95 : 0.8,
        lowConfidenceFields: weeksParse.hasSpec ? [] : ["weeks"],
        warnings: weeksParse.hasSpec ? [] : ["没有周次：发布前必须补"],
      }),
    );
  }
  return { format: "markdown", rows, issues };
}

/** 一行一门课：直接复用 mapFields，保证与 PDF 文本路径同一套文法与判定。 */
function parseLines(text: string, totalWeeks?: number): PasteResult {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  const map = mapFields({ rawText: text, text: lines.join("\n"), lines, removedEmptyLines: 0 }, { totalWeeks });
  const issues: PasteIssue[] = map.unmapped.map((line) => ({
    lineNo: line.lineNo,
    message: `${line.reason}。正例：${LINE_EXAMPLE.split("\n")[0]}`,
    snippet: line.rawText,
  }));
  if (map.rows.length === 0 && issues.length === 0) {
    issues.push({ lineNo: 1, message: `没识别出任何课程行。正例：${LINE_EXAMPLE}`, snippet: text.slice(0, 80) });
  }
  return { format: "lines", rows: map.rows, issues };
}

/**
 * 解析粘贴文本。不做"猜测性补全"：缺字段就报错并给正例，
 * 因为静默补全会让错误的课表看上去是对的。
 */
export function parsePaste(text: string, totalWeeks?: number): PasteResult {
  const format = detectFormat(text);
  if (format === "empty") return { format, rows: [], issues: [] };
  if (format === "json") return parseJson(text);
  if (format === "markdown") return parseMarkdownTable(text, totalWeeks);
  return parseLines(text, totalWeeks);
}

/** 粘贴结果的摘要文案（界面用）。 */
export function pasteSummary(result: PasteResult): string {
  if (result.format === "empty") return "还没有粘贴内容。";
  const label =
    result.format === "json"
      ? "JSON 数组"
      : result.format === "markdown"
        ? "Markdown 表格"
        : result.format === "edu-grid"
          ? "教务课表（行=节次、列=星期）"
          : "一行一门课";
  const ok = result.rows.length;
  const bad = result.issues.length;
  return `识别为${label}：解析出 ${ok} 门课${bad > 0 ? `，${bad} 处问题需修正` : ""}。`;
}

export { weekdayLabel };
