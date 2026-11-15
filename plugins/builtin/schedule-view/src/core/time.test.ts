import { describe, expect, it } from "vitest";
import {
  calculateDurations,
  entryDurationDisplay,
  entrySegments,
  formatDurations,
  formatHhmm,
  formatInterval,
  parseHhmm,
  resolveEntryInterval,
  slotLabelRange,
  weekdayLabel,
  weekdayShort,
} from "./time";
import type { TimeSlot } from "./types";

const slots: TimeSlot[] = [
  { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
  { weekday: 1, slot_no: 2, label: "第2节", start_time: "08:55", end_time: "09:40" },
  { weekday: 1, slot_no: 3, label: "第3节", start_time: "09:40", end_time: "10:25" },
  { weekday: 1, slot_no: 4, label: "第4节", start_time: "10:25", end_time: "10:55" },
];

function entry(start: number, end: number): { weekday: number; start_slot_no: number; end_slot_no: number } {
  return { weekday: 1, start_slot_no: start, end_slot_no: end };
}

describe("HH:mm 解析与格式化", () => {
  it("只接受零填充 HH:mm", () => {
    expect(parseHhmm("08:00")).toBe(480);
    expect(parseHhmm("00:00")).toBe(0);
    expect(parseHhmm("23:59")).toBe(1439);
    expect(parseHhmm("8:00")).toBeNull();
    expect(parseHhmm("08:0")).toBeNull();
    expect(parseHhmm("24:00")).toBeNull();
    expect(parseHhmm("08:60")).toBeNull();
    expect(parseHhmm("")).toBeNull();
  });

  it("分钟转回零填充文本", () => {
    expect(formatHhmm(480)).toBe("08:00");
    expect(formatHhmm(555)).toBe("09:15");
    expect(formatHhmm(1439)).toBe("23:59");
    expect(formatHhmm(-1)).toBeNull();
    expect(formatHhmm(1440)).toBeNull();
  });

  it("星期标签", () => {
    expect(weekdayLabel(1)).toBe("周一");
    expect(weekdayLabel(7)).toBe("周日");
    expect(weekdayShort(1)).toBe("一");
  });
});

describe("resolveEntryInterval / calculateDurations", () => {
  it("起点取起始节开始，终点取结束节结束（含课间）", () => {
    expect(resolveEntryInterval(entry(1, 2), slots)).toEqual({
      startMinute: 480,
      endMinute: 580,
    });
    expect(calculateDurations(entry(1, 2), slots)).toEqual({
      elapsedMinutes: 100,
      teachingMinutes: 90,
    });
  });

  it("08:45 首尾相接的节次按真实钟点换算", () => {
    expect(resolveEntryInterval(entry(3, 3), slots)).toEqual({
      startMinute: 580,
      endMinute: 625,
    });
    expect(calculateDurations(entry(2, 3), slots)).toEqual({
      elapsedMinutes: 90,
      teachingMinutes: 90,
    });
  });

  it("节次缺失返回 null", () => {
    expect(resolveEntryInterval(entry(1, 9), slots)).toBeNull();
    expect(calculateDurations(entry(1, 9), slots)).toBeNull();
  });

  it("未提供作息（slots=null）：未换算而非无效", () => {
    expect(resolveEntryInterval(entry(1, 2), null)).toEqual({
      kind: "unresolved",
      startSlotNo: 1,
      endSlotNo: 2,
    });
    expect(calculateDurations(entry(1, 2), null)).toEqual({ kind: "unresolved" });
  });

  it("空作息数组是覆盖不足，与未提供作息严格区分", () => {
    expect(resolveEntryInterval(entry(1, 2), [])).toBeNull();
    expect(calculateDurations(entry(1, 2), [])).toBeNull();
  });

  it("时长相等只给一个数字，不等给双显示", () => {
    expect(formatDurations({ elapsedMinutes: 45, teachingMinutes: 45 })).toEqual({
      text: "45 分钟",
      dual: false,
    });
    expect(formatDurations({ elapsedMinutes: 100, teachingMinutes: 90 })).toEqual({
      text: "跨度 100 分钟，授课 90 分钟",
      dual: true,
    });
    expect(entryDurationDisplay(entry(1, 2), slots)?.text).toBe(
      "跨度 100 分钟，授课 90 分钟",
    );
  });

  it("起止文本与节次名范围", () => {
    expect(formatInterval(entry(1, 2), slots)).toBe("08:00–09:40");
    expect(slotLabelRange(slots, 1, 1, 2)).toBe("第1节–第2节");
    expect(slotLabelRange(slots, 1, 4, 4)).toBe("第4节");
    expect(slotLabelRange([], 1, 2, 3)).toBe("第2节–第3节");
  });
});

describe("entrySegments：课间空白可见", () => {
  it("两节之间的 10 分钟课间形成 break 分段", () => {
    const segments = entrySegments(entry(1, 2), slots);
    expect(segments).toEqual([
      { kind: "teaching", slotNo: 1, label: "第1节", startMinute: 480, endMinute: 525 },
      { kind: "break", startMinute: 525, endMinute: 535 },
      { kind: "teaching", slotNo: 2, label: "第2节", startMinute: 535, endMinute: 580 },
    ]);
  });

  it("首尾相接没有 break 分段", () => {
    const segments = entrySegments(entry(2, 3), slots);
    expect(segments.filter((s) => s.kind === "break")).toHaveLength(0);
  });

  it("节次缺失返回空数组", () => {
    expect(entrySegments(entry(1, 9), slots)).toEqual([]);
  });
});
