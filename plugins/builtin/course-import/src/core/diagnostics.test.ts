// B-0 / B-6：解析路径诊断的回归测试。
// 出口判据来自优化方案 §2.1：真实 PDF 至少 1 份可发布且未映射占比 <5%；
// 这里锁住"何时必须判为不受支持、不许硬产出"的边界。
import { describe, expect, it } from "vitest";

import { buildDiagnostics, diagnosticsText, failureReasons } from "./diagnostics";
import type { GridDiagnostics } from "./layout";

const okPage: GridDiagnostics = {
  pageNo: 1,
  ok: true,
  headerCount: 7,
  pitch: 104,
  anchorCount: 8,
  rowGap: 40,
  rowCount: 8,
  reason: null,
};

describe("buildDiagnostics", () => {
  it("网格路径：路径正确且未映射占比按行数算", () => {
    const d = buildDiagnostics({ pageCount: 3, gridPages: 3, gridRows: 40, linearRows: 35, unmappedCount: 2, pages: [okPage] });
    expect(d.path).toBe("grid");
    expect(d.rows).toBe(40);
    expect(d.unsupported).toBe(false);
    expect(Math.round(d.unmappedRatio * 100)).toBe(5);
    expect(d.headline).toContain("表格结构识别成功");
  });

  it("网格全失败且线性映射也解析不出 → 不受支持（不产出）", () => {
    const d = buildDiagnostics({
      pageCount: 2,
      gridPages: 0,
      gridRows: 0,
      linearRows: 0,
      unmappedCount: 12,
      pages: [{ ...okPage, ok: false, reason: "只找到 0 个「星期X」列标题（需要 ≥4）" }],
    });
    expect(d.path).toBe("none");
    expect(d.unsupported).toBe(true);
    expect(d.headline).toContain("版面不受支持");
  });

  it("线性降级但未映射占比过高 → 也不许硬产出（B-6）", () => {
    const d = buildDiagnostics({ pageCount: 1, gridPages: 0, gridRows: 0, linearRows: 3, unmappedCount: 30, pages: [] });
    expect(d.path).toBe("linear");
    expect(d.unsupported).toBe(true);
  });

  it("线性降级但占比可接受 → 允许作为草稿", () => {
    const d = buildDiagnostics({ pageCount: 1, gridPages: 0, gridRows: 0, linearRows: 20, unmappedCount: 2, pages: [] });
    expect(d.path).toBe("linear");
    expect(d.unsupported).toBe(false);
    expect(d.headline).toContain("已降级");
  });
});

describe("诊断文本", () => {
  it("列出逐页门槛差在哪", () => {
    const d = buildDiagnostics({
      pageCount: 1,
      gridPages: 0,
      gridRows: 0,
      linearRows: 5,
      unmappedCount: 1,
      pages: [{ ...okPage, ok: false, headerCount: 2, reason: "只找到 2 个「星期X」列标题（需要 ≥4）" }],
    });
    expect(failureReasons(d)[0]).toContain("第 1 页");
    const text = diagnosticsText(d);
    expect(text).toContain("路径");
    expect(text).toContain("未映射");
    expect(text).toContain("原因");
  });
});
