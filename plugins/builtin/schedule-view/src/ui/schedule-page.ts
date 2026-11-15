// 课表页（effect shell）：筛选、周视图/窄窗卡片、等价列表、四态。
import type { PluginContext } from "../../../../../frontend/src/registry";
import { formatWeekRanges } from "../core/dates";
import {
  buildMobileCards,
  buildWeekLayout,
  clampPxPerMinute,
  DEFAULT_PX_PER_MINUTE,
  PX_PER_MINUTE_MAX,
  PX_PER_MINUTE_MIN,
  ZOOM_LEVELS,
  type PositionedEntry,
  type WeekLayout,
} from "../core/layout";
import {
  buildQueryView,
  uniqueTerms,
  type ScheduleQueryFilters,
} from "../core/query";
import { weekdayLabel, weekdayShort } from "../core/time";
import { resolveEntryDate } from "../core/dates";
import { buildDiscussionRoute } from "../../../discussion/src/core/route";
import { deriveSlotStructure, describeSlotStructure } from "../core/slotStructure";
import type { Schedule, EntryWithWeeks } from "../core/types";
import {
  configSlots,
  currentUserId,
  describeError,
  loadData,
  userById,
  userLabel,
  type LoadedData,
} from "./data";
import {
  button,
  conflictLabel,
  el,
  field,
  link,
  notice,
  table,
  tbody,
  tnum,
} from "./dom";
import {
  mountPage,
  renderLoadFailure,
  requireLogin,
} from "./shell";

interface PageState {
  filters: ScheduleQueryFilters;
  pxPerMinute: number;
  mobileWeekday: number;
}

function defaultTerm(data: LoadedData, ownerId: string): string {
  const terms = uniqueTerms(data.schedules, ownerId, currentUserId(data));
  const published = data.schedules
    .filter((s) => s.owner_id === ownerId && s.status === "published")
    .sort((a, b) => b.version - a.version);
  const current = published.find((s) => s.is_current);
  if (current) return current.term_name;
  if (published[0]) return published[0].term_name;
  return terms[0] ?? "";
}

function initialState(data: LoadedData): PageState {
  // C-4：离线只读时没有当前用户，退到"镜像里第一个有课表的账号"，否则页面空白。
  const ownerId = data.currentUser?.id ?? data.schedules[0]?.owner_id ?? currentUserId(data);
  return {
    filters: {
      ownerId,
      termName: defaultTerm(data, ownerId),
      weekNo: null,
      weekday: null,
      dateRange: null,
      keyword: "",
    },
    pxPerMinute: DEFAULT_PX_PER_MINUTE,
    mobileWeekday: 1,
  };
}

export async function renderSchedulePage(
  ctx: PluginContext,
  root: HTMLElement,
): Promise<void> {
  const { content } = mountPage(ctx, root, "view");
  ctx.states.renderLoading(content, "加载课表");
  let data: LoadedData;
  try {
    data = await loadData(ctx);
  } catch (error) {
    renderLoadFailure(ctx, content, describeError(error), () => {
      void renderSchedulePage(ctx, root);
    });
    return;
  }
  // C-4：课表页允许离线只读；配置/发布页仍要求登录（写操作需要有效会话）。
  if (!(await requireLogin(ctx, data, content, { readOnly: true }))) return;
  const state = initialState(data);
  renderBody(ctx, content, data, state, root);
}

function refresh(ctx: PluginContext, root: HTMLElement): void {
  void renderSchedulePage(ctx, root);
}

function renderBody(
  ctx: PluginContext,
  content: HTMLElement,
  data: LoadedData,
  state: PageState,
  root: HTMLElement,
): void {
  content.replaceChildren();
  const doRefresh = (): void => refresh(ctx, root);
  content.appendChild(buildToolbar(ctx, content, data, state, root, doRefresh));

  const view = buildQueryView(data, currentUserId(data), state.filters);
  const selected = view.selected;

  if (!selected) {
    if (view.versions.length === 0 && view.terms.length === 0) {
      const ownerIsMe = (state.filters.ownerId ?? currentUserId(data)) === currentUserId(data);
      if (ownerIsMe) {
        ctx.states.renderEmpty(
          content,
          "还没有课表",
          "先创建节次时间配置，再在「版本与发布」新建课表草稿并发布。",
          "去版本与发布",
          () => ctx.navigate("/plugins/schedule-view/publish"),
        );
      } else {
        renderNoData(ctx, content, state, data, root);
      }
      return;
    }
    renderNoData(ctx, content, state, data, root);
    return;
  }

  if (selected.status === "draft") {
    content.appendChild(
      notice("warn", "当前查看的是草稿（未发布）。草稿仅本人可见，发布后其他人才看得到。"),
    );
  } else if (selected.status === "archived") {
    content.appendChild(notice("notice", "当前查看的是历史版本（只读）。"));
  }
  const slots = configSlots(data, selected.time_config_id);
  if (slots.length === 0 && selected.time_config_id) {
    content.appendChild(
      notice("warn", "该课表引用的节次时间配置缺失，无法换算真实时间。请先在节次时间配置中修复。"),
    );
    ctx.states.renderEmpty(
      content,
      "节次时间配置缺失",
      "课表引用了一份本地没有的配置节次；请编辑配置或选择其他版本。",
      "去节次时间配置",
      () => ctx.navigate("/plugins/schedule-view/time-config"),
    );
    return;
  }
  // 节次与作息解耦：没有作息时按条目自带节次号推导结构显示，不编造钟点。
  if (slots.length === 0) {
    renderSlotMode(ctx, content, data, state, selected, view.entries);
    return;
  }
  if (view.entries.length === 0) {
    const hasFilter = Boolean(
      state.filters.weekNo ||
        state.filters.weekday ||
        state.filters.dateRange ||
        (state.filters.keyword && state.filters.keyword.trim()),
    );
    if (hasFilter) {
      ctx.states.renderEmpty(
        content,
        "没有符合条件的课程",
        "当前教学周/星期/日期范围/关键字组合下没有课程。",
        "清除筛选",
        () => {
          state.filters.weekNo = null;
          state.filters.weekday = null;
          state.filters.dateRange = null;
          state.filters.keyword = "";
          renderBody(ctx, content, data, state, root);
        },
      );
    } else {
      ctx.states.renderEmpty(
        content,
        "该课表还没有课程",
        "可以手动添加课程，或由 PDF 导入插件生成草稿。",
        "去版本与发布编辑",
        () => ctx.navigate("/plugins/schedule-view/publish"),
      );
    }
    return;
  }

  const layout = buildWeekLayout(view.entries, slots, {
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    pxPerMinute: state.pxPerMinute,
    tickMinutes: 60,
  });
  content.appendChild(
    buildViewHeader(ctx, content, data, state, root, selected, view.versions, layout),
  );
  // C-3：课程块点击 → 该次课发生实例的感想页（URL 由 discussion 的路由构造函数生成，
  // 不在这里手写拼接，避免两处路由规则漂移）。
  const openEntry = (item: PositionedEntry): void => {
    const weekNo = state.filters.weekNo ?? item.entry.weeks[0] ?? 1;
    const date = resolveEntryDate(selected.term_start_date, weekNo, item.weekday);
    if (!date) {
      content.appendChild(notice("warn", "这门课没有可定位的日期（缺少学期起始日或周次），无法打开感想页。"));
      return;
    }
    ctx.navigate(
      buildDiscussionRoute({
        scheduleId: selected.id,
        logicalEntryId: item.entry.logical_entry_id,
        entryDate: date,
      }),
    );
  };
  content.appendChild(buildWeekGrid(layout, openEntry));
  content.appendChild(buildLegend(layout));
  content.appendChild(buildMobile(ctx, layout, state, content, data, root));
  content.appendChild(buildList(layout, openEntry));
}

function buildToolbar(
  ctx: PluginContext,
  content: HTMLElement,
  data: LoadedData,
  state: PageState,
  root: HTMLElement,
  doRefresh: () => void,
): HTMLElement {
  const toolbar = el("div", "sv-toolbar");
  const ownerId = state.filters.ownerId ?? currentUserId(data);

  const ownerSelect = el("select");
  const users = [...data.users].sort((a, b) => userLabel(a).localeCompare(userLabel(b)));
  if (!users.some((u) => u.id === ownerId) && data.currentUser) users.unshift(data.currentUser);
  for (const user of users) {
    const opt = el("option", "", userLabel(user));
    opt.value = user.id;
    if (user.id === ownerId) opt.selected = true;
    ownerSelect.appendChild(opt);
  }
  ownerSelect.addEventListener("change", () => {
    state.filters.ownerId = ownerSelect.value;
    state.filters.termName = defaultTerm(data, ownerSelect.value);
    state.filters.scheduleId = undefined;
    state.filters.weekNo = null;
    renderBody(ctx, content, data, state, root);
  });
  toolbar.appendChild(field("所有者", ownerSelect));

  const terms = uniqueTerms(data.schedules, ownerId, currentUserId(data));
  const termSelect = el("select");
  if (terms.length === 0) {
    const opt = el("option", "", "无学期");
    termSelect.appendChild(opt);
  }
  for (const term of terms) {
    const opt = el("option", "", term);
    opt.value = term;
    if (term === state.filters.termName) opt.selected = true;
    termSelect.appendChild(opt);
  }
  termSelect.addEventListener("change", () => {
    state.filters.termName = termSelect.value;
    state.filters.scheduleId = undefined;
    state.filters.weekNo = null;
    renderBody(ctx, content, data, state, root);
  });
  toolbar.appendChild(field("学期", termSelect));

  const view = buildQueryView(data, currentUserId(data), state.filters);
  const versionSelect = el("select");
  for (const version of view.versions) {
    const opt = el("option", "", versionLabel(version));
    opt.value = version.id;
    if (view.selected?.id === version.id) opt.selected = true;
    versionSelect.appendChild(opt);
  }
  if (view.versions.length === 0) {
    const opt = el("option", "", "无版本");
    versionSelect.appendChild(opt);
  }
  versionSelect.addEventListener("change", () => {
    state.filters.scheduleId = versionSelect.value || undefined;
    renderBody(ctx, content, data, state, root);
  });
  toolbar.appendChild(field("版本", versionSelect));

  const weekSelect = el("select");
  const allOpt = el("option", "", "全部教学周");
  weekSelect.appendChild(allOpt);
  if (view.selected) {
    for (let w = 1; w <= view.selected.total_weeks; w += 1) {
      const opt = el("option", "", `第 ${w} 周`);
      opt.value = String(w);
      if (state.filters.weekNo === w) opt.selected = true;
      weekSelect.appendChild(opt);
    }
  }
  weekSelect.addEventListener("change", () => {
    state.filters.weekNo = weekSelect.value ? Number(weekSelect.value) : null;
    renderBody(ctx, content, data, state, root);
  });
  toolbar.appendChild(field("教学周", weekSelect));

  const weekdaySelect = el("select");
  const anyDay = el("option", "", "每天");
  weekdaySelect.appendChild(anyDay);
  for (let w = 1; w <= 7; w += 1) {
    const opt = el("option", "", weekdayLabel(w));
    opt.value = String(w);
    if (state.filters.weekday === w) opt.selected = true;
    weekdaySelect.appendChild(opt);
  }
  weekdaySelect.addEventListener("change", () => {
    state.filters.weekday = weekdaySelect.value ? Number(weekdaySelect.value) : null;
    renderBody(ctx, content, data, state, root);
  });
  toolbar.appendChild(field("星期", weekdaySelect));

  const start = el("input");
  start.type = "date";
  if (state.filters.dateRange) start.value = state.filters.dateRange.startDate;
  const end = el("input");
  end.type = "date";
  if (state.filters.dateRange) end.value = state.filters.dateRange.endDate;
  const applyRange = (): void => {
    if (start.value && end.value && start.value <= end.value) {
      state.filters.dateRange = { startDate: start.value, endDate: end.value };
    } else {
      state.filters.dateRange = null;
    }
    renderBody(ctx, content, data, state, root);
  };
  start.addEventListener("change", applyRange);
  end.addEventListener("change", applyRange);
  toolbar.appendChild(field("日期范围·起", start));
  toolbar.appendChild(field("日期范围·止", end));

  const keyword = el("input");
  keyword.type = "search";
  keyword.placeholder = "课程名/教师/地点";
  keyword.value = state.filters.keyword ?? "";
  keyword.addEventListener("change", () => {
    state.filters.keyword = keyword.value;
    renderBody(ctx, content, data, state, root);
  });
  toolbar.appendChild(field("关键字", keyword));

  const actions = el("div", "sv-actions");
  actions.appendChild(
    button("刷新", doRefresh, "secondary"),
  );
  actions.appendChild(
    link("管理配置与发布", "#/plugins/schedule-view/publish", "sv-tab"),
  );
  toolbar.appendChild(actions);
  return toolbar;
}

function versionLabel(schedule: Schedule): string {
  const status =
    schedule.status === "published" ? "已发布" : schedule.status === "archived" ? "历史" : "草稿";
  return `v${schedule.version}・${status}${schedule.is_current ? "・当前" : ""}`;
}

function buildViewHeader(
  ctx: PluginContext,
  content: HTMLElement,
  data: LoadedData,
  state: PageState,
  root: HTMLElement,
  selected: Schedule,
  versions: Schedule[],
  layout: WeekLayout,
): HTMLElement {
  const box = el("div", "sv-inline");
  const owner = userById(data, selected.owner_id);
  const line = el("p", "sv-meta");
  line.append(
    document.createTextNode(`${owner ? userLabel(owner) : selected.owner_id} ・ ${selected.term_name} ・ `),
    tnum(selected.total_weeks),
    document.createTextNode(` 周 ・ v${selected.version} ・ `),
    document.createTextNode(
      selected.status === "published" ? "已发布" : selected.status === "draft" ? "草稿" : "历史",
    ),
    document.createTextNode(` ・ ${layout.entries.length} 门课程`),
  );
  box.appendChild(line);

  const zoom = el("div", "sv-actions sv-desktop-only");
  zoom.appendChild(el("span", "sv-meta", "行高密度"));
  const down = button("−", () => {
    const index = ZOOM_LEVELS.findIndex((z) => z >= state.pxPerMinute - 0.001);
    state.pxPerMinute = clampPxPerMinute(
      ZOOM_LEVELS[Math.max(0, (index < 0 ? 2 : index) - 1)],
    );
    renderBody(ctx, content, data, state, root);
  });
  down.setAttribute("aria-label", "减少行高");
  const up = button("+", () => {
    const index = ZOOM_LEVELS.findIndex((z) => z >= state.pxPerMinute - 0.001);
    state.pxPerMinute = clampPxPerMinute(
      ZOOM_LEVELS[Math.min(ZOOM_LEVELS.length - 1, (index < 0 ? 2 : index) + 1)],
    );
    renderBody(ctx, content, data, state, root);
  });
  up.setAttribute("aria-label", "增加行高");
  zoom.append(down, tnum(`${state.pxPerMinute.toFixed(1)} px/分`), up);
  zoom.appendChild(
    button("重置", () => {
      state.pxPerMinute = DEFAULT_PX_PER_MINUTE;
      renderBody(ctx, content, data, state, root);
    }),
  );
  zoom.appendChild(
    el("span", "sv-meta", `缩放范围 ${PX_PER_MINUTE_MIN}–${PX_PER_MINUTE_MAX}，只改垂直比例`),
  );
  box.appendChild(zoom);

  if (versions.length > 1) {
    const hint = el("span", "sv-meta", "所有者可切换历史版本");
    box.appendChild(hint);
  }
  return box;
}

/**
 * 无作息课表：按节次结构渲染周表（行 = 第 N 节，列 = 星期）。
 * 节次结构完全来自条目（抓取/导入结果）本身，不生成也不显示任何钟点。
 */
function renderSlotMode(
  ctx: PluginContext,
  content: HTMLElement,
  data: LoadedData,
  state: PageState,
  selected: Schedule,
  entries: EntryWithWeeks[],
): void {
  const structure = deriveSlotStructure(entries);
  const owner = userById(data, selected.owner_id);
  const box = el("div", "sv-inline");
  const line = el("p", "sv-meta");
  line.append(
    document.createTextNode(`${owner ? userLabel(owner) : selected.owner_id} ・ ${selected.term_name} ・ `),
    tnum(selected.total_weeks),
    document.createTextNode(` 周 ・ v${selected.version} ・ `),
    document.createTextNode(
      selected.status === "published" ? "已发布" : selected.status === "draft" ? "草稿" : "历史",
    ),
    document.createTextNode(` ・ ${entries.length} 门课程`),
  );
  box.appendChild(line);
  content.appendChild(box);

  if (entries.length === 0) {
    ctx.states.renderEmpty(
      content,
      "该课表还没有课程",
      "可以手动添加课程，或由导入插件生成草稿。",
      "去版本与发布编辑",
      () => ctx.navigate("/plugins/schedule-view/publish"),
    );
    return;
  }

  content.appendChild(
    notice(
      "notice",
      `该课表未提供作息：按抓取到的节次结构显示（${describeSlotStructure(structure)}）。课间与上下课时间不参与展示；要按真实时间查看，请配置作息。`,
    ),
  );
  const actions = el("div", "sv-toolbar");
  actions.appendChild(
    button("去配置作息", () => ctx.navigate("/plugins/schedule-view/time-config")),
  );
  content.appendChild(actions);
  content.appendChild(
    buildSlotGrid(entries, structure.maxSlot, (entry) => openEntryAt(ctx, content, selected, state, entry)),
  );
}

/** 节次周表：多节课程用 rowspan 合并，避免同一门课在每一节重复出现。 */
function buildSlotGrid(
  entries: readonly EntryWithWeeks[],
  maxSlot: number,
  onOpen: (entry: EntryWithWeeks) => void,
): HTMLElement {
  const wrap = el("div", "sv-slot-wrap");
  const grid = document.createElement("table");
  grid.className = "sv-slot-table";
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  headRow.appendChild(el("th", "", "节次"));
  for (const weekday of [1, 2, 3, 4, 5, 6, 7]) {
    headRow.appendChild(el("th", "", weekdayLabel(weekday)));
  }
  thead.appendChild(headRow);
  grid.appendChild(thead);

  const bodyEl = document.createElement("tbody");
  const covered = new Set<string>();
  for (let slot = 1; slot <= maxSlot; slot += 1) {
    const tr = document.createElement("tr");
    const head = document.createElement("th");
    head.className = "sv-slot-no";
    head.scope = "row";
    head.textContent = `第${slot}节`;
    tr.appendChild(head);
    for (const weekday of [1, 2, 3, 4, 5, 6, 7]) {
      const key = `${weekday}-${slot}`;
      if (covered.has(key)) continue;
      const starting = entries.filter(
        (entry) => entry.weekday === weekday && entry.start_slot_no === slot,
      );
      if (starting.length === 0) {
        const empty = el("td", "sv-slot-empty");
        empty.setAttribute("aria-label", "无课");
        tr.appendChild(empty);
        continue;
      }
      const span = Math.max(
        1,
        ...starting.map((entry) => entry.end_slot_no - entry.start_slot_no + 1),
      );
      const cell = el("td", "sv-slot-cell");
      cell.rowSpan = span;
      for (const entry of starting) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "sv-slot-course";
        item.appendChild(el("strong", "", entry.course_name));
        const meta: string[] = [];
        if (entry.location) meta.push(entry.location);
        if (entry.teacher) meta.push(entry.teacher);
        if (meta.length > 0) item.appendChild(el("span", "sv-slot-meta", meta.join(" · ")));
        item.addEventListener("click", () => onOpen(entry));
        cell.appendChild(item);
      }
      tr.appendChild(cell);
      for (let i = 0; i < span; i += 1) covered.add(`${weekday}-${slot + i}`);
    }
    bodyEl.appendChild(tr);
  }
  grid.appendChild(bodyEl);
  wrap.appendChild(grid);
  return wrap;
}

/** 节次模式的课程点击：定位到该次课发生实例的感想页。 */
function openEntryAt(
  ctx: PluginContext,
  content: HTMLElement,
  selected: Schedule,
  state: PageState,
  entry: EntryWithWeeks,
): void {
  const weekNo = state.filters.weekNo ?? entry.weeks[0] ?? 1;
  const date = resolveEntryDate(selected.term_start_date, weekNo, entry.weekday);
  if (!date) {
    content.appendChild(
      notice("warn", "这门课没有可定位的日期（缺少学期起始日或周次），无法打开感想页。"),
    );
    return;
  }
  ctx.navigate(
    buildDiscussionRoute({
      scheduleId: selected.id,
      logicalEntryId: entry.logical_entry_id,
      entryDate: date,
    }),
  );
}

function buildWeekGrid(
  layout: WeekLayout,
  onOpen?: (item: PositionedEntry) => void,
): HTMLElement {
  const wrap = el("div", "sv-week-wrap");
  const head = el("div", "sv-week-head");
  head.appendChild(el("div", "", "时间"));
  for (const weekday of [1, 2, 3, 4, 5, 6, 7]) {
    head.appendChild(el("div", "", weekdayLabel(weekday)));
  }
  wrap.appendChild(head);

  const body = el("div", "sv-week-body");
  body.style.height = `${layout.totalHeightPx}px`;
  const ruler = el("div", "sv-ruler");
  ruler.style.height = `${layout.totalHeightPx}px`;
  for (const tick of layout.ticks) {
    const label = el("div", "sv-tick tnum", tick.label);
    label.style.top = `${tick.topPx}px`;
    ruler.appendChild(label);
  }
  body.appendChild(ruler);

  for (const weekday of [1, 2, 3, 4, 5, 6, 7]) {
    const day = el("div", "sv-day");
    day.style.height = `${layout.totalHeightPx}px`;
    day.setAttribute("aria-label", weekdayLabel(weekday));
    for (const tick of layout.ticks) {
      const line = el("div", "sv-day-line");
      line.style.top = `${tick.topPx}px`;
      day.appendChild(line);
    }
    for (const item of layout.byWeekday.get(weekday) ?? []) {
      day.appendChild(buildEntryBlock(item, onOpen));
    }
    body.appendChild(day);
  }
  wrap.appendChild(body);
  return wrap;
}

function buildEntryBlock(
  item: PositionedEntry,
  onOpen?: (item: PositionedEntry) => void,
): HTMLElement {
  const hit = el("div", "sv-hit");
  hit.style.top = `${item.hitTopPx}px`;
  hit.style.height = `${item.hitHeightPx}px`;
  hit.style.left = `calc(${item.leftPct}% + 1px)`;
  hit.style.width = `calc(${item.widthPct}% - 2px)`;
  hit.dataset["entryId"] = item.entry.id;
  hit.dataset["logicalEntryId"] = item.entry.logical_entry_id;
  hit.dataset["conflict"] = item.conflict ? "true" : "false";
  hit.dataset["hitExpanded"] = item.hitExpanded ? "true" : "false";

  const card = el("div", "sv-entry");
  card.style.top = `${item.topPx - item.hitTopPx}px`;
  card.style.height = `${item.heightPx}px`;
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute("aria-haspopup", "page");
  if (onOpen) {
    card.classList.add("sv-entry-clickable");
    card.addEventListener("click", () => onOpen(item));
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onOpen(item);
      }
    });
  }
  card.setAttribute(
    "aria-label",
    `${item.entry.course_name}，${item.timeRange}，${item.slotLabel}，${item.durationText}${
      item.conflict ? "，时间冲突" : ""
    }`,
  );
  const full = [
    item.entry.course_name,
    item.timeRange,
    item.slotLabel,
    item.durationText,
    item.entry.teacher,
    item.entry.location,
    `教学周 ${formatWeekRanges(item.entry.weeks)}`,
    item.conflict ? "时间冲突" : "",
  ]
    .filter(Boolean)
    .join(" ・ ");
  card.title = full;

  for (const segment of item.segments) {
    if (segment.kind !== "break") continue;
    const breakEl = el("div", "sv-entry-break");
    breakEl.style.top = `${segment.topPx}px`;
    breakEl.style.height = `${segment.heightPx}px`;
    if (segment.heightPx >= 12) breakEl.textContent = "课间";
    card.appendChild(breakEl);
  }

  const body = el("div", "sv-entry-body");
  body.appendChild(el("div", "sv-entry-title", item.entry.course_name));
  const meta = el("div", "sv-entry-meta tnum", `${item.timeRange}・${item.slotLabel}`);
  body.appendChild(meta);
  if (item.entry.teacher || item.entry.location) {
    body.appendChild(
      el(
        "div",
        "sv-entry-meta",
        [item.entry.teacher, item.entry.location].filter(Boolean).join(" ・ "),
      ),
    );
  }
  if (item.dualDuration && item.heightPx >= 58) {
    body.appendChild(el("div", "sv-entry-meta", item.durationText));
  }
  if (item.conflict && item.heightPx >= 42) {
    body.appendChild(conflictLabel());
  }
  card.appendChild(body);
  hit.appendChild(card);
  return hit;
}

function buildLegend(layout: WeekLayout): HTMLElement {
  const legend = el("div", "sv-legend");
  legend.appendChild(el("span", "sv-meta", "课间留白可见；课程块按真实分钟线性比例定位。"));  if (layout.hasExpandedHit) {
    legend.appendChild(
      el(
        "span",
        "sv-meta",
        "过短课程保持真实比例，悬停/聚焦出现扩展热区；完整信息见下方课程列表。",
      ),
    );
  }
  if (layout.conflictGroups > 0) {
    const box = el("span", "sv-inline");
    box.appendChild(conflictLabel());
    box.appendChild(tnum(`${layout.conflictGroups} 处重叠课程已水平错开`));
    legend.appendChild(box);
  }
  return legend;
}

function buildMobile(
  ctx: PluginContext,
  layout: WeekLayout,
  state: PageState,
  content: HTMLElement,
  data: LoadedData,
  root: HTMLElement,
): HTMLElement {
  const box = el("div", "sv-mobile");
  const switchBox = el("div", "sv-day-switch");
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    const count = (layout.byWeekday.get(weekday) ?? []).length;
    const active = state.mobileWeekday === weekday;
    const b = button(
      `${weekdayShort(weekday)}${count > 0 ? ` ${count}` : ""}`,
      () => {
        state.mobileWeekday = weekday;
        renderBody(ctx, content, data, state, root);
      },
      active ? "" : "secondary",
    );
    b.setAttribute("aria-pressed", active ? "true" : "false");
    switchBox.appendChild(b);
  }
  box.appendChild(switchBox);

  const cards = buildMobileCards(layout, state.mobileWeekday);
  if (cards.length === 0) {
    box.appendChild(el("p", "sv-hint", `${weekdayLabel(state.mobileWeekday)}没有课程。`));
    return box;
  }
  const list = el("div", "sv-cards");
  for (const card of cards) {
    const item = el("article", "sv-card");
    item.setAttribute("aria-label", `${card.entry.course_name}，${card.timeRange}`);
    const head = el("div", "sv-card-head");
    head.appendChild(el("span", "sv-strong", card.entry.course_name));
    head.appendChild(el("span", "sv-meta tnum", card.timeRange));
    item.appendChild(head);
    item.appendChild(
      el(
        "div",
        "sv-meta",
        [card.slotLabel, card.durationText, card.entry.teacher, card.entry.location]
          .filter(Boolean)
          .join(" ・ "),
      ),
    );
    item.appendChild(el("div", "sv-meta", `教学周 ${formatWeekRanges(card.entry.weeks)}`));
    if (card.conflict) item.appendChild(conflictLabel());
    const bar = el("div", "sv-mini-bar");
    bar.setAttribute("aria-hidden", "true");
    const fill = el("span");
    fill.style.left = `${Math.max(0, Math.min(100, card.barLeftPct))}%`;
    fill.style.width = `${Math.max(0.5, Math.min(100, card.barWidthPct))}%`;
    bar.appendChild(fill);
    item.appendChild(bar);
    list.appendChild(item);
  }
  box.appendChild(list);
  return box;
}

function buildList(
  layout: WeekLayout,
  onOpen?: (item: PositionedEntry) => void,
): HTMLElement {
  const box = el("section", "sv-list");
  const h = el("h2", "", "课程列表（与周视图等价）");
  box.appendChild(h);
  box.appendChild(el("p", "sv-meta", "点课程名或「感想」可查看该次课的感想留言。"));
  const t = table(["星期", "起止", "节次", "课程", "教师/地点", "时长", "教学周", "冲突", "感想"]);
  const body = tbody(t);
  for (const item of layout.entries) {
    const tr = el("tr");
    tr.appendChild(el("td", "", item.weekdayLabel));
    tr.appendChild(el("td", "tnum", item.timeRange));
    tr.appendChild(el("td", "tnum", item.slotLabel));
    // C-3：列表等价物也要能进感想页，否则窄窗用户没有入口。
    const courseCell = el("td");
    const courseButton = el("button", "sv-link-button", item.entry.course_name);
    if (onOpen) {
      courseButton.addEventListener("click", () => onOpen(item));
    } else {
      courseButton.disabled = true;
    }
    courseCell.appendChild(courseButton);
    tr.appendChild(courseCell);
    tr.appendChild(
      el(
        "td",
        "",
        [item.entry.teacher, item.entry.location].filter(Boolean).join(" ・ ") || "—",
      ),
    );
    tr.appendChild(el("td", "", item.durationText));
    tr.appendChild(el("td", "tnum", formatWeekRanges(item.entry.weeks)));
    const conflict = el("td");
    if (item.conflict) conflict.appendChild(conflictLabel());
    else conflict.textContent = "—";
    tr.appendChild(conflict);
    const discuss = el("td");
    const discussButton = el("button", "sv-link-button", "感想");
    if (onOpen) discussButton.addEventListener("click", () => onOpen(item));
    else discussButton.disabled = true;
    discuss.appendChild(discussButton);
    tr.appendChild(discuss);
    body.appendChild(tr);
  }
  box.appendChild(t);
  return box;
}

function renderNoData(
  ctx: PluginContext,
  content: HTMLElement,
  state: PageState,
  data: LoadedData,
  root: HTMLElement,
): void {
  ctx.states.renderEmpty(
    content,
    "无数据",
    "该用户尚未发布课表。无课表不等于空闲，比对时会标为「无数据」而非空闲。",
    "切换到我的课表",
    () => {
      const me = currentUserId(data);
      state.filters.ownerId = me;
      state.filters.termName = defaultTerm(data, me);
      state.filters.scheduleId = undefined;
      renderBody(ctx, content, data, state, root);
    },
  );
}
