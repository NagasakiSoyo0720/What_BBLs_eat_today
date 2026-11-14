// HTML 表格 → 网格（pure core）。
//
// 为什么不用 DOMParser：core 必须能在 node 里单测（§3.3/§8.7），DOMParser 是宿主对象。
// 教务页面另存的 .html 结构规整（table/tr/td），用标签扫描足够，且换来可测性。
//
// 覆盖：多个 table 取"含星期表头最多"的一个；colspan / rowspan 铺满；
// 实体解码；单元格内换行与连续空白折叠。
//
// ⚠️ rowspan 是这里最容易错的地方：正方/强智的课表用「上午 rowspan=4」把时段列竖着合并，
// 于是同一行的 `<td>` 数量会少于列数，后面的单元格从中间某个列开始。
// 所以必须维护一张"已占用"表，逐行按列探测空位，**不能**用本行解析到的单元格序号当列号。

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/gi, "&");
}

/**
 * 块级边界换成换行，行内空白折叠成单空格。
 *
 * 教务课表的单元格是"一个 `<u>` 课程名 + 若干 `<p title="节/周">`"，每个 `<p>` 是一条字段。
 * 如果一律压成一行，课程名、周次、地点、教师会粘在一起，后面的字段分类就失去依据。
 */
function stripTags(html: string): string {
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, "\n")
    // 块级标签的**开标签也要断行**：正方把课程名放在 `<div><span>` 里，
    // 只认闭标签会把"课程名"和紧随其后的 `<p>节次/周次</p>` 粘成一段。
    .replace(/<\/?(p|div|li|tr|td|th|u|ul|ol)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ");
  return decodeEntities(withBreaks)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "")
    .join("\n");
}

function attr(tag: string, name: string): number | null {
  const m = new RegExp(`${name}\\s*=\\s*["']?(\\d+)`, "i").exec(tag);
  return m ? Number(m[1]) : null;
}

function parseTable(tableHtml: string): string[][] {
  const grid: Array<Array<string | undefined>> = [];
  const ensureRow = (index: number): Array<string | undefined> => {
    while (grid.length <= index) grid.push([]);
    return grid[index]!;
  };

  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch: RegExpExecArray | null;
  let rowIndex = 0;

  while ((rowMatch = rowRe.exec(tableHtml)) !== null) {
    const rowHtml = rowMatch[1] ?? "";
    const row = ensureRow(rowIndex);
    const cellRe = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let cellMatch: RegExpExecArray | null;
    let col = 0;

    while ((cellMatch = cellRe.exec(rowHtml)) !== null) {
      const attrs = cellMatch[2] ?? "";
      const text = stripTags(cellMatch[3] ?? "");
      const rowspan = Math.max(1, attr(attrs, "rowspan") ?? 1);
      const colspan = Math.max(1, attr(attrs, "colspan") ?? 1);

      // 跳过被上方 rowspan 占住的列——这一步是正确性的关键。
      while (row[col] !== undefined) col += 1;

      for (let r = 0; r < rowspan; r += 1) {
        const target = ensureRow(rowIndex + r);
        for (let c = 0; c < colspan; c += 1) {
          const at = col + c;
          while (target.length <= at) target.push(undefined);
          if (target[at] === undefined) target[at] = text;
        }
      }
      col += colspan;
    }
    rowIndex += 1;
  }

  return grid
    .map((row) => row.map((cell) => cell ?? ""))
    .filter((row) => row.some((cell) => cell.trim() !== ""));
}

function weekdayHeaderScore(grid: readonly (readonly string[])[]): number {
  return grid.reduce(
    (sum, row) => sum + row.filter((c) => /星期|周[一二三四五六日天]/.test(c ?? "")).length,
    0,
  );
}

/** 从整页 HTML 里挑最像课表的那个表格，返回网格；没有 table 返回空数组。 */
export function gridFromHtml(html: string): string[][] {
  const tables: string[] = [];
  const tableRe = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let m: RegExpExecArray | null;
  while ((m = tableRe.exec(html)) !== null) tables.push(m[1] ?? "");

  let best: string[][] = [];
  let bestScore = -1;
  for (const fragment of tables) {
    const grid = parseTable(fragment);
    const score = weekdayHeaderScore(grid);
    if (score > bestScore || (score === bestScore && grid.length > best.length)) {
      best = grid;
      bestScore = score;
    }
  }
  return best;
}
