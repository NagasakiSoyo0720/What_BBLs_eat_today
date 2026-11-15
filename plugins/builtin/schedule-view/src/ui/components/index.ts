// 组件目录出口（ADR-17 17.5）：十组件 + 组合函数。
// 组件只接收 RenderModel/显示模型，不读业务实体、不调 Host、不拼 URL。
import type { RenderModel } from "../render-model";
import { renderEquivalenceList } from "./equivalence-list";
import { renderInstancePicker } from "./instance-picker";
import { renderMobileCardList } from "./mobile-card-list";
import { renderNoticeStack } from "./notice-stack";
import { renderMetaBar } from "./schedule-meta-bar";
import { renderToolbar } from "./schedule-toolbar";
import { renderSlotGrid } from "./slot-grid";
import { renderStateSlot } from "./state-slot";
import { renderWeekGrid } from "./week-grid";

export { renderEntryCard } from "./entry-card";
export { renderEquivalenceList } from "./equivalence-list";
export { renderInstancePicker } from "./instance-picker";
export { renderMobileCardList } from "./mobile-card-list";
export { renderNoticeStack } from "./notice-stack";
export { renderMetaBar } from "./schedule-meta-bar";
export { renderToolbar } from "./schedule-toolbar";
export { renderSlotGrid } from "./slot-grid";
export { renderStateSlot } from "./state-slot";
export { renderWeekGrid } from "./week-grid";

function renderBody(rm: RenderModel): string {
  if (!rm.body) return "";
  switch (rm.body.form) {
    case "week":
      return renderWeekGrid(rm.body);
    case "slot":
      return renderSlotGrid(rm.body);
    case "mobile":
      return renderMobileCardList(rm.body);
    case "list":
      return renderEquivalenceList(rm.body);
  }
}

/** 显式命名槽：status / notice / body 三者互不清空（17.5）。 */
export interface SurfaceHtml {
  status: string;
  notice: string;
  body: string;
  picker: string;
}

export function renderSurface(rm: RenderModel): SurfaceHtml {
  return {
    status: renderStateSlot(rm.phase),
    notice: renderNoticeStack(rm.notices),
    body: `${renderToolbar(rm.toolbar)}${renderMetaBar(rm.meta)}${renderBody(rm)}`,
    picker: rm.picker ? renderInstancePicker(rm.picker) : "",
  };
}
