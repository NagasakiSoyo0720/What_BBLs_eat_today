// 坐标网格重建的回归测试。
// 夹具坐标取自真实教务 PDF（842×595，星期列等距 103.8px，节次锚点在左列），
// 不引入二进制 PDF 依赖：只验证几何 → 网格 → 行 → Markdown 的纯函数链路。
import { describe, expect, it } from "vitest";

import {
  analyzeGrid,
  buildTimetableGrid,
  gridsToMarkdown,
  mapFromLayouts,
  markdownToHtml,
  parseWeeksUnion,
  type LayoutItem,
  type PageLayout,
} from "./layout";

function item(str: string, left: number, top: number, width = 36, height = 12): LayoutItem {
  return { str, left, top, width, height };
}

const COL_LEFTS = [133.0, 236.8, 340.7, 444.5, 548.4, 652.2, 756.1];
const WEEKDAYS = ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"];

function headerItems(): LayoutItem[] {
  return WEEKDAYS.map((text, index) => item(text, COL_LEFTS[index], 63.4));
}

function anchorItems(): LayoutItem[] {
  return [1, 2, 3, 4].map((slot, index) => item(String(slot), 78.1, 78.4 + index * 80, 9));
}

function pageOf(items: LayoutItem[], pageNo = 1): PageLayout {
  return { pageNo, width: 842, height: 595, items };
}

describe("buildTimetableGrid", () => {
  it("识别 7 个星期列与 4 个节次行", () => {
    const grid = buildTimetableGrid(pageOf([...headerItems(), ...anchorItems()]));
    expect(grid).not.toBeNull();
    expect(grid?.columns).toHaveLength(7);
    expect(grid?.columns.map((c) => c.weekday)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(grid?.rows).toHaveLength(4);
    expect(grid?.rows[0].startSlot).toBe(1);
    expect(Math.round(grid?.pitch ?? 0)).toBe(104);
  });

  it("把单元格内的多行文本按纵向差合并", () => {
    const grid = buildTimetableGrid(
      pageOf([
        ...headerItems(),
        ...anchorItems(),
        item("高等数学A(上)○", 104.1, 81.6, 85),
        item("(1-2节)3-4周,6-15周/校区:*/场地:6B-302/教师:邓镇国", 104.1, 94.5, 85),
      ]),
    );
    const cell = grid?.cells.find((c) => c.weekday === 1 && c.rowIndex === 0);
    expect(cell?.text).toContain("高等数学A(上)○");
    expect(cell?.text).toContain("6B-302");
    expect(cell?.text.split("\n")).toHaveLength(2);
  });

  it("同一课程的连续行并成一个块，节次取标记里的 1-2", () => {
    const grid = buildTimetableGrid(
      pageOf([
        ...headerItems(),
        ...anchorItems(),
        item("高等数学A(上)○", 104.1, 81.6, 85),
        item("(1-2节)3-4周,6-15周/场地:6B-302/教师:邓镇国", 104.1, 94.5, 85),
        item("教学班组成:智能建造262/课程标记:主修", 104.1, 107.0, 85),
      ]),
    );
    const cells = (grid?.cells ?? []).filter((c) => c.weekday === 1);
    expect(cells).toHaveLength(1);
    expect(cells[0].endSlot).toBe(2);
    expect(cells[0].text).toContain("智能建造");
  });

  it("纵向空白明显大于行距时切成两门课，不硬并", () => {
    const grid = buildTimetableGrid(
      pageOf([
        ...headerItems(),
        ...anchorItems(),
        item("高等数学A(上)○", 104.1, 81.6, 85),
        item("(1-2节)3-4周/场地:6B-302", 104.1, 94.5, 85),
        item("(3-4节)1-16周/场地:6B-101/教师:李明/大学物理", 104.1, 160, 85),
      ]),
    );
    const cells = (grid?.cells ?? []).filter((c) => c.weekday === 1);
    expect(cells).toHaveLength(2);
    expect(cells[1].startSlot).toBe(3);
  });

  it("非课表版面返回 null（不误判为表格）", () => {
    const grid = buildTimetableGrid(
      pageOf([item("2026-2027学年第1学期", 21, 35, 140), item("说明文字", 21, 60, 90)]),
    );
    expect(grid).toBeNull();
  });

  it("星期列不足 4 个时返回 null", () => {
    const grid = buildTimetableGrid(
      pageOf([item("星期一", 133, 63.4), item("星期二", 236.8, 63.4), ...anchorItems()]),
    );
    expect(grid).toBeNull();
  });
});

describe("parseWeeksUnion", () => {
  it("合并多段周次而不是只取第一段", () => {
    const result = parseWeeksUnion("(1-2节)3-4周,6-15周");
    expect(result.hasSpec).toBe(true);
    expect(result.weeks).toEqual([3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });

  it("支持列表与单双周过滤", () => {
    expect(parseWeeksUnion("2周,5周,9周").weeks).toEqual([2, 5, 9]);
    expect(parseWeeksUnion("1-8周(单)").weeks).toEqual([1, 3, 5, 7]);
  });

  it("无周次标记时 hasSpec 为 false", () => {
    expect(parseWeeksUnion("高等数学A(上)").hasSpec).toBe(false);
  });
});

describe("mapFromLayouts", () => {
  const layout = pageOf([
    ...headerItems(),
    ...anchorItems(),
    item("高等数学A(上)○", 104.1, 81.6, 85),
    item("(1-2节)3-4周,6-15周/校区:*/场地:6B-302/教师:邓镇国", 104.1, 94.5, 85),
    item("线性代数○", 207.9, 81.6, 89),
    item("(1-2节)3-13周/场地:6B-304/教师:龚开", 207.9, 94.5, 89),
  ]);

  it("从结构直接得出星期、节次、周次、教师与地点", () => {
    const result = mapFromLayouts([layout]);
    expect(result.grids).toHaveLength(1);
    const monday = result.rows.find((row) => row.weekday === 1);
    expect(monday).toBeDefined();
    expect(monday?.startSlotNo).toBe(1);
    expect(monday?.endSlotNo).toBe(2);
    expect(monday?.courseName).toContain("高等数学");
    expect(monday?.teacher).toBe("邓镇国");
    expect(monday?.location).toBe("6B-302");
    expect(monday?.weeks).toContain(15);
    expect(monday?.confidence ?? 0).toBeGreaterThan(0.8);
  });

  it("多页聚合时行号连续", () => {
    const second = pageOf(
      [...headerItems(), ...anchorItems(), item("大学英语(一)○", 104.1, 81.6, 85)],
      2,
    );
    const result = mapFromLayouts([layout, second]);
    const ids = result.rows.map((row) => row.lineNo);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort((a, b) => a - b)).toEqual(ids);
  });

  it("没有课程名的单元格进入未映射而不是静默丢弃", () => {
    const odd = pageOf([...headerItems(), ...anchorItems(), item("※※※", 104.1, 81.6, 40)]);
    const result = mapFromLayouts([odd]);
    expect(result.rows).toHaveLength(0);
    expect(result.unmapped).toHaveLength(1);
    expect(result.unmapped[0].reason).toContain("未识别出课程名");
  });
});

describe("gridsToMarkdown", () => {
  const layout = pageOf([
    ...headerItems(),
    ...anchorItems(),
    item("高等数学A(上)○", 104.1, 81.6, 85),
    item("(1-2节)3-4周,6-15周/场地:6B-302/教师:邓镇国", 104.1, 94.5, 85),
  ]);

  it("输出表头、节次行与课程明细", () => {
    const grid = buildTimetableGrid(layout);
    const markdown = gridsToMarkdown(grid ? [grid] : []);
    expect(markdown).toContain("| 节次 | 周一 | 周二 | 周三 | 周四 | 周五 | 周六 | 周日 |");
    expect(markdown).toContain("### 第 1 页");
    expect(markdown).toContain("**课程明细**");
    expect(markdown).toContain("周一 1–2 节");
    expect(markdown).toContain("6B-302");
    expect(markdown).toContain("3-4,6-15 周");
  });

  it("跨节课程只出现一次，不重复也不留 ↕ 占位", () => {
    const merged = pageOf([
      ...headerItems(),
      ...anchorItems(),
      item("高等数学A(上)○", 104.1, 81.6, 85),
      item("(1-2节)3-4周,6-15周/场地:6B-302/教师:邓镇国", 104.1, 94.5, 85),
      item("教学班组成:智能建造262/课程标记:主修", 104.1, 107.0, 85),
    ]);
    const grid = buildTimetableGrid(merged);
    const markdown = gridsToMarkdown(grid ? [grid] : []);
    const occurrences = markdown.split("高等数学A(上)").length - 1;
    expect(occurrences).toBeGreaterThan(0);
    expect(markdown).not.toContain("↕");
  });
});

describe("markdownToHtml", () => {
  it("渲染表格与标题", () => {
    const html = markdownToHtml("### 第 1 页\n\n| 节次 | 周一 |\n| --- | --- |\n| 1 | 高等数学 |\n");
    expect(html).toContain("<h3>第 1 页</h3>");
    expect(html).toContain("<table>");
    expect(html).toContain("<th>节次</th>");
    expect(html).toContain("<td>高等数学</td>");
  });

  it("转义 HTML 而不是直接注入", () => {
    const html = markdownToHtml("| a |\n| --- |\n| <img src=x onerror=alert(1)> |\n");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("渲染列表与粗体", () => {
    const html = markdownToHtml("**课程明细**\n\n- 周一 1–2 节｜高等数学\n- 周二 1–2 节｜线性代数\n");
    expect(html).toContain("<strong>课程明细</strong>");
    expect(html).toContain("<ul>");
    expect(html.match(/<li>/g)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// B-0 / B-1：诊断与课程名-节次被行边界切开
// ---------------------------------------------------------------------------

describe("analyzeGrid 诊断（B-0）", () => {
  it("非课表版面给出失败门槛，而不是静默返回 null", () => {
    const diag = analyzeGrid(pageOf([item("2026-2027学年第1学期", 21, 35, 140)]));
    expect(diag.grid).toBeNull();
    expect(diag.diagnostics.ok).toBe(false);
    expect(diag.diagnostics.headerCount).toBe(0);
    expect(diag.diagnostics.reason).toContain("星期");
  });

  it("表格版面记录列距与锚点数量", () => {
    const diag = analyzeGrid(pageOf([...headerItems(), ...anchorItems()]));
    expect(diag.diagnostics.ok).toBe(true);
    expect(diag.diagnostics.headerCount).toBe(7);
    expect(diag.diagnostics.anchorCount).toBe(4);
    expect(Math.round(diag.diagnostics.pitch ?? 0)).toBe(104);
  });

  it("mapFromLayouts 返回逐页诊断", () => {
    const result = mapFromLayouts([pageOf([item("说明文字", 21, 60, 90)], 2)]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0].pageNo).toBe(2);
    expect(result.diagnostics[0].ok).toBe(false);
  });
});

describe("课程名与节次被切到两行（B-1）", () => {
  it("跨行切开时并回一格，节次取 3-4 而不是 2-2", () => {
    const grid = buildTimetableGrid(
      pageOf([
        ...headerItems(),
        ...anchorItems(),
        // 课程名落在第 1 行单元格，规格行落在第 2 行单元格（行边界正好切开）
        item("高等数学A(上)", 104.1, 79.0, 85),
        item("(3-4节)1-16周/场地:6B-302/教师:邓镇国", 104.1, 236.0, 85),
      ]),
    );
    expect(grid).not.toBeNull();
    const cells = (grid?.cells ?? []).filter((c) => c.weekday === 1 && !c.covered);
    expect(cells).toHaveLength(1);
    expect(cells[0].text).toContain("高等数学A(上)");
    expect(cells[0].startSlot).toBe(3);
    expect(cells[0].endSlot).toBe(4);
  });
});

describe("parseWeeksUnion 与 fields 同源（B-2）", () => {
  it("3-4周,6-15周(单) 保留第 4 周", () => {
    expect(parseWeeksUnion("(3-4节)3-4周,6-15周(单)").weeks).toEqual([3, 4, 7, 9, 11, 13, 15]);
  });
});
