// U4.4：四态显式命名 slot（ADR-17 17.5 / D10 的纯决策半边）。
import { describe, expect, it } from "vitest";

import { isStateSlots, slotForState, type StateSlots } from "./ui/states";

describe("四态命名 slot", () => {
  it("显式 slot 对象只写 status 槽", () => {
    const slots = { status: {}, notice: {}, body: {} } as unknown as StateSlots;
    expect(isStateSlots(slots)).toBe(true);
    expect(slotForState(slots)).toBe("status");
  });

  it("旧式单容器行为不变（保持向后兼容，迁移期不双轨破坏）", () => {
    const legacy = {} as unknown as HTMLElement;
    expect(isStateSlots(legacy)).toBe(false);
    expect(slotForState(legacy)).toBeNull();
  });
});
