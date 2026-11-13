import { describe, expect, it } from "vitest";
import {
  addEntry,
  createDraft,
  formatWeeks,
  parseWeeksInput,
  removeEntry,
  updateEntry,
} from "./draft";
import type { FieldRow } from "./types";

function row(overrides: Partial<FieldRow> = {}): FieldRow {
  return {
    lineNo: 2,
    rawText: "周一 第1-2节 高等数学 1-8周",
    weekday: 1,
    startSlotNo: 1,
    endSlotNo: 2,
    courseName: "高等数学",
    teacher: null,
    location: null,
    weeks: [1, 2, 3, 4, 5, 6, 7, 8],
    weeksSpecified: true,
    confidence: 0.85,
    lowConfidenceFields: [],
    warnings: [],
    ...overrides,
  };
}

describe("draft 模型", () => {
  it("createDraft 从映射行生成带稳定局部 id 的条目", () => {
    const draft = createDraft([row(), row({ lineNo: 3, courseName: "大学物理" })]);
    expect(draft.entries.map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(draft.seq).toBe(3);
    expect(draft.entries[0].source).toBe("parsed");
    expect(draft.entries[1].courseName).toBe("大学物理");
  });

  it("新增条目从空白开始，不伪造课程", () => {
    const draft = addEntry(createDraft([]));
    expect(draft.entries[0]).toMatchObject({
      id: "e1",
      courseName: "",
      weeks: [],
      teacher: null,
      source: "manual",
    });
    expect(draft.seq).toBe(2);
  });

  it("updateEntry 不修改原状态", () => {
    const draft = createDraft([row()]);
    const next = updateEntry(draft, "e1", {
      courseName: "线性代数",
      weeks: [2, 4],
    });
    expect(next.entries[0].courseName).toBe("线性代数");
    expect(next.entries[0].weeks).toEqual([2, 4]);
    expect(draft.entries[0].courseName).toBe("高等数学");
  });

  it("removeEntry 删除指定条目", () => {
    const draft = createDraft([row(), row({ courseName: "物理" })]);
    const next = removeEntry(draft, "e1");
    expect(next.entries.map((e) => e.id)).toEqual(["e2"]);
  });
});

describe("formatWeeks", () => {
  it("压缩连续周次", () => {
    expect(formatWeeks([1, 2, 3, 4, 5, 6, 7, 8])).toBe("1-8");
    expect(formatWeeks([1, 3, 5])).toBe("1,3,5");
    expect(formatWeeks([1, 2, 4, 5, 6])).toBe("1-2,4-6");
    expect(formatWeeks([])).toBe("");
  });
});

describe("parseWeeksInput", () => {
  it("解析区间与列表，可与“周”混用", () => {
    expect(parseWeeksInput("1-16")).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(parseWeeksInput("1-8,10-12")).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12]);
    expect(parseWeeksInput("1,3,5周")).toEqual([1, 3, 5]);
  });

  it("解析单双周", () => {
    expect(parseWeeksInput("1-8单周")).toEqual([1, 3, 5, 7]);
    expect(parseWeeksInput("1-8双周")).toEqual([2, 4, 6, 8]);
    expect(parseWeeksInput("单周", 7)).toEqual([1, 3, 5, 7]);
  });

  it("空输入与非法数字不编造周次", () => {
    expect(parseWeeksInput("")).toEqual([]);
    expect(parseWeeksInput("abc")).toEqual([]);
    expect(parseWeeksInput("0,31")).toEqual([]);
  });
});
