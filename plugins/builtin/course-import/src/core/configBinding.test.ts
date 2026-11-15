// U2.6：不默认绑定第一份作息、不静默解绑（B7/B8 反向测试）。
import { describe, expect, it } from "vitest";

import { describeCoverageChoices, resolveSelectedConfigId } from "./configBinding";

const configs = [
  { id: "cfg-a", name: "默认作息 A" },
  { id: "cfg-b", name: "晚间作息 B" },
];

describe("作息绑定决策（§6.3 / ADR-14）", () => {
  it("没选过配置时保持 null，不默认绑定第一份", () => {
    expect(resolveSelectedConfigId(configs, null)).toBeNull();
    expect(resolveSelectedConfigId(configs, "")).toBeNull();
    expect(resolveSelectedConfigId([], null)).toBeNull();
  });

  it("沿用用户显式选择；配置已不存在时回到 null，不擅自换一份", () => {
    expect(resolveSelectedConfigId(configs, "cfg-b")).toBe("cfg-b");
    expect(resolveSelectedConfigId(configs, "cfg-deleted")).toBeNull();
  });

  it("节次超出覆盖面：只给两条明确路径，明示不自动解绑", () => {
    const text = describeCoverageChoices(["周一第9节", "周一第10节"], "默认作息 A");
    expect(text).toContain("不关联作息");
    expect(text).toContain("补齐");
    expect(text).toContain("不会自动解绑");
    expect(text).not.toContain("已自动改为");
  });
});
