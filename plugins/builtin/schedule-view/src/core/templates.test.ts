import { describe, expect, it } from "vitest";
import {
  DEFAULT_TEMPLATE,
  MAX_SLOTS_PER_DAY,
  appendSlot,
  buildDefaultTemplate,
  copyDaySlots,
  referencedByAnySchedule,
  referencedByPublished,
  removeSlot,
  renumberDay,
  slotsOfDay,
  sortSlots,
} from "./templates";
import type { TimeSlot } from "./types";

describe("默认作息模板", () => {
  it("周一至周五 × 8 节，45 分钟/节，10 分钟课间", () => {
    const slots = buildDefaultTemplate();
    expect(slots).toHaveLength(40);
    expect(new Set(slots.map((s) => s.weekday))).toEqual(new Set([1, 2, 3, 4, 5]));
    expect(DEFAULT_TEMPLATE.slots).toHaveLength(8);
    expect(DEFAULT_TEMPLATE.slots[0]).toMatchObject({
      start_time: "08:00",
      end_time: "08:45",
    });
    expect(DEFAULT_TEMPLATE.slots[1]?.start_time).toBe("08:55");
    // 每次生成新对象，避免共享可变状态
    expect(buildDefaultTemplate()).not.toBe(slots);
  });
});

describe("节次编辑辅助", () => {
  const base: TimeSlot[] = [
    { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
    { weekday: 1, slot_no: 2, label: "第2节", start_time: "08:55", end_time: "09:40" },
    { weekday: 2, slot_no: 1, label: "第1节", start_time: "10:00", end_time: "10:45" },
  ];

  it("slotsOfDay 只取当天并按序号排序", () => {
    expect(slotsOfDay(base, 1).map((s) => s.slot_no)).toEqual([1, 2]);
    expect(slotsOfDay(base, 3)).toEqual([]);
  });

  it("copyDaySlots 覆盖目标日、保留来源日", () => {
    const copied = copyDaySlots(base, 1, [2, 3]);
    expect(slotsOfDay(copied, 2).map((s) => s.start_time)).toEqual(["08:00", "08:55"]);
    expect(slotsOfDay(copied, 3)).toHaveLength(2);
    expect(slotsOfDay(copied, 1)).toHaveLength(2);
    // 来源目标重叠时来源不被覆盖
    const same = copyDaySlots(base, 1, [1]);
    expect(slotsOfDay(same, 1)).toHaveLength(2);
  });

  it("appendSlot 从最后一节结束 +10 分钟开始", () => {
    const result = appendSlot(base, 1);
    expect(result.error).toBeNull();
    expect(result.added).toMatchObject({
      weekday: 1,
      slot_no: 3,
      start_time: "09:50",
      end_time: "10:35",
    });
    // 空白天从 08:00 开始
    expect(appendSlot(base, 5).added).toMatchObject({
      slot_no: 1,
      start_time: "08:00",
      end_time: "08:45",
    });
  });

  it("appendSlot 每天最多 30 节", () => {
    const full: TimeSlot[] = Array.from({ length: MAX_SLOTS_PER_DAY }, (_, i) => ({
      weekday: 1,
      slot_no: i + 1,
      label: `第${i + 1}节`,
      start_time: "08:00",
      end_time: "08:45",
    }));
    const result = appendSlot(full, 1);
    expect(result.error).toContain("最多");
    expect(result.slots).toHaveLength(30);
  });

  it("removeSlot / renumberDay", () => {
    const removed = removeSlot(base, 1, 1);
    expect(slotsOfDay(removed, 1).map((s) => s.slot_no)).toEqual([2]);
    const renumbered = renumberDay(removed, 1);
    expect(slotsOfDay(renumbered, 1).map((s) => s.slot_no)).toEqual([1]);
  });

  it("sortSlots 按星期、序号、名称稳定排序", () => {
    const sorted = sortSlots([
      { weekday: 2, slot_no: 1, label: "b", start_time: "08:00", end_time: "08:45" },
      { weekday: 1, slot_no: 2, label: "b", start_time: "08:00", end_time: "08:45" },
      { weekday: 1, slot_no: 1, label: "z", start_time: "08:00", end_time: "08:45" },
      { weekday: 1, slot_no: 1, label: "a", start_time: "08:00", end_time: "08:45" },
    ]);
    expect(sorted.map((s) => `${s.weekday}/${s.slot_no}/${s.label}`)).toEqual([
      "1/1/a",
      "1/1/z",
      "1/2/b",
      "2/1/b",
    ]);
  });
});

describe("配置引用检测", () => {
  const schedules = [
    { time_config_id: "c1", status: "published" },
    { time_config_id: "c1", status: "archived" },
    { time_config_id: "c2", status: "draft" },
  ];

  it("referencedByPublished 含已发布与归档", () => {
    expect(referencedByPublished("c1", schedules)).toBe(true);
    expect(referencedByPublished("c2", schedules)).toBe(false);
  });

  it("referencedByAnySchedule 含草稿", () => {
    expect(referencedByAnySchedule("c2", schedules)).toBe(true);
    expect(referencedByAnySchedule("c3", schedules)).toBe(false);
  });
});
