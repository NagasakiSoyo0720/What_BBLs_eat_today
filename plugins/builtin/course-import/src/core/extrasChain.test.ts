// 导入侧 extras 全链路守恒（U2.4）：FieldRow → DraftEntry → PublishEntry。
// schedule-view 归一化那一跳是已知断链点，由 U3.1 修复（见 ui/data.test.ts 的预期红）。
import { describe, expect, it } from "vitest";

import { createDraft } from "./draft";
import { toPublishEntries } from "./publish";
import type { FieldRow } from "./types";

const extras = { classGroup: "软工2201", campus: "主校区" };

const row: FieldRow = {
  lineNo: 1,
  rawText: "周一 第1-2节 编译原理 孙立群 教三-201 1-16周",
  weekday: 1,
  startSlotNo: 1,
  endSlotNo: 2,
  courseName: "编译原理",
  teacher: "孙立群",
  location: "教三-201",
  weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
  weeksSpecified: true,
  confidence: 0.95,
  lowConfidenceFields: [],
  warnings: [],
  extras,
};

describe("extras 透传（导入侧）", () => {
  it("FieldRow → DraftEntry：字段一个不少", () => {
    const draft = createDraft([row]);
    expect(draft.entries[0].extras).toEqual(extras);
  });

  it("DraftEntry → PublishEntry：序列化为 JSON 文本且键值守恒", () => {
    const draft = createDraft([row]);
    const published = toPublishEntries(draft.entries);
    expect(published[0].extras).toBeTruthy();
    expect(JSON.parse(published[0].extras ?? "{}")).toEqual(extras);
  });

  it("复核态不冒充持久化字段：conflict 走 review_ 前缀，confidence 明示", () => {
    const draft = createDraft([row]);
    const published = toPublishEntries([{ ...draft.entries[0], conflict: true }]);
    expect(published[0].review_conflict).toBe(true);
    expect(published[0].confidence).toBe(0.95);
    expect(published[0].extras ?? "").not.toContain("review_conflict");
  });
});
