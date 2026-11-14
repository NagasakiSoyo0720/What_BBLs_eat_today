// 第二/四步之间的结构性解析：用文本项坐标重建「星期 × 节次」网格。
// 纯函数：输入是可序列化的文本项坐标，输出网格、课程行与 Markdown。
// 为什么需要它：线性化后的文本会把不同列的课程交错拼在一行（§6.3 第 3 步的固有损失），
// 表格式教务课表只有保留坐标才能还原单元格与合并跨行。
import { detectTruncation, extractCourseFields, isFieldFragment, parseWeeks, weekdayLabel } from "./fields";
import type { FieldRow, UnmappedLine } from "./types";

/** pdfjs 文本项在视口坐标系下的投影（top 自页面顶部向下增大）。 */
export interface LayoutItem {
  str: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PageLayout {
  pageNo: number;
  width: number;
  height: number;
  items: LayoutItem[];
}

export interface GridColumn {
  weekday: number;
  center: number;
  half: number;
}

export interface GridRowBand {
  startSlot: number;
  endSlot: number;
  top: number;
  bottom: number;
}

export interface GridCell {
  weekday: number;
  rowIndex: number;
  startSlot: number;
  endSlot: number;
  text: string;
  /** 被上方单元格的跨行合并吸收，渲染时不再重复输出内容。 */
  covered: boolean;
}

export interface TimetableGrid {
  pageNo: number;
  pitch: number;
  columns: GridColumn[];
  rows: GridRowBand[];
  cells: GridCell[];
}

export interface LayoutMapResult {
  grids: TimetableGrid[];
  rows: FieldRow[];
  unmapped: UnmappedLine[];
  /** B-0：逐页网格识别诊断（含失败原因），界面必须可见。 */
  diagnostics: GridDiagnostics[];
}

/**
 * B-0：为什么这一页没有被识别成网格。
 * 没有这份诊断，`mapFromLayouts` 返回空时界面只能猜"版面不支持"，
 * 于是悄悄走线性映射，292 行未映射也没人知道原因。
 */
export interface GridDiagnostics {
  pageNo: number;
  ok: boolean;
  /** 识别到的「星期X」标题个数（去重后）。 */
  headerCount: number;
  /** 标题列中心距中位数；<40px 时判定"不是并排的星期列"。 */
  pitch: number | null;
  /** 左侧纯数字节次锚点个数；<2 时判定"没有节次行"。 */
  anchorCount: number;
  rowGap: number | null;
  rowCount: number;
  /** 该页没有「星期X」表头，列几何沿用上一页（续页）。 */
  inheritedColumns: boolean;
  /** 失败的具体门槛；成功为 null。 */
  reason: string | null;
}


const WEEKDAY_OF: Record<string, number> = {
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

const HEADER_RE = /^(?:星期|周|礼拜)\s*([一二三四五六日天1-7])$/;
const SLOT_ANCHOR_RE = /^\d{1,2}$/;
const SLOT_MARK_RE = /[（(]\s*(\d{1,2})\s*[-–—~～至到]\s*(\d{1,2})\s*节\s*[)）]/;

const WEEK_RANGE_RE = /(\d{1,2})\s*[-–—~～至到]\s*(\d{1,2})\s*(?:单|双)?\s*周/g;
const WEEK_LIST_RE = /((?:\d{1,2}\s*[,、]\s*)+\d{1,2})\s*(?:单|双)?\s*周/g;
const WEEK_SINGLE_RE = /(\d{1,2})\s*(?:单|双)?\s*周/g;
const PARITY_RE = /[（(]\s*(?:单|双)\s*[)）]|单周|双周/g;

function weekdayOfHeader(text: string): number | null {
  const m = HEADER_RE.exec(text.trim());
  if (!m) return null;
  return WEEKDAY_OF[m[1]] ?? null;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function centerOf(item: LayoutItem): number {
  return item.left + item.width / 2;
}

/** 同一单元格内的多行文本：纵向差大于 3px 视为换行。 */
function joinCellItems(items: LayoutItem[]): string {
  const sorted = [...items].sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: string[] = [];
  let current = "";
  let lastTop: number | null = null;
  for (const item of sorted) {
    const piece = item.str.trim();
    if (piece === "") continue;
    if (lastTop !== null && Math.abs(item.top - lastTop) > 3) {
      if (current) lines.push(current);
      current = piece;
    } else {
      current = current ? `${current} ${piece}` : piece;
    }
    lastTop = item.top;
  }
  if (current) lines.push(current);

  // 收尾括号被 PDF 折到下一行时并回上一行：否则「大学计算机（程序设计」这类名字会被截断。
  const merged: string[] = [];
  for (const line of lines) {
    if (merged.length > 0 && /^[）)】」]/.test(line)) merged[merged.length - 1] += line;
    else merged.push(line);
  }
  return repairMarkSplits(merged).join("\n").replace(/[ \t]+/g, " ").trim();
}

/**
 * 修复被折行拆开的字段标记。
 *
 * 教务 PDF 常见 `…教学班/教` + 下一行 `师:张楠楠`：标记被切成两半后，
 * `教师:` 正则匹配不到，人名会被当成课程名或丢弃。这里把「续行」并回上一行。
 */
function repairMarkSplits(lines: string[]): string[] {
  const CONTINUATION = /^(?:师|室|地|区|点|馆|楼)\s*[:：/]/;
  const out: string[] = [];
  for (const line of lines) {
    const prev = out[out.length - 1];
    if (prev !== undefined && CONTINUATION.test(line)) {
      out[out.length - 1] = prev + line;
      continue;
    }
    out.push(line);
  }
  return out;
}

/**
 * 从单页文本项重建课表网格。
 * 判定依据：存在 ≥4 个「星期X」列标题且它们近似等距；左侧标签列存在 ≥2 个纯数字节次锚点。
 * 不满足时返回 null，调用方应回退到线性文本映射。
 */
export function buildTimetableGrid(page: PageLayout): TimetableGrid | null {
  return analyzeGrid(page).grid;
}

/** 文本项归一化（B-5）：全角数字/字母/括号/冒号/破折号先转半角再判定。 */
function cellText(raw: string): string {
  return raw.normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "");
}

/**
 * 跨页继承的列几何。
 *
 * 真实教务 PDF 常常只在第 1 页印「星期X」表头，第 2、3 页是同一张表的续页。
 * 续页没有表头时若直接判失败，整页课程会被静默丢弃（实测 9 页只出 8 行）。
 * 同尺寸的后续页可以沿用上一页的列中心，只重新识别节次锚点。
 */
export interface InheritedColumns {
  weekdays: number[];
  centers: number[];
  half: number;
  width: number;
  height: number;
}

/**
 * B-0：网格识别 + 诊断。判定顺序与门槛原样保留，只是把"差多少"记下来，
 * 供导入页显示"为什么降级"，而不是让用户面对一堆未映射行自己猜。
 */
export function analyzeGrid(
  page: PageLayout,
  inherited?: InheritedColumns,
): { grid: TimetableGrid | null; diagnostics: GridDiagnostics } {
  const headers: Array<{ weekday: number; item: LayoutItem }> = [];
  const seen = new Set<number>();
  for (const item of page.items) {
    const weekday = weekdayOfHeader(cellText(item.str));
    if (weekday === null || seen.has(weekday)) continue;
    seen.add(weekday);
    headers.push({ weekday, item });
  }
  const diagnostics: GridDiagnostics = {
    pageNo: page.pageNo,
    ok: false,
    headerCount: headers.length,
    pitch: null,
    anchorCount: 0,
    rowGap: null,
    rowCount: 0,
    reason: null,
    inheritedColumns: false,
  };

  let columns: GridColumn[] = [];
  let pitch = 0;
  const sameSize =
    inherited !== undefined &&
    Math.abs(page.width - inherited.width) < 3 &&
    Math.abs(page.height - inherited.height) < 3;

  if (headers.length < 4) {
    if (!sameSize || !inherited) {
      diagnostics.reason = `只找到 ${headers.length} 个「星期X」列标题（需要 ≥4）`;
      return { grid: null, diagnostics };
    }
    // 续页：沿用上一页的列几何。
    columns = inherited.weekdays.map((weekday, index) => ({
      weekday,
      center: inherited.centers[index],
      half: inherited.half,
    }));
    pitch = inherited.half / 0.46;
    diagnostics.headerCount = columns.length;
    diagnostics.pitch = pitch;
    diagnostics.inheritedColumns = true;
  } else {
    headers.sort((a, b) => a.item.left - b.item.left);
    const centers = headers.map((h) => centerOf(h.item));
    const gaps: number[] = [];
    for (let i = 1; i < centers.length; i += 1) gaps.push(centers[i] - centers[i - 1]);
    pitch = median(gaps);
    diagnostics.pitch = pitch;
    if (!(pitch > 40)) {
      diagnostics.reason = `星期列间距中位数 ${pitch.toFixed(1)}px（需要 >40，说明不是并排的星期列）`;
      return { grid: null, diagnostics };
    }
    const half = pitch * 0.46;
    columns = headers.map((h, i) => ({ weekday: h.weekday, center: centers[i], half }));
  }

  const leftLimit = columns[0].center - pitch * 0.45;
  const anchorMap = new Map<number, LayoutItem>();
  for (const item of page.items) {
    const text = cellText(item.str).trim();
    if (!SLOT_ANCHOR_RE.test(text)) continue;
    if (centerOf(item) >= leftLimit) continue;
    const slotNo = Number(text);
    if (slotNo < 1 || slotNo > 30) continue;
    const exists = anchorMap.get(slotNo);
    if (!exists || item.top < exists.top) anchorMap.set(slotNo, item);
  }
  const anchors = Array.from(anchorMap.entries())
    .map(([slotNo, item]) => ({ slotNo, item }))
    .sort((a, b) => a.item.top - b.item.top);
  diagnostics.anchorCount = anchors.length;
  if (anchors.length < 1) {
    // 无锚点、无表头、内容又都挤在同一列：多半是上一页某个单元格的文字溢出到了新页。
    diagnostics.reason = "该页没有任何节次锚点（多为单元格文字溢出到下一页），已跳过";
    return { grid: null, diagnostics };
  }

  const anchorTops = anchors.map((a) => a.item.top);
  const anchorGaps: number[] = [];
  for (let i = 1; i < anchorTops.length; i += 1) {
    const gap = anchorTops[i] - anchorTops[i - 1];
    if (gap > 1) anchorGaps.push(gap);
  }
  const rowGap = median(anchorGaps);
  diagnostics.rowGap = rowGap;
  if (!(rowGap > 4)) {
    diagnostics.reason = `节次行间距中位数 ${rowGap.toFixed(1)}px（需要 >4）`;
    return { grid: null, diagnostics };
  }

  const rows: GridRowBand[] = [];
  for (let i = 0; i < anchors.length; i += 1) {
    const current = anchors[i];
    const prev = anchors[i - 1];
    const next = anchors[i + 1];
    // 行带用「相邻锚点中点」分隔。教务 PDF 的节次数字在行内垂直居中，
    // 用数字顶边当行顶会把下一行的课程内容判进上一行（真实样本里 6/7 节只差 15px，
    // 而课程文本高 37px，旧算法直接把课程切成了两半）。
    const top = prev
      ? (prev.item.top + current.item.top) / 2
      : current.item.top - Math.max(current.item.height, 4);
    const bottom = next
      ? Math.min(page.height, (current.item.top + next.item.top) / 2)
      : Math.min(page.height, current.item.top + Math.max(rowGap * 0.6, current.item.height * 2));
    if (bottom <= top) continue;
    rows.push({
      startSlot: current.slotNo,
      endSlot: current.slotNo,
      top,
      bottom,
    });
  }
  diagnostics.rowCount = rows.length;
  if (rows.length < 1) {
    diagnostics.reason = "只恢复到 0 个节次行";
    return { grid: null, diagnostics };
  }

  // 逐列按「纵向间距」聚成课程块，再判定它落在哪些节次行上。
  // 先成块再归行，才不会因为文本比行带高而被行边界切开。
  const columnItems: LayoutItem[][] = columns.map(() => []);
  for (const item of page.items) {
    const text = cellText(item.str);
    if (text.trim() === "") continue;
    const cx = centerOf(item);
    const columnIndex = columns.findIndex((c) => Math.abs(cx - c.center) <= c.half);
    if (columnIndex < 0) continue;
    // 表头（星期X）与页眉不进课程块。
    if (item.top < rows[0].top - 2) continue;
    columnItems[columnIndex].push({ ...item, str: text });
  }

  const cells: GridCell[] = [];
  columnItems.forEach((items, columnIndex) => {
    for (const block of clusterBlocks(items)) {
      const text = joinCellItems(block.items);
      if (text.trim() === "") continue;
      const startRow = rowIndexAt(rows, block.top);
      const endRow = rowIndexAt(rows, Math.max(block.top, block.bottom - 1));
      const mark = SLOT_MARK_RE.exec(text);
      const startSlot = mark ? Number(mark[1]) : rows[startRow].startSlot;
      const endSlot = mark ? Number(mark[2]) : rows[Math.max(startRow, endRow)].startSlot;
      cells.push({
        weekday: columns[columnIndex].weekday,
        rowIndex: startRow,
        startSlot,
        endSlot,
        text,
        covered: false,
      });
    }
  });

  diagnostics.ok = true;
  return { grid: { pageNo: page.pageNo, pitch, columns, rows, cells }, diagnostics };
}

/** 纵向找包含 y 的行带下标；越界时夹到首/末行。 */
function rowIndexAt(rows: GridRowBand[], y: number): number {
  for (let i = 0; i < rows.length; i += 1) {
    if (y >= rows[i].top - 2 && y < rows[i].bottom + 2) return i;
  }
  if (y < rows[0].top) return 0;
  return rows.length - 1;
}

interface CellBlock {
  items: LayoutItem[];
  top: number;
  bottom: number;
}

/**
 * 同列文本按纵向间距聚块：行距内的多行属于同一门课，明显更大的空白才是下一门课。
 * 阈值取「行距中位数 × 1.6」并保底 16px，避免把长课程名的折行拆开。
 */
export function clusterBlocks(items: LayoutItem[]): CellBlock[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => a.top - b.top || a.left - b.left);
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const gap = sorted[i].top - sorted[i - 1].top;
    if (gap > 1) gaps.push(gap);
  }
  const linePitch = median(gaps) || 12;
  const threshold = Math.max(linePitch * 1.6, 16);

  const blocks: CellBlock[] = [];
  let current: LayoutItem[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i += 1) {
    const gap = sorted[i].top - sorted[i - 1].top;
    if (gap > threshold) {
      blocks.push(toBlock(current));
      current = [sorted[i]];
    } else {
      current.push(sorted[i]);
    }
  }
  blocks.push(toBlock(current));
  return blocks;
}

function toBlock(items: LayoutItem[]): CellBlock {
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const item of items) {
    top = Math.min(top, item.top);
    bottom = Math.max(bottom, item.top + item.height);
  }
  return { items, top, bottom };
}

function stripSpecs(text: string): string {
  return text
    .replace(SLOT_MARK_RE, " ")
    .replace(WEEK_RANGE_RE, " ")
    .replace(WEEK_LIST_RE, " ")
    .replace(WEEK_SINGLE_RE, " ")
    .replace(PARITY_RE, " ")
    .replace(/[（(]\s*[)）]/g, " ")
    .replace(/\//g, " ")
    .replace(/场地\s*:/g, "地点:");
}

/**
 * 多段周次并集：教务课表常见 `3-4周,6-15周`，解析规则与 fields.parseWeeks 完全一致
 * （B-2 要求两处同源，否则网格路径与线性路径会给出不同周次）。
 */
export function parseWeeksUnion(
  text: string,
  totalWeeks?: number,
): { weeks: number[]; hasSpec: boolean } {
  const parsed = parseWeeks(text, undefined);
  let weeks = parsed.weeks;
  if (totalWeeks && totalWeeks > 0) weeks = weeks.filter((week) => week <= totalWeeks);
  return { weeks, hasSpec: parsed.hasSpec };
}

export interface GridRowOptions {
  totalWeeks?: number;
  /** 起始行号，多页聚合时保证连续且不重叠。 */
  startLineNo?: number;
}

/** 网格单元格 → 课程行。槽位与星期来自结构，不再靠正则猜。 */
export function gridToFieldRows(
  grid: TimetableGrid,
  options: GridRowOptions = {},
): { rows: FieldRow[]; unmapped: UnmappedLine[] } {
  const rows: FieldRow[] = [];
  const unmapped: UnmappedLine[] = [];
  let lineNo = options.startLineNo ?? 1;

  const ordered = [...grid.cells]
    .filter((cell) => !cell.covered)
    .sort((a, b) => a.rowIndex - b.rowIndex || a.weekday - b.weekday);

  for (const cell of ordered) {
    const rawText = cell.text.trim();
    if (rawText === "") continue;
    lineNo += 1;

    const mark = SLOT_MARK_RE.exec(rawText);
    const startSlotNo = mark ? Number(mark[1]) : cell.startSlot;
    const endSlotNo = mark ? Number(mark[2]) : cell.endSlot;
    const union = parseWeeksUnion(rawText);
    const totalWeeks = options.totalWeeks;
    const weeks = totalWeeks ? union.weeks.filter((week) => week <= totalWeeks) : union.weeks;
    const outOfRange = totalWeeks ? union.weeks.filter((week) => week > totalWeeks) : [];
    const fields = extractCourseFields(stripSpecs(rawText));

    if (
      !fields.courseName ||
      !/[\u4e00-\u9fa5A-Za-z]/.test(fields.courseName) ||
      isFieldFragment(fields.courseName)
    ) {
      unmapped.push({
        lineNo,
        rawText,
        reason: `第 ${grid.pageNo} 页 ${weekdayLabel(cell.weekday)} 第 ${startSlotNo}–${endSlotNo} 节：未识别出课程名`,
      });
      continue;
    }

    const warnings: string[] = [];
    if (outOfRange.length > 0) {
      warnings.push(`周次超出学期总周数：${outOfRange.join(", ")}`);
    }
    if (!union.hasSpec) warnings.push("该单元格没有周次标记");

    const lowConfidenceFields: string[] = [];
    let confidence = 0.25 + 0.3;
    if (union.hasSpec && weeks.length > 0) confidence += 0.2;
    else lowConfidenceFields.push("weeks");
    confidence += 0.25;
    if (fields.teacherInferred) {
      confidence -= 0.05;
      lowConfidenceFields.push("teacher");
    }
    if (fields.locationInferred) {
      confidence -= 0.05;
      lowConfidenceFields.push("location");
    }
    if (!fields.teacher) lowConfidenceFields.push("teacher");
    if (!fields.location) lowConfidenceFields.push("location");
    // 单字教师/地点几乎都是被 PDF 折行截断（"教师:江" + 下一行"红蕾"），不能静默当真。
    if (fields.teacher && fields.teacher.length <= 1) {
      confidence -= 0.05;
      lowConfidenceFields.push("teacher");
      warnings.push("教师可能被换行截断，请在草稿里核对");
    }
    if (fields.location && fields.location.length <= 1) {
      confidence -= 0.05;
      lowConfidenceFields.push("location");
      warnings.push("地点可能被换行截断，请在草稿里核对");
    }
    // B-3：截断自曝——括号不配对/单字教师/只剩校区名都算，降档并列出原因。
    const truncation = detectTruncation(fields, rawText);
    if (truncation.truncated) {
      confidence -= 0.15;
      lowConfidenceFields.push("truncated");
      warnings.push(...truncation.reasons);
    }

    rows.push({
      lineNo,
      rawText,
      weekday: cell.weekday,
      startSlotNo,
      endSlotNo,
      courseName: fields.courseName,
      teacher: fields.teacher,
      location: fields.location,
      weeks: weeks,
      weeksSpecified: union.hasSpec,
      confidence: Math.round(Math.max(0, Math.min(1, confidence)) * 100) / 100,
      lowConfidenceFields: Array.from(new Set(lowConfidenceFields)),
      warnings,
    });
  }

  return { rows, unmapped };
}

/** 多页聚合：逐页尝试重建，失败页记录诊断（由调用方决定是否降级）。 */
export function mapFromLayouts(
  layouts: PageLayout[],
  options: GridRowOptions = {},
): LayoutMapResult {
  const grids: TimetableGrid[] = [];
  const rows: FieldRow[] = [];
  const unmapped: UnmappedLine[] = [];
  const diagnostics: GridDiagnostics[] = [];
  let lineNo = options.startLineNo ?? 0;
  let inherited: InheritedColumns | null = null;

  for (const layout of layouts) {
    const { grid, diagnostics: pageDiagnostics } = analyzeGrid(layout, inherited ?? undefined);
    diagnostics.push(pageDiagnostics);
    if (!grid) continue;
    grids.push(grid);
    // 续页沿用本页列几何（只在同尺寸时生效，见 analyzeGrid）。
    inherited = {
      weekdays: grid.columns.map((c) => c.weekday),
      centers: grid.columns.map((c) => c.center),
      half: grid.columns[0].half,
      width: layout.width,
      height: layout.height,
    };
    const result = gridToFieldRows(grid, { ...options, startLineNo: lineNo });
    lineNo = result.rows.length > 0 ? result.rows[result.rows.length - 1].lineNo : lineNo;
    rows.push(...result.rows);
    for (const line of result.unmapped) {
      unmapped.push(line);
      lineNo = Math.max(lineNo, line.lineNo);
    }
  }

  return { grids, rows, unmapped, diagnostics };
}

function formatWeeks(weeks: number[]): string {
  if (weeks.length === 0) return "周次未识别";
  const sorted = [...weeks].sort((a, b) => a - b);
  const parts: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (const week of sorted.slice(1)) {
    if (week === prev + 1) {
      prev = week;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = week;
    prev = week;
  }
  parts.push(start === prev ? `${start}` : `${start}-${prev}`);
  return `${parts.join(",")} 周`;
}

/**
 * 网格 → Markdown。表格只放课程名便于横向扫读，明细另起列表。
 * 这是给人看的中间产物；发布用的结构化数据来自 gridToFieldRows，不从 Markdown 反解。
 */
export function gridsToMarkdown(grids: TimetableGrid[]): string {
  if (grids.length === 0) return "";
  const lines: string[] = [];

  for (const grid of grids) {
    const columns = [...grid.columns].sort((a, b) => a.weekday - b.weekday);
    lines.push(`### 第 ${grid.pageNo} 页`);
    lines.push("");
    lines.push(`| 节次 | ${columns.map((c) => weekdayLabel(c.weekday)).join(" | ")} |`);
    lines.push(`| --- | ${columns.map(() => "---").join(" | ")} |`);

    for (let rowIndex = 0; rowIndex < grid.rows.length; rowIndex += 1) {
      const row = grid.rows[rowIndex];
      const cells = columns.map((column) => {
        const cell = grid.cells.find((c) => c.rowIndex === rowIndex && c.weekday === column.weekday);
        if (!cell) return "";
        if (cell.covered) return "↕";
        if (cell.text.trim() === "") return "";
        const name = cell.text.split("\n")[0].trim();
        return name.replace(/\|/g, "\\|");
      });
      lines.push(`| ${row.startSlot} | ${cells.join(" | ")} |`);
    }
    lines.push("");

    const ordered = [...grid.cells]
      .filter((cell) => !cell.covered && cell.text.trim() !== "")
      .sort((a, b) => a.rowIndex - b.rowIndex || a.weekday - b.weekday);
    if (ordered.length > 0) {
      lines.push("**课程明细**");
      lines.push("");
      for (const cell of ordered) {
        const fields = extractCourseFields(stripSpecs(cell.text));
        const weeks = parseWeeksUnion(cell.text);
        const pieces = [
          `${weekdayLabel(cell.weekday)} ${cell.startSlot}–${cell.endSlot} 节`,
          fields.courseName || "（未识别课程名）",
          formatWeeks(weeks.weeks),
        ];
        if (fields.location) pieces.push(fields.location);
        if (fields.teacher) pieces.push(fields.teacher);
        lines.push(`- ${pieces.join("｜")}`);
      }
      lines.push("");
    }
  }

  return lines.join("\n").trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineHtml(text: string): string {
  return escapeHtml(text).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

/**
 * 子集 Markdown 渲染：标题、表格、无序列表、段落。
 * 只覆盖 gridsToMarkdown 会产出的语法；不引入第三方渲染器，避免额外打包体积与 HTML 注入面。
 */
export function markdownToHtml(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (line.trim() === "") {
      index += 1;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inlineHtml(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }

    if (line.trimStart().startsWith("|")) {
      const block: string[] = [];
      while (index < lines.length && lines[index].trimStart().startsWith("|")) {
        block.push(lines[index]);
        index += 1;
      }
      out.push(renderTable(block));
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*]\s+/.test(lines[index])) {
        items.push(`<li>${inlineHtml(lines[index].replace(/^\s*[-*]\s+/, ""))}</li>`);
        index += 1;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index].trim() !== "" &&
      !/^\s*[-*]\s+/.test(lines[index]) &&
      !lines[index].trimStart().startsWith("|") &&
      !/^#{1,6}\s+/.test(lines[index])
    ) {
      paragraph.push(inlineHtml(lines[index]));
      index += 1;
    }
    out.push(`<p>${paragraph.join(" ")}</p>`);
  }

  return out.join("\n");
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function renderTable(block: string[]): string {
  if (block.length === 0) return "";
  const rows = block.map(splitRow);
  const isDivider = (cells: string[]): boolean => cells.every((cell) => /^:?-{3,}:?$/.test(cell));
  const head = rows[0];
  const body = rows.slice(1).filter((cells) => !isDivider(cells));
  const thead = `<thead><tr>${head.map((cell) => `<th>${inlineHtml(cell)}</th>`).join("")}</tr></thead>`;
  const tbody = `<tbody>${body
    .map((cells) => `<tr>${cells.map((cell) => `<td>${inlineHtml(cell)}</td>`).join("")}</tr>`)
    .join("")}</tbody>`;
  return `<table>${thead}${tbody}</table>`;
}
