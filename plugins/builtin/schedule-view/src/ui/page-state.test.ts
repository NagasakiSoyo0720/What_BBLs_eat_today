// U5.8：作息编辑器脏检查（Node 层）。旧的 reducer / 缩放 / 形态测试随四形态一起退役，
// 对应规则改由 presentation/state、geometry、view 的新测试覆盖。
import { describe, expect, it } from "vitest";

import { isConfigDraftDirty } from "./page-state";

describe("作息编辑器的脏检查", () => {
  it("名称变化即脏", () => {
    expect(
      isConfigDraftDirty(
        { name: "新学期", slots: [{ slot_no: 1, start_time: "08:00" }] },
        { name: "旧学期", slots: [{ slot_no: 1, start_time: "08:00" }] },
      ),
    ).toBe(true);
  });

  it("节次内容相同但行序不同不算脏", () => {
    expect(
      isConfigDraftDirty(
        { name: "同一份", slots: [{ slot_no: 2 }, { slot_no: 1 }] },
        { name: "同一份", slots: [{ slot_no: 1 }, { slot_no: 2 }] },
      ),
    ).toBe(false);
  });

  it("节次时刻变化算脏", () => {
    expect(
      isConfigDraftDirty(
        { name: "同一份", slots: [{ slot_no: 1, start_time: "08:10" }] },
        { name: "同一份", slots: [{ slot_no: 1, start_time: "08:00" }] },
      ),
    ).toBe(true);
  });
});
