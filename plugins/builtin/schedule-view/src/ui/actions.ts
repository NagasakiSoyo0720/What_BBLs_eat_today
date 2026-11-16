// Action dispatch 契约（redesign v4）：
// 组件只上送 `{actionId, payload}`；本模块只翻译跨插件跳转，
// 其余动作由课表页自身处理（学期、周次、参与者、面板）。

import type { ScheduleActionId } from "./presentation/view";

export type DispatchPlan =
  | { kind: "route"; path: string }
  | { kind: "refresh" }
  | { kind: "reducer" };

const STATIC_ROUTES: Partial<Record<ScheduleActionId, string>> = {
  "nav.time-config": "/plugins/schedule-view/time-config",
  "nav.import": "/plugins/course-import",
  "nav.login": "/login",
};

function enc(value: string): string {
  return encodeURIComponent(value);
}

/**
 * discussion 的公开路由约定（§6.6）：
 * `/plugins/discussion/s/{scheduleId}/e/{logicalEntryId}/d/{yyyy-MM-dd}`
 * 只按约定生成，不 import 其他插件的内部模块。
 */
export function discussionDeepLink(instance: {
  scheduleId: string;
  logicalEntryId: string;
  entryDate: string;
}): string {
  return `/plugins/discussion/s/${enc(instance.scheduleId)}/e/${enc(instance.logicalEntryId)}/d/${enc(instance.entryDate)}`;
}

export interface UiAction {
  actionId: ScheduleActionId;
  payload: Record<string, string | number | null>;
}

export interface DispatchContext {
  /** 当前课表 id：open-discussion 的路由需要它，但它不属于 UiAction.payload。 */
  scheduleId?: string;
}

export function planAction(action: UiAction, context: DispatchContext = {}): DispatchPlan {
  if (action.actionId === "refresh") return { kind: "refresh" };

  const path = STATIC_ROUTES[action.actionId];
  if (path) return { kind: "route", path };

  if (action.actionId !== "open-discussion") return { kind: "reducer" };

  const scheduleId = context.scheduleId;
  const logicalEntryId = action.payload.logicalEntryId;
  const date = action.payload.date;
  if (!scheduleId || typeof logicalEntryId !== "string" || typeof date !== "string") {
    // 缺参数时不猜：交回页面显示提示。
    return { kind: "reducer" };
  }
  return {
    kind: "route",
    path: discussionDeepLink({ scheduleId, logicalEntryId, entryDate: date }),
  };
}
