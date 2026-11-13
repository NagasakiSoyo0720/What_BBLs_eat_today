import { describe, expect, it } from "vitest";
import { loadDynamicPlugins, pickRegister } from "./plugin_dynamic";
import type { PluginContext } from "./registry";

function context(pluginId: string): PluginContext {
  return { pluginId } as unknown as PluginContext;
}

describe("pickRegister", () => {
  it("接受 register、default 函数与 default.register", () => {
    const a = () => {};
    expect(pickRegister({ register: a })).toBe(a);
    expect(pickRegister({ default: a })).toBe(a);
    const nested = { register: a };
    expect(pickRegister({ default: nested })).toBe(a);
    expect(pickRegister({})).toBeNull();
    expect(pickRegister(null)).toBeNull();
    expect(pickRegister("x")).toBeNull();
  });
});

describe("loadDynamicPlugins", () => {
  it("加载成功后把上下文交给插件；被拒项直接进入失败清单", async () => {
    const seen: PluginContext[] = [];
    const failures = await loadDynamicPlugins(
      {
        loadable: [
          {
            pluginId: "demo",
            version: "1.0.0",
            entry: "dist/index.js",
            code: "export function register() {}",
          },
        ],
        rejected: [{ pluginId: "broken", version: "1.0.0", error: "SHA-256 mismatch" }],
      },
      context,
      async () => ({ register: (ctx: PluginContext) => void seen.push(ctx) }),
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual(context("demo"));
    expect(failures).toEqual([{ pluginId: "broken", reason: "SHA-256 mismatch" }]);
  });

  it("导入抛错、缺少导出、register 抛错都收集为失败而不中断其他插件", async () => {
    const ids = ["throws", "no-export", "register-fails", "good"];
    const loaded: string[] = [];
    const failures = await loadDynamicPlugins(
      {
        loadable: ids.map((pluginId, i) => ({
          pluginId,
          version: "1.0.0",
          entry: "dist/index.js",
          code: String(i),
        })),
        rejected: [],
      },
      context,
      async (code: string) => {
        const pluginId = ids[Number(code)];
        if (pluginId === "throws") throw new Error("import boom");
        if (pluginId === "no-export") return {};
        return {
          register: () => {
            if (pluginId === "register-fails") throw new Error("register boom");
            loaded.push(pluginId);
          },
        };
      },
    );
    expect(loaded).toEqual(["good"]);
    expect(failures.map((f) => f.pluginId)).toEqual(["throws", "no-export", "register-fails"]);
    expect(failures[0].reason).toContain("import boom");
    expect(failures[1].reason).toContain("register(ctx)");
    expect(failures[2].reason).toContain("register boom");
  });
});
