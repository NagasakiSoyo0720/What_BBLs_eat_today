import { describe, expect, it } from "vitest";

import {
  buildEduAgentBrief,
  DEFAULT_MENU_PATH,
  EMPTY_PROFILE,
  normalizeEduProfile,
  parseEduGridText,
} from "./edu";

const brief = (profile = EMPTY_PROFILE, totalWeeks = 18) =>
  buildEduAgentBrief({ profile, termName: "2026-2027 第1学期", totalWeeks });

describe("buildEduAgentBrief", () => {
  it("不预置任何学校地址：空配置时只给通用步骤", () => {
    const text = brief();
    expect(text).not.toContain("gxu");
    expect(text).not.toContain("jwxt2018");
    expect(text).toContain("浏览器地址栏");
    expect(text).toContain("不预置任何学校的地址");
  });

  it("填了入口就把地址与菜单写进说明", () => {
    const text = brief({
      school: "某某大学",
      loginUrl: "https://jw.example.edu.cn/jwglxt/",
      menuPath: "信息查询 → 我的课表",
    });
    expect(text).toContain("（某某大学）");
    expect(text).toContain("https://jw.example.edu.cn/jwglxt/");
    expect(text).toContain("信息查询 → 我的课表");
    expect(text).toContain("1..18");
  });

  it("菜单留空时回落到默认文案", () => {
    const text = brief({ school: "", loginUrl: "", menuPath: "" });
    expect(text).toContain(DEFAULT_MENU_PATH);
  });

  it("明确要求不上交凭据、不上传原件", () => {
    const text = buildEduAgentBrief({ profile: EMPTY_PROFILE, termName: "", totalWeeks: 0 });
    expect(text).toContain("账号密码");
    expect(text).toContain("留在本机");
    expect(text).toContain("（当前学期）");
  });
});

describe("normalizeEduProfile", () => {
  it("任意脏 JSON 都能归一，不抛错", () => {
    expect(normalizeEduProfile(null)).toEqual(EMPTY_PROFILE);
    expect(normalizeEduProfile("字符串")).toEqual(EMPTY_PROFILE);
    expect(normalizeEduProfile([1, 2])).toEqual(EMPTY_PROFILE);
  });

  it("缺字段补默认、空白视为未填", () => {
    const profile = normalizeEduProfile({ school: "  某某大学 ", loginUrl: "  ", menuPath: "" });
    expect(profile.school).toBe("某某大学");
    expect(profile.loginUrl).toBe("");
    expect(profile.menuPath).toBe(DEFAULT_MENU_PATH);
  });
});

describe("parseEduGridText", () => {
  const grid = [
    "节次\t星期一\t星期二\t星期三",
    "1\t高等数学A 邓镇国 6B-302 1-16周\t\t",
    "2\t\t大学物理 李明 6B-201 1-8周\t",
    "3\t\t\t思想道德与法治 姚文杰 学院楼13号 3-15周",
  ].join("\n");

  it("按行=节次、列=星期展开成课程行", () => {
    const result = parseEduGridText(grid, 18);
    expect(result.weekdayColumns).toEqual([1, 2, 3]);
    expect(result.slotAnchorFound).toBe(true);
    expect(result.rows).toHaveLength(3);
    const first = result.rows[0]!;
    expect(first.weekday).toBe(1);
    expect(first.startSlotNo).toBe(1);
    expect(first.endSlotNo).toBe(1);
    expect(first.courseName).toContain("高等数学A");
    const second = result.rows[1]!;
    expect(second.weekday).toBe(2);
    expect(second.startSlotNo).toBe(2);
    expect(second.courseName).toContain("大学物理");
    const third = result.rows[2]!;
    expect(third.weekday).toBe(3);
    expect(third.startSlotNo).toBe(3);
  });

  it("全角空格分隔同样能切列", () => {
    const text = ["节次　星期一　星期二", "1　线性代数 王五 教三-101 1-16周　　"].join("\n");
    const result = parseEduGridText(text, 16);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.weekday).toBe(1);
    expect(result.rows[0]?.courseName).toContain("线性代数");
  });

  it("没有星期表头时如实报错，不编造课程", () => {
    const result = parseEduGridText("随便一行文本\n另一行", 16);
    expect(result.rows).toHaveLength(0);
    expect(result.issues[0]?.message).toContain("没有识别到");
  });

  it("表头之后缺节次锚点的行进 issues，不当作课程", () => {
    const text = ["节次\t星期一\t星期二", "1\t高等数学A\t", "备注：以教务系统为准\t\t"].join("\n");
    const result = parseEduGridText(text, 16);
    expect(result.rows).toHaveLength(1);
    expect(result.issues.some((i) => i.message.includes("没有节次锚点"))).toBe(true);
  });
});
