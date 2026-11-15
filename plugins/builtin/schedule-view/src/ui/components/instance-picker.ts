// InstancePicker（ADR-17 17.5）：多教学周发生实例选择；不静默取 weeks[0]。
import type { InstancePickerRM } from "../viewmodel";
import { esc, svAttrs } from "./html";

export function renderInstancePicker(picker: InstancePickerRM): string {
  const options = picker.options
    .map(
      (option) =>
        `<li><button type="button" data-sv-action="schedule.pick.instance" data-sv-entry="${esc(option.logicalEntryId)}" data-sv-week="${esc(option.weekNo)}" aria-label="${esc(option.label)}">${esc(option.label)} <span class="tnum sv-meta">${esc(option.dateLabel)}</span></button></li>`,
    )
    .join("");
  return `<div ${svAttrs({ component: "instance-picker" })} class="sv-picker" role="dialog" aria-label="${esc(picker.title)}" aria-modal="true">
<p class="sv-strong">${esc(picker.title)}</p>
<ul class="sv-picker-options">${options}</ul>
</div>`;
}
