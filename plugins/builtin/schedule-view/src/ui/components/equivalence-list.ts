// EquivalenceList（ADR-17 17.5）：与周表/卡片等价的列表入口。
import type { EquivalenceListRM } from "../viewmodel";
import { esc, svAttrs } from "./html";

export function renderEquivalenceList(rm: EquivalenceListRM): string {
  const items = rm.items
    .map(
      (item) =>
        `<li><button type="button" class="sv-list-item" ${svAttrs({
          component: "equivalence-list",
          action: item.actionId,
          entry: item.logicalEntryId,
          variant: item.variant,
          "focus-key": item.focusKey,
        })} aria-label="${esc(item.ariaLabel)}">${esc(item.displayText)}</button></li>`,
    )
    .join("");
  return `<section ${svAttrs({ component: "equivalence-list", form: "list" })} aria-label="${esc(`课程等价列表，共 ${rm.items.length} 门`)}">
<ul class="sv-equivalence-list">${items}</ul>
</section>`;
}
