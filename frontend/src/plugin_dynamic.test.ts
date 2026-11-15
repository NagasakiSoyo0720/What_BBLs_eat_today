import { describe, expect, it } from "vitest";
import { loadDynamicPlugins } from "./plugin_dynamic";
import {
  MISSING_ENTRY_MESSAGE,
  activatePluginModule,
  resolvePluginEntry,
  type PluginContext,
} from "./registry";

function context(pluginId: string): PluginContext {
  return { pluginId } as unknown as PluginContext;
}

describe("resolvePluginEntry", () => {
  it("接受 register、default 函数与 default.register", () => {
    const a = () => {};
    expect(resolvePluginEntry({ register: a })).toBe(a);
    expect(resolvePluginEntry({ default: a })).toBe(a);
    const nested = { register: a };
    expect(resolvePluginEntry({ default: nested })).toBe(a);
    expect(resolvePluginEntry({})).toBeNull();
    expect(resolvePluginEntry(null)).toBeNull();
    expect(resolvePluginEntry("x")).toBeNull();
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

// §6.4 / E7：bundle（内置）与 Blob（第三方）两条路径共用同一入口校验与执行点。
describe("双路径同序执行", () => {
  function traced(events: string[]) {
    const makeContext = (pluginId: string): PluginContext => {
      events.push(`context:${pluginId}`);
      return context(pluginId);
    };
    return makeContext;
  }

  it("同一模块经两条路径产生相同调用序列（context → register）", async () => {
    const moduleOf = (events: string[]) => ({
      register: (ctx: PluginContext) => {
        events.push(`register:${ctx.pluginId}`);
      },
    });

    const bundled: string[] = [];
    await activatePluginModule("schedule-view", moduleOf(bundled), traced(bundled));

    const dynamic: string[] = [];
    await loadDynamicPlugins(
      {
        loadable: [
          { pluginId: "schedule-view", version: "3.2.0", entry: "dist/index.js", code: "" },
        ],
        rejected: [],
      },
      traced(dynamic),
      async () => moduleOf(dynamic),
    );

    expect(bundled).toEqual(["context:schedule-view", "register:schedule-view"]);
    expect(dynamic).toEqual(bundled);
  });

  it("入口缺导出时两条路径给出同一句失败原因", async () => {
    await expect(activatePluginModule("ghost", {}, context)).rejects.toThrow(
      MISSING_ENTRY_MESSAGE,
    );
    const failures = await loadDynamicPlugins(
      {
        loadable: [{ pluginId: "ghost", version: "1.0.0", entry: "dist/index.js", code: "" }],
        rejected: [],
      },
      context,
      async () => ({}),
    );
    expect(failures).toEqual([{ pluginId: "ghost", reason: MISSING_ENTRY_MESSAGE }]);
  });

  it("register 抛错时两条路径都原样冒泡同一错误", async () => {
    const boom = () => {
      throw new Error("register boom");
    };
    await expect(activatePluginModule("x", { register: boom }, context)).rejects.toThrow(
      "register boom",
    );
    const failures = await loadDynamicPlugins(
      {
        loadable: [{ pluginId: "x", version: "1.0.0", entry: "dist/index.js", code: "" }],
        rejected: [],
      },
      context,
      async () => ({ register: boom }),
    );
    expect(failures).toEqual([{ pluginId: "x", reason: "register boom" }]);
  });
});
