// ADR-17 17.3 RenderModel 验收（U0 先红，U3.3 转绿）。
// Node 层只断言纯对象/JSON；不操作真实 DOM。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildSchedulePageViewModel, type ScheduleViewState } from "./viewmodel";
import { toRenderModel } from "./render-model";
import type { DomainData } from "./decoder";

const dir = new URL("../../../../../fixtures/ui-contract/", import.meta.url);

type Json = Record<string, any>;

function load(name: string): Json {
  return JSON.parse(readFileSync(new URL(name, dir), "utf8")) as Json;
}

function buildVm(fx: Json, viewStatePatch?: Json) {
  const input = fx.input as Json;
  return buildSchedulePageViewModel(
    input.domain as DomainData,
    input.now as string,
    { ...(input.viewState as ScheduleViewState), ...(viewStatePatch ?? {}) },
    input.routeRestore,
  );
}

function collectKeys(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, into);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      into.add(key);
      collectKeys(child, into);
    }
  }
}

describe("render-model（ADR-17 17.3）", () => {
  it("week 黄金夹具逐字段一致", () => {
    const fx = load("render-model-week.json");
    const vmFx = load(fx.input.vmFixture as string);
    const rm = toRenderModel(buildVm(vmFx));
    expect(rm).toEqual(fx.expected);
  });

  it("RenderModel 键结构不含 entry 或完整业务实体字段", () => {
    const vmFx = load("viewmodel-ready-week.json");
    const rm = toRenderModel(buildVm(vmFx));
    const keys = new Set<string>();
    collectKeys(rm, keys);
    for (const forbidden of [
      "entry",
      "course_name",
      "teacher",
      "location",
      "weeks",
      "extras",
      "confidence",
      "logical_entry_id",
    ]) {
      expect(keys.has(forbidden)).toBe(false);
    }
  });

  it("只构建 render.form 指向的当前形态", () => {
    const vmFx = load("viewmodel-ready-week.json");
    const wide = toRenderModel(buildVm(vmFx));
    expect(wide.form).toBe("week");
    expect(wide.body?.form).toBe("week");

    const narrow = toRenderModel(buildVm(vmFx, { logicalWidthPx: 767 }));
    expect(narrow.form).toBe("mobile");
    expect(narrow.body?.form).toBe("mobile");

    const explicitList = toRenderModel(buildVm(vmFx, { logicalWidthPx: 1200, preferredForm: "list" }));
    expect(explicitList.form).toBe("list");
    expect(explicitList.body?.form).toBe("list");
  });

  it("无作息且宽窗：形态为 slot，且只产出节次表模型", () => {
    const vmFx = load("viewmodel-ready-week.json");
    const input = vmFx.input as Json;
    const domain = {
      ...(input.domain as Json),
      schedules: [{ ...(input.domain.schedules[0] as Json), time_config_id: null }],
      configs: [],
      slots: [],
    } as unknown as DomainData;
    const vm = buildSchedulePageViewModel(
      domain,
      input.now as string,
      input.viewState as ScheduleViewState,
      input.routeRestore,
    );
    const rm = toRenderModel(vm);
    expect(rm.form).toBe("slot");
    expect(rm.body?.form).toBe("slot");
  });
});
