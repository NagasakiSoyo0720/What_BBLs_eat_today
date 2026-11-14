import { describe, expect, it } from "vitest";
import { normalizeText } from "./normalize";
import {
  extractCourseFields,
  formatTimeRange,
  mapFields,
  parseSlotRange,
  parseWeeks,
  parseWeekday,
  resolveTimes,
  weekdayLabel,
} from "./fields";
import type { TimeSlotLike } from "./types";

function map(text: string, totalWeeks?: number) {
  return mapFields(normalizeText(text), { totalWeeks });
}

describe("parseWeekday", () => {
  it("识别常见星期别名", () => {
    expect(parseWeekday("周一 第1节")?.weekday).toBe(1);
    expect(parseWeekday("星期三 第2节")?.weekday).toBe(3);
    expect(parseWeekday("礼拜天")?.weekday).toBe(7);
    expect(parseWeekday("星期日")?.weekday).toBe(7);
    expect(parseWeekday("周7")?.weekday).toBe(7);
  });

  it("不把周次误判为星期", () => {
    expect(parseWeekday("第1-16周 高等数学")).toBeNull();
    expect(parseWeekday("单周 高等数学")).toBeNull();
  });

  it("weekdayLabel 输出中文", () => {
    expect(weekdayLabel(5)).toBe("周五");
    expect(weekdayLabel(null)).toBe("未识别");
  });
});

describe("parseSlotRange", () => {
  it("识别带“节”的区间与单节", () => {
    expect(parseSlotRange("第1-2节 高数")).toMatchObject({ start: 1, end: 2, inferred: false });
    expect(parseSlotRange("3～4节 物理")).toMatchObject({ start: 3, end: 4 });
    expect(parseSlotRange("第5节 英语")).toMatchObject({ start: 5, end: 5 });
    expect(parseSlotRange("节次: 6-7")).toMatchObject({ start: 6, end: 7 });
  });

  it("缺少“节”字时保守推断数字区间", () => {
    const parsed = parseSlotRange("周一 1-2 高等数学");
    expect(parsed).toMatchObject({ start: 1, end: 2, inferred: true, invalidReason: null });
  });

  it("有周次时不推断数字区间为节次", () => {
    expect(parseSlotRange("周一 1-16周 高等数学").start).toBeNull();
  });

  it("标记无效区间", () => {
    expect(parseSlotRange("第31-32节 高数").invalidReason).toContain("超出");
    expect(parseSlotRange("第5-2节 高数").invalidReason).toContain("大于");
  });
});

describe("parseWeeks", () => {
  it("解析区间、列表与单周", () => {
    expect(parseWeeks("1-4周").weeks).toEqual([1, 2, 3, 4]);
    expect(parseWeeks("第1,3,5周").weeks).toEqual([1, 3, 5]);
    expect(parseWeeks("第8周").weeks).toEqual([8]);
  });

  it("解析单双周", () => {
    expect(parseWeeks("1-8周(单)").weeks).toEqual([1, 3, 5, 7]);
    expect(parseWeeks("1-8双周").weeks).toEqual([2, 4, 6, 8]);
    expect(parseWeeks("单周", 7).weeks).toEqual([1, 3, 5, 7]);
    expect(parseWeeks("单周").weeks).toEqual([]);
  });

  it("列出超出总周数的周次", () => {
    const parsed = parseWeeks("1-20周", 16);
    expect(parsed.outOfRange).toEqual([17, 18, 19, 20]);
  });

  it("无周次标记时 hasSpec 为 false", () => {
    expect(parseWeeks("周一 高数").hasSpec).toBe(false);
  });
});

describe("extractCourseFields", () => {
  it("按位置识别课程、教师、地点", () => {
    const fields = extractCourseFields("高等数学 张三 教A101");
    expect(fields.courseName).toBe("高等数学");
    expect(fields.teacher).toBe("张三");
    expect(fields.teacherInferred).toBe(true);
    expect(fields.location).toBe("教A101");
  });

  it("识别显式教师/地点/课程标记", () => {
    const fields = extractCourseFields("课程名称:大学物理 任课教师:李四 地点:理科楼302");
    expect(fields.courseName).toBe("大学物理");
    expect(fields.teacher).toBe("李四");
    expect(fields.teacherInferred).toBe(false);
    expect(fields.location).toBe("理科楼302");
  });

  it("识别“张老师”后缀", () => {
    const fields = extractCourseFields("体育 张老师 体育馆");
    expect(fields.courseName).toBe("体育");
    expect(fields.teacher).toBe("张");
    expect(fields.location).toBe("体育馆");
  });

  it("无教师时不编造", () => {
    const fields = extractCourseFields("高等数学 教A101");
    expect(fields.teacher).toBeNull();
    expect(fields.location).toBe("教A101");
  });
});

describe("mapFields", () => {
  it("完整行映射全部字段并给出字节级原文", () => {
    const result = map("周一 第1-2节 高等数学 张三 教A101 1-16周", 16);
    expect(result.rows).toHaveLength(1);
    const row = result.rows[0];
    expect(row.weekday).toBe(1);
    expect(row.startSlotNo).toBe(1);
    expect(row.endSlotNo).toBe(2);
    expect(row.courseName).toBe("高等数学");
    expect(row.teacher).toBe("张三");
    expect(row.location).toBe("教A101");
    expect(row.weeks).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(row.rawText).toContain("高等数学");
    expect(row.confidence).toBeGreaterThan(0.8);
  });

  it("无星期行并入上一个课程块（换行折断）", () => {
    const result = map("周一 高等数学\n第1-2节 1-8周", 16);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].startSlotNo).toBe(1);
    expect(result.rows[0].weeks).toHaveLength(8);
  });

  it("未识别行全部进入 unmapped 并保留原文", () => {
    const result = map("2026-2027学年第一学期\n第3-4节 无星期课程\n周一 第1-2节 高等数学 1-8周\n12");
    expect(result.rows).toHaveLength(1);
    expect(result.unmapped).toHaveLength(3);
    expect(result.unmapped.map((u) => u.reason).join("|")).toContain("缺少星期");
    expect(result.unmapped.some((u) => u.rawText === "12")).toBe(true);
  });

  it("缺失周次标记低置信度字段", () => {
    const result = map("周一 第1-2节 高等数学");
    const row = result.rows[0];
    expect(row.weeks).toEqual([]);
    expect(row.lowConfidenceFields).toContain("weeks");
  });

  it("缺失课程名 + 无节次 + 无周次的行不产生空课程，进入 unmapped", () => {
    const result = map("周一");
    expect(result.rows).toHaveLength(0);
    expect(result.unmapped[0].reason).toContain("缺少课程名");
  });

  it("超出学期总周数写入 warnings", () => {
    const result = map("周一 第1-2节 高等数学 1-20周", 16);
    expect(result.rows[0].warnings.join("|")).toContain("超出学期总周数");
  });

  it("无文本输入不产生课程", () => {
    expect(map("").rows).toEqual([]);
  });
});

describe("resolveTimes", () => {
  const slots: TimeSlotLike[] = [
    { weekday: 1, slot_no: 1, start_time: "08:00", end_time: "08:45" },
    { weekday: 1, slot_no: 2, start_time: "08:55", end_time: "09:40" },
  ];

  it("按绑定时间配置映射真实时间", () => {
    const times = resolveTimes(slots, 1, 1, 2);
    expect(times).toEqual({ startTime: "08:00", endTime: "09:40", missingSlots: [] });
    expect(formatTimeRange(times)).toBe("08:00–09:40");
  });

  it("缺少节次时列出缺失项", () => {
    const times = resolveTimes(slots, 1, 1, 3);
    expect(times.missingSlots).toEqual([3]);
    expect(formatTimeRange(times)).toBe("时间配置缺失");
  });

  it("未绑定星期/节次时不计算", () => {
    expect(resolveTimes(slots, null, 1, 2).startTime).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// B-2 / B-3 / B-5：周次作用域、截断自曝、表头跳过
// ---------------------------------------------------------------------------

describe("parseWeeks 作用域（B-2）", () => {
  it("奇偶只作用于紧邻区间段：3-4周,6-15周(单) 保留第 4 周", () => {
    expect(parseWeeks("(3-4节)3-4周,6-15周(单)").weeks).toEqual([3, 4, 7, 9, 11, 13, 15]);
  });

  it("整段带奇偶时仍按整段过滤", () => {
    expect(parseWeeks("1-8周(双)").weeks).toEqual([2, 4, 6, 8]);
    expect(parseWeeks("3-4周,6-15周(双)").weeks).toEqual([3, 4, 6, 8, 10, 12, 14]);
  });

  it("逗号列表的多段并集", () => {
    expect(parseWeeks("1-4周,9-10周").weeks).toEqual([1, 2, 3, 4, 9, 10]);
  });

  it("不从 HH:mm 时间戳里取周次（B-6）", () => {
    expect(parseWeeks("08:00-09:40").weeks).toEqual([]);
    expect(parseWeeks("09:40").hasSpec).toBe(false);
  });

  it("不从 (a-b节) 里取周次", () => {
    expect(parseWeeks("(3-4节)").weeks).toEqual([]);
  });
});

describe("表头与截断（B-5/B-3）", () => {
  it("星期表头行不进入草稿", () => {
    const result = map("星期一 星期二 星期三 星期四 星期五\n周一 第1-2节 高等数学 1-16周");
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].courseName).toContain("高等数学");
    expect(result.unmapped).toHaveLength(0);
  });

  it("括号不配对时标截断并降档", () => {
    const result = map("周一 第1-2节 大学计算机（程序设计 1-16周");
    const row = result.rows[0];
    expect(row.lowConfidenceFields).toContain("truncated");
    expect(row.warnings.join("")).toContain("括号不配对");
  });

  it("正常完整行不标截断", () => {
    const result = map("周一 第1-2节 高等数学A(上) 1-16周 6B-302 邓镇国");
    expect(result.rows[0].lowConfidenceFields).not.toContain("truncated");
  });
});
