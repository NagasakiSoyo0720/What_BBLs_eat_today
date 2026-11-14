// 页面元信息解析的回归测试。
//
// 用真实正方课表夹具（已脱敏）守两件事：
// 1. 学期/学号/姓名就在表格首行，抓取层扩面后必须能读出来；
// 2. 表外页头、下拉框选中项、URL 式 `2026-2027-1` 都要能命中，且 heads 优先。

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { EMPTY_PAGE_META, parseEduPageMeta } from "./eduPage";

const html = readFileSync(new URL("./fixtures/jwglxt-kbgrid.html", import.meta.url), "utf8");

/** 夹具是表格片段：按块级标签断行，够还原 innerText 的分行。 */
function textOf(source: string): string {
  return source
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|tr|td|th|li|u)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n/g, "\n")
    .trim();
}

describe("parseEduPageMeta", () => {
  it("从真实正方课表首行读出学期与学号", () => {
    const meta = parseEduPageMeta({ text: textOf(html) });
    expect(meta.termName).toBe("2026-2027学年第1学期");
    expect(meta.termEvidence).toContain("2026-2027学年第1学期");
    expect(meta.studentId).toBe("0000000000");
    expect(meta.studentName).toBe("示例学生");
  });

  it("表外页头也能命中（学期不在表格里）", () => {
    const meta = parseEduPageMeta({ heads: ["2026—2027学年 第一学期"] });
    expect(meta.termName).toBe("2026—2027学年 第一学期");
  });

  it("heads 优先于正文里的历史学期", () => {
    const meta = parseEduPageMeta({
      heads: ["2026-2027学年第一学期"],
      text: "2025-2026学年第2学期\n课表",
    });
    expect(meta.termName).toBe("2026-2027学年第一学期");
  });

  it("heads 的第一条（下拉选中项）优先于正文中的学期选项", () => {
    const meta = parseEduPageMeta({
      heads: ["2025-2026学年第2学期", "2026-2027学年第1学期"],
      text: "2024-2025学年第1学期 2025-2026学年第2学期 2026-2027学年第1学期",
    });
    // heads 的第一条是选中项；调用方负责把 selected 放在 heads 最前。
    expect(meta.termName).toBe("2025-2026学年第2学期");
  });

  it("识别 `2026-2027-1` 形式的学期", () => {
    expect(parseEduPageMeta({ text: "2026-2027-1" }).termName).toBe("2026-2027-1");
  });

  it("页面没有学期时不编造", () => {
    const meta = parseEduPageMeta({ text: "教务系统首页\n请先登录" });
    expect(meta).toEqual(EMPTY_PAGE_META);
  });

  it("空快照返回空值", () => {
    expect(parseEduPageMeta({})).toEqual(EMPTY_PAGE_META);
  });

  it("行内多余空白被折叠，但不改写学期写法", () => {
    const meta = parseEduPageMeta({ heads: ["2026 - 2027 学年  第 1 学期"] });
    expect(meta.termName).toBe("2026 - 2027 学年 第 1 学期");
  });
});
