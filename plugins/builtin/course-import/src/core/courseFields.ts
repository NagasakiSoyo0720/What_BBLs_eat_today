// 课程格扩展字段解析（pure core）。
//
// 正方课表每个课程格是「一个 <u data-jxb_id> 课程名 + 若干 <p><span title="字段名">值</p>」。
// 现有网格解析只把文本拍平成行，教师/地点/周次之外的字段全丢。这里按 title 标签
// 把整格拆成字段字典，挂到草稿条目上；不联网、不碰 DOM。
//
// 边界：只做解析；哪些字段参与显示/发布由 optionalFields 的开关决定。

import type { FieldRow } from "./types";

export interface CourseBlock {
  courseName: string;
  teacher: string;
  location: string;
  extras: Record<string, string>;
}

/** title 属性 → 字段键。节/周、上课地点、教师已映射核心字段，这里不重复。 */
const TITLE_FIELD_MAP: Record<string, string> = {
  "教学班名称": "teaching_class_name",
  "教学班组成": "teaching_class_composition",
  "考核方式": "assessment",
  "选课备注": "selection_note",
  "课程学时组成": "hour_composition",
  "周学时": "weekly_hours",
  "总学时": "total_hours",
  "学分": "credits",
  "课程标记": "course_mark",
  "QQ群号": "qq_group",
};

const TYPE_LABELS: Record<string, string> = {
  "○": "理论",
  "●": "实践",
  "◆": "实习",
  "★": "实验",
  "☆": "实验",
  "◇": "实践",
};

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/gi, "&");
}

function plain(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/?(p|div|li|u|span|font|b|i)\b[^>]*>/gi, " ")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pickTitleFields(fragment: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /<span[^>]*\btitle="([^"]*)"[^>]*>([\s\S]*?)<\/p>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(fragment)) !== null) {
    const label = (match[1] ?? "").trim();
    const key = TITLE_FIELD_MAP[label];
    if (!key) continue;
    const value = plain(match[2] ?? "");
    if (value !== "") out[key] = value;
  }
  return out;
}

function selectionStatus(fragment: string): string {
  const color = /<font[^>]*\bcolor="(red|blue)"/i.exec(fragment)?.[1]?.toLowerCase() ?? "";
  if (color === "red") return "待筛选";
  if (color === "blue") return "已选上";
  return "";
}

/**
 * 从课表 HTML 提取课程块。
 *
 * 一个 `<td>` 可能塞两层课（调课格），所以先按 `<u>` 切段，再逐段取字段；
 * 不能整格解析后合并，否则两层的学分/地点会串。
 */
export function extractCourseBlocks(html: string): CourseBlock[] {
  const blocks: CourseBlock[] = [];
  const tdRe = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
  let td: RegExpExecArray | null;
  while ((td = tdRe.exec(html)) !== null) {
    const cell = td[1] ?? "";
    // 不能按 <u> 切：真实课表里有相当一部分课程格没有 <u>（课程名直接在 font/div 里），
    // 但每门课都有「节/周」字段。用它当锚点，块数才等于课程数。
    const anchors: number[] = [];
    const anchorRe = /title="节\/周"/g;
    let anchor: RegExpExecArray | null;
    while ((anchor = anchorRe.exec(cell)) !== null) anchors.push(anchor.index);
    if (anchors.length === 0) continue;

    for (let i = 0; i < anchors.length; i += 1) {
      const start = anchors[i]!;
      const end = i + 1 < anchors.length ? anchors[i + 1]! : cell.length;
      const before = cell.slice(0, start);
      // 课程块通常包在 <div> 里；从最后一个 <div> 到锚点所在 <p> 之前是课程名区。
      // 必须截到 <p> 开始处：截在 title= 中间会留下半截 <span 标签，污染课程名。
      const divAt = before.lastIndexOf("<div");
      const pAt = before.lastIndexOf("<p");
      const nameEnd = pAt > divAt ? pAt : before.length;
      const nameHtml = before.slice(divAt >= 0 ? divAt : 0, nameEnd);
      const rawName = plain(nameHtml);
      if (rawName === "") continue;

      const adjust = /【(调|停|补)】/.exec(rawName)?.[1] ?? "";
      const symbol = /[○●◆★☆◇]/.exec(rawName)?.[0] ?? "";
      const courseName = rawName
        .replace(/【(调|停|补)】/g, "")
        .replace(/[○●◆★☆◇]/g, "")
        .trim();
      if (courseName === "") continue;

      const fieldPart = cell.slice(start, end);
      const fields = pickTitleFields(fieldPart);
      const teacher = plain(
        /<span[^>]*\btitle="教师\s*"[^>]*>([\s\S]*?)<\/p>/i.exec(fieldPart)?.[1] ?? "",
      );
      const location = plain(
        /<span[^>]*\btitle="上课地点"[^>]*>([\s\S]*?)<\/p>/i.exec(fieldPart)?.[1] ?? "",
      ).replace(/^\*\s*/, "");

      const extras: Record<string, string> = { ...fields };
      const classId = /<u\b[^>]*\bdata-jxb_id="([^"]+)"/i.exec(nameHtml)?.[1] ?? "";
      if (classId !== "") extras["teaching_class_id"] = classId;
      if (symbol !== "") extras["course_type"] = TYPE_LABELS[symbol] ?? symbol;
      if (adjust !== "") extras["adjust_flag"] = adjust;
      // 选课状态看课程名所在 font 的颜色（蓝色已选上 / 红色待筛选）。
      const status = selectionStatus(nameHtml);
      if (status !== "") extras["selection_status"] = status;

      blocks.push({ courseName, teacher, location, extras });
    }
  }
  return blocks;
}

function squeeze(value: string | null): string {
  return (value ?? "").replace(/\s+/g, "");
}

/**
 * 把课程块按「课程名 + 教师 + 地点」挂到解析行上。
 *
 * 同一课程名可能对应多个教学班（教师/地点不同），所以先精确匹配教师与地点；
 * 匹配不到再退化为同课程名的第一个块——宁可字段可能有偏差，也不整门课丢字段。
 */
export function attachCourseExtras(
  rows: readonly FieldRow[],
  blocks: readonly CourseBlock[],
): FieldRow[] {
  const byName = new Map<string, CourseBlock[]>();
  for (const block of blocks) {
    const list = byName.get(block.courseName);
    if (list) list.push(block);
    else byName.set(block.courseName, [block]);
  }

  return rows.map((row) => {
    const candidates = byName.get(row.courseName) ?? [];
    if (candidates.length === 0) return row;
    const exact = candidates.find(
      (block) =>
        squeeze(block.teacher) === squeeze(row.teacher) &&
        squeeze(block.location) === squeeze(row.location),
    );
    const chosen = exact ?? candidates[0];
    return { ...row, extras: { ...chosen.extras } };
  });
}
