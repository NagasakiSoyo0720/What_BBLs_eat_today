// 统一导入产物回归（SPEC-3.2 §6.3 / ADR-14 / U2.1～U2.4）。
// 纯函数测试：不启动宿主、不操作 DOM。
import { describe, expect, it } from "vitest";

import {
  importDraftFromGrid,
  importDraftFromRows,
  importDraftFromWeb,
  importDraftIsPublishable,
  summarizeImportDraft,
  withTimeConfig,
  withTimeConfigFailure,
  emptyImportDraft,
  type ImportDraft,
} from "./importDraft";
import { gridFromDelimited, rowsFromGrid } from "./grid";
import type { FieldRow } from "./types";

const grid = [
  ["节次", "星期一", "星期二"],
  ["1", "编译原理 孙立群 教三-201 1-16周", ""],
  ["2", "", "操作系统 周雅 教三-305 1-8周"],
];

const html = `
  <table>
    <tr><th>节次</th><th>星期一</th><th>星期二</th></tr>
    <tr><td>1</td><td>编译原理 孙立群 教三-201 1-16周</td><td></td></tr>
    <tr><td>2</td><td></td><td>操作系统 周雅 教三-305 1-8周</td></tr>
  </table>`;

function fieldRows(): FieldRow[] {
  return rowsFromGrid(grid, 16).rows;
}

describe("ImportDraft 统一产物（§6.3）", () => {
  it("五条来源产出同一结构：courses / timeConfig / issues / sourceEvidence", () => {
    const sources: ImportDraft[] = [
      importDraftFromGrid(grid, 16, "sheet1"),
      importDraftFromGrid(gridFromDelimited("节次,星期一\n1,编译原理 孙立群 教三-201 1-16周"), 16, "csv"),
      importDraftFromGrid(gridFromDelimited("节次\t星期一\n1\t编译原理 孙立群 教三-201 1-16周"), 16, "paste"),
      importDraftFromWeb({ content: html, pageText: "2026-2027学年第1学期", heads: ["我的课表"], pageUrl: "https://jw.example.edu/kb" }),
      importDraftFromRows(fieldRows()),
    ];
    for (const draft of sources) {
      expect(Object.keys(draft).sort()).toEqual(["courses", "issues", "sourceEvidence", "timeConfig"]);
      expect(draft.timeConfig).toBeNull();
      expect(draft.courses.length).toBeGreaterThan(0);
    }
  });

  it("课程与作息互不阻断：作息识别失败只追加 timeConfig 问题", () => {
    const base = importDraftFromGrid(grid, 16);
    const coursesBefore = base.courses.length;
    const failed = withTimeConfigFailure(base, "TIME_CONFIG_UNREADABLE", "第 2 页脚注钟点表无法稳定切分");

    expect(failed.courses).toHaveLength(coursesBefore);
    expect(failed.timeConfig).toBeNull();
    expect(failed.issues.filter((i) => i.kind === "timeConfig")).toHaveLength(1);
    expect(importDraftIsPublishable(failed)).toBe(true);

    const withConfig = withTimeConfig(failed, {
      name: "2026 秋作息",
      slots: [
        { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
        { weekday: 1, slot_no: 2, label: "第2节", start_time: "08:55", end_time: "09:40" },
      ],
    });
    expect(withConfig.courses).toHaveLength(coursesBefore);
    expect(withConfig.timeConfig?.slots).toHaveLength(2);
    // 课程问题与作息问题分别保留，不互相吞并。
    expect(summarizeImportDraft(withConfig).timeConfigIssueCount).toBe(1);
  });

  it("网页抓取直映射：表格与周边文本直接进草稿，证据仅本机", () => {
    const draft = importDraftFromWeb({
      content: html,
      pageText: "2026-2027学年第1学期 课表 学号 2201",
      heads: ["我的课表"],
      pageUrl: "https://jw.example.edu/kb",
    });
    expect(draft.courses.map((c) => c.courseName)).toContain("编译原理");
    const refs = draft.sourceEvidence.map((e) => e.ref);
    expect(refs).toContain("https://jw.example.edu/kb");
    expect(refs).toContain("heads");
    expect(draft.sourceEvidence.every((e) => e.localOnly === true)).toBe(true);
    // 有课程就必须有来源证据，方便本机复核。
    expect(draft.sourceEvidence.length).toBeGreaterThanOrEqual(2);
  });

  it("extras 导入侧透传：FieldRow → DraftEntry 不丢字段", () => {
    const rows = fieldRows();
    rows[0] = { ...rows[0], extras: { classGroup: "软工2201", campus: "主校区" } };
    const draft = importDraftFromRows(rows);
    expect(draft.courses[0].extras).toEqual({ classGroup: "软工2201", campus: "主校区" });
  });

  it("空草稿不可发布；有课程即可进入复核", () => {
    expect(importDraftIsPublishable(emptyImportDraft())).toBe(false);
    const draft = importDraftFromGrid(grid, 16);
    expect(importDraftIsPublishable(draft)).toBe(true);
    const summary = summarizeImportDraft(draft);
    expect(summary.courseCount).toBe(2);
    expect(summary.hasTimeConfig).toBe(false);
    expect(summary.evidenceCount).toBeGreaterThan(0);
  });
});
