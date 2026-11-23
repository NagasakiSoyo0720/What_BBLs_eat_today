// 课表呈现（纯字符串渲染）：工具栏、顺序键、7 天 × N 带网格、选人面板、浮层。
// 只消费呈现模型；所有 data-sv-* 与 actionId 来自 fixtures/ui-contract。
import type { AxisModel, DayLayout } from "./geometry";
import type { ParticipantColumn, ParticipantOption, TermOption } from "./select";
import type { Axis } from "./state";

export type ScheduleActionId =
  | "refresh"
  | "schedule.term.change"
  | "schedule.week.prev"
  | "schedule.week.next"
  | "schedule.week.today"
  | "participants.open"
  | "participants.close"
  | "participants.toggle"
  | "open-discussion"
  | "nav.time-config"
  | "nav.import"
  | "nav.login";

export const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

export interface ScheduleSurfaces {
  status: string;
  notice: string;
  body: string;
  panel: string;
}

export interface ScheduleViewModel {
  phase: "ready" | "empty" | "load-error" | "not-logged-in" | "no-term";
  termName: string;
  termOptions: TermOption[];
  totalWeeks: number;
  weekNo: number;
  currentWeek: number;
  todayWeekday: number;
  termStartDate: string;
  columns: ParticipantColumn[];
  options: ParticipantOption[];
  panelOpen: boolean;
  axis: AxisModel;
  density: "full" | "compact";
  days: DayLayout[];
  notices: string[];
  decodeFailureCount: number;
  historyMode: boolean;
  /** 多人呈现态：含任一非本人参与者；学期下拉、日期、「本周」、今天高亮全部隐藏。 */
  multiMode: boolean;
  /** 多人呈现态的静态学期标签（不含「学期：」前缀）；null 表示不显示。 */
  termLabel: string | null;
  canRefresh: boolean;
}

/**
 * HTML 转义。先去掉 C0(0x00–0x1F)/C1(0x7F–0x9F) 控制字符（保留 \t \n \r），
 * 再做五个字符的实体替换——不引入新的实体口径。
 */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

export function escapeHtml(value: string): string {
  return value
    .replace(CONTROL_CHARS, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 只做日期算术，不读系统时钟：学期起始日 + (周−1)×7 + (星期−1)。 */
export function dateLabelOf(termStartDate: string, weekNo: number, weekday: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(termStartDate);
  if (!m) return "";
  const base = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (!Number.isFinite(base)) return "";
  const d = new Date(base + ((weekNo - 1) * 7 + (weekday - 1)) * 86_400_000);
  return `${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function hhmm(minutes: number): string {
  return `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
}

function slotRangeText(start: number, end: number): string {
  return start === end ? `第 ${start} 节` : `第 ${start}–${end} 节`;
}

function termSelect(vm: ScheduleViewModel): string {
  const opts = vm.termOptions
    .map(
      (t) =>
        `<option value="${escapeHtml(t.termName)}"${t.termName === vm.termName ? " selected" : ""}>${escapeHtml(
          t.termName,
        )}${t.isCurrent ? "（本学期）" : ""}</option>`,
    )
    .join("");
  return `<label class="sv-field"><span class="sv-field-label">学期</span><select class="sv-select" data-sv-action="schedule.term.change">${opts}</select></label>`;
}

function termLabel(vm: ScheduleViewModel): string {
  if (!vm.termLabel) return "";
  return `<span class="sv-field"><span class="sv-field-label">学期：</span><span class="sv-term-label">${escapeHtml(
    vm.termLabel,
  )}</span></span>`;
}

function toolbar(vm: ScheduleViewModel): string {
  const weekLabel = `第 ${vm.weekNo} 周`;
  const summary = vm.columns.length === 1 ? "1 人" : `${vm.columns.length} 人`;
  const termField = vm.multiMode ? termLabel(vm) : termSelect(vm);
  const todayButton = vm.multiMode
    ? ""
    : `<button type="button" class="sv-link" data-sv-action="schedule.week.today">本周</button>`;
  return `<div data-sv-component="schedule-toolbar" class="sv-toolbar">
  <div class="sv-toolbar-group">
    ${termField}
    <div class="sv-week-switch">
      <button type="button" class="sv-step" data-sv-action="schedule.week.prev" aria-label="上一周">←</button>
      <span class="sv-week-label">${escapeHtml(weekLabel)}</span>
      <button type="button" class="sv-step" data-sv-action="schedule.week.next" aria-label="下一周">→</button>
      ${todayButton}
    </div>
  </div>
  <div class="sv-toolbar-group">
    <span class="sv-summary">${escapeHtml(summary)}</span>
    <button type="button" class="sv-btn" data-sv-action="participants.open" aria-expanded="${
      vm.panelOpen ? "true" : "false"
    }" aria-controls="sv-participant-panel">选择参与者</button>
    ${
      vm.canRefresh
        ? `<button type="button" class="sv-btn" data-sv-action="refresh">刷新</button>`
        : ""
    }
  </div>
</div>`;
}

/** 顺序键：只写序号与姓名，不重复课程信息。 */
function participantKey(vm: ScheduleViewModel): string {
  if (vm.columns.length === 0) return "";
  const items = vm.columns
    .map(
      (c) =>
        `<span class="sv-key-item"><span class="sv-key-no">${c.order}</span>${escapeHtml(c.displayName)}${
          c.available ? "" : `<span class="sv-key-unavailable">课表已不可用</span>`
        }</span>`,
    )
    .join("");
  return `<div data-sv-component="participant-key" class="sv-key">${items}</div>`;
}

function ruler(vm: ScheduleViewModel): string {
  if (vm.axis.axis === "minutes") {
    const ticks: string[] = [];
    const span = vm.axis.endMinute - vm.axis.startMinute;
    if (span <= 0) return `<div class="sv-ruler" aria-hidden="true"></div>`;
    const step = 60;
    for (let minute = vm.axis.startMinute; minute <= vm.axis.endMinute; minute += step) {
      const top = ((minute - vm.axis.startMinute) / span) * 100;
      ticks.push(`<span class="sv-tick" style="top:${top.toFixed(4)}%">${hhmm(minute)}</span>`);
    }
    return `<div class="sv-ruler" aria-hidden="true">${ticks.join("")}</div>`;
  }
  const rows: string[] = [];
  for (let slot = 1; slot <= vm.axis.maxSlot; slot += 1) {
    rows.push(`<span class="sv-tick" style="top:${(((slot - 1) / vm.axis.maxSlot) * 100).toFixed(4)}%">${slot}</span>`);
  }
  return `<div class="sv-ruler" aria-hidden="true">${rows.join("")}</div>`;
}

function axisNotice(vm: ScheduleViewModel): string {
  if (vm.axis.axis === "minutes") return "";
  return `<p class="sv-axis-note">改为按节次显示：所选的人里有人没有作息表
    <a class="sv-link" href="#/plugins/schedule-view/time-config" data-sv-action="nav.time-config">设置我的作息</a>
  </p>`;
}

function entryCard(
  vm: ScheduleViewModel,
  block: DayLayout["bands"][number]["blocks"][number],
  weekday: number,
): string {
  const b = block.block;
  const date = vm.multiMode ? "" : dateLabelOf(vm.termStartDate, vm.weekNo, weekday);
  const timeText =
    b.startMinute !== null && b.endMinute !== null
      ? `${hhmm(b.startMinute)}–${hhmm(b.endMinute)}`
      : "";
  const slotText = slotRangeText(b.startSlotNo, b.endSlotNo);
  const place = [b.location, b.teacher].filter(Boolean).join(" · ");
  const aria = [
    b.courseName,
    WEEKDAY_LABELS[weekday - 1],
    slotText,
    timeText,
    b.location ?? "",
    b.teacher ?? "",
  ]
    .filter(Boolean)
    .join("，");
  const single = vm.columns.length === 1;
  const style = `top:${block.rect.top.toFixed(4)}%;height:${block.rect.height.toFixed(4)}%;left:${block.rect.left.toFixed(4)}%;width:${block.rect.width.toFixed(4)}%`;
  const body =
    vm.density === "full"
      ? `<span class="sv-entry-name">${escapeHtml(b.courseName)}</span><span class="sv-entry-meta">${escapeHtml(
          [slotText, place].filter(Boolean).join(" · "),
        )}</span>`
      : "";
  const tooltip = `<span data-sv-component="course-tooltip" role="tooltip" class="sv-tooltip">${escapeHtml(
    [b.courseName, `${WEEKDAY_LABELS[weekday - 1]} ${slotText}`, timeText, date, place]
      .filter(Boolean)
      .join(" · "),
  )}</span>`;
  const attrs = single
    ? `tabindex="0" role="button" data-sv-action="open-discussion" data-sv-entry="${escapeHtml(
        b.logicalEntryId,
      )}"`
    : `tabindex="0" role="group"`;
  return `<div data-sv-component="entry-card" class="sv-entry${single ? " sv-entry-clickable" : ""}" style="${style}" aria-label="${escapeHtml(
    aria,
  )}" ${attrs}>${body}${tooltip}</div>`;
}

function band(
  vm: ScheduleViewModel,
  band: DayLayout["bands"][number],
  weekday: number,
): string {
  const c = band.column;
  if (!c.available) {
    return `<div data-sv-component="participant-band" class="sv-band sv-band-unavailable" data-sv-band="${c.order}" aria-label="${escapeHtml(
      `${c.displayName}：课表已不可用`,
    )}">课表已不可用</div>`;
  }
  const cards = band.blocks.map((block) => entryCard(vm, block, weekday)).join("");
  return `<div data-sv-component="participant-band" class="sv-band" data-sv-band="${c.order}" aria-label="${escapeHtml(
    `${c.displayName}`,
  )}">${cards}</div>`;
}

function grid(vm: ScheduleViewModel): string {
  const cols = Math.max(1, vm.columns.length);
  // 表头独立成一行：刻度尺只与课程区（.sv-days）同高。
  // 若表头留在 .sv-day 内部，尺子会把“表头 + 课程区”的总高当作 100%，
  // 刻度整体上移一个表头高度，与课程块边界错开。
  const heads = vm.days
    .map((day) => {
      // 多人态只渲染「周一…周日」：日期、今天高亮一律不出现（§4.4）。
      const date = vm.multiMode ? "" : dateLabelOf(vm.termStartDate, vm.weekNo, day.weekday);
      const isToday = !vm.multiMode && day.weekday === todayWeekdayOf(vm);
      const dateSpan = date ? `<span class="sv-day-date">${escapeHtml(date)}</span>` : "";
      return `<header class="sv-day-head${isToday ? " sv-day-today" : ""}" data-sv-weekday="${
        day.weekday
      }"><span>${WEEKDAY_LABELS[day.weekday - 1]}</span>${dateSpan}</header>`;
    })
    .join("");
  const days = vm.days
    .map((day) => {
      const bands = day.bands.map((dayBand) => band(vm, dayBand, day.weekday)).join("");
      return `<section data-sv-component="day-column" class="sv-day" data-sv-weekday="${
        day.weekday
      }">
  <div class="sv-bands" style="--band-count:${cols}">${bands}</div>
</section>`;
    })
    .join("");
  return `<div class="sv-grid-scroll" tabindex="-1"><div data-sv-component="week-grid" class="sv-grid" data-sv-axis="${
    vm.axis.axis
  }" data-sv-density="${vm.density}">
  <div class="sv-grid-body">
    <div class="sv-ruler-corner" aria-hidden="true"></div>
    <div class="sv-day-heads">${heads}</div>
    ${ruler(vm)}
    <div class="sv-days">${days}</div>
  </div>
</div></div>`;
}

function todayWeekdayOf(vm: ScheduleViewModel): number {
  return vm.currentWeek === vm.weekNo ? vm.todayWeekday : 0;
}

function panel(vm: ScheduleViewModel): string {
  if (!vm.panelOpen) return "";
  const items = vm.options
    .map((o) => {
      const index = vm.columns.findIndex((c) => c.userId === o.userId);
      const selected = index >= 0;
      const canSelect = o.available || selected;
      return `<li class="sv-panel-item">
  <button type="button" class="sv-participant${selected ? " sv-participant-selected" : ""}" data-sv-action="participants.toggle" data-sv-user="${escapeHtml(
        o.userId,
      )}" aria-pressed="${selected ? "true" : "false"}" ${canSelect ? "" : "disabled"}>
    <span class="sv-key-no">${selected ? index + 1 : "+"}</span>
    <span class="sv-participant-name">${escapeHtml(o.displayName)}</span>
  </button>
  ${o.reason ? `<span class="sv-participant-reason">${escapeHtml(o.reason)}</span>` : ""}
</li>`;
    })
    .join("");
  return `<aside id="sv-participant-panel" data-sv-component="participant-panel" class="sv-panel" role="dialog" aria-modal="false" aria-label="选择参与者">
  <header class="sv-panel-head">
    <h2 class="sv-panel-title">选择参与者</h2>
    <button type="button" class="sv-link" data-sv-action="participants.close">关闭</button>
  </header>
  <p class="sv-panel-hint">按选择顺序从左到右排列，最多 6 人；取消中间的人后序号前移</p>
  <ul class="sv-panel-list">${items}</ul>
</aside>`;
}

function statusState(vm: ScheduleViewModel): string {
  if (vm.phase === "ready") return "";
  if (vm.phase === "load-error") {
    return `<div data-sv-component="state-slot" class="sv-state sv-state-error" role="alert">
  <p class="sv-state-title">课表加载失败</p>
  <p class="sv-state-body">${escapeHtml(
    vm.decodeFailureCount > 0 ? `有 ${vm.decodeFailureCount} 条数据未能载入` : "课程数据无法读取",
  )}</p>
  <button type="button" class="sv-btn" data-sv-action="refresh">重试</button>
</div>`;
  }
  if (vm.phase === "not-logged-in") {
    return `<div data-sv-component="state-slot" class="sv-state">
  <p class="sv-state-title">尚未登录</p>
  <p class="sv-state-body">登录后可以查看自己和他人的课表</p>
  <a class="sv-link" href="#/settings" data-sv-action="nav.login">去登录</a>
</div>`;
  }
  if (vm.phase === "empty" && vm.multiMode) {
    return `<div data-sv-component="state-slot" class="sv-state">
  <p class="sv-state-title">还没有可显示的非空课表</p>
  <p class="sv-state-body">所选的人里没有非空的已发布课表；换一位参与者，或先上传自己的课表</p>
  <a class="sv-link" href="#/plugins/course-import" data-sv-action="nav.import">去导入课表</a>
</div>`;
  }
  const title = vm.phase === "no-term" ? "还没有已发布课表" : "这个学期还没有课程";
  const body =
    vm.phase === "no-term"
      ? "先在课表的导入、修改和记录里上传本学期课表，之后这里才会出现内容"
      : "切换学期或周次查看其他安排，或前往导入页上传课表";
  return `<div data-sv-component="state-slot" class="sv-state">
  <p class="sv-state-title">${title}</p>
  <p class="sv-state-body">${body}</p>
  <a class="sv-link" href="#/plugins/course-import" data-sv-action="nav.import">去导入课表</a>
</div>`;
}

function noticeStack(vm: ScheduleViewModel): string {
  const parts: string[] = [];
  if (vm.historyMode) {
    parts.push(`<p class="sv-notice sv-notice-muted" role="status">历史学期只读，且只允许单人查看</p>`);
  }
  for (const notice of vm.notices) {
    parts.push(`<p class="sv-notice" role="status">${escapeHtml(notice)}</p>`);
  }
  if (parts.length === 0) return "";
  return `<div data-sv-component="notice-stack" class="sv-notices">${parts.join("")}</div>`;
}

export function renderScheduleView(vm: ScheduleViewModel): Pick<ScheduleSurfaces, "status" | "notice" | "body" | "panel"> {
  const status = statusState(vm);
  const notice = `${noticeStack(vm)}${vm.phase === "ready" ? axisNotice(vm) : ""}`;
  // 多人态的一句模式说明：只解释规则，不承载学期/日期/版本信息。
  const modeNote = vm.multiMode
    ? `<p class="sv-mode-note">多人视图：显示每人最新非空课表，按周序数对齐</p>`
    : "";
  const body =
    vm.phase === "ready"
      ? `${toolbar(vm)}${modeNote}${participantKey(vm)}${grid(vm)}`
      : "";
  return { status, notice, body, panel: vm.phase === "ready" ? panel(vm) : "" };
}
