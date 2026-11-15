import { describe, expect, it } from "vitest";
import {
  ALGORITHM_IMPACT,
  ALGORITHM_PUBLISH,
  SCHEDULE_ALGORITHM_NAMES,
  emptyImpactReport,
  isImpactAnalysisInput,
  normalizeImpactInput,
  runImpactAlgorithm,
  shapeImpactReport,
} from "./algorithms";

describe("算法契约 pure core", () => {
  it("算法名符合 {pluginId}:{name}:v{N}", () => {
    expect(SCHEDULE_ALGORITHM_NAMES).toEqual([
      "schedule-view:impact:v1",
      "schedule-view:publish:v1",
      "schedule-view:time-config:save:v1",
    ]);
    expect(ALGORITHM_IMPACT).toBe("schedule-view:impact:v1");
    expect(ALGORITHM_PUBLISH).toBe("schedule-view:publish:v1");
  });

  it("区分影响分析直接输入与发布输入", () => {
    expect(isImpactAnalysisInput({ discussions: [], old_entries: [] })).toBe(true);
    expect(isImpactAnalysisInput({ reflections: [] })).toBe(true);
    expect(isImpactAnalysisInput({ schedule_id: "s1", entries: [] })).toBe(false);
    expect(isImpactAnalysisInput(null)).toBe(false);
  });

  it("直接输入（snake_case）返回四类明细", () => {
    const report = runImpactAlgorithm({
      term_start_date: "2026-03-02",
      reflections: [{ id: "r1", logical_entry_id: "L1", entry_date: "2026-03-02" }],
      old_entries: [
        {
          id: "o1",
          logical_entry_id: "L1",
          schedule_id: "s1",
          weekday: 1,
          start_slot_no: 1,
          end_slot_no: 2,
          course_name: "高等数学",
        },
      ],
      old_weeks: [
        { entry_id: "o1", week_no: 1 },
        { entry_id: "o1", week_no: 2 },
      ],
      new_entries: [
        {
          id: "n1",
          logical_entry_id: "L1",
          schedule_id: "d1",
          weekday: 1,
          start_slot_no: 1,
          end_slot_no: 2,
          course_name: "高等数学",
        },
      ],
      new_weeks: [
        { entry_id: "n1", week_no: 1 },
        { entry_id: "n1", week_no: 2 },
      ],
      old_time_slots: [
        { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
        { weekday: 1, slot_no: 2, label: "第2节", start_time: "08:55", end_time: "09:40" },
      ],
      new_time_slots: [
        { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
        { weekday: 1, slot_no: 2, label: "第2节", start_time: "08:55", end_time: "09:40" },
      ],
      mappings: [
        { oldLogicalEntryId: "L1", newLogicalEntryId: "L1", confidence: 1, ambiguous: false },
      ],
    });
    expect(Object.keys(report).sort()).toEqual([
      "ambiguousMappings",
      "detached",
      "sourceChanged",
      "unchanged",
    ]);
    expect(report.unchanged).toHaveLength(1);
    expect(report.unchanged[0]?.discussionId).toBe("r1");
  });

  it("camelCase 直接输入同样可用", () => {
    const normalized = normalizeImpactInput({
      termStartDate: "2026-03-02",
      discussions: [],
      oldEntries: [],
      newEntries: [],
      oldTimeSlots: [],
      newTimeSlots: [],
      mappings: [],
    });
    expect(normalized.termStartDate).toBe("2026-03-02");
    expect(runImpactAlgorithm(normalized).unchanged).toHaveLength(0);
  });

  it("空报告与响应整形只保留四个字段", () => {
    const report = emptyImpactReport();
    expect(report).toEqual({
      unchanged: [],
      sourceChanged: [],
      detached: [],
      ambiguousMappings: [],
    });
    const shaped = shapeImpactReport({
      ...report,
      unchanged: [],
    } as typeof report);
    expect(Object.keys(shaped).sort()).toEqual([
      "ambiguousMappings",
      "detached",
      "sourceChanged",
      "unchanged",
    ]);
  });
});
