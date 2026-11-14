// 真实教务课表的回归夹具（正方 jwglxt，2026-2027 第 1 学期，本机真实样本（已脱敏））。
//
// 这份 HTML 是从 `jwxt2018.gxu.edu.cn` 的课表页原样抓下来的（只去掉了 style/width/class），
// 结构特征：标题行 colspan=9、表头「时间段/节次/星期一…星期日」、
// `上午` 用 rowspan=4 竖向合并、每门课用 rowspan=2 表示连上两节。
//
// 它守的是三件曾经错过的事：
// 1. rowspan 占位不跳列 → 整行左移；2. 课程格里的 `(1-2节)` 被当行锚点 → 全表变 1-2；
// 3. 单元格压成一行 → 课程名把周次/地点/教师全吞进去。

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { gridFromHtml } from "./htmlTable";
import { rowsFromGrid } from "./grid";

const html = readFileSync(new URL("./fixtures/jwglxt-kbgrid.html", import.meta.url), "utf8");

describe("真实正方课表（kbgrid_table）", () => {
  const grid = gridFromHtml(html);
  const result = rowsFromGrid(grid, 18);

  it("表头识别为「时间段/节次/星期一…星期日」九列", () => {
    expect(result.headerLineNo).toBe(2);
    expect(result.weekdayColumns).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(result.slotAnchorFound).toBe(true);
  });

  it("24 个课表格子；调课格拆成多条（同格多层）", () => {
    const cells = new Set(result.rows.map((r) => `${r.weekday}-${r.startSlotNo}-${r.endSlotNo}`));
    expect(cells.size).toBe(24);
    // 一格里塞了两段课程/两段周次的，拆成两条独立条目，供界面层叠切换。
    expect(result.rows.length).toBe(31);
  });

  it("周四 1-2 的两段高数拆成两条，地点与周次各自独立", () => {
    const rows = result.rows.filter(
      (r) => r.weekday === 4 && r.startSlotNo === 1 && r.courseName === "高等数学A(上)",
    );
    expect(rows).toHaveLength(2);
    const places = rows.map((r) => r.location).sort();
    expect(places).toEqual(["6B-503", "6B-601"]);
    const early = rows.find((r) => r.location === "6B-601");
    expect(early?.weeks).toEqual([2, 3, 5, 6, 7, 8]);
  });

  it("周一 1-2 节：课程名/教师/地点/周次都对", () => {
    const row = result.rows.find((r) => r.weekday === 1 && r.startSlotNo === 1);
    expect(row).toBeDefined();
    expect(row?.endSlotNo).toBe(2);
    expect(row?.courseName).toBe("高等数学A(上)");
    expect(row?.teacher).toBe("邓镇国");
    expect(row?.location).toBe("6B-302");
    expect(row?.weeks).toEqual([3, 4, 6, 8, 9, 10, 11, 12, 13, 14, 15]);
  });

  it("连上两节的课合并成 3-4 节，而不是拆成两条", () => {
    const rows = result.rows.filter((r) => r.weekday === 1 && r.courseName === "大学英语(一)");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.startSlotNo).toBe(3);
    expect(rows[0]?.endSlotNo).toBe(4);
    expect(rows[0]?.teacher).toBe("禤园");
    expect(rows[0]?.location).toBe("6A-510");
  });

  it("多教师按原文保留", () => {
    const row = result.rows.find((r) => r.courseName.includes("计算机程序与算法设计"));
    expect(row?.teacher).toBe("苏东伟,杨柳林");
  });

  it("周六、周日的课也能落位", () => {
    const saturday = result.rows.filter((r) => r.weekday === 6);
    expect(saturday.length).toBeGreaterThan(0);
    const sunday = result.rows.filter((r) => r.weekday === 7);
    expect(sunday.length).toBeGreaterThan(0);
  });

  it("课程名里不再残留周次/地点/学时等字段", () => {
    for (const row of result.rows) {
      expect(row.courseName).not.toMatch(/周|理论:|考试|考查|;|;|主修|^\d/);
      expect(row.courseName.length).toBeLessThanOrEqual(40);
    }
  });

  it("节次不再被课程格里的 (x-y节) 劫持成 1-2", () => {
    const ranges = new Set(result.rows.map((r) => `${r.startSlotNo}-${r.endSlotNo}`));
    expect(ranges.size).toBeGreaterThan(3);
    expect(ranges.has("11-13")).toBe(true);
  });

  it("每条都拿到上课地点（`* 地点` 标记行，含中文开头的地点名）", () => {
    const missing = result.rows.filter((r) => r.location === null);
    expect(missing.map((r) => `${r.weekday}-${r.startSlotNo} ${r.courseName}`)).toEqual([]);
  });

  it("中文开头的地点名逐条落位", () => {
    const find = (weekday: number, startSlot: number) =>
      result.rows.find((r) => r.weekday === weekday && r.startSlotNo === startSlot)?.location;
    expect(find(1, 5)).toBe("西综合413");
    expect(find(2, 3)).toBe("西2-106");
    expect(find(2, 11)).toBe("西2-202");
    expect(find(6, 9)).toBe("雨课堂1");
    expect(find(7, 5)).toBe("大礼堂");
    expect(find(7, 9)).toBe("广西大学慕课网");
  });

  it("调课格的两层各自保留自己的地点", () => {
    const layers = result.rows.filter((r) => r.weekday === 2 && r.startSlotNo === 1);
    expect(layers.map((r) => r.location).sort()).toEqual(["6B-304", "西2-101"]);
  });
});
