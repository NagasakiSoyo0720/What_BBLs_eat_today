// B-0：解析路径诊断（pure core）。
//
// 为什么必须有：`page.ts` 过去在网格重建返回空时静默改用线性映射，
// 于是"292 行未映射、只有 1 条低置信行"这种结果没人能解释。
// 本模块把"走的哪条路、差在哪、未映射占多少、要不要停"变成数据和文案，
// 既供界面展示，也供用户决定是否改用粘贴通道。

import type { GridDiagnostics } from "./layout";

export type ParsePath = "grid" | "linear" | "none";

export interface ParseDiagnostics {
  path: ParsePath;
  pageCount: number;
  /** 成功重建出网格的页数。 */
  gridPages: number;
  gridRows: number;
  linearRows: number;
  /** 实际采用的路径的课程行数。 */
  rows: number;
  unmappedCount: number;
  /** 未映射占比 = 未映射 /（课程行 + 未映射），0..1。 */
  unmappedRatio: number;
  pages: GridDiagnostics[];
  /** 版面不受支持：此时不许硬产出草稿。 */
  unsupported: boolean;
  /** 一句话结论（界面主文案）。 */
  headline: string;
}

export interface DiagnosticsInput {
  pageCount: number;
  gridPages: number;
  gridRows: number;
  linearRows: number;
  unmappedCount: number;
  pages: GridDiagnostics[];
}

/** 未映射占比超过这个值，说明"勉强解析"已经在编数据了。 */
export const UNSUPPORTED_RATIO = 0.6;

function percent(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

export function buildDiagnostics(input: DiagnosticsInput): ParseDiagnostics {
  const rows = input.gridPages > 0 ? input.gridRows : input.linearRows;
  const ratio = rows + input.unmappedCount === 0 ? 0 : input.unmappedCount / (rows + input.unmappedCount);
  const path: ParsePath = input.gridPages > 0 ? "grid" : rows > 0 ? "linear" : "none";
  const unsupported = path === "none" || (path === "linear" && ratio > UNSUPPORTED_RATIO);

  let headline: string;
  if (unsupported) {
    headline = `版面不受支持：${input.unmappedCount} 行无法映射（占 ${percent(ratio)}）。已停止生成草稿，避免产出错数据。`;
  } else if (path === "grid") {
    headline = `表格结构识别成功：${input.gridPages}/${input.pageCount} 页按坐标重建，未映射 ${input.unmappedCount} 行（${percent(ratio)}）。`;
  } else {
    headline = `版面未识别为表格，已降级为线性文本映射：未映射 ${input.unmappedCount} 行（${percent(ratio)}），结果只能当草稿核对。`;
  }

  return {
    path,
    pageCount: input.pageCount,
    gridPages: input.gridPages,
    gridRows: input.gridRows,
    linearRows: input.linearRows,
    rows,
    unmappedCount: input.unmappedCount,
    unmappedRatio: ratio,
    pages: input.pages,
    unsupported,
    headline,
  };
}

/** 每页失败原因（只列未成功的页，避免刷屏）。 */
export function failureReasons(diagnostics: ParseDiagnostics): string[] {
  return diagnostics.pages
    .filter((page) => !page.ok)
    .map((page) =>
      page.reason
        ? `第 ${page.pageNo} 页：${page.reason}`
        : `第 ${page.pageNo} 页：无法重建网格`,
    );
}

/**
 * 可复制的诊断文本。用户把它发给管理员时，不用再口头描述"解析不对"。
 */
export function diagnosticsText(diagnostics: ParseDiagnostics): string {
  const lines: string[] = [];
  lines.push("课表解析诊断");
  lines.push(`路径：${diagnostics.path === "grid" ? "坐标网格" : diagnostics.path === "linear" ? "线性文本（已降级）" : "无"}`);
  lines.push(`页面：${diagnostics.pageCount} 页，网格成功 ${diagnostics.gridPages} 页`);
  lines.push(`行数：网格 ${diagnostics.gridRows} 行 / 线性 ${diagnostics.linearRows} 行 / 采用 ${diagnostics.rows} 行`);
  lines.push(`未映射：${diagnostics.unmappedCount} 行（${Math.round(diagnostics.unmappedRatio * 100)}%）`);
  lines.push(`结论：${diagnostics.headline}`);
  if (diagnostics.pages.length > 0) {
    lines.push("逐页门槛：");
    for (const page of diagnostics.pages) {
      lines.push(
        `  第 ${page.pageNo} 页：${page.ok ? "OK" : "失败"}；星期列 ${page.headerCount}；` +
          `列距 ${page.pitch === null ? "—" : page.pitch.toFixed(1)}；` +
          `锚点 ${page.anchorCount}；行距 ${page.rowGap === null ? "—" : page.rowGap.toFixed(1)}；` +
          `行数 ${page.rowCount}${page.reason ? `；原因 ${page.reason}` : ""}`,
      );
    }
  }
  return lines.join("\n");
}
