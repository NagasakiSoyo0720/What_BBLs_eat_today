// StateSlot（ADR-17 17.5）：空/加载/失败/无权限四态，显式 status 槽。
import type { PhaseModel } from "../render-model";
import { esc, svAttrs } from "./html";

const VARIANT: Record<PhaseModel["phase"], string> = {
  ready: "default",
  loading: "loading",
  empty: "empty",
  "load-error": "error",
  "permission-error": "forbidden",
};

export function renderStateSlot(phase: PhaseModel): string {
  if (phase.phase === "ready") return "";
  const action = phase.actionId
    ? `<button type="button" data-sv-action="${phase.actionId}" aria-label="${esc(phase.actionLabel ?? "继续")}">${esc(phase.actionLabel ?? "继续")}</button>`
    : "";
  const role = phase.phase === "load-error" || phase.phase === "permission-error" ? "alert" : "status";
  return `<div ${svAttrs({ component: "state-slot", slot: "status", variant: VARIANT[phase.phase] })} class="sv-state sv-state-${esc(phase.phase)}" role="${role}">
<p class="sv-state-title">${esc(phase.title)}</p>
<p class="sv-state-detail">${esc(phase.detail)}</p>
${action}
</div>`;
}
