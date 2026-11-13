import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerRoute,
  setNotFound,
  setRouteErrorHandler,
  startRouter,
  type RouteErrorHandler,
} from "./router";

interface FakeNode {
  children: unknown[];
  className: string;
  replaceChildren(...nodes: unknown[]): void;
  appendChild(node: unknown): void;
  append(node: unknown): void;
  setAttribute(name: string, value: string): void;
}

function fakeNode(): FakeNode {
  const node: FakeNode = {
    children: [],
    className: "",
    replaceChildren(...nodes: unknown[]) {
      node.children = nodes;
    },
    appendChild(child: unknown) {
      node.children.push(child);
    },
    append(child: unknown) {
      node.children.push(child);
    },
    setAttribute() {},
  };
  return node;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe("router 统一错误态（CR-09）", () => {
  let handler: RouteErrorHandler | null = null;

  beforeEach(() => {
    vi.stubGlobal("window", {
      location: { hash: "#/cr09-fails" },
      addEventListener: () => {},
    });
    vi.stubGlobal("document", {
      createElement: () => fakeNode(),
    });
    handler = null;
    setRouteErrorHandler((root, error, retry) => {
      handler?.(root, error, retry);
    });
    setNotFound(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("异步 handler 失败时渲染错误态，重试可恢复", async () => {
    let attempts = 0;
    registerRoute("/cr09-fails", async () => {
      attempts += 1;
      await Promise.resolve();
      if (attempts === 1) throw new Error("sessionCurrent rejected");
    });

    const seen: { error: unknown; retry: () => void }[] = [];
    handler = (_root, error, retry) => seen.push({ error, retry });

    startRouter(fakeNode() as unknown as HTMLElement);
    await flush();

    expect(seen).toHaveLength(1);
    expect((seen[0].error as Error).message).toContain("sessionCurrent rejected");

    // 重试：同一路由再次执行，成功时不再进入错误态
    seen[0].retry();
    await flush();
    expect(attempts).toBe(2);
    expect(seen).toHaveLength(1);
  });

  it("未注册路由走 notFound，不进入错误态", async () => {
    let notFoundCalls = 0;
    setNotFound(() => {
      notFoundCalls += 1;
    });
    const seen: unknown[] = [];
    handler = (_root, error) => seen.push(error);

    vi.stubGlobal("window", { location: { hash: "#/cr09-missing" }, addEventListener: () => {} });
    startRouter(fakeNode() as unknown as HTMLElement);
    await flush();

    expect(notFoundCalls).toBe(1);
    expect(seen).toHaveLength(0);
  });
});
