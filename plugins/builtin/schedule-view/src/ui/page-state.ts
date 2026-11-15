// 页面状态纯函数（ADR-15/17.7 / U5）：reducer、持久副本恢复、焦点目标、代次守卫。
// 不碰 DOM / Host / 时钟；effect shell 只负责读取与写回。

import type { PreferredForm, ScheduleViewState, UiAction, UiForm } from "./viewmodel";

export const ZOOM_MIN = 0.8;
export const ZOOM_MAX = 1.2;
const ZOOM_STEP = 0.1;

export interface ActionContext {
  currentWeek: number;
  totalWeeks: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function isForm(value: unknown): value is UiForm {
  return value === "week" || value === "slot" || value === "mobile" || value === "list";
}

/**
 * 单一 reducer：导航 / 缩放 / 形态 / 窄窗星期 / 关键字。
 * 刷新与 sync 只重取数据，不经过这里，因此不会重置这些状态。
 */
export function reduceUiAction(
  view: ScheduleViewState,
  action: UiAction,
  context: ActionContext,
): ScheduleViewState {
  switch (action.actionId) {
    case "schedule.week.prev":
      return { ...view, weekNo: clamp(view.weekNo - 1, 1, context.totalWeeks) };
    case "schedule.week.next":
      return { ...view, weekNo: clamp(view.weekNo + 1, 1, context.totalWeeks) };
    case "schedule.week.today":
      return {
        ...view,
        weekNo: clamp(context.currentWeek > 0 ? context.currentWeek : view.weekNo, 1, context.totalWeeks),
      };
    case "zoom.in":
      return { ...view, zoom: round1(clamp(view.zoom + ZOOM_STEP, ZOOM_MIN, ZOOM_MAX)) };
    case "zoom.out":
      return { ...view, zoom: round1(clamp(view.zoom - ZOOM_STEP, ZOOM_MIN, ZOOM_MAX)) };
    case "zoom.reset":
      return { ...view, zoom: 1 };
    case "schedule.view.form": {
      const form = action.payload.form;
      return isForm(form) ? { ...view, preferredForm: form } : view;
    }
    case "mobile.day": {
      const day = Number(action.payload.weekday);
      return Number.isInteger(day) && day >= 1 && day <= 7 ? { ...view, mobileDay: day } : view;
    }
    case "filter.week": {
      // weekNo = 0 表示「全部周」（C7）；其余值夹到合法范围。
      const week = Number(action.payload.weekNo);
      if (!Number.isInteger(week) || week < 0) return view;
      return { ...view, weekNo: week === 0 ? 0 : clamp(week, 1, context.totalWeeks) };
    }
    case "filter.keyword":
      return { ...view, keyword: String(action.payload.keyword ?? "") };
    case "filter.clear":
      return { ...view, keyword: "" };
    default:
      return view;
  }
}

/**
 * 路由返回/刷新后的恢复：只认已知字段，越界值回退到默认；
 * 逻辑宽度、revision、数据截止时间永远由 shell 重新注入。
 */
export function restoreViewState(saved: unknown, base: ScheduleViewState): ScheduleViewState {
  if (saved === null || typeof saved !== "object" || Array.isArray(saved)) return base;
  const s = saved as Record<string, unknown>;
  const str = (v: unknown, fallback: string): string => (typeof v === "string" && v.length > 0 ? v : fallback);
  const int = (v: unknown, fallback: number): number =>
    typeof v === "number" && Number.isInteger(v) ? v : fallback;
  const zoom = typeof s.zoom === "number" && Number.isFinite(s.zoom) ? s.zoom : base.zoom;
  const mobileDay = s.mobileDay === null ? null : int(s.mobileDay, base.mobileDay ?? 1);
  return {
    ...base,
    ownerId: str(s.ownerId, base.ownerId),
    termName: str(s.termName, base.termName),
    scheduleVersion:
      s.scheduleVersion === null
        ? null
        : typeof s.scheduleVersion === "number"
          ? s.scheduleVersion
          : base.scheduleVersion,
    weekNo: clamp(int(s.weekNo, base.weekNo), 1, 60),
    weekday: clamp(int(s.weekday, base.weekday), 1, 7),
    keyword: typeof s.keyword === "string" ? s.keyword : base.keyword,
    zoom: clamp(zoom, ZOOM_MIN, ZOOM_MAX),
    preferredForm: isForm(s.preferredForm) ? s.preferredForm : (base.preferredForm as PreferredForm),
    mobileDay: mobileDay === null ? null : clamp(mobileDay, 1, 7),
  };
}

/**
 * 配置页脏检查（U5.8）：切换配置前必须确认，禁止静默丢弃未保存草稿。
 * 节次按稳定序列化排序后比较，避免行序变化造成假脏。
 */
export function isConfigDraftDirty(
  draft: { name: string; slots: readonly Record<string, unknown>[] },
  saved: { name: string; slots: readonly Record<string, unknown>[] },
): boolean {
  const norm = (slots: readonly Record<string, unknown>[]): string =>
    slots.map((s) => JSON.stringify(s)).sort().join("|");
  return draft.name !== saved.name || norm(draft.slots) !== norm(saved.slots);
}

/** 焦点恢复目标：只按稳定标识找，不持有 DOM 引用。 */
export function focusSelectorFor(focusKey: string | null | undefined): string | null {
  return focusKey ? `[data-sv-focus-key="${focusKey.replace(/"/g, '\\"')}"]` : null;
}

/**
 * 异步续段写 DOM 前的双层守卫：路由 renderToken 之外再核对
 * `signal.aborted` 与页面 `revision`（17.7）。
 */
export function shouldWriteDom(
  myRevision: number,
  currentRevision: number,
  aborted: boolean,
): boolean {
  return !aborted && myRevision === currentRevision;
}
