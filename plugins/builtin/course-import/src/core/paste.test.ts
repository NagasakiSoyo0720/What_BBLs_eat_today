// D-3 / D-5：粘贴通道的回归测试。
// 关键约束：weeks 只收整数数组（避免周次被二次解析）、坏输入必须定位到行号。
import { describe, expect, it } from "vitest";

import { parsePaste, pasteSummary } from "./paste";

describe("parsePaste · JSON", () => {
  it("解析契约形状的条目", () => {
    const result = parsePaste(
      JSON.stringify([
        { weekday: 1, start_slot: 1, end_slot: 2, course_name: "高等数学A(上)", teacher: "邓镇国", location: "6B-302", weeks: [3, 4, 6] },
      ]),
    );
    expect(result.format).toBe("json");
    expect(result.issues).toEqual([]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].weeks).toEqual([3, 4, 6]);
    expect(result.rows[0].startSlotNo).toBe(1);
  });

  it("weeks 用字符串时明确报错（不接受 \"1-16\"）", () => {
    const result = parsePaste(
      JSON.stringify([{ weekday: 1, start_slot: 1, end_slot: 2, course_name: "高数", weeks: "1-16" }]),
    );
    expect(result.rows).toHaveLength(0);
    expect(result.issues[0].lineNo).toBe(1);
    expect(result.issues[0].message).toContain("整数数组");
  });

  it("越界节次被拒绝并给出下标", () => {
    const result = parsePaste(
      JSON.stringify([
        { weekday: 1, start_slot: 1, end_slot: 2, course_name: "A", weeks: [1] },
        { weekday: 2, start_slot: 5, end_slot: 3, course_name: "B", weeks: [2] },
      ]),
    );
    expect(result.rows).toHaveLength(1);
    expect(result.issues[0].lineNo).toBe(2);
  });

  it("语法错误给出正例", () => {
    const result = parsePaste("[{weekday:1}]");
    expect(result.rows).toHaveLength(0);
    expect(result.issues[0].message).toContain("course_name");
  });
});

describe("parsePaste · Markdown 表格", () => {
  it("按表头定位列并解析", () => {
    const text = [
      "| 星期 | 节次 | 课程 | 教师 | 地点 | 周次 |",
      "| --- | --- | --- | --- | --- | --- |",
      "| 周一 | 第1-2节 | 高等数学A(上) | 邓镇国 | 6B-302 | 1-16周 |",
      "| 周三 | 3-4 | 大学物理 | 李明 | 6B-201 | 1-8周(单) |",
    ].join("\n");
    const result = parsePaste(text);
    expect(result.format).toBe("markdown");
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0].weeks).toHaveLength(16);
    expect(result.rows[1].weeks).toEqual([1, 3, 5, 7]);
    expect(result.rows[1].startSlotNo).toBe(3);
  });

  it("星期列写错定位到原文件行号", () => {
    const text = ["| 星期 | 节次 | 课程 |", "| --- | --- | --- |", "| 明天 | 第1-2节 | 高数 |"].join("\n");
    const result = parsePaste(text);
    expect(result.rows).toHaveLength(0);
    expect(result.issues[0].lineNo).toBe(3);
    expect(result.issues[0].message).toContain("星期");
  });
});

describe("parsePaste · 一行一门课", () => {
  it("复用 mapFields 文法", () => {
    const result = parsePaste("周一 第1-2节 高等数学A(上) 6B-302 邓镇国 1-16周");
    expect(result.format).toBe("lines");
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].weekday).toBe(1);
    expect(result.rows[0].teacher).toBe("邓镇国");
  });

  it("坏行进入 issues 并带行号", () => {
    const result = parsePaste("这不是一门课");
    expect(result.rows).toHaveLength(0);
    expect(result.issues[0].lineNo).toBe(1);
  });
});

describe("pasteSummary", () => {
  it("空文本给出提示", () => {
    expect(parsePaste("   ").format).toBe("empty");
    expect(pasteSummary(parsePaste(""))).toContain("还没有粘贴");
  });
});
