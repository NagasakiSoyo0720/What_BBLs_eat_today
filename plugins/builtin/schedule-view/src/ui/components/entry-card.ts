// EntryCard（ADR-17 17.5）：课程卡显示；几何由 core 线性时间公式算好，组件不重算。
import type { EntryCardRM } from "../viewmodel";
import { esc, svAttrs } from "./html";

export function renderEntryCard(entry: EntryCardRM): string {
  const style = `top:${entry.geometry.top}px;height:${entry.geometry.height}px;left:${entry.geometry.left}%;width:${entry.geometry.width}%`;
  const conflict =
    entry.conflictCount > 0
      ? `<span class="sv-badge warn" role="img" aria-label="与 ${entry.conflictCount} 门课程时间重叠">冲突 ${entry.conflictCount}</span>`
      : "";
  const segments = entry.segments
    .map((s) => `<span class="sv-seg sv-seg-${esc(s.kind)}">${esc(s.text)}</span>`)
    .join("");
  return `<article ${svAttrs({
    component: "entry-card",
    variant: entry.variant,
    action: entry.actionId,
    entry: entry.logicalEntryId,
    "focus-key": entry.focusKey,
    week: entry.instanceWeekNo,
  })} class="sv-entry" role="button" tabindex="0" aria-label="${esc(entry.ariaLabel)}" style="${esc(style)}">
<span class="sv-entry-title">${esc(entry.displayText)}</span>
${conflict}
<span class="sv-entry-segments">${segments}</span>
</article>`;
}
