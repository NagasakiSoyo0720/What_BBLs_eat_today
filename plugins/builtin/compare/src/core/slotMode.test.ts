// 节次模式（无作息）回归：
// - 任一参与者缺 slots → 全体按 slot 区间，禁止混用分钟；
// - 第 1-2 节 = [1,3)，与「第 3 节开始」不相接；
// - 所有人都有作息时仍走分钟模式。

import { describe, expect, it } from "vitest";

import { compareMode, slotWindow } from "./assemble";
import { compare } from "./compare";
import { toSlotIntervals } from "./intervals";
import { buildCompareView } from "./viewmodel";
import type { CompareInput, CompareParticipant } from "./types";

const participant = (
  id: string,
  startSlot: number,
  endSlot: number,
  slots: CompareParticipant["slots"] = [],
): CompareParticipant => ({
  user_id: id,
  display_name: id,
  has_published_schedule: true,
  slots,
  entries: [
    {
      id: `e-${id}`,
      weekday: 1,
      start_slot_no: startSlot,
      end_slot_no: endSlot,
      course_name: "课程",
      weeks: [3],
    },
  ],
});

describe("节次模式", () => {
  it("toSlotIntervals 用半开节次区间", () => {
    const a = participant("a", 1, 2);
    expect(toSlotIntervals(a.entries, 3)).toEqual([
      { start: 1, end: 3, source_entry_ids: ["e-a"] },
    ]);
  });

  it("缺作息 → slots 模式", () => {
    expect(compareMode([participant("a", 1, 2), participant("b", 2, 3)])).toBe("slots");
  });

  it("所有人都有作息 → minutes 模式", () => {
    const slots = [
      { weekday: 1, slot_no: 1, start_time: "08:00", end_time: "08:45" },
      { weekday: 1, slot_no: 2, start_time: "08:55", end_time: "09:40" },
    ];
    expect(compareMode([participant("a", 1, 2, slots), participant("b", 2, 2, slots)])).toBe(
      "minutes",
    );
  });

  it("slots 模式按节次求冲突", () => {
    const result = compare({
      mode: "slots",
      week_no: 3,
      window: { start_minute: 1, end_minute: 5 },
      min_free_minutes: 1,
      participants: [participant("a", 1, 2), participant("b", 2, 3)],
    });
    expect(result.pairwise_conflicts).toHaveLength(1);
    expect(result.pairwise_conflicts[0]).toMatchObject({ start: 2, end: 3 });
  });

  it("slotWindow 覆盖到最后一条课程结束节", () => {
    expect(slotWindow([participant("a", 1, 2), participant("b", 5, 7)])).toEqual({
      start: 1,
      end: 8,
    });
  });

  it("slots 模式下第 2 节结束与第 3 节开始不算冲突", () => {
    const result = compare({
      mode: "slots",
      week_no: 3,
      window: { start_minute: 1, end_minute: 6 },
      min_free_minutes: 0,
      participants: [participant("a", 1, 2), participant("b", 3, 4)],
    });
    expect(result.pairwise_conflicts).toHaveLength(0);
  });

  it("单节块的时间标签不重复区间", () => {
    const input: CompareInput = {
      mode: "slots",
      week_no: 3,
      window: { start_minute: 1, end_minute: 5 },
      min_free_minutes: 0,
      participants: [participant("a", 1, 1), participant("b", 3, 3)],
    };
    const view = buildCompareView(compare(input), input, {
      weekday: 0,
      week_label: "第 3 周",
    });
    const labels = view.columns.flatMap((c) => c.blocks.map((b) => b.time_label));
    expect(labels).toContain("第 1 节");
    expect(labels).not.toContain("第 1–1 节");
  });
});
