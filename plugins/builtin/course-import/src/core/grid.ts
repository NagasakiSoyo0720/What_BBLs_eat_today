// 表格网格 → 课程行（pure core）。
//
// 三个来源共用同一条换算：教务网页整表复制（制表符/全角空格）、CSV/TSV 文件、
// Excel 导出的 sheet、HTML 表格。它们到了这里都已经被规整成 `string[][]`，
// 所以"哪一行是表头、哪一列是哪天、哪一行是第几节"只需要实现一次。
//
// 诚实原则（§6.3）：找不到星期表头就直说，不猜列、不编造课程；
// 单元格内部仍交给 mapFields 的既有文法，解析不出的部分原样进 issues。

import { collectWeekSpans, mapFields, parseSlotRange, parseWeeks, weekdayLabel } from "./fields";
import { normalizeText } from "./normalize";
import type { FieldRow } from "./types";
import type { PasteIssue } from "./paste";

export interface GridResult {
  rows: FieldRow[];
  issues: PasteIssue[];
  /** 表头识别到的星期列（按出现顺序）。 */
  weekdayColumns: number[];
  /** 是否找到节次锚点（行首的节次列）。 */
  slotAnchorFound: boolean;
  /** 表头所在行号（1 起）；未识别到为 0。 */
  headerLineNo: number;
}

const WEEKDAY_RE = /(?:星期|周|礼拜)\s*([一二三四五六日天1-7])/;

export function weekdayOf(token: string): number | null {
  const m = WEEKDAY_RE.exec(token);
  if (!m) return null;
  const raw = m[1] ?? "";
  const map: Record<string, number> = {
    一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7,
    "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7,
  };
  return map[raw] ?? null;
}

/**
 * 从一行里找节次锚点。
 *
 * 三级：
 * 1. 明确写法 `第3节` / `3-4节`（只在前几列里认，避免把课程格里的"3-4节"当成行锚点）；
 * 2. 纯数字 `1` / `1-2`（教务表格的节次列常常就是裸数字）；
 * 3. 跳过 `上午/下午/晚上` 这类时段标签——正方课表把它们 rowspan 合并后，
 *    节次列会落到第 2 列，不能只看首列。
 */
const PERIOD_LABEL_RE = /^(上午|下午|晚上|中午|时段|节次|时间)$/;
const BARE_SLOT_RE = /^(\d{1,2})(?:\s*[-~—–至]\s*(\d{1,2}))?$/;

export function slotOf(cells: readonly string[]): { start: number; end: number } | null {
  // 顺序很重要：先认「纯数字的节次列」，再认「第N节」写法。
  // 反过来会让课程格里的 `(1-2节)` 抢占行锚点——真实教务课表每一格都带这个后缀，
  // 一旦被当锚点，所有行都会变成 1-2，进而把整张表读成重复条目。
  for (let i = 0; i < Math.min(cells.length, 3); i += 1) {
    const cell = (cells[i] ?? "").trim();
    if (cell === "" || PERIOD_LABEL_RE.test(cell)) continue;
    const bare = BARE_SLOT_RE.exec(cell);
    if (!bare) continue;
    const start = Number(bare[1]);
    const end = bare[2] ? Number(bare[2]) : start;
    if (start >= 1 && start <= 30 && end >= start && end <= 30) return { start, end };
  }

  // 没有裸数字时才看「第N节」写法，且只在前两列里找（那就是节次列的位置）。
  for (let i = 0; i < Math.min(cells.length, 2); i += 1) {
    const cell = (cells[i] ?? "").trim();
    if (cell === "") continue;
    const range = parseSlotRange(cell);
    if (range.start !== null && range.end !== null && range.invalidReason === null) {
      return { start: range.start, end: range.end };
    }
  }
  return null;
}

/**
 * 合并 rowspan 造成的重复条目。
 *
 * 教务课表用 `<td rowspan="2">` 表示"这门课连上两节"，展开成网格后同一门课会在
 * 相邻两行各出现一次。这里按「星期 + 课程 + 教师 + 地点 + 周次」归组，
 * 再把连续节次并成区间；不连续的两段（例如 1-2 节与 5-6 节同一门课）仍输出两行。
 */
function mergeSpanDuplicates(rows: readonly FieldRow[]): FieldRow[] {
  const merged: FieldRow[] = [];
  const groups = new Map<string, FieldRow[]>();
  for (const row of rows) {
    const key = [
      row.weekday,
      row.courseName,
      row.teacher ?? "",
      row.location ?? "",
      [...row.weeks].sort((a, b) => a - b).join(","),
    ].join("\u0001");
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }

  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => (a.startSlotNo ?? 0) - (b.startSlotNo ?? 0));
    let current: FieldRow | null = null;
    for (const row of sorted) {
      if (
        current !== null &&
        current.startSlotNo === row.startSlotNo &&
        current.endSlotNo === row.endSlotNo
      ) {
        continue; // 完全相同的重复（同一格被展开多次）
      }
      if (
        current !== null &&
        current.endSlotNo !== null &&
        row.startSlotNo !== null &&
        current.endSlotNo + 1 === row.startSlotNo
      ) {
        const extended: FieldRow = { ...current, endSlotNo: row.endSlotNo };
        current = extended;
        continue;
      }
      const done: FieldRow | null = current;
      if (done !== null) merged.push(done);
      current = row;
    }
    const tail: FieldRow | null = current;
    if (tail !== null) merged.push(tail);
  }

  return merged.sort(
    (a, b) => (a.weekday ?? 0) - (b.weekday ?? 0) || (a.startSlotNo ?? 0) - (b.startSlotNo ?? 0),
  );
}

function isBlankRow(cells: readonly string[]): boolean {
  return cells.every((c) => c.trim() === "");
}

// ---------------------------------------------------------------------------
// 单元格内容 → 课程名/教师/地点/周次
//
// 为什么不能直接复用 mapFields：它面向"整行文本"，默认行里有星期/节次标记。
// 而表格类来源里，星期与节次来自**行列位置**，单元格只剩
// `高等数学A 邓镇国 6B-302 1-16周` 这种没有标记的裸内容，
// 交给 mapFields 会把整串当成课程名。
// ---------------------------------------------------------------------------

/** 房间编号：`6B-302` / `A301` / `教三-101` 这类；中文特征词另有一条。 */
const ROOM_CODE_RE =
  /^(?:[A-Za-z]?\d{1,2}[A-Za-z]{0,2}\s?[-－]\s?\d{1,4}[A-Za-z]?|[A-Za-z]{1,4}\d{2,4}[A-Za-z]?)$/;
const ROOM_WORD_RE = /(?:楼|室|馆|场|中心|校区|栋|座|阶|机房|报告厅|教[一二三四五六七八九十\d])[^\s]*$/;

/**
 * 正方用 `* 地点` 标记上课地点行，这个标记比"长得像房号"更可靠：
 * 真实课表里的地点大量以中文开头（`西2-202`、`西综合413`、`雨课堂1`、`大礼堂`、
 * `广西大学慕课网`），既不是 `6B-302` 那种房号，也不含"楼/室/馆"等特征词，
 * 靠正则判会整批丢掉——实测 31 条里 18 条地点为空，而原文每一条都写着地点。
 * 因此带标记的行直接认作地点，只排除空值、占位符与明显的字段标签。
 */
function placeOf(raw: string): string | null {
  const text = raw
    .trim()
    .replace(/^\*+\s*/, "")
    .replace(/^(?:校区\s*\/\s*场地|上课地点|地点|场地|教室)\s*[:：]\s*/, "")
    .trim();
  if (text === "" || /^[-—－–]+$/.test(text) || /^无$/.test(text)) return null;
  if (/[周节]/.test(text)) return null; // `(1-2节)3-4周` 被误加标记时不当地点
  if (text.length > 40) return null;
  return text;
}
const TEACHER_CELL_RE = /^[\u4e00-\u9fa5]{2,4}(?:[,，、][\u4e00-\u9fa5]{2,4})*$/;
/** 教师位上的噪声词：命中即不当人名（宁可留空）。 */
const TEACHER_NOISE_RE = /(学院|大学|课程|教学|实验|设计|基础|概论|原理|导论|技术|工程|管理|分析|系统)/;

export interface CellFields {
  courseName: string;
  teacher: string | null;
  location: string | null;
  weeks: number[];
  /** 该格里发现的异常（例如一格塞了两门课）。 */
  warnings: string[];
}

/** 解析单元格里的 `课程名 教师 地点 周次`（顺序不固定，按特征剥离）。 */
function classifyBlock(lines: readonly string[], totalWeeks: number): CellFields {
  let courseName = "";
  let teacher: string | null = null;
  let location: string | null = null;
  let weeks: number[] = [];

  for (const line of lines) {
    // 元信息行先排除：`考核方式` 的值可能是「未安排」，不排除就会被当成教师。
    if (isMetaLine(line)) continue;
    // `*` 标记的地点行先认：它绝不会是课程名，也不能因为课程名还没出现就被抢去当课程名。
    if (location === null && line.trim().startsWith("*")) {
      const hit = placeOf(line);
      if (hit !== null) {
        location = hit;
        continue;
      }
    }
    if (courseName === "") {
      courseName = cleanCourseName(line);
      continue;
    }
    if (weeks.length === 0 && line.includes("周")) {
      const parsed = parseWeeks(line, totalWeeks > 0 ? totalWeeks : undefined);
      if (parsed.weeks.length > 0) {
        weeks = parsed.weeks;
        continue;
      }
    }
    if (location === null) {
      const room = placeOf(line);
      if (room !== null && (ROOM_CODE_RE.test(room) || ROOM_WORD_RE.test(room))) {
        location = room;
        continue;
      }
    }
    if (teacher === null && TEACHER_CELL_RE.test(line) && !TEACHER_NOISE_RE.test(line)) {
      teacher = line;
      continue;
    }
  }

  // 兜底：整块都不像结构化字段（例如 CSV 单行），按行内空格切一次。
  const joined = lines.join(" ");
  if (courseName === "" || courseName === joined) {
    const single = joined.replace(/\s+/g, " ").trim();
    const weeksParse = parseWeeks(single, totalWeeks > 0 ? totalWeeks : undefined);
    let rest = single;
    for (const span of collectWeekSpans(single)) {
      if (span.matched) rest = rest.replace(span.matched, " ");
    }
    weeks = weeks.length > 0 ? weeks : weeksParse.weeks;
    const tokens = rest.split(/\s+/).filter(Boolean);
    const remain: string[] = [];
    for (const token of tokens) {
      if (location === null && (ROOM_CODE_RE.test(token) || ROOM_WORD_RE.test(token))) {
        location = token;
        continue;
      }
      remain.push(token);
    }
    for (let i = remain.length - 1; i >= 1; i -= 1) {
      const token = remain[i]!;
      if (teacher === null && TEACHER_CELL_RE.test(token) && !TEACHER_NOISE_RE.test(token)) {
        teacher = token;
        remain.splice(i, 1);
        break;
      }
    }
    courseName = cleanCourseName(remain.join(" ")) || cleanCourseName(single);
  }

  return {
    courseName,
    teacher,
    location,
    weeks,
    warnings: [],
  };
}

/**
 * 教务单元格里的"元信息行"：教学班、组成、考核、学时、学分、备注、班号等。
 * 这些不是课程名，也不该被当成教师或地点。
 */
function isMetaLine(line: string): boolean {
  const text = line.trim();
  if (text === "") return true;
  // 正方用 `*` 标记上课地点行；地点里也会出现「中文开头-三位数字」的形态（`西2-202`、`西1-404`），
  // 与下面的教学班编号判据撞车，所以带标记的行一律不算元信息，交给地点判定。
  if (text.startsWith("*")) return false;
  if (/^(教学班|课程学时|学分|选课备注|考核方式|教学班组成|上课地点|任课教师|教师|备注)/.test(text)) return true;
  if (/^(考试|考查|主修|辅修|未安排|无)$/.test(text)) return true;
  if (/[;；]/.test(text)) return true;
  // 教学班名称 / 班号：`高等数学A(上)-0007`、`…-0007-电自267班A`
  // 只认「中文开头 + 连字符 + 数字」这种教学班编号，避免把 `6B-302` 这类地点也当元信息
  if (/[\u4e00-\u9fa5][^\s]*-\d{3,}/.test(text)) return true;
  if (/班[A-Za-z]?$/.test(text)) return true;
  if (/^(理论|实验|实践|上机)\s*[:：]/.test(text)) return true;
  if (/^[-—]?\d+(\.\d+)?$/.test(text)) return true;
  if (/^[\d.\s]+$/.test(text)) return true;
  return false;
}

/** 这一行像不像"课程名"（用来判断是否要开新的课程块）。 */
function looksLikeCourseNameLine(line: string): boolean {
  const text = line.trim();
  if (text === "") return false;
  if (/\d$/.test(text)) return false; // 地点/班号/学时多半以数字结尾
  if (/[：:;；]/.test(text)) return false;
  if (/^[\d.\s]+$/.test(text)) return false;
  if (isMetaLine(text)) return false;
  return /[\u4e00-\u9fa5]{2,}/.test(text);
}

/** 去掉 `【调】` 这类标记与结尾的类型符号（○理论 ●实践 ◆实习 ★实验）。 */
function cleanCourseName(text: string): string {
  return text
    .replace(/^\s*【[^】]{1,4}】\s*/, "")
    .replace(/\s*[○●◆★☆]\s*$/, "")
    .replace(/\s+\(\s*\d{1,2}\s*[-~—–]\s*\d{1,2}\s*节\s*\)\s*$/, "")
    .trim();
}

/**
 * 把单元格切成若干"课程块"。
 *
 * 真实教务课表的调课格会把两段课程塞进同一格（`【调】… * 6B-601 … 【调】… * 6B-503`）。
 * 这里按字段顺序切块：一个块内依次是 课程名 → 节/周 → 地点 → 教师 → 教学班等元信息；
 * 一旦本块已拿到「周次或地点」并且（见过教师，或遇到既不像教师也不像地点的行），
 * 下一行就是新块的课程名。
 */
export function parseCellCourses(raw: string, totalWeeks = 0): CellFields[] {
  const lines = raw
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "");

  const blocks: string[][] = [];
  let current: string[] = [];
  let sawAnchor = false;
  let teacherSeen = false;

  const flush = (): void => {
    if (current.length > 0) blocks.push(current);
    current = [];
    sawAnchor = false;
    teacherSeen = false;
  };

  for (const line of lines) {
    if (isMetaLine(line)) continue;
    const room = line.replace(/^\*+\s*/, "").trim();
    // 正方用 `* 地点` 标记地点行；这一行永远不是新块的课程名。
    const isRoom = line.trim().startsWith("*") || ROOM_CODE_RE.test(room) || ROOM_WORD_RE.test(room);
    const isWeek =
      line.includes("周") && parseWeeks(line, totalWeeks > 0 ? totalWeeks : undefined).weeks.length > 0;
    const isTeacherLike = TEACHER_CELL_RE.test(line) && !TEACHER_NOISE_RE.test(line);

    // 只有"看起来像课程名"的行才开新块：地点、班号、学时这类行以数字结尾，
    // 不能拿它们当新块的课程名（否则一个格会被切成四五块）。
    const looksLikeName = looksLikeCourseNameLine(line);
    const startsNew =
      current.length > 0 &&
      sawAnchor &&
      looksLikeName &&
      (teacherSeen || (!isRoom && !isWeek && !isTeacherLike));
    if (startsNew) flush();

    current.push(line);
    if (isWeek || isRoom) sawAnchor = true;
    if (isTeacherLike && sawAnchor) teacherSeen = true;
  }
  flush();

  const courses = blocks
    .map((block) => classifyBlock(block, totalWeeks))
    .filter((course) => course.courseName !== "");
  if (courses.length > 0) return courses;

  // 完全切不出来：整体当一块（CSV 单行等形态）。
  const single = classifyBlock(lines.length > 0 ? lines : [raw.trim()], totalWeeks);
  return single.courseName === "" ? [] : [single];
}

/** 兼容入口：取该格的第一门课。 */
export function parseCellContent(raw: string, totalWeeks = 0): CellFields {
  const courses = parseCellCourses(raw, totalWeeks);
  if (courses.length > 0) return courses[0]!;
  return { courseName: "", teacher: null, location: null, weeks: [], warnings: [] };
}

/** 认表头：优先"至少两列是星期"；只有一列时要求该行同时出现表头词。 */
function findHeaderRow(grid: readonly (readonly string[])[]): number {
  for (let i = 0; i < grid.length; i += 1) {
    const cells = grid[i] ?? [];
    if (cells.filter((c) => weekdayOf(c) !== null).length >= 2) return i;
  }
  for (let i = 0; i < grid.length; i += 1) {
    const cells = grid[i] ?? [];
    const hasWeekday = cells.some((c) => weekdayOf(c) !== null);
    const hasLabel = cells.some((c) => /节次|星期|课程|时间|上午|下午|晚上/.test(c ?? ""));
    if (hasWeekday && hasLabel) return i;
  }
  return -1;
}

/** `string[][]` → 课程行。表头缺失时返回空 rows + 一条可读的 issue。 */
export function rowsFromGrid(grid: readonly (readonly string[])[], totalWeeks = 0): GridResult {
  const issues: PasteIssue[] = [];
  const rows: FieldRow[] = [];

  const headerIndex = findHeaderRow(grid);
  const headerCells: readonly string[] = headerIndex >= 0 ? (grid[headerIndex] ?? []) : [];
  if (headerIndex < 0) {
    return {
      rows: [],
      issues: [
        {
          lineNo: 1,
          message:
            "没有识别到「星期一…星期日」表头，无法确定列对应哪天。请改用「粘贴课表」输入 JSON，或上传 PDF。",
          snippet: (grid[0] ?? []).join(" ").slice(0, 60),
        },
      ],
      weekdayColumns: [],
      slotAnchorFound: false,
      headerLineNo: 0,
    };
  }

  const weekdayColumns: number[] = [];
  const columnWeekday = new Map<number, number>();
  headerCells.forEach((cell, index) => {
    const wd = weekdayOf(cell);
    if (wd !== null) {
      weekdayColumns.push(wd);
      columnWeekday.set(index, wd);
    }
  });

  let slotAnchorFound = false;
  for (let i = headerIndex + 1; i < grid.length; i += 1) {
    const cells = grid[i] ?? [];
    if (isBlankRow(cells)) continue;

    const slot = slotOf(cells);
    if (!slot) {
      const raw = cells.join(" ").trim();
      if (raw === "") continue;
      // 不是节次行：可能是跨行续表或表尾注记，原样列出不猜。
      issues.push({
        lineNo: i + 1,
        message: "该行没有节次锚点，未作为课程处理。",
        snippet: raw.slice(0, 80),
      });
      continue;
    }
    slotAnchorFound = true;

    for (const [index, cell] of cells.entries()) {
      const weekday = columnWeekday.get(index);
      if (weekday === undefined) continue;
      const body = (cell ?? "").trim();
      if (body === "" || body === "-" || body === "—") continue;

      // 关键：把**带换行**的原文交给单元格解析（字段靠行边界区分）；
      // 一个格子里可能有多个课程块（调课格），逐个产出行，不做"只取第一条"的丢弃。
      const courses = parseCellCourses(body, totalWeeks);
      const flat = body.replace(/\s*\n\s*/g, " ").trim();
      if (courses.length === 0) {
        issues.push({
          lineNo: i + 1,
          message: `${weekdayLabel(weekday)}第 ${slot.start} 节的单元格没有可用课程名。`,
          snippet: flat.slice(0, 80),
        });
        continue;
      }

      for (const parsed of courses) {
        rows.push({
          lineNo: i + 1,
          rawText: `${weekdayLabel(weekday)} 第${slot.start}-${slot.end}节 ${flat}`,
          weekday,
          startSlotNo: slot.start,
          endSlotNo: slot.end,
          courseName: parsed.courseName,
          teacher: parsed.teacher,
          location: parsed.location,
          weeks: parsed.weeks,
          weeksSpecified: parsed.weeks.length > 0,
          confidence: parsed.weeks.length > 0 && parsed.teacher !== null ? 0.85 : 0.65,
          lowConfidenceFields: [
            ...(parsed.weeks.length === 0 ? ["weeks"] : []),
            ...(parsed.teacher === null ? ["teacher"] : []),
            ...(parsed.location === null ? ["location"] : []),
          ],
          warnings: [],
        });
      }
    }
  }

  if (rows.length === 0 && issues.length === 0) {
    issues.push({
      lineNo: headerIndex + 2,
      message: "表头已识别，但下面没有可用的课程单元格。",
      snippet: "",
    });
  }

  return {
    rows: mergeSpanDuplicates(rows),
    issues,
    weekdayColumns,
    slotAnchorFound,
    headerLineNo: headerIndex + 1,
  };
}

/** 从首行推断分隔符：制表符 > 逗号 > 分号 > 全角空格 > 2 个半角空格。 */
export function sniffDelimiter(text: string): string {
  const sample = text.split(/\r?\n/).slice(0, 5).join("\n");
  const counts: Array<[string, number]> = [
    ["\t", (sample.match(/\t/g) ?? []).length],
    [",", (sample.match(/,/g) ?? []).length],
    [";", (sample.match(/;/g) ?? []).length],
    ["\u3000", (sample.match(/\u3000/g) ?? []).length],
  ];
  let best = "\t";
  let bestCount = 0;
  for (const [delimiter, count] of counts) {
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return bestCount === 0 ? "\u0000" : best;
}

/** 按分隔符切一行，支持双引号包裹与 `""` 转义。 */
export function splitDelimitedLine(line: string, delimiter: string): string[] {
  if (delimiter === "\u3000") return line.split(/\u3000+/).map((c) => c.trim());
  if (delimiter === "\u0000") return line.split(/[ ]{2,}/).map((c) => c.trim());

  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' && current.trim() === "") {
      quoted = true;
      current = "";
      continue;
    }
    if (ch === delimiter) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/** CSV / TSV / 任意分隔文本 → 网格。 */
export function gridFromDelimited(text: string): string[][] {
  const delimiter = sniffDelimiter(text);
  const lines = text.split(/\r?\n/);
  const grid: string[][] = [];
  for (const line of lines) {
    if (line.trim() === "") {
      grid.push([]);
      continue;
    }
    grid.push(splitDelimitedLine(line, delimiter));
  }
  return grid;
}
