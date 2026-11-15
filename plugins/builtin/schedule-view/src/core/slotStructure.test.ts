// 节次结构推导：只从条目的 weekday + 起止节次号得出，不涉及作息时间。
import { describe, expect, it } from "vitest";

import { deriveSlotStructure, describeSlotStructure } from "./slotStructure";

describe("deriveSlotStructure", () => {
  it("按每天最大结束节次推导结构", () => {
    const structure = deriveSlotStructure([
      { weekday: 1, start_slot_no: 1, end_slot_no: 2 },
      { weekday: 1, start_slot_no: 9, end_slot_no: 10 },
      { weekday: 3, start_slot_no: 3, end_slot_no: 4 },
    ]);
    expect(structure.perWeekday[1]).toBe(10);
    expect(structure.perWeekday[3]).toBe(4);
    expect(structure.perWeekday[2]).toBe(0);
    expect(structure.maxSlot).toBe(10);
    expect(structure.activeDays).toBe(2);
    expect(describeSlotStructure(structure)).toBe("最多 10 节/天，2 天有课");
  });

  it("忽略非法星期与非法节次", () => {
    const structure = deriveSlotStructure([
      { weekday: 0, start_slot_no: 1, end_slot_no: 8 },
      { weekday: 8, start_slot_no: 1, end_slot_no: 8 },
      { weekday: 2, start_slot_no: 1, end_slot_no: 0 },
      { weekday: 4, start_slot_no: 5, end_slot_no: 6 },
    ]);
    expect(structure.maxSlot).toBe(6);
    expect(structure.activeDays).toBe(1);
  });

  it("没有条目时返回全零结构", () => {
    const structure = deriveSlotStructure([]);
    expect(structure.maxSlot).toBe(0);
    expect(structure.activeDays).toBe(0);
    expect(describeSlotStructure(structure)).toBe("没有可用的节次结构");
  });
});
