import { describe, it, expect } from "vitest";
import { resolveEnabled, matchDisabledPluginRoute, pluginRouteAllowed } from "./registry";

function rec(pluginId: string, status: string): Record<string, unknown> {
  return { pluginId, status };
}

describe("resolveEnabled（§6/§4.6 内置插件启用判定）", () => {
  it("查询失败（null）默认启用，避免启动后全空", () => {
    expect(resolveEnabled("compare", null)).toBe(true);
  });

  it("无记录（开发模式/未 seed）默认启用", () => {
    expect(resolveEnabled("compare", [])).toBe(true);
  });

  it("存在 enabled 记录即启用（同 pluginId 多版本）", () => {
    expect(
      resolveEnabled("compare", [rec("compare", "disabled"), rec("compare", "enabled")]),
    ).toBe(true);
  });

  it("只有 disabled / uninstalled 记录则停用", () => {
    expect(resolveEnabled("compare", [rec("compare", "disabled")])).toBe(false);
    expect(resolveEnabled("compare", [rec("compare", "uninstalled")])).toBe(false);
  });

  it("其他 pluginId 的记录不影响判定", () => {
    expect(resolveEnabled("compare", [rec("schedule-view", "enabled")])).toBe(true);
    expect(resolveEnabled("compare", [rec("schedule-view", "disabled")])).toBe(true);
  });
});

describe("matchDisabledPluginRoute（§6 已禁用插件路由提示）", () => {
  it("命中已禁用插件的命名空间（含子路径）", () => {
    expect(matchDisabledPluginRoute("/plugins/schedule-view", ["schedule-view"])).toBe(
      "schedule-view",
    );
    expect(
      matchDisabledPluginRoute("/plugins/schedule-view/time-config", ["schedule-view"]),
    ).toBe("schedule-view");
  });

  it("未禁用、核心路由或非插件路径返回 null", () => {
    expect(matchDisabledPluginRoute("/plugins/compare", ["schedule-view"])).toBeNull();
    expect(matchDisabledPluginRoute("/home", ["schedule-view"])).toBeNull();
    expect(matchDisabledPluginRoute("/plugins", ["schedule-view"])).toBeNull();
  });
});

describe("pluginRouteAllowed（§8.2 插件命名空间）", () => {
  it("允许自身基路径与子路径、通配子路径", () => {
    expect(pluginRouteAllowed("compare", "/plugins/compare")).toBe(true);
    expect(pluginRouteAllowed("compare", "/plugins/compare/detail")).toBe(true);
    expect(pluginRouteAllowed("discussion", "/plugins/discussion/*")).toBe(true);
  });

  it("拒绝核心路由、其他插件路径与相似前缀", () => {
    expect(pluginRouteAllowed("compare", "/home")).toBe(false);
    expect(pluginRouteAllowed("compare", "/login")).toBe(false);
    expect(pluginRouteAllowed("compare", "/plugins/schedule-view")).toBe(false);
    expect(pluginRouteAllowed("compare", "/plugins/compare-plus")).toBe(false);
  });
});
