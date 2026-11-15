// WeekGrid（ADR-17 17.5）：真实分钟比例周表；只消费 WeekGridRM。
import type { WeekGridRM } from "../viewmodel";
import { esc, svAttrs } from "./html";
import { renderEntryCard } from "./entry-card";

export function renderWeekGrid(rm: WeekGridRM): string {
  const header = rm.days
    .map(
      (d) =>
        `<div class="sv-week-head-cell" role="columnheader">${esc(d.label)} <span class="tnum sv-meta">${esc(d.dateLabel)}</span></div>`,
    )
    .join("");
  const ticks = rm.ruler
    .map(
      (t) =>
        `<div class="sv-ruler-tick tnum" style="top:${esc((t.minute - rm.geometry.viewportStartMinute) * rm.geometry.pxPerMinute)}px">${esc(t.label)}</div>`,
    )
    .join("");
  const columns = rm.days
    .map(
      (d) =>
        `<div class="sv-week-col" role="gridcell" aria-label="${esc(`${d.label} ${d.dateLabel}`)}">${d.entries.map(renderEntryCard).join("")}</div>`,
    )
    .join("");
  const height = (rm.geometry.viewportEndMinute - rm.geometry.viewportStartMinute) * rm.geometry.pxPerMinute;
  // 横线层与刻度同源：线条位置由 RenderModel 的分钟几何给出，不在样式里猜间距。
  const lines = rm.ruler
    .map(
      (t) =>
        `<div class="sv-grid-line" style="top:${esc((t.minute - rm.geometry.viewportStartMinute) * rm.geometry.pxPerMinute)}px"></div>`,
    )
    .join("");
  return `<section ${svAttrs({ component: "week-grid", form: "week" })} class="sv-week-wrap" role="grid" aria-label="课表周视图">
<div class="sv-week-head"><div class="sv-week-corner" role="columnheader">时间</div>${header}</div>
<div class="sv-week-body" style="height:${esc(height)}px">
<div class="sv-week-ruler" aria-hidden="true">${ticks}</div>
<div class="sv-week-cols">
<div class="sv-week-lines" aria-hidden="true">${lines}</div>
${columns}
</div>
</div>
</section>`;
}
