// U4.2：mobile 断点族单一来源与允许派生点（ADR-17 17.6 / D12）。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { BP_MOBILE_PX, BP_NARROW_MAX_PX, PLUGIN_CSS } from "./styles";

describe("断点单一来源（ADR-17 17.6）", () => {
  it("BP_MOBILE_PX=768、narrow=520 是唯一常量定义", () => {
    expect(BP_MOBILE_PX).toBe(768);
    expect(BP_NARROW_MAX_PX).toBe(520);
  });

  it("样式派生点为 BP_MOBILE_PX-1=767px，且 @media 内无 var()", () => {
    expect(PLUGIN_CSS).toContain(`max-width: ${BP_MOBILE_PX - 1}px`);
    expect(PLUGIN_CSS).toContain(`max-width: ${BP_NARROW_MAX_PX}px`);
    expect(PLUGIN_CSS).not.toContain("max-width: 768px");
    const conditions = [...PLUGIN_CSS.matchAll(/@media([^{]+)\{/g)].map((m) => m[1]);
    expect(conditions.length).toBeGreaterThan(0);
    for (const condition of conditions) expect(condition).not.toContain("var(");
  });

  it("壳层 styles.css 的 mobile 派生点为 767px", () => {
    const shell = readFileSync(new URL("../../../../../frontend/src/styles.css", import.meta.url), "utf8");
    expect(shell).toContain("@media (max-width: 767px)");
    expect(shell).not.toContain("@media (max-width: 768px)");
  });
});
