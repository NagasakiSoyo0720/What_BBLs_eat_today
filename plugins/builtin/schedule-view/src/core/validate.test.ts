import { describe, expect, it } from "vitest";
import {
  hasErrors,
  summarizeValidationErrors,
  validateEntryInput,
  validateScheduleDraftInput,
  validateTimeConfig,
} from "./validate";
import type { TimeSlot, TimeSlotInput } from "./types";

function slot(
  weekday: number,
  slotNo: number,
  start: string,
  end: string,
  label = `第${slotNo}节`,
): TimeSlotInput {
  return { weekday, slot_no: slotNo, label, start_time: start, end_time: end };
}

describe("validateTimeConfig（镜像 core/time.rs）", () => {
  it("默认作息合法", () => {
    const slots: TimeSlotInput[] = [
      slot(1, 1, "08:00", "08:45"),
      slot(1, 2, "08:55", "09:40"),
      slot(2, 1, "08:00", "08:45"),
    ];
    expect(validateTimeConfig(slots)).toEqual([]);
  });

  it("08:45 结束 / 08:45 开始的首尾相接允许", () => {
    const slots = [slot(1, 1, "08:00", "08:45"), slot(1, 2, "08:45", "09:30")];
    expect(validateTimeConfig(slots)).toEqual([]);
  });

  it("空配置至少需要一天", () => {
    const errors = validateTimeConfig([]);
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe("CONSTRAINT_VIOLATION");
  });

  it("同日重叠报错", () => {
    const errors = validateTimeConfig([
      slot(1, 1, "08:00", "09:00"),
      slot(1, 2, "08:59", "09:30"),
    ]);
    expect(errors.some((e) => e.message.includes("重叠"))).toBe(true);
  });

  it("结束不晚于开始报错（含跨日/相等）", () => {
    for (const [start, end] of [
      ["09:00", "08:59"],
      ["09:00", "09:00"],
    ]) {
      const errors = validateTimeConfig([slot(1, 1, start, end)]);
      expect(errors.some((e) => e.code === "CONSTRAINT_VIOLATION")).toBe(true);
    }
  });

  it("非零填充 HH:mm 报格式错误", () => {
    const errors = validateTimeConfig([slot(1, 1, "8:00", "08:45")]);
    expect(errors.some((e) => e.code === "INVALID_FORMAT")).toBe(true);
  });

  it("同日序号须从 1 连续且不重复", () => {
    const gap = validateTimeConfig([slot(1, 1, "08:00", "08:45"), slot(1, 3, "09:00", "09:45")]);
    expect(gap.some((e) => e.message.includes("连续"))).toBe(true);
    const dup = validateTimeConfig([slot(1, 1, "08:00", "08:45"), slot(1, 1, "09:00", "09:45")]);
    expect(dup.some((e) => e.message.includes("重复"))).toBe(true);
  });

  it("同日显示名不重复", () => {
    const errors = validateTimeConfig([
      slot(1, 1, "08:00", "08:45", "同"),
      slot(1, 2, "09:00", "09:45", "同"),
    ]);
    expect(errors.some((e) => e.message.includes("显示名"))).toBe(true);
  });

  it("weekday 越界报错", () => {
    const errors = validateTimeConfig([slot(8, 1, "08:00", "08:45")]);
    expect(errors.some((e) => e.code === "OUT_OF_RANGE")).toBe(true);
  });
});

describe("validateEntryInput", () => {
  const slots: TimeSlot[] = [
    { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
    { weekday: 1, slot_no: 2, label: "第2节", start_time: "08:55", end_time: "09:40" },
  ];
  const base = {
    weekday: 1,
    start_slot_no: 1,
    end_slot_no: 2,
    course_name: "高等数学",
    weeks: [1, 2],
  };

  it("合法条目通过", () => {
    expect(validateEntryInput(base, 16, slots)).toEqual([]);
  });

  it("课程名为空、周越界、起始节大于结束节", () => {
    expect(
      validateEntryInput({ ...base, course_name: "  " }, 16, slots).some(
        (e) => e.field === "course_name",
      ),
    ).toBe(true);
    expect(validateEntryInput({ ...base, weeks: [0, 17] }, 16, slots)).toHaveLength(2);
    expect(
      validateEntryInput({ ...base, start_slot_no: 2, end_slot_no: 1 }, 16, slots).some(
        (e) => e.message.includes("结束节次"),
      ),
    ).toBe(true);
  });

  it("节次未完整定义时拒绝", () => {
    expect(validateEntryInput({ ...base, end_slot_no: 3 }, 16, slots).length).toBeGreaterThan(0);
  });
});

describe("validateScheduleDraftInput", () => {
  const base = {
    term_name: "2026 春",
    term_start_date: "2026-03-02",
    term_end_date: "2026-06-21",
    total_weeks: 16,
    time_config_id: "cfg-1",
  };

  it("合法输入通过", () => {
    expect(validateScheduleDraftInput(base)).toEqual([]);
  });

  it("日期格式、顺序与周数校验", () => {
    expect(validateScheduleDraftInput({ ...base, term_start_date: "2026-3-2" }).length).toBeGreaterThan(0);
    expect(
      validateScheduleDraftInput({ ...base, term_start_date: "2026-07-01" }).some((e) =>
        e.message.includes("不能早于"),
      ),
    ).toBe(true);
    expect(validateScheduleDraftInput({ ...base, total_weeks: 0 }).length).toBeGreaterThan(0);
    // 作息可选：空配置表示只按节次比对，不再报错。
    expect(validateScheduleDraftInput({ ...base, time_config_id: "" }).length).toBe(0);
  });
});

describe("错误汇总", () => {
  it("hasErrors / summarizeValidationErrors", () => {
    expect(hasErrors([])).toBe(false);
    expect(
      summarizeValidationErrors([
        { field: "a", code: "MISSING_FIELD", message: "甲" },
        { field: "b", code: "TYPE_ERROR", message: "乙" },
      ]),
    ).toBe("甲；乙");
  });
});
