// U5.7（redesign v4）：生命周期静态与桥接证据（Node 层）。
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("onSync 桥接（§4.6 / 17.7）", () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("无 Tauri 时返回 noop 退订函数（不是 void）", async () => {
    (globalThis as { window?: unknown }).window = {};
    const { host } = await import("../../../../../frontend/src/host");
    const unsubscribe = await host.onSync(() => {});
    expect(typeof unsubscribe).toBe("function");
    expect(() => unsubscribe()).not.toThrow();
  });

  it("Tauri listen 的异步退订函数被原样交还", async () => {
    const inner = vi.fn();
    const listen = vi.fn(async (_name: string, _cb: (e: { payload: unknown }) => void) => inner);
    (globalThis as { window?: unknown }).window = {
      __TAURI__: { core: { invoke: async () => null }, event: { listen } },
    };
    const { host } = await import("../../../../../frontend/src/host");
    const seen: string[][] = [];
    const unsubscribe = await host.onSync((entities) => seen.push(entities));
    listen.mock.calls[0]?.[1]({ payload: ["schedules"] });
    expect(seen).toEqual([["schedules"]]);
    unsubscribe();
    expect(inner).toHaveBeenCalledTimes(1);
  });
});

describe("路由 Promise 与 dispose 纪律（源码断言）", () => {
  const pageSource = readFileSync(new URL("./schedule-page.ts", import.meta.url), "utf8");
  const indexSource = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
  const hostSource = readFileSync(new URL("../../../../../frontend/src/host.ts", import.meta.url), "utf8");

  it("路由回调把页面 Promise 交还，不再 void render*", () => {
    expect(indexSource).not.toMatch(/void\s+render/);
    expect(indexSource).toContain("renderSchedulePage(ctx, root, params.rest");
    expect(indexSource).toContain("disposeSchedulePage()");
  });

  it("页面持有 disposed 守卫、cleanups 与退订", () => {
    expect(pageSource).toContain("let disposed = false");
    expect(pageSource).toContain("if (disposed) return");
    expect(pageSource).toContain("const cleanups");
    expect(pageSource).toContain("unsubscribe?.()");
  });

  it("历史学期路由从 params.rest 解析，仅恢复学期", () => {
    expect(pageSource).toContain("termFromRest");
    expect(pageSource).toContain("routeTerm");
  });

  it("host.onSync 契约为 Promise<Unsubscribe> 且实际桥接 listen", () => {
    expect(hostSource).toContain("async onSync(");
    expect(hostSource).toContain("Promise<Unsubscribe>");
    expect(hostSource).not.toMatch(/void\s+t\.event\.listen/);
  });
});
