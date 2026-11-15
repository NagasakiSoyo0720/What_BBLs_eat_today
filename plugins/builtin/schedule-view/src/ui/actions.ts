// Action dispatch 契约（ADR-17 17.4 / U3.4）。
//
// 组件只上送 `{actionId, payload}`；本模块把它翻译成「路由 / 刷新 / 页面 reducer」，
// 是跨插件跳转的唯一出口——schedule-view 不再 import discussion 的内部模块。

import type { ScheduleActionId, UiAction } from "./viewmodel";

export type DispatchPlan =
  | { kind: "route"; path: string }
  | { kind: "refresh" }
  | { kind: "reducer" };

const STATIC_ROUTES: Partial<Record<ScheduleActionId, string>> = {
  "nav.time-config": "/plugins/schedule-view/time-config",
  "nav.publish": "/plugins/schedule-view/publish",
  "nav.login": "/login",
};

function enc(value: string): string {
  return encodeURIComponent(value);
}

/**
 * discussion 的公开路由约定（§6.6）：
 * `/plugins/discussion/s/{scheduleId}/e/{logicalEntryId}/d/{yyyy-MM-dd}`
 * 解析侧见 discussion 插件自身的 `parseDiscussionRoute`；本函数只按约定生成。
 */
export function discussionDeepLink(instance: {
  scheduleId: string;
  logicalEntryId: string;
  entryDate: string;
}): string {
  return `/plugins/discussion/s/${enc(instance.scheduleId)}/e/${enc(instance.logicalEntryId)}/d/${enc(instance.entryDate)}`;
}

export interface DispatchContext {
  /** 当前课表 id：open-discussion 的路由需要它，但它不属于 UiAction.payload。 */
  scheduleId?: string;
}

export function planAction(action: UiAction, context: DispatchContext = {}): DispatchPlan {
  if (action.actionId === "refresh") return { kind: "refresh" };

  if (action.actionId === "open-discussion") {
    const scheduleId = context.scheduleId;
    const logicalEntryId = action.payload.logicalEntryId;
    const date = action.payload.date;
    if (!scheduleId || typeof logicalEntryId !== "string" || typeof date !== "string") {
      // 缺参数时不猜：交给页面 reducer 显示错误提示。
      return { kind: "reducer" };
    }
    return {
      kind: "route",
      path: discussionDeepLink({ scheduleId, logicalEntryId, entryDate: date }),
    };
  }

  const path = STATIC_ROUTES[action.actionId];
  return path ? { kind: "route", path } : { kind: "reducer" };
}
