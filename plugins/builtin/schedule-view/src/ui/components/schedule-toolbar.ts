// ScheduleToolbar（ADR-17 17.5）：周导航 / 缩放 / 形态切换；只上送 actionId。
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

export function renderToolbar(vm: ToolbarModel): string {
  const forms = (Object.keys(FORM_LABELS) as UiForm[])
    .map((form) =>
      `<button type="button" data-sv-action="schedule.view.form" data-sv-form="${form}" aria-pressed="${vm.form === form}"${vm.form === form ? "" : ""}>${esc(FORM_LABELS[form])}</button>`,
    )
    .join("");
  return `<div ${svAttrs({ component: "schedule-toolbar" })} role="toolbar" aria-label="课表工具栏">
<div class="sv-actions">
${btn("schedule.week.prev", "上一周", vm.canPrev)}
<span class="sv-strong tnum">${vm.weekNo === 0 ? "全部周" : `第 ${esc(vm.weekNo)} 周`} / 共 ${esc(vm.maxWeek)} 周</span>
${btn("schedule.week.next", "下一周", vm.canNext)}
${btn("schedule.week.today", "回到本周", vm.canToday)}
<button type="button" data-sv-action="filter.week" data-sv-week="0" aria-pressed="${vm.weekFilter === 0}">全部周</button>
</div>
<div class="sv-actions">
${btn("zoom.out", "缩小时间轴", vm.zoomOutEnabled)}
${btn("zoom.in", "放大时间轴", vm.zoomInEnabled)}
${btn("zoom.reset", "重置缩放", true)}
${btn("refresh", "刷新课表", true)}
</div>
<div class="sv-actions" role="group" aria-label="切换视图形态">${forms}</div>
</div>`;
}
