import { describe, expect, it } from "vitest";

import { gridFromDelimited, parseCellCourses, rowsFromGrid, sniffDelimiter, splitDelimitedLine } from "./grid";

describe("sniffDelimiter", () => {
  it("识别制表符、逗号、分号与全角空格", () => {
    expect(sniffDelimiter("a\tb\tc\n1\t2\t3")).toBe("\t");
    expect(sniffDelimiter("a,b,c\n1,2,3")).toBe(",");
    expect(sniffDelimiter("a;b;c\n1;2;3")).toBe(";");
    expect(sniffDelimiter("a　b　c\n1　2　3")).toBe("\u3000");
  });

  it("都没有时回落到连续空格", () => {
    expect(sniffDelimiter("a  b  c")).toBe("\u0000");
  });
});

describe("splitDelimitedLine", () => {
  it("支持双引号包裹与双写转义", () => {
    expect(splitDelimitedLine('1,"高等数学,上","他说""好""",', ",")).toEqual([
      "1",
      "高等数学,上",
      '他说"好"',
      "",
    ]);
  });

  it("制表符分隔保留空列", () => {
    expect(splitDelimitedLine("1\t\t课程", "\t")).toEqual(["1", "", "课程"]);
  });
});

describe("gridFromDelimited", () => {
  it("CSV 转网格，空行保留为占位", () => {
    const grid = gridFromDelimited("节次,星期一,星期二\n1,高数,\n\n2,,物理");
    expect(grid[0]).toEqual(["节次", "星期一", "星期二"]);
    expect(grid[1]).toEqual(["1", "高数", ""]);
    expect(grid[3]).toEqual(["2", "", "物理"]);
  });
});

describe("rowsFromGrid", () => {
  const grid = [
    ["节次", "星期一", "星期二"],
    ["1", "高等数学A 邓镇国 6B-302 1-16周", ""],
    ["2", "", "大学物理 李明 6B-201 1-8周"],
  ];

  it("按行=节次、列=星期产出课程行", () => {
    const result = rowsFromGrid(grid, 18);
    expect(result.headerLineNo).toBe(1);
    expect(result.weekdayColumns).toEqual([1, 2]);
    expect(result.slotAnchorFound).toBe(true);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      weekday: 1,
      startSlotNo: 1,
      endSlotNo: 1,
      courseName: "高等数学A",
    });
    expect(result.rows[1]).toMatchObject({
      weekday: 2,
      startSlotNo: 2,
      courseName: "大学物理",
    });
  });

  it("Excel 常见的「第1-2节」写法同样识别为区间", () => {
    const result = rowsFromGrid(
      [
        ["节次", "星期三"],
        ["第1-2节", "电路理论 黄海涛 电气楼A301 1-16周"],
      ],
      16,
    );
    expect(result.rows[0]?.startSlotNo).toBe(1);
    expect(result.rows[0]?.endSlotNo).toBe(2);
    expect(result.rows[0]?.weekday).toBe(3);
  });

  it("没有星期表头时返回空行与一条可读问题", () => {
    const result = rowsFromGrid([["随便", "两列"]], 16);
    expect(result.rows).toHaveLength(0);
    expect(result.headerLineNo).toBe(0);
    expect(result.issues[0]?.message).toContain("没有识别到");
  });

  it("表头之下无节次锚点的行进 issues，不当课程", () => {
    const result = rowsFromGrid(
      [
        ["节次", "星期一"],
        ["1", "高数"],
        ["备注 以教务为准", ""],
      ],
      16,
    );
    expect(result.rows).toHaveLength(1);
    expect(result.issues.some((i) => i.message.includes("没有节次锚点"))).toBe(true);
  });
});

// 正方用 `* 地点` 标记上课地点行。真实课表里的地点大量以中文开头，
// 既不是 `6B-302` 那种房号，也不含「楼/室/馆/场」等特征词：
// `西2-202`、`西综合413`、`雨课堂1`、`大礼堂`、`广西大学慕课网`。
// 早先按正则判，31 条里 18 条地点为空，而原文每一条都写着地点。
describe("parseCellCourses：`*` 标记的地点行", () => {
  it("中文开头、无特征词的地点也认得", () => {
    const cell = [
      "【调】大学生心理健康教育○",
      "(11-13节)第4周",
      "* 西2-202",
      "梁琪",
      "大学生心理健康教育-0007",
      "考试",
      "理论:32",
    ].join("\n");
    const [course] = parseCellCourses(cell, 18);
    expect(course?.location).toBe("西2-202");
  });

  it("`西2-202` 不会被误判成教学班编号（中文开头-三位数字）", () => {
    const [course] = parseCellCourses("* 西2-202\n黎博", 18);
    expect(course?.location).toBe("西2-202");
  });

  it("纯中文地点名不与教学班编号混淆", () => {
    expect(parseCellCourses("形势与政策\n(5-8节)9-10周\n* 大礼堂\n陆海霞", 18)[0]?.location).toBe("大礼堂");
    expect(parseCellCourses("大学英语(一)\n(9-10节)5-9周\n* 广西大学慕课网\n禤园", 18)[0]?.location).toBe(
      "广西大学慕课网",
    );
  });

  it("占位符不当地点，字段标签只剥前缀", () => {
    expect(parseCellCourses("高数\n(1-2节)1-16周\n* -\n邓镇国", 16)[0]?.location).toBeNull();
    expect(parseCellCourses("高数\n(1-2节)1-16周\n* 无\n邓镇国", 16)[0]?.location).toBeNull();
    expect(parseCellCourses("高数\n(1-2节)1-16周\n* 校区/场地:沙河主教\n邓镇国", 16)[0]?.location).toBe(
      "沙河主教",
    );
  });

  it("没有 `*` 标记时仍只认房号或特征词", () => {
    expect(parseCellCourses("高数 1-16周 6B-302 邓镇国", 16)[0]?.location).toBe("6B-302");
    expect(parseCellCourses("高数 1-16周 邓镇国 江红蕾", 16)[0]?.location).toBeNull();
  });
});
