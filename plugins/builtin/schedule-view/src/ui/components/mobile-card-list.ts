// MobileCardList（ADR-17 17.5）：窄窗按星期切换 + 按开始时间排序的卡片。
import type { MobileCardListRM } from "../viewmodel";
import { esc, svAttrs } from "./html";

export function renderMobileCardList(rm: MobileCardListRM): string {
  const tabs = rm.days
    .map(
      (d) =>
        `<button type="button" data-sv-action="mobile.day" data-sv-weekday="${d.weekday}" aria-pressed="${rm.day === d.weekday}"${rm.day === d.weekday ? ' aria-current="true"' : ""}>${esc(d.label)}</button>`,
    )
    .join("");
  const cards = rm.cards
    .map((card) => {
      const segments = card.segments
        .map((s) => `<span class="sv-seg sv-seg-${esc(s.kind)}">${esc(s.text)}</span>`)
        .join("");
      const ratio = card.ratioBar
        ? `<span class="sv-ratio" role="img" aria-label="${esc(card.ratioBar.label)}"><span style="width:${esc(card.ratioBar.percent)}%"></span></span>`
        : "";
      return `<li><button type="button" class="sv-mobile-card" ${svAttrs({
        component: "mobile-card-list",
        action: card.actionId,
        entry: card.logicalEntryId,
        variant: card.variant,
        "focus-key": card.focusKey,
      })} aria-label="${esc(card.ariaLabel)}">
<span class="sv-entry-title">${esc(card.displayText)}</span>
<span class="sv-entry-segments">${segments}</span>
${ratio}
</button></li>`;
    })
    .join("");
  return `<section ${svAttrs({ component: "mobile-card-list", form: "mobile" })} class="sv-mobile" aria-label="${esc(`第 ${rm.day} 天课程列表，共 ${rm.cards.length} 门`)}">
<div class="sv-actions" role="group" aria-label="切换星期">${tabs}</div>
<ul class="sv-mobile-cards">${cards}</ul>
</section>`;
}
