// 课程格扩展字段：真实正方夹具回归。
//
// 守住三件事：13 个 title 字段能落到 extras；调课格两层不串字段；
// 挂载时按「课程名+教师+地点」匹配，核心字段不受影响。

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { attachCourseExtras, extractCourseBlocks } from "./courseFields";
import { gridFromHtml } from "./htmlTable";
import { rowsFromGrid } from "./grid";
import { DEFAULT_FIELD_ENABLED, serializeExtras } from "./optionalFields";

const html = readFileSync(new URL("./fixtures/jwglxt-kbgrid.html", import.meta.url), "utf8");

describe("extractCourseBlocks", () => {
  const blocks = extractCourseBlocks(html);

  it("每个课程块都解析出来", () => {
    expect(blocks.length).toBeGreaterThanOrEqual(31);
    expect(blocks.every((b) => b.courseName !== "")).toBe(true);
  });

  it("高数块：学分/考核/教学班/类型/教学班号", () => {
    const block = blocks.find(
      (b) => b.courseName === "高等数学A(上)" && b.location === "6B-302",
    );
    expect(block).toBeDefined();
    expect(block?.extras.credits).toBe("5.0");
    expect(block?.extras.assessment).toBe("考试");
    expect(block?.extras.teaching_class_name).toBe("高等数学A(上)-0007");
    expect(block?.extras.course_type).toBe("理论");
    expect(block?.extras.teaching_class_id).toBeTruthy();
    expect(block?.extras.course_mark).toBe("主修");
  });

  it("调课格两层各自保留地点与字段", () => {
    const layers = blocks.filter((b) => b.courseName === "高等数学A(上)");
    expect(layers.length).toBeGreaterThan(1);
    const places = layers.map((b) => b.location).sort();
    expect(places).toContain("6B-302");
    expect(new Set(places).size).toBeGreaterThan(1);
  });

  it("课程名里不残留调课标记与类型符号", () => {
    for (const block of blocks) {
      expect(block.courseName).not.toMatch(/【|○|●|◆|★/);
    }
  });
});

describe("attachCourseExtras", () => {
  const rows = rowsFromGrid(gridFromHtml(html), 18).rows;
  const attached = attachCourseExtras(rows, extractCourseBlocks(html));

  it("核心字段不变，行数不变", () => {
    expect(attached).toHaveLength(rows.length);
    expect(attached[0]?.courseName).toBe(rows[0]?.courseName);
    expect(attached[0]?.weeks).toEqual(rows[0]?.weeks);
  });

  it("每行都挂上 extras", () => {
    expect(attached.every((row) => row.extras && Object.keys(row.extras).length > 0)).toBe(true);
  });

  it("按地点匹配到正确的教学班", () => {
    const row = attached.find(
      (r) => r.courseName === "高等数学A(上)" && r.location === "6B-302",
    );
    expect(row?.extras?.credits).toBe("5.0");
    expect(row?.extras?.teaching_class_name).toBe("高等数学A(上)-0007");
  });
});

describe("serializeExtras", () => {
  it("空值不上传；默认关闭的 qq_group 也不上传", () => {
    const json = serializeExtras({ credits: "5.0", assessment: "", qq_group: "123" });
    expect(json).toBe('{"credits":"5.0"}');
  });

  it("开关关闭的字段不上传", () => {
    const json = serializeExtras(
      { credits: "5.0", assessment: "考试" },
      { ...DEFAULT_FIELD_ENABLED, assessment: false },
    );
    expect(json).toBe('{"credits":"5.0"}');
  });

  it("没有任何可上传字段时返回 null", () => {
    expect(serializeExtras({ credits: " " })).toBeNull();
    expect(serializeExtras(undefined)).toBeNull();
  });
});
