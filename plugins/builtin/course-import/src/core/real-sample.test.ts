// 真实教务 PDF 的解析体检（可选运行）。
//
// 数据来自 `.work/test-2026-11-14/real-class.json`（用 vendored pdfjs 预抽取的文本项坐标）。
// 文件不存在时整组跳过——CI 里不该因为缺一份本地样本而红。
// 目的：把 M2 出口判据（路径 / 网格页数 / 未映射占比）变成可复现的输出，而不是靠人眼截图。
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";

import { buildDiagnostics, failureReasons } from "./diagnostics";
import { mapFields } from "./fields";
import { mapFromLayouts } from "./layout";
import { normalizeText } from "./normalize";

const SAMPLE = "E:/sched-v3/.work/test-2026-11-14/real-class.json";
const hasSample = existsSync(SAMPLE);

interface Sample {
  layouts: Array<{ pageNo: number; width: number; height: number; items: unknown[] }>;
  texts: string[];
}

describe.skipIf(!hasSample)("真实 PDF 解析体检", () => {
  it("给出路径、网格页数与未映射占比", () => {
    const raw = JSON.parse(readFileSync(SAMPLE, "utf8")) as Sample;
    const totalWeeks = 20;
    const grid = mapFromLayouts(
      raw.layouts as Parameters<typeof mapFromLayouts>[0],
      { totalWeeks },
    );
    const linear = mapFields(normalizeText(raw.texts.join("\n")), { totalWeeks });
    const diagnostics = buildDiagnostics({
      pageCount: raw.layouts.length,
      gridPages: grid.grids.length,
      gridRows: grid.rows.length,
      linearRows: linear.rows.length,
      unmappedCount: grid.rows.length > 0 ? grid.unmapped.length : linear.unmapped.length,
      pages: grid.diagnostics,
    });

    console.log(
      [
        `路径=${diagnostics.path}`,
        `网格页=${diagnostics.gridPages}/${diagnostics.pageCount}`,
        `网格行=${diagnostics.gridRows}`,
        `线性行=${diagnostics.linearRows}`,
        `未映射=${diagnostics.unmappedCount}(${Math.round(diagnostics.unmappedRatio * 100)}%)`,
      ].join(" "),
    );
    for (const reason of failureReasons(diagnostics)) console.log("  " + reason);
    for (const page of grid.diagnostics) {
      console.log(
        `  页${page.pageNo} ok=${page.ok} 星期列=${page.headerCount} 列距=${page.pitch?.toFixed(1) ?? "-"} 锚点=${page.anchorCount} 行距=${page.rowGap?.toFixed(1) ?? "-"} 行=${page.rowCount}${page.reason ? " 原因=" + page.reason : ""}`,
      );
    }
    for (const g of grid.grids) {
      console.log(`  网格页${g.pageNo} cells=${g.cells.length} 非空=${g.cells.filter((c) => !c.covered && c.text.trim() !== "").length}`);
    }
    for (const row of (grid.rows.length > 0 ? grid.rows : linear.rows).slice(0, 8)) {
      console.log(
        `  行${row.lineNo} 周${row.weekday} ${row.startSlotNo}-${row.endSlotNo} | ${row.courseName} | ${row.teacher ?? "-"} | ${row.location ?? "-"} | 周次 ${row.weeks.length ? row.weeks.join(",") : "缺失"}`,
      );
    }

    // 只断言"不撒谎"：诊断必须自洽，不给正确率兜底。
    expect(diagnostics.unmappedRatio).toBeGreaterThanOrEqual(0);
    expect(diagnostics.unmappedRatio).toBeLessThanOrEqual(1);
    expect(diagnostics.pageCount).toBe(raw.layouts.length);
  });
});
