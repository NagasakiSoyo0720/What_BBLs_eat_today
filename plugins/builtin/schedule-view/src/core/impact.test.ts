import { describe, expect, it } from "vitest";
import {
  CONFIDENT_MARGIN,
  CONFIDENT_SCORE,
  WEAK_SCORE,
  analyzeImpactPreview,
  blocksAutoPublish,
  describeImpactReason,
  discussionEntryTitle,
  impactCounts,
  buildImpactPreviewInput,
  incomingEntryId,
  nameSimilarity,
  pairScore,
  proposeContractMappings,
  proposeEntryMappings,
  slotIou,
  type ImpactPreviewInput,
} from "./impact";
import type {
  DiscussionRef,
  ScheduleEntry,
  ScheduleEntryWeek,
  TimeSlot,
} from "./types";

const TERM_START = "2026-03-02"; // 周一

const oldSlots: TimeSlot[] = [
  { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
  { weekday: 1, slot_no: 2, label: "第2节", start_time: "08:55", end_time: "09:40" },
  { weekday: 2, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
];

function oldEntry(overrides: Partial<ScheduleEntry> = {}): ScheduleEntry {
  return {
    id: "old1",
    logical_entry_id: "L1",
    schedule_id: "pub",
    weekday: 1,
    start_slot_no: 1,
    end_slot_no: 2,
    course_name: "高等数学",
    teacher: "张老师",
    location: "A101",
    ...overrides,
  };
}

function newEntry(overrides: Partial<ScheduleEntry> = {}): ScheduleEntry {
  return {
    id: "new1",
    logical_entry_id: "L1",
    schedule_id: "draft",
    weekday: 1,
    start_slot_no: 1,
    end_slot_no: 2,
    course_name: "高等数学",
    teacher: "张老师",
    location: "A101",
    ...overrides,
  };
}

function weeks(entryId: string, list: number[]): ScheduleEntryWeek[] {
  return list.map((week_no) => ({ entry_id: entryId, week_no }));
}

function discussion(overrides: Partial<DiscussionRef> = {}): DiscussionRef {
  return {
    id: "d1",
    logical_entry_id: "L1",
    entry_date: "2026-03-02",
    ...overrides,
  };
}

function input(overrides: Partial<ImpactPreviewInput> = {}): ImpactPreviewInput {
  return {
    termStartDate: TERM_START,
    discussions: [discussion()],
    oldEntries: [oldEntry()],
    oldWeeks: weeks("old1", [1, 2]),
    newEntries: [newEntry()],
    newWeeks: weeks("new1", [1, 2]),
    oldTimeSlots: oldSlots,
    newTimeSlots: oldSlots,
    mappings: [
      { oldLogicalEntryId: "L1", newLogicalEntryId: "L1", confidence: 1, ambiguous: false },
    ],
    ...overrides,
  };
}

describe("影响矩阵七行", () => {
  it("行 7：未变化 → unchanged / active", () => {
    const report = analyzeImpactPreview(input());
    expect(report.unchanged).toHaveLength(1);
    expect(report.unchanged[0]).toMatchObject({
      resultingLinkStatus: "active",
      resultingCurrentRevisionId: "new1",
      newLogicalEntryId: "L1",
      reason: { kind: "no_change" },
    });
    expect(report.sourceChanged).toHaveLength(0);
    expect(report.detached).toHaveLength(0);
    expect(report.ambiguousMappings).toHaveLength(0);
  });

  it("行 1：课程名/教师/地点/节次变化 → sourceChanged", () => {
    const report = analyzeImpactPreview(
      input({ newEntries: [newEntry({ course_name: "线性代数", teacher: "李老师" })] }),
    );
    expect(report.sourceChanged).toHaveLength(1);
    expect(report.sourceChanged[0].resultingLinkStatus).toBe("source_changed");
    expect(report.sourceChanged[0].reason).toEqual({
      kind: "source_field_changed",
      fields: ["course_name", "teacher"],
    });
  });

  it("行 2：节次变化也归入 source_field_changed", () => {
    const report = analyzeImpactPreview(
      input({ newEntries: [newEntry({ start_slot_no: 2, end_slot_no: 2 })] }),
    );
    expect(report.sourceChanged[0].reason).toEqual({
      kind: "source_field_changed",
      fields: ["slot_no"],
    });
  });

  it("行 3：移动到其他日期 → detached / moved_to_other_date", () => {
    const report = analyzeImpactPreview(
      input({
        newEntries: [newEntry({ weekday: 2, start_slot_no: 1, end_slot_no: 1 })],
      }),
    );
    expect(report.detached).toHaveLength(1);
    expect(report.detached[0]).toMatchObject({
      resultingLinkStatus: "detached",
      resultingCurrentRevisionId: null,
      reason: { kind: "moved_to_other_date" },
    });
  });

  it("行 4：条目删除 → detached / entry_deleted", () => {
    const report = analyzeImpactPreview(
      input({ newEntries: [], newWeeks: [], mappings: [] }),
    );
    expect(report.detached).toHaveLength(1);
    expect(report.detached[0].reason).toEqual({ kind: "entry_deleted" });
    expect(report.detached[0].newLogicalEntryId).toBeNull();
  });

  it("行 4b：讨论关联的旧条目不存在 → detached", () => {
    const report = analyzeImpactPreview(
      input({ discussions: [discussion({ logical_entry_id: "missing" })] }),
    );
    expect(report.detached).toHaveLength(1);
    expect(report.detached[0].reason).toEqual({ kind: "entry_deleted" });
  });

  it("行 5：歧义映射 → ambiguousMappings 并阻断自动发布", () => {
    const report = analyzeImpactPreview(
      input({
        mappings: [
          {
            oldLogicalEntryId: "L1",
            newLogicalEntryId: "L1",
            confidence: 0.5,
            ambiguous: true,
          },
        ],
      }),
    );
    expect(report.ambiguousMappings).toHaveLength(1);
    expect(report.ambiguousMappings[0].reason).toEqual({ kind: "ambiguous_mapping" });
    expect(blocksAutoPublish(report)).toBe(true);
  });

  it("行 4c：映射指向不存在的条目 → detached", () => {
    const report = analyzeImpactPreview(
      input({
        mappings: [
          {
            oldLogicalEntryId: "L1",
            newLogicalEntryId: "ghost",
            confidence: 1,
            ambiguous: false,
          },
        ],
      }),
    );
    expect(report.detached[0].newLogicalEntryId).toBe("ghost");
    expect(report.detached[0].reason).toEqual({ kind: "entry_deleted" });
  });

  it("行 6：仅时间配置钟点变化 → sourceChanged / clock_times_changed", () => {
    const newSlots: TimeSlot[] = [
      { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:10", end_time: "08:55" },
      { weekday: 1, slot_no: 2, label: "第2节", start_time: "09:05", end_time: "09:50" },
      { weekday: 2, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
    ];
    const report = analyzeImpactPreview(input({ newTimeSlots: newSlots }));
    expect(report.sourceChanged).toHaveLength(1);
    expect(report.sourceChanged[0].reason).toEqual({ kind: "clock_times_changed" });
    expect(report.unchanged).toHaveLength(0);
  });

  it("行 4d：目标周被移除 → detached / week_removed", () => {
    const report = analyzeImpactPreview(input({ newWeeks: weeks("new1", [2]) }));
    expect(report.detached).toHaveLength(1);
    expect(report.detached[0].reason).toEqual({ kind: "week_removed" });
  });

  it("行 7b：新增无关课程不影响已关联讨论", () => {
    const unrelated = newEntry({
      id: "new2",
      logical_entry_id: "L2",
      course_name: "大学英语",
    });
    const report = analyzeImpactPreview(
      input({
        newEntries: [newEntry(), unrelated],
        newWeeks: [...weeks("new1", [1, 2]), ...weeks("new2", [1, 2])],
      }),
    );
    expect(report.unchanged).toHaveLength(1);
    expect(report.detached).toHaveLength(0);
  });

  it("非法讨论日期 + 有映射 → 歧义（不能安全定位日期）", () => {
    const report = analyzeImpactPreview(
      input({ discussions: [discussion({ entry_date: "not-a-date" })] }),
    );
    expect(report.ambiguousMappings).toHaveLength(1);
    expect(blocksAutoPublish(report)).toBe(true);
  });
});

describe("影响计数与文案", () => {
  it("impactCounts 汇总四类", () => {
    const counts = impactCounts(analyzeImpactPreview(input()));
    expect(counts).toEqual({
      unchanged: 1,
      sourceChanged: 0,
      detached: 0,
      ambiguousMappings: 0,
      total: 1,
    });
  });

  it("describeImpactReason 覆盖七种原因", () => {
    expect(describeImpactReason({ kind: "no_change" })).toBe("未变化");
    expect(
      describeImpactReason({ kind: "source_field_changed", fields: ["course_name", "slot_no"] }),
    ).toContain("课程名");
    expect(describeImpactReason({ kind: "clock_times_changed" })).toBe("作息钟点变化");
    expect(describeImpactReason({ kind: "moved_to_other_date" })).toBe("移动到其他日期");
    expect(describeImpactReason({ kind: "entry_deleted" })).toContain("删除");
    expect(describeImpactReason({ kind: "week_removed" })).toBe("教学周被移除");
    expect(describeImpactReason({ kind: "ambiguous_mapping" })).toContain("映射不确定");
  });

  it("discussionEntryTitle 从旧条目取课程名", () => {
    expect(discussionEntryTitle(discussion(), [{ ...oldEntry(), weeks: [] }])).toBe("高等数学");
    expect(discussionEntryTitle(discussion({ logical_entry_id: "x" }), [])).toBe("x");
  });
});

describe("映射候选 proposeEntryMappings", () => {
  it("同 logical_entry_id 直接映射 confidence=1", () => {
    const mappings = proposeEntryMappings([oldEntry()], [newEntry()]);
    expect(mappings).toEqual([
      {
        oldLogicalEntryId: "L1",
        newLogicalEntryId: "L1",
        confidence: 1,
        ambiguous: false,
      },
    ]);
  });

  it("不同逻辑身份但字段完全相同 → 高置信单一映射", () => {
    const mappings = proposeEntryMappings(
      [oldEntry()],
      [newEntry({ logical_entry_id: "L9", id: "new9" })],
    );
    expect(mappings).toHaveLength(1);
    expect(mappings[0]).toMatchObject({ newLogicalEntryId: "L9", ambiguous: false });
    expect(mappings[0].confidence).toBeGreaterThanOrEqual(CONFIDENT_SCORE);
  });

  it("两个同样相似的新条目 → 歧义（top-2）", () => {
    const mappings = proposeEntryMappings(
      [oldEntry()],
      [
        newEntry({ logical_entry_id: "L8", id: "new8" }),
        newEntry({ logical_entry_id: "L9", id: "new9" }),
      ],
    );
    expect(mappings).toHaveLength(2);
    expect(mappings.every((m) => m.ambiguous)).toBe(true);
  });

  it("证据不足不产出候选", () => {
    const mappings = proposeEntryMappings(
      [oldEntry()],
      [
        newEntry({
          logical_entry_id: "L9",
          id: "new9",
          course_name: "体育",
          weekday: 2,
          start_slot_no: 1,
          end_slot_no: 1,
        }),
      ],
    );
    expect(mappings).toEqual([]);
  });

  it("已消费的新条目不会重复映射", () => {
    const shared = newEntry({ id: "new1" });
    const mappings = proposeEntryMappings(
      [oldEntry(), oldEntry({ id: "old2", logical_entry_id: "L2" })],
      [shared],
    );
    expect(mappings[0].newLogicalEntryId).toBe("L1");
    expect(mappings).toHaveLength(1);
  });

  it("评分与 IoU 边界", () => {
    expect(slotIou(1, 2, 1, 2)).toBe(1);
    expect(slotIou(1, 2, 3, 4)).toBe(0);
    expect(slotIou(1, 2, 2, 3)).toBeCloseTo(1 / 3);
    expect(nameSimilarity("高等数学", "高等数学")).toBe(1);
    expect(nameSimilarity("", "数学")).toBe(0);
    expect(pairScore(oldEntry(), newEntry())).toBeCloseTo(1);
    expect(CONFIDENT_MARGIN).toBe(0.15);
    expect(WEAK_SCORE).toBe(0.35);
  });
});

describe("外部发布输入 → 影响分析（proposeContractMappings / buildImpactPreviewInput）", () => {
  const incomingBase = {
    weekday: 1,
    start_slot_no: 1,
    end_slot_no: 2,
    course_name: "高等数学",
    teacher: "张老师",
    location: "A101",
    weeks: [1, 2],
  };

  it("一对一映射：同课程未变、同名课程移日仍能确认延续", () => {
    const mappings = proposeContractMappings(
      [
        oldEntry(),
        oldEntry({
          id: "old2",
          logical_entry_id: "L2",
          weekday: 2,
          course_name: "大学化学",
        }),
      ],
      [
        incomingBase,
        { ...incomingBase, weekday: 3, course_name: "大学化学", teacher: "李老师" },
      ],
    );
    expect(mappings).toHaveLength(2);
    expect(mappings[0]).toEqual({
      oldLogicalEntryId: "L1",
      newLogicalEntryId: incomingEntryId(0),
      confidence: 1,
      ambiguous: false,
    });
    expect(mappings[1]?.oldLogicalEntryId).toBe("L2");
    expect(mappings[1]?.newLogicalEntryId).toBe(incomingEntryId(1));
    expect(mappings[1]?.ambiguous).toBe(false);
  });

  it("重复条目同分竞争 → 只给歧义候选，不自动选择", () => {
    const mappings = proposeContractMappings([oldEntry()], [incomingBase, incomingBase]);
    expect(mappings.length).toBeGreaterThan(0);
    expect(mappings.every((m) => m.ambiguous)).toBe(true);
  });

  it("无相似证据 → 不产出候选（视为未延续）", () => {
    const mappings = proposeContractMappings(
      [oldEntry()],
      [{ ...incomingBase, weekday: 5, start_slot_no: 5, end_slot_no: 6, course_name: "体育" }],
    );
    expect(mappings).toHaveLength(0);
  });

  it("buildImpactPreviewInput 组装临时身份与教学周", () => {
    const preview = buildImpactPreviewInput(
      {
        termStartDate: TERM_START,
        entries: [oldEntry()],
        weeks: weeks("old1", [1, 2]),
        discussions: [discussion()],
        slots: oldSlots,
      },
      [incomingBase],
      { draftScheduleId: "draft-9" },
    );
    expect(preview.newEntries[0]?.logical_entry_id).toBe(incomingEntryId(0));
    expect(preview.newEntries[0]?.schedule_id).toBe("draft-9");
    expect(preview.newWeeks).toEqual(weeks(incomingEntryId(0), [1, 2]));
    expect(preview.mappings).toHaveLength(1);
    const report = analyzeImpactPreview(preview);
    expect(report.unchanged).toHaveLength(1);
    expect(report.ambiguousMappings).toHaveLength(0);
  });
});
