// 课表比对插件的 effect shell（§8.1/§8.2/§8.4）。
// 壳只做三件事：调主机 API 取已发布课表数据、调 pure core 算结果、把 ViewModel 渲染出去。
// 业务规则全部在 ./core：区间换算/合并/冲突/共同空闲/分段/ViewModel/参与者组装。
// 视觉：仅消费 tokens.css 的身份色六对与状态三件套；忙碌/空闲/无数据均有
// 「图标 + 文字标签」非颜色载体；窄容器切换为「参与者切换 + 共同空闲清单」。
// 重算语义：条件或参与者一变先清空旧结果并进入加载态，代际 token 不一致的
// 旧计算直接丢弃——旧结果绝不冒充新结果。

import { registerPlugin, type PluginContext } from "../../../../frontend/src/registry";
import { parseHhmm, formatHhmm } from "./core/intervals";
import { compare } from "./core/compare";
import {
  assembleParticipants,
  compareMode,
  pickSchedule,
  publishedTerms,
  scopeToWeekday,
  slotWindow,
  termTotalWeeks,
  type HostEntryRow,
  type HostScheduleRow,
  type HostSlotRow,
  type HostUserRow,
  type HostWeekRow,
} from "./core/assemble";
import {
  buildCompareView,
  computeDefaultWindowRange,
  currentWeekOfTerm,
  DEFAULT_MIN_FREE_MINUTES,
  MAX_PARTICIPANTS,
  MIN_FREE_OPTIONS,
  MIN_PARTICIPANTS,
  weekdayLabel,
  type CompareColumnView,
  type CompareDayView,
  type CompareIntervalView,
  type CompareSegmentView,
} from "./core/viewmodel";
import type { CompareInput, CompareParticipant } from "./core/types";

export {
  compareAlgorithmTable,
  registerCompareAlgorithms,
  runCompareV1,
  COMPARE_ALGORITHM_NAME,
} from "./algorithms";

const PLUGIN_ID = "compare";
const ROOT_ROUTE = "/plugins/compare";
const SCHEDULE_VIEW_ROUTE = "/plugins/schedule-view";
// spec 未覆盖：所选参与者都没有任何有效节次时，默认窗口退回 08:00–18:00，
// 用户可自由调整（已报告主 Agent）。
const FALLBACK_WINDOW_START = 480;
const FALLBACK_WINDOW_END = 1080;

// ---------------------------------------------------------------------------
// DOM 小工具（无业务规则）
// ---------------------------------------------------------------------------

type IconName = "conflict" | "busy" | "partial" | "free" | "clock";

const ICON_PATHS: Record<IconName, string[]> = {
  conflict: ["M12 3.2 21 20H3L12 3.2Z", "M12 9.4v4.4", "M12 16.8h.01"],
  busy: [
    "M8.5 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
    "M16 11a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
    "M3 20c0-3 2.4-5 5.5-5S14 17 14 20",
    "M14.5 15c2.6 0 4.5 2 4.5 5",
  ],
  partial: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M12 3v18"],
  free: ["M5 12.5 9.5 17 19 7"],
  clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M12 7.5V12l3 2"],
};

const SVG_NS = "http://www.w3.org/2000/svg";

function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon", `icon-${name}`);
  for (const d of ICON_PATHS[name]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

function asRows<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function rowValue(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

// ---------------------------------------------------------------------------
// 插件样式（Shadow Root 内；只引用 token）
// ---------------------------------------------------------------------------

const PLUGIN_CSS = `
.plugin-root { container-type: inline-size; container-name: compare; }
.intro { color: var(--color-text-muted); margin: 0 0 var(--space-4); }
.controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: var(--space-3); align-items: end; margin-bottom: var(--space-4); }
.controls fieldset { margin: 0; }
.field label, .field .field-label { display: block; font-size: var(--text-1); color: var(--color-text-muted); margin-bottom: var(--space-1); }
.field input, .field select { width: 100%; }
.window-row { display: flex; align-items: center; gap: var(--space-1); }
.window-row .to { font-size: var(--text-1); color: var(--color-text-muted); }
.participants-field { grid-column: 1 / -1; border: 1px solid var(--color-border-subtle); border-radius: var(--radius-2); padding: var(--space-3); background: var(--color-surface); }
.participants-field legend { padding: 0 var(--space-1); font-size: var(--text-1); color: var(--color-text-muted); }
.participant { display: inline-flex; align-items: center; gap: var(--space-1); margin: 0 var(--space-4) var(--space-2) 0; font-size: var(--text-2); }
.tag-nodata { font-size: var(--text-1); color: var(--color-text-muted); background: var(--color-surface-inset); border: 1px solid var(--color-border); border-radius: var(--radius-1); padding: 0 var(--space-1); }
.hint { font-size: var(--text-1); color: var(--color-text-muted); margin: var(--space-1) 0 0; }
.hint.warn { color: var(--color-danger); }
.cond { font-size: var(--text-1); color: var(--color-text-muted); margin: var(--space-3) 0 var(--space-2); }
.day { margin-top: var(--space-5); }
.day h2 { margin: 0 0 var(--space-1); }
.day-summary { font-size: var(--text-1); color: var(--color-text-muted); margin: 0 0 var(--space-3); }
.notice { display: flex; align-items: center; gap: var(--space-2); border: 1px solid var(--color-border-subtle); border-left: 3px solid var(--color-warning); background: var(--color-warning-bg); border-radius: var(--radius-1); padding: var(--space-2) var(--space-3); margin: 0 0 var(--space-3); font-size: var(--text-2); }
.qmark { display: inline-grid; place-items: center; width: 18px; height: 18px; flex: none; border-radius: var(--radius-full); border: 1px solid var(--color-border); background: var(--color-surface); font-size: var(--text-1); color: var(--color-text-muted); }
.timeline { display: grid; grid-template-columns: 52px repeat(var(--cols, 2), minmax(0, 1fr)); gap: var(--space-2); align-items: start; }
.col { display: flex; flex-direction: column; min-width: 0; }
.col-head { height: 30px; display: flex; align-items: center; gap: var(--space-1); overflow: hidden; font-size: var(--text-1); color: var(--color-text-muted); }
.col-head .who { color: var(--color-text); font-size: var(--text-2); font-weight: var(--weight-emph); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.col-head .spacer { flex: 1; }
.dot { width: 10px; height: 10px; flex: none; border-radius: var(--radius-full); border: 1px solid var(--color-border); }
.badge-nodata { font-size: var(--text-1); color: var(--color-text-muted); border: 1px solid var(--color-border); border-radius: var(--radius-1); padding: 0 var(--space-1); white-space: nowrap; }
.badge-conflict { display: inline-flex; align-items: center; gap: 2px; font-size: var(--text-1); color: var(--color-danger); white-space: nowrap; }
.ruler { position: relative; height: 420px; border-right: 1px solid var(--color-border-subtle); }
.ruler .tick { position: absolute; right: var(--space-1); transform: translateY(-50%); font-size: var(--text-1); color: var(--color-text-muted); white-space: nowrap; }
.col-body { position: relative; height: 420px; overflow: hidden; background: var(--color-surface); border: 1px solid var(--color-border-subtle); border-radius: var(--radius-2); }
.block { position: absolute; left: 3px; right: 3px; overflow: hidden; border-left: 3px solid var(--block-fg); border-radius: var(--radius-1); background: var(--block-bg); padding: 1px 4px; line-height: var(--line-height-grid); }
.block .cname { margin: 0; font-size: var(--text-1); font-weight: var(--weight-emph); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.block .cmeta { margin: 0; font-size: var(--text-1); color: var(--color-text-muted); }
.block.conflict { border: 1px solid var(--color-danger); border-left: 3px solid var(--color-danger); background: var(--color-danger-bg); }
.col-empty { position: absolute; inset: 0; display: grid; place-items: center; margin: 0; font-size: var(--text-1); color: var(--color-text-muted); }
.col-note { position: absolute; left: 4px; right: 4px; bottom: 2px; margin: 0; font-size: var(--text-1); color: var(--color-text-muted); }
.col-body.nodata { background: var(--color-surface-inset); }
.nodata-box { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--space-1); color: var(--color-text-muted); }
.nodata-mark { display: grid; place-items: center; width: 30px; height: 30px; border-radius: var(--radius-full); border: 1px solid var(--color-border); background: var(--color-surface); font-size: var(--text-2); font-weight: var(--weight-title); }
.nodata-label { font-size: var(--text-2); }
.nodata-sub { font-size: var(--text-1); }
.band-wrap { margin: var(--space-2) 0 var(--space-4); padding-left: calc(52px + var(--space-2)); }
.band { display: flex; height: 26px; overflow: hidden; background: var(--color-surface); border: 1px solid var(--color-border-subtle); border-radius: var(--radius-1); }
.seg { display: flex; align-items: center; justify-content: center; overflow: hidden; padding: 0 2px; border-right: 1px solid var(--color-surface); font-size: var(--text-1); white-space: nowrap; }
.seg:last-child { border-right: none; }
.seg.free { background: var(--color-free-bg); color: var(--color-free); }
.seg.partial { background: var(--color-warning-bg); color: var(--color-warning); }
.seg.busy { background: var(--color-busy-bg); color: var(--color-busy); }
.band-empty { margin: 0; font-size: var(--text-1); color: var(--color-text-muted); }
.lists { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: var(--space-3); }
.list-block h3 { display: flex; align-items: center; gap: var(--space-1); margin: 0 0 var(--space-1); font-size: var(--text-2); font-weight: var(--weight-emph); }
.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-1); }
.list li { display: flex; align-items: flex-start; gap: var(--space-2); padding: var(--space-1) var(--space-2); border: 1px solid var(--color-border-subtle); border-radius: var(--radius-1); background: var(--color-surface); }
.li-text { display: flex; flex-direction: column; min-width: 0; }
.li-title { font-weight: var(--weight-emph); }
.li-meta { font-size: var(--text-1); color: var(--color-text-muted); }
.empty-line { margin: 0; font-size: var(--text-1); color: var(--color-text-muted); }
.icon-free { color: var(--color-free); }
.icon-busy { color: var(--color-busy); }
.icon-partial { color: var(--color-warning); }
.icon-conflict { color: var(--color-danger); }
.icon-clock { color: var(--color-text-muted); }
.narrow { display: none; }
.tabs { display: flex; flex-wrap: wrap; gap: var(--space-1); margin-bottom: var(--space-2); }
.tab { background: var(--color-surface); color: var(--color-text); border: 1px solid var(--color-border); border-radius: var(--radius-1); padding: var(--space-1) var(--space-2); font-size: var(--text-2); }
.tab[aria-pressed="true"] { background: var(--color-accent-bg); border-color: var(--color-accent); font-weight: var(--weight-emph); }
.tab-body .col { max-width: 420px; }
.narrow-title { margin: var(--space-3) 0 var(--space-1); font-size: var(--text-2); font-weight: var(--weight-emph); }
@container compare (max-width: 720px) {
  .desktop { display: none; }
  .narrow { display: block; }
  .lists { grid-template-columns: 1fr; }
}
@media (max-width: 720px) {
  .desktop { display: none; }
  .narrow { display: block; }
}
`;

// ---------------------------------------------------------------------------
// 视图渲染
// ---------------------------------------------------------------------------

function renderColumn(column: CompareColumnView): HTMLElement {
  const cell = el("div", "col");
  const head = el("div", "col-head");
  const dot = el("span", "dot");
  if (column.has_data) {
    dot.style.background = column.color_bg_var;
    dot.style.borderColor = column.color_fg_var;
  } else {
    dot.style.background = "var(--color-surface-inset)";
  }
  head.append(dot, el("span", "who", column.display_name), el("span", "spacer"));
  if (!column.has_data) {
    head.appendChild(el("span", "badge-nodata", "无数据"));
  } else {
    head.appendChild(el("span", "who-meta tnum", column.busy_label));
    if (column.conflict_count > 0) {
      const badge = el("span", "badge-conflict");
      badge.append(icon("conflict"), el("span", "tnum", `冲突 ${column.conflict_count}`));
      head.appendChild(badge);
    }
  }

  const body = el("div", "col-body");
  body.style.setProperty("--block-fg", column.color_fg_var);
  body.style.setProperty("--block-bg", column.color_bg_var);

  if (!column.has_data) {
    body.classList.add("nodata");
    body.setAttribute("aria-label", `${column.display_name} 无数据，不参与空闲计算`);
    const box = el("div", "nodata-box");
    const mark = el("span", "nodata-mark", "?");
    mark.setAttribute("aria-hidden", "true");
    box.append(mark, el("span", "nodata-label", "无数据"), el("span", "nodata-sub", "未发布课表"));
    body.appendChild(box);
  } else {
    for (const block of column.blocks) {
      const node = el("div", "block");
      node.style.top = `${block.top_pct}%`;
      node.style.height = `${block.height_pct}%`;
      if (block.conflict) node.classList.add("conflict");
      const titleParts = [`${block.course_name} ${block.time_label}`];
      if (block.teacher) titleParts.push(block.teacher);
      if (block.conflict) titleParts.push(block.conflict_label);
      node.setAttribute("title", titleParts.join(" · "));
      node.append(el("p", "cname", block.course_name), el("p", "cmeta tnum", block.time_label));
      if (block.conflict) {
        const badge = el("span", "badge-conflict");
        badge.append(icon("conflict"), el("span", "", block.conflict_label));
        node.appendChild(badge);
      }
      body.appendChild(node);
    }
    if (column.blocks.length === 0) {
      body.appendChild(el("p", "col-empty", "当天无课"));
    }
    if (column.outside_count > 0) {
      body.appendChild(el("p", "col-note", `另有 ${column.outside_count} 节在窗口外`));
    }
  }
  cell.append(head, body);
  return cell;
}

function renderTimeline(day: CompareDayView): HTMLElement {
  const wrap = el("div", "timeline");
  wrap.style.setProperty("--cols", String(Math.max(day.columns.length, 1)));
  const rulerCell = el("div", "col");
  const rulerHead = el("div", "col-head");
  const ruler = el("div", "ruler");
  for (const tick of day.ruler_ticks) {
    const node = el("span", "tick tnum", tick.text);
    node.style.top = `${tick.top_pct}%`;
    ruler.appendChild(node);
  }
  rulerCell.append(rulerHead, ruler);
  wrap.appendChild(rulerCell);
  for (const column of day.columns) wrap.appendChild(renderColumn(column));
  return wrap;
}

function renderBand(day: CompareDayView): HTMLElement {
  const wrap = el("div", "band-wrap");
  const band = el("div", "band");
  band.setAttribute("role", "img");
  band.setAttribute("aria-label", "共享时间轴分段：空闲、部分忙碌、全员忙碌");
  if (day.segments.length === 0) {
    band.appendChild(el("p", "band-empty", "所选参与者均无数据，不产生时间轴分段"));
  } else {
    for (const seg of day.segments) {
      const cls = seg.kind === "ALL_FREE" ? "free" : seg.kind === "ALL_BUSY" ? "busy" : "partial";
      const node = el("div", `seg ${cls} tnum`, seg.label);
      node.style.width = `${seg.width_pct}%`;
      node.setAttribute("title", seg.aria_label);
      band.appendChild(node);
    }
  }
  wrap.appendChild(band);
  return wrap;
}

interface ListRow {
  title: string;
  time: string;
  meta: string;
}

function listBlock(
  heading: string,
  iconName: IconName,
  rows: ListRow[],
  emptyText: string,
): HTMLElement {
  const block = el("div", "list-block");
  const h = el("h3");
  h.append(icon(iconName), el("span", "", heading));
  block.appendChild(h);
  if (rows.length === 0) {
    block.appendChild(el("p", "empty-line", emptyText));
    return block;
  }
  const list = el("ul", "list");
  for (const row of rows) {
    const li = el("li");
    const text = el("span", "li-text");
    text.append(
      el("span", "li-title", row.title),
      el("span", "li-meta tnum", `${row.time} ・ ${row.meta}`),
    );
    li.append(icon(iconName), text);
    list.appendChild(li);
  }
  block.appendChild(list);
  return block;
}

function partialRows(segments: CompareSegmentView[]): ListRow[] {
  return segments
    .filter((s) => s.kind === "PARTIAL_BUSY")
    .map((s) => ({
      title: s.label,
      time: s.time_label,
      meta: s.busy_names.length > 0 ? s.busy_names.join("、") : "—",
    }));
}

function busyRows(items: CompareIntervalView[], people: number): ListRow[] {
  return items.map((b) => ({
    title: "全员忙碌",
    time: b.time_label,
    meta: `${b.duration_label} ・ ${people} 人`,
  }));
}

function renderLists(day: CompareDayView): HTMLElement {
  const wrap = el("div", "lists");
  wrap.appendChild(
    listBlock(
      "共同忙碌",
      "busy",
      busyRows(day.common_busy, day.data_participants),
      "窗口内没有全员忙碌时段",
    ),
  );
  wrap.appendChild(listBlock("部分忙碌", "partial", partialRows(day.segments), "没有部分忙碌时段"));
  wrap.appendChild(
    listBlock(
      "共同空闲",
      "free",
      day.common_free.map((f) => ({
        title: "共同空闲",
        time: f.time_label,
        meta: f.duration_label,
      })),
      day.narrow.free_note,
    ),
  );
  return wrap;
}

function renderNarrow(day: CompareDayView): HTMLElement {
  const wrap = el("div", "narrow-inner");
  wrap.append(el("h3", "narrow-title", "参与者"));
  const tabs = el("div", "tabs");
  tabs.setAttribute("role", "tablist");
  const body = el("div", "tab-body");
  let active = 0;

  const paint = (): void => {
    for (let i = 0; i < tabs.children.length; i += 1) {
      const btn = tabs.children[i] as HTMLElement;
      btn.setAttribute("aria-pressed", i === active ? "true" : "false");
    }
    const column = day.narrow.participants[active];
    body.replaceChildren(column ? renderColumn(column) : el("p", "empty-line", "没有参与者"));
  };

  day.narrow.participants.forEach((column, index) => {
    const tab = el("button", "tab");
    tab.type = "button";
    tab.setAttribute("role", "tab");
    tab.textContent = column.has_data ? column.display_name : `${column.display_name}（无数据）`;
    tab.addEventListener("click", () => {
      active = index;
      paint();
    });
    tabs.appendChild(tab);
  });
  wrap.append(tabs, body);

  wrap.append(el("h3", "narrow-title", "共同空闲清单"));
  const freeBlock = listBlock(
    "共同空闲（达到阈值）",
    "free",
    day.narrow.free_slots.map((f) => ({
      title: "共同空闲",
      time: f.time_label,
      meta: f.duration_label,
    })),
    day.narrow.free_note,
  );
  wrap.appendChild(freeBlock);
  wrap.appendChild(
    listBlock("部分忙碌", "partial", partialRows(day.segments), "没有部分忙碌时段"),
  );
  wrap.appendChild(
    listBlock(
      "共同忙碌",
      "busy",
      busyRows(day.common_busy, day.data_participants),
      "窗口内没有全员忙碌时段",
    ),
  );
  paint();
  return wrap;
}

function renderDay(day: CompareDayView): HTMLElement {
  const section = el("section", "day");
  section.append(el("h2", "", day.title), el("p", "day-summary tnum", day.summary));
  const desktop = el("div", "desktop");
  desktop.append(renderTimeline(day), renderBand(day), renderLists(day));
  const narrow = el("div", "narrow");
  narrow.appendChild(renderNarrow(day));
  section.append(desktop, narrow);
  return section;
}

// ---------------------------------------------------------------------------
// 插件挂载（取数 → 计算 → 渲染；无业务规则）
// ---------------------------------------------------------------------------

interface UiState {
  users: HostUserRow[];
  schedules: HostScheduleRow[];
  terms: string[];
  term: string;
  totalWeeks: number;
  week: number;
  dayFrom: number;
  dayTo: number;
  minFree: number;
  windowStart: number;
  windowEnd: number;
  windowAuto: boolean;
  /** minutes = 真实分钟；slots = 有参与者缺作息，全体按节次。 */
  mode: "minutes" | "slots";
  selected: string[];
  currentUserId: string | null;
}

interface LoadedRows {
  slots: Map<string, HostSlotRow[]>;
  entries: Map<string, HostEntryRow[]>;
  weeks: HostWeekRow[];
}

function mount(ctx: PluginContext, hostEl: HTMLElement): void {
  const surface = ctx.createSurface(hostEl);
  const style = document.createElement("style");
  style.textContent = PLUGIN_CSS;
  surface.shadow.appendChild(style);

  const root = surface.root;
  root.replaceChildren();
  const formHost = el("div", "form-host");
  const resultHost = el("div", "result-host");
  resultHost.setAttribute("aria-live", "polite");
  root.append(
    el("h1", "", "课表比对"),
    el(
      "p",
      "intro",
      "选择 2~6 名参与者，按各自作息换算时间后并排比对：两两冲突、共同忙碌、共同空闲；有参与者未提供作息时自动改为按节次比对。全部计算在本机完成。",
    ),
    formHost,
    resultHost,
  );
  void boot(ctx, formHost, resultHost);
}

async function boot(
  ctx: PluginContext,
  formHost: HTMLElement,
  resultHost: HTMLElement,
): Promise<void> {
  ctx.states.renderLoading(resultHost, "正在读取已发布课表");

  let canQuery = false;
  try {
    canQuery = await ctx.host.has("data.query");
  } catch {
    canQuery = false;
  }
  if (!canQuery) {
    ctx.states.renderError(resultHost, {
      what: "无法读取课表数据",
      why: "当前内核未提供 data.query 能力（§8.3 能力探测未通过）",
      action: "升级内核或改用支持 data.query 的客户端后重试",
    });
    return;
  }

  let users: HostUserRow[];
  let schedules: HostScheduleRow[];
  try {
    const [userRows, scheduleRows] = await Promise.all([
      ctx.host.dataQuery("users", { status: "active" }),
      ctx.host.dataQuery("schedules", { status: "published" }),
    ]);
    users = asRows<HostUserRow>(userRows).filter((u) => typeof u?.id === "string");
    schedules = asRows<HostScheduleRow>(scheduleRows).filter(
      (s) => typeof s?.id === "string" && typeof s?.owner_id === "string",
    );
  } catch (error) {
    ctx.states.renderError(resultHost, {
      what: "读取课表失败",
      why: describeError(error),
      action: "确认同步状态后重试",
      onAction: () => void boot(ctx, formHost, resultHost),
    });
    return;
  }

  const terms = publishedTerms(schedules);
  if (terms.length === 0 || users.length === 0) {
    ctx.states.renderEmpty(
      resultHost,
      "还没有可比较的已发布课表",
      "比对需要至少两名参与者发布课表。先到「课表视图」创建并发布你的课表，再回来比对。",
      "打开课表视图",
      () => ctx.navigate(SCHEDULE_VIEW_ROUTE),
    );
    return;
  }
  if (users.length < MIN_PARTICIPANTS) {
    ctx.states.renderEmpty(
      resultHost,
      "可参与的用户不足 2 人",
      "请让管理员在管理界面创建至少两名 active 用户后重试。",
    );
    return;
  }

  let currentUserId: string | null = null;
  try {
    const current = (await ctx.host.sessionCurrent()) as Record<string, unknown> | null;
    const id = current ? rowValue(current, "id") : "";
    currentUserId = id || null;
  } catch {
    currentUserId = null;
  }

  const mySchedules = schedules.filter(
    (s) => s.owner_id === currentUserId && s.status === "published",
  );
  const term =
    mySchedules.find((s) => s.is_current === true)?.term_name ?? terms[0];

  const todayIso = new Date().toISOString().slice(0, 10);
  const myTermSchedule = currentUserId ? pickSchedule(schedules, currentUserId, term) : null;
  const maxWeeks = Math.max(termTotalWeeks(schedules, term), 1);
  const guessedWeek = myTermSchedule?.term_start_date
    ? currentWeekOfTerm(myTermSchedule.term_start_date, todayIso)
    : 1;

  const withSchedule = new Set(
    users
      .filter((u) => pickSchedule(schedules, u.id, term) !== null)
      .map((u) => u.id),
  );
  const preferred: string[] = [];
  if (currentUserId && users.some((u) => u.id === currentUserId)) preferred.push(currentUserId);
  for (const id of withSchedule) {
    if (preferred.length >= MIN_PARTICIPANTS) break;
    if (!preferred.includes(id)) preferred.push(id);
  }
  for (const u of users) {
    if (preferred.length >= MIN_PARTICIPANTS) break;
    if (!preferred.includes(u.id)) preferred.push(u.id);
  }

  const state: UiState = {
    users,
    schedules,
    terms,
    term,
    totalWeeks: maxWeeks,
    week: Math.min(Math.max(guessedWeek, 1), maxWeeks),
    dayFrom: 1,
    dayTo: 1,
    minFree: DEFAULT_MIN_FREE_MINUTES,
    windowStart: FALLBACK_WINDOW_START,
    windowEnd: FALLBACK_WINDOW_END,
    windowAuto: true,
    mode: "minutes",
    selected: preferred.slice(0, MIN_PARTICIPANTS),
    currentUserId,
  };

  let generation = 0;

  const syncWindowInputs = (): void => {
    const start = formHost.querySelector<HTMLInputElement>('input[name="window-start"]');
    const end = formHost.querySelector<HTMLInputElement>('input[name="window-end"]');
    if (start) start.value = formatHhmm(state.windowStart);
    if (end) end.value = formatHhmm(state.windowEnd);
  };

  const loadRows = async (): Promise<LoadedRows> => {
    const picked = state.selected.map((id) => pickSchedule(state.schedules, id, state.term));
    const configIds = new Set<string>();
    const scheduleIds = new Set<string>();
    for (const schedule of picked) {
      if (!schedule) continue;
      if (schedule.time_config_id) configIds.add(schedule.time_config_id);
      scheduleIds.add(schedule.id);
    }
    const slots = new Map<string, HostSlotRow[]>();
    const entries = new Map<string, HostEntryRow[]>();
    let weeks: HostWeekRow[] = [];
    await Promise.all([
      ...[...configIds].map(async (configId) => {
        const rows = await ctx.host.dataQuery("time_slots", { config_id: configId });
        slots.set(configId, asRows<HostSlotRow>(rows));
      }),
      ...[...scheduleIds].map(async (scheduleId) => {
        const rows = await ctx.host.dataQuery("schedule_entries", { schedule_id: scheduleId });
        entries.set(scheduleId, asRows<HostEntryRow>(rows));
      }),
      (async () => {
        const rows = await ctx.host.dataQuery("schedule_entry_weeks", { week_no: state.week });
        weeks = asRows<HostWeekRow>(rows);
      })(),
    ]);
    return { slots, entries, weeks };
  };

  const recompute = async (): Promise<void> => {
    const token = ++generation;
    if (state.selected.length < MIN_PARTICIPANTS) {
      ctx.states.renderEmpty(
        resultHost,
        "请选择至少 2 名参与者",
        "在「参与者」中勾选 2~6 人。无已发布课表的参与者会标注「无数据」，不会被当作空闲。",
      );
      return;
    }
    ctx.states.renderLoading(resultHost, "正在比对");
    try {
      const rows = await loadRows();
      if (token !== generation) return;

      let participants: CompareParticipant[] = assembleParticipants({
        user_ids: state.selected,
        users: state.users,
        schedules: state.schedules,
        term: state.term,
        slots_by_config: rows.slots,
        entries_by_schedule: rows.entries,
        week_rows: rows.weeks,
      });

      const mode = compareMode(participants);
      const modeChanged = state.mode !== mode;
      if (modeChanged) {
        state.mode = mode;
        state.windowAuto = true;
      }

      if (state.windowAuto) {
        if (mode === "slots") {
          const range = slotWindow(participants);
          state.windowStart = range.start;
          state.windowEnd = range.end;
        } else {
          const days: number[] = [];
          for (let d = state.dayFrom; d <= state.dayTo; d += 1) days.push(d);
          const auto = computeDefaultWindowRange(participants, state.week, days);
          if (auto) {
            state.windowStart = auto.start_minute;
            state.windowEnd = auto.end_minute;
            syncWindowInputs();
          }
        }
      }

      // 窗口先落到 state，再按新模式重绘表单，否则节次标签会显示上一模式的分钟值。
      if (modeChanged) renderForm();

      if (
        !Number.isFinite(state.windowStart) ||
        !Number.isFinite(state.windowEnd) ||
        state.windowStart >= state.windowEnd
      ) {
        ctx.states.renderError(resultHost, {
          what: "比较窗口无效",
          why: mode === "slots" ? "结束节次必须晚于开始节次" : "结束时间必须晚于开始时间",
          action: "调整「比较窗口」后会自动重新比对",
        });
        return;
      }

      const days: CompareDayView[] = [];
      for (let d = state.dayFrom; d <= state.dayTo; d += 1) {
        const dayParticipants = scopeToWeekday(participants, d);
        const input: CompareInput = {
          mode,
          week_no: state.week,
          window: { start_minute: state.windowStart, end_minute: state.windowEnd },
          // 节次模式：阈值单位是节（1 节按 45 分钟折算，仅用于把用户选的分钟档位映射成节）。
          // 0 = 不限，保持 0；其余档位至少折算 1 节。
          min_free_minutes:
            mode === "slots"
              ? state.minFree === 0
                ? 0
                : Math.max(1, Math.round(state.minFree / 45))
              : state.minFree,
          participants: dayParticipants,
        };
        const result = compare(input);
        days.push(
          buildCompareView(result, input, {
            weekday: d,
            week_label: `第 ${state.week} 周`,
          }),
        );
      }
      if (token !== generation) return;
      renderDays(state, days, resultHost);
    } catch (error) {
      if (token !== generation) return;
      ctx.states.renderError(resultHost, {
        what: "比对失败",
        why: describeError(error),
        action: "重试",
        onAction: () => void recompute(),
      });
    }
  };

  const renderForm = (): void => {
    formHost.replaceChildren();
    const form = el("form", "controls");
    form.addEventListener("submit", (event) => event.preventDefault());

    // 学期
    const termSelect = el("select");
    for (const term of state.terms) {
      const option = el("option", "", term);
      option.value = term;
      option.selected = term === state.term;
      termSelect.appendChild(option);
    }
    termSelect.addEventListener("change", () => {
      state.term = termSelect.value;
      state.totalWeeks = Math.max(termTotalWeeks(state.schedules, state.term), 1);
      state.week = Math.min(state.week, state.totalWeeks);
      state.windowAuto = true;
      renderForm();
      void recompute();
    });
    form.appendChild(field("学期", termSelect));

    // 教学周
    const weekSelect = el("select");
    for (let w = 1; w <= state.totalWeeks; w += 1) {
      const option = el("option", "", `第 ${w} 周`);
      option.value = String(w);
      option.selected = w === state.week;
      weekSelect.appendChild(option);
    }
    weekSelect.addEventListener("change", () => {
      state.week = Number(weekSelect.value);
      state.windowAuto = true;
      void recompute();
    });
    form.appendChild(field("教学周", weekSelect));

    // 星期范围
    form.appendChild(weekdayField(state, true, () => void recompute(), renderForm));
    form.appendChild(weekdayField(state, false, () => void recompute(), renderForm));

    // 比较窗口（可调整；自动模式随参与者/条件更新）
    if (state.mode === "slots") {
      const windowField = el("div", "field");
      windowField.appendChild(el("span", "field-label", "比较窗口"));
      windowField.appendChild(
        el(
          "span",
          "tnum",
          `第 ${state.windowStart}–${Math.max(state.windowStart, state.windowEnd - 1)} 节`,
        ),
      );
      windowField.appendChild(
        el("p", "hint warn", "按节次比对：有参与者未提供作息，课间与上下课时间不参与计算。"),
      );
      form.appendChild(windowField);
    } else {
      const startInput = el("input");
      startInput.type = "time";
      startInput.step = "300";
      startInput.name = "window-start";
      startInput.value = formatHhmm(state.windowStart);
      startInput.addEventListener("change", () => {
        const parsed = parseHhmm(startInput.value);
        state.windowAuto = false;
        state.windowStart = parsed === null ? Number.NaN : parsed;
        void recompute();
      });
      const endInput = el("input");
      endInput.type = "time";
      endInput.step = "300";
      endInput.name = "window-end";
      endInput.value = formatHhmm(state.windowEnd);
      endInput.addEventListener("change", () => {
        const parsed = parseHhmm(endInput.value);
        state.windowAuto = false;
        state.windowEnd = parsed === null ? Number.NaN : parsed;
        void recompute();
      });
      const windowField = el("div", "field");
      const windowLabel = el("span", "field-label", "比较窗口");
      const windowRow = el("div", "window-row");
      windowRow.append(startInput, el("span", "to", "至"), endInput);
      windowField.append(windowLabel, windowRow);
      form.appendChild(windowField);
    }

    // 共同空闲最短时长
    const minFreeSelect = el("select");
    if (state.mode === "slots") {
      for (const slots of [0, 1, 2, 3]) {
        const option = el("option", "", slots === 0 ? "不限" : `${slots} 节`);
        option.value = String(slots * 45);
        option.selected =
          slots === 0 ? state.minFree === 0 : Math.max(1, Math.round(state.minFree / 45)) === slots;
        minFreeSelect.appendChild(option);
      }
      minFreeSelect.addEventListener("change", () => {
        state.minFree = Number(minFreeSelect.value);
        void recompute();
      });
      form.appendChild(field("最短空闲（节）", minFreeSelect));
    } else {
      for (const minutes of MIN_FREE_OPTIONS) {
        const option = el("option", "", minutes === 0 ? "不限" : `${minutes} 分钟`);
        option.value = String(minutes);
        option.selected = minutes === state.minFree;
        minFreeSelect.appendChild(option);
      }
      minFreeSelect.addEventListener("change", () => {
        state.minFree = Number(minFreeSelect.value);
        void recompute();
      });
      form.appendChild(field("最短空闲", minFreeSelect));
    }

    // 恢复默认窗口
    const resetField = el("div", "field");
    const reset = el("button", "secondary", "使用默认窗口");
    reset.type = "button";
    reset.addEventListener("click", () => {
      state.windowAuto = true;
      void recompute();
    });
    resetField.appendChild(reset);
    form.appendChild(resetField);

    // 参与者
    const fieldset = document.createElement("fieldset");
    fieldset.className = "participants-field";
    const legend = document.createElement("legend");
    legend.textContent = `参与者（${MIN_PARTICIPANTS}~${MAX_PARTICIPANTS} 人）`;
    fieldset.appendChild(legend);
    const atLimit = state.selected.length >= MAX_PARTICIPANTS;
    const hint = el("p", "hint");
    for (const user of state.users) {
      const label = document.createElement("label");
      label.className = "participant";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = user.id;
      checkbox.checked = state.selected.includes(user.id);
      checkbox.disabled = !checkbox.checked && atLimit;
      checkbox.addEventListener("change", () => {
        if (checkbox.checked && state.selected.length >= MAX_PARTICIPANTS) {
          checkbox.checked = false;
          hint.textContent = `最多选择 ${MAX_PARTICIPANTS} 名参与者`;
          hint.classList.add("warn");
          return;
        }
        state.selected = checkbox.checked
          ? [...state.selected, user.id]
          : state.selected.filter((id) => id !== user.id);
        renderForm();
        void recompute();
      });
      const name = user.display_name || user.username || user.id;
      label.append(checkbox, el("span", "", name));
      if (pickSchedule(state.schedules, user.id, state.term) === null) {
        label.appendChild(el("span", "tag-nodata", "无课表"));
      }
      fieldset.appendChild(label);
    }
    if (state.selected.length < MIN_PARTICIPANTS) {
      hint.textContent = `至少选择 ${MIN_PARTICIPANTS} 名参与者`;
      hint.classList.add("warn");
    } else if (atLimit) {
      hint.textContent = `已达上限 ${MAX_PARTICIPANTS} 人，取消勾选后可更换`;
    } else {
      hint.textContent = `已选 ${state.selected.length} 人`;
    }
    fieldset.appendChild(hint);
    form.appendChild(fieldset);

    formHost.appendChild(form);
  };

  renderForm();
  await recompute();
}

function field(labelText: string, control: HTMLElement): HTMLElement {
  const wrapper = el("div", "field");
  const label = el("label", "", labelText);
  wrapper.append(label, control);
  return wrapper;
}

function weekdayField(
  state: UiState,
  isStart: boolean,
  onChange: () => void,
  rebuild: () => void,
): HTMLElement {
  const select = el("select");
  for (let d = 1; d <= 7; d += 1) {
    const option = el("option", "", weekdayLabel(d));
    option.value = String(d);
    option.selected = (isStart ? state.dayFrom : state.dayTo) === d;
    select.appendChild(option);
  }
  select.addEventListener("change", () => {
    const value = Number(select.value);
    if (isStart) {
      state.dayFrom = value;
      if (state.dayTo < state.dayFrom) state.dayTo = state.dayFrom;
    } else {
      state.dayTo = value;
      if (state.dayTo < state.dayFrom) state.dayFrom = state.dayTo;
    }
    state.windowAuto = true;
    rebuild();
    onChange();
  });
  return field(isStart ? "星期（起）" : "星期（止）", select);
}

function renderDays(state: UiState, days: CompareDayView[], resultHost: HTMLElement): void {
  resultHost.replaceChildren();
  if (days.length === 0) return;
  const first = days[0];
  const last = days[days.length - 1];
  const dayRange =
    days.length > 1
      ? `${first.weekday_label} 至 ${last.weekday_label}`
      : first.weekday_label;
  resultHost.appendChild(
    el(
      "p",
      "cond tnum",
      `${state.term} ・ 第 ${state.week} 周 ・ ${dayRange} ・ ${first.window_label} ・ ${first.threshold_label}`,
    ),
  );

  if (first.no_data.length > 0) {
    const notice = el("div", "notice");
    notice.setAttribute("role", "note");
    const mark = el("span", "qmark", "?");
    mark.setAttribute("aria-hidden", "true");
    notice.append(
      mark,
      el(
        "span",
        "",
        `无数据：${first.no_data.map((n) => n.display_name).join("、")}（未发布课表，不参与空闲计算）`,
      ),
    );
    resultHost.appendChild(notice);
  }
  if (first.data_participants === 0) {
    resultHost.appendChild(
      el("p", "notice", "所选参与者均无已发布课表，无法给出空闲结论；请更换参与者或先发布课表。"),
    );
  }

  for (const day of days) resultHost.appendChild(renderDay(day));
}

registerPlugin({
  pluginId: PLUGIN_ID,
  register(ctx: PluginContext): void {
    // redesign：独立比对页与导航项退役；多人并排呈现由课表视图直接读取已发布课表。
    // compare:v1 算法注册保留（见上方 registerCompareAlgorithms），供其他调用方使用。
    ctx.registerRoute(ROOT_ROUTE, () => {
      ctx.navigate("/plugins/schedule-view");
    });
  },
});
