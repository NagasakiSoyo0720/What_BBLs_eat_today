// ScheduleMetaBar（ADR-17 17.5）：学期 / 周次 / 日期区间 / 数据截止 / 未绑定标注。
import type { MetaModel } from "../viewmodel";
import { esc, svAttrs } from "./html";

export function renderMetaBar(meta: MetaModel): string {
  const parts = [
    `<span class="sv-strong">${esc(meta.termName)}</span>`,
    `<span class="tnum">${meta.weekNo === 0 ? "全部教学周" : `第 ${esc(meta.weekNo)} 周`}</span>`,
    `<span class="tnum">${esc(meta.dateRangeLabel)}</span>`,
    `<span>${esc(meta.timeConfigLabel)}</span>`,
  ];
  if (meta.dataAsOfLabel) {
    parts.push(`<span class="tnum">数据截止 ${esc(meta.dataAsOfLabel)}</span>`);
  }
  return `<div ${svAttrs({ component: "schedule-meta-bar" })} class="sv-meta">${parts.join(' <span class="sv-sep">·</span> ')}</div>`;
}
