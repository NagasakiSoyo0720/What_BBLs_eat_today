// SlotGrid（ADR-17 17.5）：无作息节次周表；rowspan 合并由显示模型给出。
import type { SlotGridRM } from "../viewmodel";
import { esc, svAttrs } from "./html";

export function renderSlotGrid(rm: SlotGridRM): string {
  const blocks = new Map<string, { block: SlotGridRM["days"][number]["blocks"][number]; covered: Set<number> }>();
  for (const day of rm.days) {
    for (const block of day.blocks) {
      const covered = new Set<number>();
      for (let no = block.startSlotNo + 1; no <= block.endSlotNo; no += 1) covered.add(no);
      blocks.set(`${day.weekday}:${block.startSlotNo}`, { block, covered });
    }
  }
  const header = rm.days
    .map((d) => `<th scope="col">${esc(d.label)}</th>`)
    .join("");
  const rows: string[] = [];
  for (let slotNo = 1; slotNo <= rm.maxSlotNo; slotNo += 1) {
    const cells: string[] = [];
    for (const day of rm.days) {
      const start = blocks.get(`${day.weekday}:${slotNo}`);
      if (start) {
        cells.push(
          `<td rowspan="${start.block.rowspan}"><button type="button" class="sv-slot-course" ${svAttrs({
            component: "slot-grid",
            action: start.block.actionId,
            entry: start.block.logicalEntryId,
            "focus-key": start.block.focusKey,
          })} aria-label="${esc(start.block.ariaLabel)}">${esc(start.block.displayText)}</button></td>`,
        );
        continue;
      }
      const covered = day.blocks.some((b) => slotNo > b.startSlotNo && slotNo <= b.endSlotNo);
      if (!covered) cells.push('<td class="sv-slot-empty"></td>');
    }
    rows.push(`<tr><th scope="row" class="sv-slot-no tnum">第${slotNo}节</th>${cells.join("")}</tr>`);
  }
  return `<section ${svAttrs({ component: "slot-grid", form: "slot" })} class="sv-slot-wrap" aria-label="节次课表，未提供作息">
<table class="sv-slot-table"><thead><tr><th scope="col">节次</th>${header}</tr></thead><tbody>${rows.join("")}</tbody></table>
</section>`;
}
