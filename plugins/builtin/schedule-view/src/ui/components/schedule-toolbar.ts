// ScheduleToolbar（ADR-17 17.5）：周导航 / 缩放 / 形态切换；只上送 actionId。
// 分层（需求 2/4）：第一行是主操作「周次」与「视图」，第二行是次级的「时间轴」与「数据」；
// 每组带可见标签，不做"藏起后半截"的溢出菜单。
import type { ToolbarModel, UiForm } from "../viewmodel";
import { esc, svAttrs } from "./html";

const FORM_LABELS: Record<UiForm, string> = {
  week: "周表",
  slot: "节次",
  mobile: "卡片",
  list: "列表",
};

function btn(actionId: string, text: string, enabled: boolean, ariaLabel = text, extra = ""): string {
  const disabled = enabled ? "" : ' disabled aria-disabled="true"';
  return `<button type="button" data-sv-action="${actionId}" aria-label="${esc(ariaLabel)}"${disabled}${extra}>${esc(text)}</button>`;
}

export function renderToolbar(vm: ToolbarModel): string {
  const forms = (Object.keys(FORM_LABELS) as UiForm[])
    .map((form) =>
      `<button type="button" class="sv-seg" data-sv-action="schedule.view.form" data-sv-form="${form}" aria-pressed="${vm.form === form}">${esc(FORM_LABELS[form])}</button>`,
    )
    .join("");
  return `<div ${svAttrs({ component: "schedule-toolbar" })} class="sv-toolbar" role="toolbar" aria-label="课表工具栏">
<div class="sv-toolbar-main">
<div class="sv-group" role="group" aria-label="周次">
<span class="sv-group-label">周次</span>
${btn("schedule.week.prev", "上一周", vm.canPrev)}
<span class="sv-strong tnum sv-week-label">${vm.weekNo === 0 ? "全部周" : `第 ${esc(vm.weekNo)} 周`} / 共 ${esc(vm.maxWeek)} 周</span>
${btn("schedule.week.next", "下一周", vm.canNext)}
${btn("schedule.week.today", "回到本周", vm.canToday)}
<button type="button" data-sv-action="filter.week" data-sv-week="0" aria-pressed="${vm.weekFilter === 0}">全部周</button>
</div>
<div class="sv-group" role="group" aria-label="视图">
<span class="sv-group-label">视图</span>
<div class="sv-segmented">${forms}</div>
</div>
</div>
<div class="sv-toolbar-sub">
<div class="sv-group" role="group" aria-label="时间轴">
<span class="sv-group-label">时间轴</span>
${btn("zoom.out", "缩小", vm.zoomOutEnabled, "缩小时间轴")}
${btn("zoom.reset", "重置", true, "重置缩放")}
${btn("zoom.in", "放大", vm.zoomInEnabled, "放大时间轴")}
</div>
<div class="sv-group" role="group" aria-label="数据">
<span class="sv-group-label">数据</span>
${btn("refresh", "刷新", true, "刷新课表")}
</div>
</div>
</div>`;
}
