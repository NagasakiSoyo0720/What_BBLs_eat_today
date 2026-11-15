// U3.4：Action dispatch 与 discussion 依赖迁移。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { discussionDeepLink, planAction } from "./actions";
import type { ScheduleActionId, UiAction } from "./viewmodel";

const dir = new URL("../../../../../fixtures/ui-contract/", import.meta.url);
const actions = JSON.parse(readFileSync(new URL("actions.json", dir), "utf8")) as {
  actions: Array<{ actionId: string; routeTemplate?: string }>;
};

function act(actionId: string, payload: Record<string, string | number | null> = {}): UiAction {
  return { actionId: actionId as ScheduleActionId, payload };
}

describe("Action dispatch（ADR-17 17.4）", () => {
  it("契约表每个 actionId 都有明确去向", () => {
    for (const item of actions.actions) {
      const plan = planAction(act(item.actionId), { scheduleId: "s-1" });
      expect(["route", "refresh", "reducer"]).toContain(plan.kind);
    }
  });

  it("nav.* 走宿主路由；refresh 只重取数据", () => {
    expect(planAction(act("nav.time-config"))).toEqual({
      kind: "route",
      path: "/plugins/schedule-view/time-config",
    });
    expect(planAction(act("nav.publish"))).toEqual({
      kind: "route",
      path: "/plugins/schedule-view/publish",
    });
    expect(planAction(act("refresh"))).toEqual({ kind: "refresh" });
  });

  it("open-discussion 按公开路由约定生成深链（编码参数）", () => {
    const plan = planAction(
      act("open-discussion", { logicalEntryId: "le 1", date: "2026-09-21" }),
      { scheduleId: "s/1" },
    );
    expect(plan).toEqual({
      kind: "route",
      path: "/plugins/discussion/s/s%2F1/e/le%201/d/2026-09-21",
    });
    expect(discussionDeepLink({ scheduleId: "s", logicalEntryId: "l", entryDate: "2026-01-01" })).toBe(
      "/plugins/discussion/s/s/e/l/d/2026-01-01",
    );
  });

  it("缺 scheduleId / 参数时不瞎猜，交回 reducer", () => {
    expect(planAction(act("open-discussion", { logicalEntryId: "le-1", date: "2026-09-21" }))).toEqual({
      kind: "reducer",
    });
  });

  it("schedule-page 不再 import discussion 内部模块", () => {
    const source = readFileSync(new URL("./schedule-page.ts", import.meta.url), "utf8");
    expect(source).not.toContain("discussion/src/core/route");
    expect(source).not.toContain("buildDiscussionRoute");
  });
});
