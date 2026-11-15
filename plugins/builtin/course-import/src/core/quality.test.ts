import { describe, expect, it } from "vitest";
import type { DraftEntry, UnmappedLine } from "./types";
import {
  dedupe,
  entryDuplicateKey,
  findDuplicateGroups,
  findOverlaps,
  missingConfigSlots,
  qualityChecks,
} from "./quality";
import { markConflicts } from "./draft";

function entry(overrides: Partial<DraftEntry> = {}): DraftEntry {
  return {
    id: "e1",
    weekday: 1,
    startSlotNo: 1,
    endSlotNo: 2,
    courseName: "高等数学",
    teacher: "张三",
    location: "教A101",
    weeks: [1, 2, 3],
    confidence: 0.95,
    lowConfidenceFields: [],
    rawText: "周一 第1-2节 高等数学 张三 教A101 1-3周",
    source: "parsed",
    conflict: false,
    ...overrides,
  };
}

describe("qualityChecks", () => {
  it("空草稿阻止确认，不产生空课表", () => {
    const report = qualityChecks([]);
    expect(report.canConfirm).toBe(false);
    expect(report.issues[0].code).toBe("NO_ENTRIES");
  });

  it("完整条目通过", () => {
    const report = qualityChecks([entry()]);
    expect(report.canConfirm).toBe(true);
    expect(report.issues).toEqual([]);
  });

  it("未知星期 / 缺失周次 / 缺失课程名分别列为 error", () => {
    const report = qualityChecks([
      entry({ weekday: null }),
      entry({ id: "e2", weeks: [] }),
      entry({ id: "e3", courseName: "  " }),
    ]);
    const codes = report.issues.map((i) => i.code);
    expect(codes).toContain("UNKNOWN_WEEKDAY");
    expect(codes).toContain("MISSING_WEEKS");
    expect(codes).toContain("MISSING_COURSE");
    expect(report.canConfirm).toBe(false);
    expect(report.blockers.length).toBeGreaterThanOrEqual(3);
  });

  it("节次区间无效", () => {
    const report = qualityChecks([entry({ startSlotNo: 5, endSlotNo: 2 })]);
    const issue = report.issues.find((i) => i.code === "INVALID_SLOT_RANGE");
    expect(issue?.severity).toBe("error");
  });

  it("绑定时间配置缺少节次时阻止确认（服务器会以 400 拒绝）", () => {
    const report = qualityChecks([entry({ endSlotNo: 4 })], {
      knownSlots: [
        { weekday: 1, slot_no: 1, start_time: "08:00", end_time: "08:45" },
        { weekday: 1, slot_no: 2, start_time: "08:55", end_time: "09:40" },
      ],
    });
    const issue = report.issues.find((i) => i.code === "UNKNOWN_SLOT");
    expect(issue?.severity).toBe("error");
    expect(issue?.message).toContain("3, 4");
    expect(report.canConfirm).toBe(false);
  });

  it("周次超出学期总周数警告", () => {
    const report = qualityChecks([entry({ weeks: [1, 20] })], { totalWeeks: 16 });
    const issue = report.issues.find((i) => i.code === "WEEK_OUT_OF_RANGE");
    expect(issue?.severity).toBe("warning");
    expect(issue?.message).toContain("20");
  });

  it("精确重复被识别并阻止确认", () => {
    const a = entry();
    const b = entry({ id: "e2", rawText: "同一课程另一行" });
    const report = qualityChecks([a, b]);
    expect(report.canConfirm).toBe(false);
    expect(report.duplicateGroups).toEqual([["e1", "e2"]]);
    expect(report.issues.some((i) => i.code === "DUPLICATE" && i.severity === "error")).toBe(true);
  });

  it("教师/地点不同不算精确重复", () => {
    const report = qualityChecks([entry(), entry({ id: "e2", teacher: "李四" })]);
    expect(report.duplicateGroups).toEqual([]);
  });

  it("个人课程重叠产生警告并要求确认，但不阻止", () => {
    const a = entry();
    const b = entry({ id: "e2", courseName: "大学物理", startSlotNo: 2, endSlotNo: 3 });
    const report = qualityChecks([a, b]);
    expect(report.overlapPairs).toEqual([{ a: "e1", b: "e2" }]);
    expect(report.canConfirm).toBe(true);
    const issue = report.issues.find((i) => i.code === "OVERLAP");
    expect(issue?.severity).toBe("warning");
    expect(issue?.message).toContain("重叠");
  });

  it("周次无交集不算重叠", () => {
    const a = entry({ weeks: [1] });
    const b = entry({ id: "e2", courseName: "大学物理", startSlotNo: 2, endSlotNo: 3, weeks: [2] });
    expect(qualityChecks([a, b]).overlapPairs).toEqual([]);
  });

  it("低置信度字段全部列出", () => {
    const report = qualityChecks([
      entry({ confidence: 0.55, lowConfidenceFields: ["weeks", "teacher"] }),
    ]);
    const issue = report.issues.find((i) => i.code === "LOW_CONFIDENCE_FIELD");
    expect(issue?.message).toContain("weeks");
    expect(issue?.message).toContain("teacher");
    expect(report.lowConfidenceEntryIds).toEqual(["e1"]);
  });

  it("未映射行逐行列出", () => {
    const unmapped: UnmappedLine[] = [
      { lineNo: 1, rawText: "页眉文字", reason: "未识别为课程行" },
      { lineNo: 9, rawText: "第3-4节 高数", reason: "缺少星期信息" },
    ];
    const report = qualityChecks([entry()], { unmapped });
    const issues = report.issues.filter((i) => i.code === "UNMAPPED_LINE");
    expect(issues).toHaveLength(2);
    expect(issues[0].lineRefs).toEqual([1]);
    expect(issues[1].message).toContain("第3-4节 高数");
    expect(report.canConfirm).toBe(true);
    expect(report.unmapped).toHaveLength(2);
  });
});

describe("duplicate helpers", () => {
  it("重复键忽略大小写与空格", () => {
    const a = entry({ courseName: "Math", weeks: [3, 1] });
    const b = entry({ courseName: " math ", weeks: [1, 3] });
    expect(entryDuplicateKey(a)).toBe(entryDuplicateKey(b));
  });

  it("findDuplicateGroups 只返回重复组", () => {
    const groups = findDuplicateGroups([
      entry(),
      entry({ id: "e2" }),
      entry({ id: "e3", courseName: "物理" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].map((e) => e.id)).toEqual(["e1", "e2"]);
  });

  it("dedupe 每组保留第一条并返回移除项", () => {
    const result = dedupe([entry(), entry({ id: "e2" }), entry({ id: "e3", courseName: "物理" })]);
    expect(result.entries.map((e) => e.id)).toEqual(["e1", "e3"]);
    expect(result.removed.map((e) => e.id)).toEqual(["e2"]);
  });

  it("findOverlaps 返回共同周次", () => {
    const pairs = findOverlaps([
      entry({ weeks: [1, 2, 3] }),
      entry({ id: "e2", courseName: "物理", startSlotNo: 2, endSlotNo: 4, weeks: [3, 4] }),
    ]);
    expect(pairs[0].sharedWeeks).toEqual([3]);
  });
});

describe("markConflicts", () => {
  it("对重叠双方置冲突标记，空数组清除", () => {
    const flagged = markConflicts([entry(), entry({ id: "e2" })], [{ a: "e1", b: "e2" }]);
    expect(flagged.map((e) => e.conflict)).toEqual([true, true]);
    expect(markConflicts(flagged, []).every((e) => !e.conflict)).toBe(true);
  });
});

describe("missingConfigSlots", () => {
  const slots = [
    { weekday: 1, slot_no: 1 },
    { weekday: 1, slot_no: 2 },
    { weekday: 3, slot_no: 5 },
  ];

  it("只报作息没定义的节次", () => {
    expect(missingConfigSlots(slots, { weekday: 1, startSlotNo: 1, endSlotNo: 3 })).toEqual([3]);
    expect(missingConfigSlots(slots, { weekday: 3, startSlotNo: 4, endSlotNo: 6 })).toEqual([4, 6]);
  });

  it("缺星期/节次时返回空数组，不误报", () => {
    expect(missingConfigSlots(slots, { weekday: null, startSlotNo: 1, endSlotNo: 2 })).toEqual([]);
    expect(missingConfigSlots(slots, { weekday: 1, startSlotNo: null, endSlotNo: 2 })).toEqual([]);
  });
});
