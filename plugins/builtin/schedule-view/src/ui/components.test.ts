// U4.3：十组件只消费 RenderModel，data-sv-* 与 actionId 全部来自契约表。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { buildSchedulePageViewModel, type ScheduleViewState } from "./viewmodel";
import { toRenderModel } from "./render-model";
import { renderSurface, renderInstancePicker } from "./components";
import type { DomainData } from "./decoder";

const contractDir = new URL("../../../../../fixtures/ui-contract/", import.meta.url);
type Json = Record<string, any>;

function load(name: string): Json {
  return JSON.parse(readFileSync(new URL(name, contractDir), "utf8")) as Json;
}

function deepMerge<T>(base: T, patch: unknown): T {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch as T;
  const out: Json = { ...(base as Json) };
  for (const [key, value] of Object.entries(patch as Json)) out[key] = deepMerge(out[key], value);
  return out as T;
}

const base = load("viewmodel-ready-week.json");

function model(viewStatePatch: Json = {}, inputPatch?: Json) {
  const input = inputPatch ? deepMerge(base.input, inputPatch) : base.input;
  const vm = buildSchedulePageViewModel(
    input.domain as DomainData,
    input.now as string,
    { ...(input.viewState as ScheduleViewState), ...viewStatePatch },
    input.routeRestore,
  );
  return toRenderModel(vm);
}

const dataSv = load("data-sv.json");
const componentValues: string[] = dataSv.attributes["data-sv-component"].values;
const actionValues: string[] = dataSv.attributes["data-sv-action"].values;
const slotValues: string[] = dataSv.attributes["data-sv-slot"].values;

function allHtml(): string {
  const ready = renderSurface(model());
  const empty = renderSurface(model({ weekNo: 5 }));
  const failed = renderSurface(
    model({}, { domain: { schedules: [], decodeFailures: [{ path: "schedules[0].total_weeks", code: "missing_field", expected: "integer 1..60", received: "x" }] } }),
  );
  const picker = renderInstancePicker({
    title: "选择上课周次",
    options: [{ logicalEntryId: "le-1", weekNo: 5, label: "第 5 周", dateLabel: "10-05" }],
  });
  return [ready, empty, failed].map((s) => s.status + s.notice + s.body + s.picker).join("") + picker;
}

describe("组件层（ADR-17 17.5/17.6）", () => {
  it("ready 周表：工具栏/元信息/课程卡齐备且无实体字段", () => {
    const surface = renderSurface(model());
    expect(surface.status).toBe("");
    expect(surface.body).toContain('data-sv-component="week-grid"');
    expect(surface.body).toContain('data-sv-component="entry-card"');
    for (const id of [
      "schedule.week.prev",
      "schedule.week.next",
      "schedule.week.today",
      "schedule.view.form",
      "zoom.in",
      "zoom.out",
      "zoom.reset",
      "refresh",
      "open-discussion",
    ]) {
      expect(surface.body).toContain(`data-sv-action="${id}"`);
    }
    expect(surface.body).toContain("编译原理");
    expect(surface.body).toContain("08:00–09:30");
    expect(surface.body).not.toContain("course_name");
    expect(surface.body).not.toContain("logical_entry_id");
  });

  it("窄窗只渲染 mobile 卡片，不产出隐藏的周表", () => {
    const surface = renderSurface(model({ logicalWidthPx: 767 }));
    expect(surface.body).toContain('data-sv-component="mobile-card-list"');
    expect(surface.body).not.toContain('data-sv-component="week-grid"');
  });

  it("三种形态的课程入口都带 data-sv-entry：点击能定位到逻辑条目", () => {
    const week = renderSurface(model());
    const mobile = renderSurface(model({ logicalWidthPx: 767 }));
    const list = renderSurface(model({ preferredForm: "list" }));
    for (const surface of [week, mobile, list]) {
      expect(surface.body).toMatch(/data-sv-entry="[^"]+"/);
    }
  });

  it("显式 list 形态渲染等价列表", () => {
    const surface = renderSurface(model({ preferredForm: "list" }));
    expect(surface.body).toContain('data-sv-component="equivalence-list"');
  });

  it("空周：status 槽给空态与入口，body 不渲染课程卡", () => {
    const surface = renderSurface(model({ weekNo: 5 }));
    expect(surface.status).toContain('data-sv-component="state-slot"');
    expect(surface.status).toContain("本周没有课程");
    expect(surface.body).not.toContain("entry-card");
  });

  it("整批失败：status 槽 load-error，notice 用 assertive，received 不出现", () => {
    const surface = renderSurface(
      model({}, {
        domain: {
          schedules: [],
          decodeFailures: [
            { path: "schedules[0].total_weeks", code: "missing_field", expected: "integer 1..60", received: "<script>alert(1)</script>" },
          ],
        },
      }),
    );
    expect(surface.status).toContain("课表加载失败");
    expect(surface.notice).toContain('aria-live="assertive"');
    expect(surface.notice + surface.status + surface.body).not.toContain("<script>");
  });

  it("InstancePicker 上送 schedule.pick.instance，不静默选周", () => {
    const picker = renderInstancePicker({
      title: "选择上课周次",
      options: [
        { logicalEntryId: "le-1", weekNo: 3, label: "第 3 周", dateLabel: "09-21" },
        { logicalEntryId: "le-1", weekNo: 4, label: "第 4 周", dateLabel: "09-28" },
      ],
    });
    expect(picker).toContain('data-sv-component="instance-picker"');
    expect((picker.match(/data-sv-action="schedule\.pick\.instance"/g) ?? []).length).toBe(2);
    expect(picker).toContain('data-sv-week="4"');
  });

  it("所有 data-sv-* 取值都在契约表白名单内", () => {
    const html = allHtml();
    for (const m of html.matchAll(/data-sv-component="([^"]+)"/g)) {
      expect(componentValues).toContain(m[1]);
    }
    for (const m of html.matchAll(/data-sv-action="([^"]+)"/g)) {
      expect(actionValues).toContain(m[1]);
    }
    for (const m of html.matchAll(/data-sv-slot="([^"]+)"/g)) {
      expect(slotValues).toContain(m[1]);
    }
  });

  it("组件源码不读 Host/实体/路由", () => {
    const dir = new URL("./components/", import.meta.url);
    for (const file of [
      "schedule-toolbar.ts",
      "schedule-meta-bar.ts",
      "week-grid.ts",
      "entry-card.ts",
      "slot-grid.ts",
      "mobile-card-list.ts",
      "equivalence-list.ts",
      "notice-stack.ts",
      "state-slot.ts",
      "instance-picker.ts",
      "index.ts",
    ]) {
      const source = readFileSync(new URL(file, dir), "utf8");
      for (const forbidden of [/\bhost\./, /\.entry\b/, /ctx\.navigate/, /data\.query/]) {
        expect(forbidden.test(source), `${file} matches ${forbidden}`).toBe(false);
      }
    }
  });
});
