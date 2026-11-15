// ScheduleToolbar（ADR-17 17.5）：周导航 / 缩放 / 形态切换；只上送 actionId。
// 层级（需求 2）：一屏只有一组主操作「周切换」；缩放/刷新/全部周收进 ⋯ 菜单；
// 四种形态用一个分段控件，不再是四个同级按钮。
import type { ToolbarModel, UiForm } from "../viewmodel";
import { esc, svAttrs } from "./html";

const FORM_LABELS: Record<UiForm, string> = {
  week: "周表",
  slot: "节次",
  mobile: "卡片",
  list: "列表",
};

function btn(actionId: string, label: string, enabled: boolean, extra = ""): string {
  const disabled = enabled ? "" : ' disabled aria-disabled="true"';
  return `<button type="button" data-sv-action="${actionId}" aria-label="${esc(label)}"${disabled}${extra}>${esc(label)}</button>`;
}

function menuBtn(actionId: string, label: string, enabled: boolean, extra = ""): string {
  const disabled = enabled ? "" : ' disabled aria-disabled="true"';
  return `<button type="button" class="sv-menu-item" data-sv-action="${actionId}"${disabled}${extra}>${esc(label)}</button>`;
}

export function renderToolbar(vm: ToolbarModel): string {
  const forms = (Object.keys(FORM_LABELS) as UiForm[])
    .map((form) =>
      `<button type="button" class="sv-seg" data-sv-action="schedule.view.form" data-sv-form="${form}" aria-pressed="${vm.form === form}">${esc(FORM_LABELS[form])}</button>`,
    )
    .join("");
  return `<div ${svAttrs({ component: "schedule-toolbar" })} class="sv-toolbar" role="toolbar" aria-label="课表工具栏">
<div class="sv-actions sv-weeknav" role="group" aria-label="周切换">
${btn("schedule.week.prev", "上一周", vm.canPrev)}
<span class="sv-strong tnum sv-week-label">${vm.weekNo === 0 ? "全部周" : `第 ${esc(vm.weekNo)} 周`} / 共 ${esc(vm.maxWeek)} 周</span>
${btn("schedule.week.next", "下一周", vm.canNext)}
${btn("schedule.week.today", "回到本周", vm.canToday)}
</div>
<div class="sv-toolbar-side">
<div class="sv-segmented" role="group" aria-label="切换视图形态">${forms}</div>
<details class="sv-overflow">
<summary class="sv-overflow-summary" aria-label="更多操作" title="更多操作">⋯</summary>
<div class="sv-overflow-menu" role="group" aria-label="更多操作">
${menuBtn("filter.week", "全部周", true, ` data-sv-week="0" aria-pressed="${vm.weekFilter === 0}"`)}
${menuBtn("zoom.out", "缩小时间轴", vm.zoomOutEnabled)}
${menuBtn("zoom.in", "放大时间轴", vm.zoomInEnabled)}
${menuBtn("zoom.reset", "重置缩放", true)}
${menuBtn("refresh", "刷新课表", true)}
</div>
</details>
</div>
</div>`;
}
