// U4.1/U4.5：三层 token 与消费核对（ADR-17 17.6 / D11）。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { PLUGIN_CSS } from "./styles";

const REQUIRED = [
  "--sv-card-radius",
  "--sv-card-padding",
  "--sv-card-bg",
  "--sv-card-border",
  "--sv-card-shadow",
  "--sv-card-title-size",
  "--sv-card-gap",
  "--sv-cell-padding",
  "--sv-cell-border",
  "--sv-toolbar-bg",
  "--sv-toolbar-gap",
  "--sv-toolbar-radius",
  "--sv-notice-radius",
  "--sv-notice-padding",
  "--sv-grid-header-height",
  "--sv-hour-height",
  "--sv-slot-radius",
  "--sv-mobile-card-gap",
  "--sv-list-item-padding",
  "--sv-picker-radius",
];

describe("component tokens（ADR-17 17.6）", () => {
  const css = readFileSync(new URL("../../../../../frontend/src/tokens.css", import.meta.url), "utf8");

  it("三层结构与 component 段真实存在（注释与实现一致）", () => {
    expect(css).toContain("primitive");
    expect(css).toContain("semantic");
    expect(css).toContain("component（第三层");
  });

  it("--sv-* 全部定义且被组件样式消费", () => {
    for (const token of REQUIRED) {
      expect(css).toContain(`${token}:`);
      expect(PLUGIN_CSS, `${token} must be consumed`).toContain(`var(${token})`);
    }
  });

  it("插件样式不自造色板/字号阶梯：组件样式中的色值只能来自 token", () => {
    // 允许 inherit/transparent/none；其余十六进制或 rgb 字面量一律视为自造色。
    const suspicious = [...PLUGIN_CSS.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g)].map((m) => m[0]);
    expect(suspicious).toEqual([]);
  });
});
