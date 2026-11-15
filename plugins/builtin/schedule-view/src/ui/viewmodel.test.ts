// ADR-17 17.3 PageViewModel 验收（U0 先红，U3.2 转绿）。
// Node 层只断言纯对象；时间、宽度、偏好、路由恢复全部显式注入。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildSchedulePageViewModel,
  deriveCurrentWeek,
  formatLocalIso,
  selectRenderForm,
  type ScheduleViewState,
} from "./viewmodel";
import type { DomainData } from "./decoder";

const dir = new URL("../../../../../fixtures/ui-contract/", import.meta.url);

// 夹具是纯数据；测试侧用宽松类型读取，避免把 JSON 结构复制成第二套类型定义。
type Json = Record<string, any>;

function load(name: string): Json {
  return JSON.parse(readFileSync(new URL(name, dir), "utf8")) as Json;
}

function deepMerge<T>(base: T, patch: unknown): T {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch as T;
  const out: Json = { ...(base as Json) };
  for (const [key, value] of Object.entries(patch as Json)) {
    out[key] = deepMerge(out[key], value);
  }
  return out as T;
}

/** expected 为部分匹配语义：只校验列出的路径，数组按长度与逐项子集匹配。 */
function expectSubset(actual: unknown, expected: unknown): void {
  if (expected === null || typeof expected !== "object") {
    expect(actual).toEqual(expected);
    return;
  }
  if (Array.isArray(expected)) {
    expect(Array.isArray(actual)).toBe(true);
    expect((actual as unknown[]).length).toBe(expected.length);
    expected.forEach((item, i) => expectSubset((actual as unknown[])[i], item));
    return;
  }
  expect(actual).not.toBeNull();
  expect(typeof actual).toBe("object");
  for (const [key, value] of Object.entries(expected as Json)) {
    expectSubset((actual as Json)[key], value);
  }
}

function buildFrom(fx: Json, overrides?: unknown) {
  const input = overrides ? deepMerge(fx.input, overrides) : fx.input;
  return buildSchedulePageViewModel(
    input.domain as DomainData,
    input.now as string,
    input.viewState as ScheduleViewState,
    input.routeRestore,
  );
}

describe("viewmodel（ADR-17 17.3）", () => {
  it("ready-week 黄金夹具逐字段一致", () => {
    const fx = load("viewmodel-ready-week.json");
    const vm = buildFrom(fx);
    expect(vm).toEqual(fx.expected);
  });

  it("RenderPolicy：767=mobile、768/769=桌面、auto 永不产出 list", () => {
    const fx = load("viewmodel-policy.json");
    for (const c of fx.cases as Json[]) {
      expect(selectRenderForm(c.preferredForm, c.logicalWidthPx, c.hasTimeConfig)).toBe(
        c.expectedForm,
      );
    }
    expect(fx.invariants.autoNeverProducesList).toBe(true);
  });

  it("空周：phase=empty、body=null，周导航仍可用", () => {
    const cases = load("viewmodel-cases.json").cases as Json[];
    const c = cases.find((x) => x.case === "empty-week");
    expect(c).toBeDefined();
    const vm = buildFrom(load("viewmodel-ready-week.json"), c!.inputOverrides);
    expectSubset(vm, c!.expected);
  });

  it("解码失败集合：warning notice 可见且不携带 received 原文", () => {
    const cases = load("viewmodel-cases.json").cases as Json[];
    const c = cases.find((x) => x.case === "decode-warning-notice");
    expect(c).toBeDefined();
    const vm = buildFrom(load("viewmodel-ready-week.json"), c!.inputOverrides);
    expectSubset(vm, c!.expected);
    const serialized = JSON.stringify(vm);
    for (const forbidden of c!.forbiddenInRenderedOutput as string[]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("整批关键元数据失败：phase=load-error、body=null、错误三要素", () => {
    const cases = load("viewmodel-cases.json").cases as Json[];
    const c = cases.find((x) => x.case === "load-error-batch");
    expect(c).toBeDefined();
    const vm = buildFrom(load("viewmodel-ready-week.json"), c!.inputOverrides);
    expectSubset(vm, c!.expected);
    expect(JSON.stringify(vm.body)).not.toContain("entry-card");
  });

  it("全部周（weekNo=0）：聚合课程、前后周禁用、可回本周（C7）", () => {
    const vm = buildFrom(load("viewmodel-ready-week.json"), { viewState: { weekNo: 0 } });
    expect(vm.phase).toBe("ready");
    expect(vm.toolbar.weekNo).toBe(0);
    expect(vm.toolbar.canPrev).toBe(false);
    expect(vm.toolbar.canNext).toBe(false);
    expect(vm.toolbar.canToday).toBe(true);
    expect(vm.toolbar.weekFilter).toBe(0);
    expect(vm.meta.dateRangeLabel).toBe("");
    expect(vm.body?.form).toBe("week");
  });

  it("本地时间不跨日：凌晨 1:30 仍算当天，本周不落回上一周（C1）", () => {
    const local = new Date(2026, 10, 16, 1, 30, 0); // 当地时间 2026-11-16 01:30
    const iso = formatLocalIso(local);
    // 用 toISOString() 时东八区会得到 2026-11-15，这正是本条要挡住的回归。
    expect(iso.startsWith("2026-11-16T01:30:00")).toBe(true);
    expect(/[+-]\d{2}:\d{2}$/.test(iso)).toBe(true);
    expect(deriveCurrentWeek(iso, "2026-09-07")).toBe(11);
  });
});
