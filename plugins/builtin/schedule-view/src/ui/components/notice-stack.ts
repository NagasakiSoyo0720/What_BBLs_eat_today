// NoticeStack（ADR-17 17.5/17.6）：warning/error/info 通知 + live region。
// 只消费 NoticeModel[]；received 等诊断字段不得出现在这里。
import type { NoticeModel } from "../viewmodel";
import { esc, svAttrs } from "./html";

const LIVE: Record<NoticeModel["level"], "polite" | "assertive"> = {
  info: "polite",
  warning: "polite",
  error: "assertive",
};

export function renderNoticeStack(notices: readonly NoticeModel[]): string {
  const live = notices.some((n) => LIVE[n.level] === "assertive") ? "assertive" : "polite";
  const items = notices
    .map((notice) => {
      const action = notice.actionId
        ? `<button type="button" data-sv-action="${notice.actionId}">重试</button>`
        : "";
      return `<div class="sv-notice sv-notice-${esc(notice.level)}" data-sv-variant="${esc(notice.level)}" role="${notice.level === "error" ? "alert" : "status"}">
<strong>${esc(notice.title)}</strong>${notice.detail ? `<span>${esc(notice.detail)}</span>` : ""}${action}
</div>`;
    })
    .join("");
  return `<div ${svAttrs({ component: "notice-stack", slot: "notice" })} class="sv-notices" aria-live="${live}">${items}</div>`;
}
