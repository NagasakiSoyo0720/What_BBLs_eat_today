// U5.1/U5.2/U5.3/U5.7：状态 reducer、恢复、焦点目标与代次守卫（Node 层）。
import { describe, expect, it } from "vitest";

import {
  focusSelectorFor,
  isConfigDraftDirty,
  reduceUiAction,
  restoreViewState,
  shouldWriteDom,
  ZOOM_MAX,
  ZOOM_MIN,
} from "./page-state";
import type { ScheduleViewState, UiAction } from "./viewmodel";

const base: ScheduleViewState = {
  ownerId: "u-lin",
  termName: "2026 秋",
  scheduleVersion: 2,
  weekNo: 3,
  weekday: 1,
  keyword: "",
  zoom: 1,
  preferredForm: "auto",
  logicalWidthPx: 1200,
  dataAsOfLabel: "2026-09-21 08:59",
  mobileDay: null,
  revision: 7,
};

const ctx = { currentWeek: 3, totalWeeks: 16 };
const act = (actionId: string, payload: Record<string, string | number | null> = {}): UiAction =>
  ({ actionId, payload }) as UiAction;

describe("页面状态（ADR-15 / U5）", () => {
  it("周导航边界：首周末周不出界，回本周只在非当前周生效", () => {
    expect(reduceUiAction({ ...base, weekNo: 1 }, act("schedule.week.prev"), ctx).weekNo).toBe(1);
    expect(reduceUiAction({ ...base, weekNo: 16 }, act("schedule.week.next"), ctx).weekNo).toBe(16);
    expect(reduceUiAction({ ...base, weekNo: 9 }, act("schedule.week.today"), ctx).weekNo).toBe(3);
    expect(reduceUiAction({ ...base, weekNo: 3 }, act("schedule.week.today"), ctx).weekNo).toBe(3);
  });

  it("缩放限制在 [0.8, 1.2]，reset 回 1", () => {
    let v = { ...base, zoom: ZOOM_MAX };
    v = reduceUiAction(v, act("zoom.in"), ctx);
    expect(v.zoom).toBe(ZOOM_MAX);
    v = reduceUiAction(v, act("zoom.out"), ctx);
    expect(v.zoom).toBeLessThanOrEqual(ZOOM_MAX);
    expect(reduceUiAction({ ...base, zoom: 0.8 }, act("zoom.out"), ctx).zoom).toBe(ZOOM_MIN);
    expect(reduceUiAction({ ...base, zoom: 0.9 }, act("zoom.reset"), ctx).zoom).toBe(1);
  });

  it("形态与窄窗星期由用户显式动作驱动", () => {
    expect(reduceUiAction(base, act("schedule.view.form", { form: "list" }), ctx).preferredForm).toBe("list");
    expect(reduceUiAction(base, act("mobile.day", { weekday: 5 }), ctx).mobileDay).toBe(5);
    expect(reduceUiAction(base, act("schedule.view.form", { form: "bogus" }), ctx)).toEqual(base);
  });

  it("「全部周」用 weekNo=0 表示，可回到具体周（C7）", () => {
    expect(reduceUiAction(base, act("filter.week", { weekNo: 0 }), ctx).weekNo).toBe(0);
    expect(reduceUiAction({ ...base, weekNo: 0 }, act("filter.week", { weekNo: 9 }), ctx).weekNo).toBe(9);
    expect(reduceUiAction(base, act("filter.week", { weekNo: 99 }), ctx).weekNo).toBe(16);
    expect(reduceUiAction(base, act("filter.week", { weekNo: -1 }), ctx).weekNo).toBe(base.weekNo);
  });

  it("刷新不重置筛选/周次：reduceUiAction 之外没有重置路径", () => {
    const withKeyword = reduceUiAction(base, act("filter.keyword", { keyword: "编译" }), ctx);
    expect(withKeyword.keyword).toBe("编译");
    // 恢复持久副本时保留筛选与周次
    const restored = restoreViewState({ ...withKeyword, logicalWidthPx: 300, revision: 99 }, { ...base, logicalWidthPx: 1200, revision: 7 });
    expect(restored.keyword).toBe("编译");
    expect(restored.weekNo).toBe(3);
    expect(restored.logicalWidthPx).toBe(1200);
    expect(restored.revision).toBe(7);
  });

  it("恢复只认合法字段，越界值回退", () => {
    const restored = restoreViewState(
      { weekNo: 999, zoom: 9, preferredForm: "grid", mobileDay: 12, keyword: 7 },
      base,
    );
    expect(restored.weekNo).toBe(60);
    expect(restored.zoom).toBe(ZOOM_MAX);
    expect(restored.preferredForm).toBe("auto");
    expect(restored.mobileDay).toBe(7);
    expect(restored.keyword).toBe("");
  });

  it("焦点恢复只用稳定标识；代次守卫双层生效", () => {
    expect(focusSelectorFor("entry-card:le-1:3")).toBe('[data-sv-focus-key="entry-card:le-1:3"]');
    expect(focusSelectorFor(null)).toBeNull();
    expect(shouldWriteDom(7, 7, false)).toBe(true);
    expect(shouldWriteDom(7, 8, false)).toBe(false);
    expect(shouldWriteDom(7, 7, true)).toBe(false);
  });

  it("配置页脏检查：改名/改节次为脏，行序变化不算脏（U5.8）", () => {
    const saved = {
      name: "标准作息",
      slots: [
        { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
        { weekday: 1, slot_no: 2, label: "第2节", start_time: "08:55", end_time: "09:40" },
      ],
    };
    expect(isConfigDraftDirty(saved, saved)).toBe(false);
    expect(isConfigDraftDirty({ ...saved, slots: [...saved.slots].reverse() }, saved)).toBe(false);
    expect(isConfigDraftDirty({ ...saved, name: "改名" }, saved)).toBe(true);
    expect(
      isConfigDraftDirty(
        { ...saved, slots: [{ ...saved.slots[0], start_time: "08:05" }, saved.slots[1]] },
        saved,
      ),
    ).toBe(true);
  });
});
