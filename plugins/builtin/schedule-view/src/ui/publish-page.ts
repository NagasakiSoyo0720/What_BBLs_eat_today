// 手动编辑与版本发布页（effect shell，§6.2 / §11.8）：
// 已发布 → 草稿（PATCH，复用已有草稿），条目经 logical_entry_id 增改删；
// 发布前 pure core analyzeImpactPreview 展示影响矩阵七行；歧义映射阻断；
// 发布携带 expectedBaseVersion，409 后重拉、展示差异并提示重放。
// 回滚以历史内容创建新草稿（服务器暂无保留逻辑身份的专用回滚端点）。
import type { PluginContext } from "../../../../../frontend/src/registry";
import {
  parseWeekRanges,
  formatWeekRanges,
} from "../core/dates";
import {
  analyzeImpactPreview,
  blocksAutoPublish,
  describeImpactReason,
  impactCounts,
  proposeEntryMappings,
  type ImpactAnalysisReport,
} from "../core/impact";
import {
  buildConflictNotice,
  buildDraftFromPublishedRequest,
  buildEntryCreateRequest,
  buildEntryDeleteRequest,
  buildEntryUpdateRequest,
  buildPublishPlan,
  buildRollbackCreateRequest,
  buildScheduleCreateRequest,
  diffEntrySets,
  entryInputFrom,
  FIELD_LABELS,
  ROLLBACK_NOTE,
  writeFailureReason,
  type EntrySetDiff,
} from "../core/publish";
import { defaultScheduleFor, versionsFor } from "../core/query";
import { slotsOfDay } from "../core/templates";
import {
  entryDurationDisplay,
  formatInterval,
  resolveEntryInterval,
  slotLabelRange,
  weekdayLabel,
  weekdayShort,
} from "../core/time";
import type {
  EntryInput,
  EntryWithWeeks,
  Schedule,
  TimeConfig,
  TimeSlot,
  ValidationError,
} from "../core/types";
import { validateEntryInput, validateScheduleDraftInput } from "../core/validate";
import {
  configSlots,
  currentUserId,
  describeError,
  loadData,
  scheduleEntries,
  sendWrite,
  type LoadedData,
  type Row,
} from "./data";
import { button, el, field, notice } from "./dom";
import { mountPage, renderLoadFailure, requireLogin } from "./shell";

interface CreateForm {
  term_name: string;
  term_start_date: string;
  term_end_date: string;
  total_weeks: string;
  time_config_id: string;
}

interface EntryForm {
  logicalId: string | null;
  input: EntryInput;
  weeksText: string;
}

interface PublishState {
  term: string;
  selectedId: string;
  createOpen: boolean;
  createForm: CreateForm;
  entryForm: EntryForm | null;
  message: string;
  errors: ValidationError[];
  formErrors: ValidationError[];
  conflictDiff: EntrySetDiff | null;
}

interface PublishApi {
  render(): void;
  refresh(setup?: (fresh: LoadedData) => void): Promise<void>;
}

export async function renderPublishPage(ctx: PluginContext, root: HTMLElement): Promise<void> {
  const { content } = mountPage(ctx, root, "publish");
  ctx.states.renderLoading(content, "加载版本与发布");
  let data: LoadedData;
  try {
    data = await loadData(ctx);
  } catch (error) {
    renderLoadFailure(ctx, content, describeError(error), () => {
      void renderPublishPage(ctx, root);
    });
    return;
  }
  if (!(await requireLogin(ctx, data, content))) return;

  const me = currentUserId(data);
  const own = (d: LoadedData): Schedule[] =>
    d.schedules.filter((s) => s.owner_id === me);
  const draft = own(data).find((s) => s.status === "draft");
  const terms = uniqueOwnTerms(own(data));
  const initialTerm = draft?.term_name ?? terms[0] ?? "";
  const initialSelected =
    draft ?? (initialTerm ? defaultScheduleFor(data.schedules, me, initialTerm, me) : null);

  const state: PublishState = {
    term: initialTerm,
    selectedId: initialSelected?.id ?? "",
    createOpen: terms.length === 0,
    createForm: {
      term_name: "",
      term_start_date: "",
      term_end_date: "",
      total_weeks: "16",
      time_config_id: ownConfigs(data)[0]?.id ?? "",
    },
    entryForm: null,
    message: "",
    errors: [],
    formErrors: [],
    conflictDiff: null,
  };

  const api: PublishApi = {
    render: () => renderPublishBody(ctx, content, data, state, me, api),
    refresh: async (setup) => {
      ctx.states.renderLoading(content, "刷新数据");
      try {
        data = await loadData(ctx);
      } catch (error) {
        renderLoadFailure(ctx, content, describeError(error), () => {
          void renderPublishPage(ctx, root);
        });
        return;
      }
      setup?.(data);
      api.render();
    },
  };
  api.render();
}

function renderPublishBody(
  ctx: PluginContext,
  content: HTMLElement,
  data: LoadedData,
  state: PublishState,
  me: string,
  api: PublishApi,
): void {
  content.replaceChildren();
  if (data.decodeFailures.length > 0) {
    content.appendChild(
      notice(
        "warn",
        `有 ${data.decodeFailures.length} 条数据未能载入：这些条目已跳过；发布前请刷新核对。`,
      ),
    );
  }
  if (state.message) content.appendChild(notice("success", state.message));
  if (state.errors.length > 0) content.appendChild(errorBox("写入未完成", state.errors));

  const schedules = data.schedules.filter((s) => s.owner_id === me);
  const terms = uniqueOwnTerms(schedules);
  if (!terms.includes(state.term) && terms.length > 0) state.term = terms[0];
  let versions = state.term ? versionsFor(data.schedules, me, state.term, me) : [];
  if (!versions.some((s) => s.id === state.selectedId)) {
    const fallback = state.term
      ? defaultScheduleFor(data.schedules, me, state.term, me)
      : null;
    state.selectedId = fallback?.id ?? versions[0]?.id ?? "";
  }
  const selected = versions.find((s) => s.id === state.selectedId) ?? versions[0] ?? null;

  content.appendChild(
    buildToolbar(ctx, data, state, terms, versions, selected, api),
  );
  if (state.createOpen) {
    content.appendChild(buildCreateForm(ctx, content, data, state, api));
  }
  if (!state.term) {
    ctx.states.renderEmpty(
      content,
      "还没有自己的课表",
      "新建学期课表后可添加课程、预览影响并发布为当前版本。",
      "新建学期课表",
      () => {
        state.createOpen = true;
        state.createForm.time_config_id = ownConfigs(data)[0]?.id ?? "";
        api.render();
      },
    );
    return;
  }

  content.appendChild(buildVersionList(versions, selected, data, state, api));
  if (!selected) {
    ctx.states.renderEmpty(
      content,
      "该学期还没有版本",
      "基于当前发布创建草稿，或新建学期课表。",
    );
    return;
  }
  if (selected.status === "draft") {
    content.appendChild(
      buildDraftEditor(ctx, content, data, state, selected, api),
    );
  } else {
    content.appendChild(
      buildReadOnlyVersion(ctx, content, data, state, selected, versions, api),
    );
  }
}

function buildToolbar(
  ctx: PluginContext,
  data: LoadedData,
  state: PublishState,
  terms: string[],
  versions: Schedule[],
  selected: Schedule | null,
  api: PublishApi,
): HTMLElement {
  const bar = el("div", "sv-toolbar");
  const termSelect = el("select");
  for (const term of terms) {
    const opt = el("option", "", term);
    opt.value = term;
    termSelect.appendChild(opt);
  }
  termSelect.value = state.term;
  termSelect.addEventListener("change", () => {
    state.term = termSelect.value;
    state.selectedId = "";
    state.message = "";
    state.errors = [];
    state.conflictDiff = null;
    state.entryForm = null;
    api.render();
  });
  bar.appendChild(field("学期", termSelect));
  bar.appendChild(
    button("新建学期课表", () => {
      state.createOpen = !state.createOpen;
      state.message = "";
      if (state.createOpen) {
        state.createForm.time_config_id =
          state.createForm.time_config_id || ownConfigs(data)[0]?.id || "";
      }
      api.render();
    }),
  );
  if (selected?.status === "draft") {
    bar.appendChild(
      el(
        "span",
        "sv-meta tnum",
        `草稿 v${selected.version}・学期 ${selected.term_name}`,
      ),
    );
  } else if (selected?.status === "published") {
    bar.appendChild(el("span", "sv-badge", "当前已发布"));
  } else if (selected?.status === "archived") {
    bar.appendChild(el("span", "sv-badge", "历史版本"));
  }
  const hasDraft = versions.some((s) => s.status === "draft");
  if (selected?.status === "published" && hasDraft) {
    const d = versions.find((s) => s.status === "draft");
    if (d) {
      bar.appendChild(
        button("切换到已有草稿", () => {
          state.selectedId = d.id;
          state.message = "";
          api.render();
        }),
      );
    }
  }
  void ctx;
  return bar;
}

function buildVersionList(
  versions: Schedule[],
  selected: Schedule | null,
  data: LoadedData,
  state: PublishState,
  api: PublishApi,
): HTMLElement {
  const box = el("section", "sv-block");
  box.appendChild(el("h2", "", "版本历史"));
  if (versions.length === 0) {
    box.appendChild(el("p", "sv-meta", "暂无版本。"));
    return box;
  }
  const list = el("div", "sv-versions");
  for (const version of versions) {
    const row = el("div", "sv-version-row");
    const left = el("div", "sv-inline");
    const view = button(
      version.id === selected?.id ? "当前查看" : "查看",
      () => {
        state.selectedId = version.id;
        state.message = "";
        state.errors = [];
        state.entryForm = null;
        state.conflictDiff = null;
        api.render();
      },
    );
    if (version.id === selected?.id) view.disabled = true;
    left.appendChild(view);
    left.appendChild(el("span", "sv-strong tnum", `v${version.version}`));
    left.appendChild(el("span", "sv-badge", statusLabel(version.status)));
    if (version.is_current) left.appendChild(el("span", "sv-badge warn", "当前"));
    if (version.status === "draft") left.appendChild(el("span", "sv-badge", "草稿"));
    if (version.id === selected?.id) left.setAttribute("aria-current", "true");
    row.appendChild(left);
    const meta = el("span", "sv-meta tnum");
    const count = scheduleEntries(data, version.id).length;
    meta.textContent = `${version.term_start_date} 至 ${version.term_end_date}・${version.total_weeks} 周・${count} 门${
      version.published_at ? `・发布于 ${version.published_at}` : ""
    }`;
    row.appendChild(meta);
    list.appendChild(row);
  }
  box.appendChild(list);
  return box;
}

function buildReadOnlyVersion(
  ctx: PluginContext,
  content: HTMLElement,
  data: LoadedData,
  state: PublishState,
  schedule: Schedule,
  versions: Schedule[],
  api: PublishApi,
): HTMLElement {
  const box = el("section", "sv-block");
  const head = el("div", "sv-day-head");
  const title = el("h2", "", `${schedule.term_name}・v${schedule.version}（${statusLabel(schedule.status)}）`);
  head.appendChild(title);
  box.appendChild(head);
  const entries = scheduleEntries(data, schedule.id);
  const slots = configSlots(data, schedule.time_config_id);
  box.appendChild(entriesSummary(entries, slots));
  box.appendChild(buildEntriesTable(entries, slots, null, null, null));

  const actions = el("div", "sv-actions");
  if (schedule.status === "published") {
    const existingDraft = versions.find((s) => s.status === "draft");
    actions.appendChild(
      button("编辑已发布课表（创建草稿）", () => {
        void createDraft(schedule);
      }),
    );
    if (existingDraft) {
      actions.appendChild(
        button("打开已有草稿", () => {
          state.selectedId = existingDraft.id;
          state.message = "";
          api.render();
        }),
      );
    }
  } else if (schedule.status === "archived") {
    box.appendChild(notice("notice", ROLLBACK_NOTE));
    actions.appendChild(
      button("以该版本内容创建回滚草稿", () => {
        void rollback(schedule);
      }),
    );
  }
  box.appendChild(actions);

  async function createDraft(published: Schedule): Promise<void> {
    ctx.states.renderLoading(content, "创建草稿");
    let outcome;
    try {
      outcome = await sendWrite(ctx, buildDraftFromPublishedRequest(published.id));
    } catch (error) {
      state.errors = [];
      state.message = `创建草稿失败：${describeError(error)}`;
      api.render();
      return;
    }
    if (outcome.kind !== "ok") {
      await fail(outcome);
      return;
    }
    const body = asRecord(outcome.body);
    const draft = extractSchedule(outcome.body);
    const created = body?.["createdDraft"] === true;
    await api.refresh(() => {
      state.selectedId = draft?.id ?? "";
      state.term = draft?.term_name ?? published.term_name;
      state.message = created
        ? `已基于 v${published.version} 创建草稿 v${draft?.version ?? "?"}；条目逻辑身份保持不变。`
        : `已复用该学期已有草稿 v${draft?.version ?? "?"}；继续编辑后发布。`;
      state.errors = [];
      state.conflictDiff = null;
    });
  }

  async function rollback(archived: Schedule): Promise<void> {
    if (
      !window.confirm(
        "将以该历史版本内容创建新的草稿版本（历史不删除）。注意：服务器暂无专用回滚端点，新条目的逻辑身份会重新生成。继续？",
      )
    ) {
      return;
    }
    ctx.states.renderLoading(content, "创建回滚草稿");
    let outcome;
    try {
      outcome = await sendWrite(
        ctx,
        buildRollbackCreateRequest(archived, scheduleEntries(data, archived.id)),
      );
    } catch (error) {
      state.errors = [];
      state.message = `回滚失败：${describeError(error)}`;
      api.render();
      return;
    }
    if (outcome.kind !== "ok") {
      await fail(outcome);
      return;
    }
    const created = extractSchedule(outcome.body);
    await api.refresh(() => {
      state.selectedId = created?.id ?? "";
      state.term = archived.term_name;
      state.message = `已按 v${archived.version} 内容创建回滚草稿 v${created?.version ?? "?"}；历史版本保留。请核对影响分析后发布。`;
      state.errors = [];
      state.conflictDiff = null;
    });
  }

  async function fail(outcome: Awaited<ReturnType<typeof sendWrite>>): Promise<void> {
    if (outcome.kind === "ok") return;
    state.errors = outcome.kind === "conflict" ? [] : outcome.info.fields;
    state.message = `操作失败：${writeFailureReason(outcome)}`;
    api.render();
  }
  return box;
}

function buildDraftEditor(
  ctx: PluginContext,
  content: HTMLElement,
  data: LoadedData,
  state: PublishState,
  draft: Schedule,
  api: PublishApi,
): HTMLElement {
  const box = el("section", "sv-block");
  box.appendChild(
    notice(
      "notice",
      "正在编辑草稿。发布前请核对影响分析；修改已有课程会沿用 logical_entry_id，新增课程会获得新的逻辑身份。",
    ),
  );
  const base = currentPublished(data, draft.term_name);
  const baseEntries = base ? scheduleEntries(data, base.id) : [];
  const entries = scheduleEntries(data, draft.id);
  const slots = configSlots(data, draft.time_config_id);
  const baseSlots = base ? configSlots(data, base.time_config_id) : [];

  box.appendChild(buildConfigSwitch(ctx, content, data, state, draft, entries, api));
  box.appendChild(entriesSummary(entries, slots));
  if (entries.length === 0) {
    box.appendChild(notice("warn", "草稿暂无课程。发布后参与者会看到空课表。"));
  }

  const actions = el("div", "sv-actions");
  actions.appendChild(
    button(state.entryForm?.logicalId ? "取消编辑" : "添加课程", () => {
      if (state.entryForm) {
        state.entryForm = null;
      } else {
        state.entryForm = {
          logicalId: null,
          input: defaultEntryInput(draft, slots),
          weeksText: formatWeekRanges(range(1, draft.total_weeks)),
        };
      }
      state.formErrors = [];
      api.render();
    }),
  );
  box.appendChild(actions);

  if (state.entryForm) {
    const form = buildEntryForm(
      state.entryForm,
      slots,
      draft.total_weeks,
      state.formErrors,
      (input, weeksText) => {
        if (state.entryForm) {
          state.entryForm.input = input;
          state.entryForm.weeksText = weeksText;
        }
        void submitEntry(input, weeksText);
      },
      () => {
        state.entryForm = null;
        state.formErrors = [];
        api.render();
      },
      (weekday) => {
        if (!state.entryForm) return;
        const day = slotsOfDay(slots, weekday);
        state.entryForm.input.weekday = weekday;
        state.entryForm.input.start_slot_no = day[0]?.slot_no ?? 1;
        state.entryForm.input.end_slot_no = day[day.length - 1]?.slot_no ?? 1;
        api.render();
      },
    );
    box.appendChild(form);
  }

  box.appendChild(
    buildEntriesTable(
      entries,
      slots,
      (entry) => {
        state.entryForm = {
          logicalId: entry.logical_entry_id,
          input: entryInputFrom(entry),
          weeksText: formatWeekRanges(entry.weeks),
        };
        state.formErrors = [];
        api.render();
      },
      (entry) => {
        void deleteEntry(entry);
      },
      (entry) => entry.logical_entry_id,
    ),
  );

  const preview = buildImpactPreview(data, draft, base, entries, baseEntries, slots, baseSlots);
  box.appendChild(preview.element);
  box.appendChild(
    buildPublishSection(
      ctx,
      content,
      data,
      state,
      draft,
      base,
      preview.report,
      entries,
      api,
    ),
  );
  return box;

  async function submitEntry(input: EntryInput, weeksText: string): Promise<void> {
    const weeks = parseWeekRanges(weeksText, draft.total_weeks);
    const normalized: EntryInput = { ...input, weeks };
    const errors = validateEntryInput(normalized, draft.total_weeks, slots);
    if (weeksText.trim() !== "" && weeks.length === 0) {
      errors.push({
        field: "weeks",
        code: "INVALID_FORMAT",
        message: "教学周格式无效；示例：1-8,10",
      });
    }
    if (errors.length > 0) {
      state.formErrors = errors;
      state.message = "";
      api.render();
      return;
    }
    const editing = state.entryForm?.logicalId;
    ctx.states.renderLoading(content, editing ? "保存课程修改" : "新增课程");
    let outcome;
    try {
      const request = editing
        ? buildEntryUpdateRequest(draft.id, editing, normalized)
        : buildEntryCreateRequest(draft.id, normalized);
      outcome = await sendWrite(ctx, request);
    } catch (error) {
      state.formErrors = [];
      state.message = `保存课程失败：${describeError(error)}`;
      api.render();
      return;
    }
    if (outcome.kind !== "ok") {
      state.formErrors = outcome.kind === "conflict" ? [] : outcome.info.fields;
      state.message = `保存课程失败：${writeFailureReason(outcome)}`;
      api.render();
      return;
    }
    const body = asRecord(outcome.body);
    const logicalId =
      editing ??
      (body && typeof body["logicalEntryId"] === "string"
        ? body["logicalEntryId"]
        : "");
    await api.refresh(() => {
      state.entryForm = null;
      state.formErrors = [];
      state.message = editing
        ? `已修改课程；logical_entry_id ${shortId(editing)} 保持不变。`
        : `已新增课程；新逻辑身份 ${shortId(logicalId)}。`;
      state.errors = [];
      state.conflictDiff = null;
    });
  }

  async function deleteEntry(entry: EntryWithWeeks): Promise<void> {
    if (
      !window.confirm(
        `删除课程「${entry.course_name}」？草稿移除该课程，逻辑身份与历史修订保留。`,
      )
    ) {
      return;
    }
    ctx.states.renderLoading(content, "删除课程");
    let outcome;
    try {
      outcome = await sendWrite(ctx, buildEntryDeleteRequest(draft.id, entry.logical_entry_id));
    } catch (error) {
      state.errors = [];
      state.message = `删除失败：${describeError(error)}`;
      api.render();
      return;
    }
    if (outcome.kind !== "ok") {
      state.errors = outcome.kind === "conflict" ? [] : outcome.info.fields;
      state.message = `删除失败：${writeFailureReason(outcome)}`;
      api.render();
      return;
    }
    await api.refresh(() => {
      state.entryForm = null;
      state.message = `已删除「${entry.course_name}」；逻辑身份 ${shortId(entry.logical_entry_id)} 保留。`;
      state.errors = [];
      state.conflictDiff = null;
    });
  }
}

function buildConfigSwitch(
  ctx: PluginContext,
  content: HTMLElement,
  data: LoadedData,
  state: PublishState,
  draft: Schedule,
  entries: EntryWithWeeks[],
  api: PublishApi,
): HTMLElement {
  const box = el("div", "sv-block");
  const row = el("div", "sv-toolbar");
  const select = el("select");
  const configs = allConfigsFor(data, draft.time_config_id);
  select.appendChild(new Option("不提供作息（按节次比对）", ""));
  for (const config of configs) {
    const opt = el("option", "", `${config.name}（v${config.version}）`);
    opt.value = config.id;
    select.appendChild(opt);
  }
  select.value = draft.time_config_id ?? "";
  row.appendChild(field("草稿使用的时间配置", select));
  row.appendChild(
    button("应用配置", () => {
      void applyConfig();
    }),
  );
  box.appendChild(row);
  box.appendChild(
    el(
      "p",
      "sv-hint",
      "切换配置只改草稿；发布时服务器会校验所有课程节次在该配置中完整定义。选「不提供作息」会清空配置，该课表只按节次参与比对。",
    ),
  );

  async function applyConfig(): Promise<void> {
    const configId = select.value;
    const currentId = draft.time_config_id ?? "";
    if (configId === currentId) {
      state.message = "配置未变化。";
      api.render();
      return;
    }
    const clearing = configId === "";
    const newSlots = clearing ? [] : configSlots(data, configId);
    const invalid = clearing ? [] : entries.filter((e) => resolveEntryInterval(e, newSlots) === null);
    ctx.states.renderLoading(content, clearing ? "清空作息配置" : "切换时间配置");
    let outcome;
    try {
      outcome = await sendWrite(
        ctx,
        {
          method: "PATCH",
          path: `/api/v1/schedules/${draft.id}`,
          body: { time_config_id: clearing ? null : configId },
        },
      );
    } catch (error) {
      state.errors = [];
      state.message = `切换配置失败：${describeError(error)}`;
      api.render();
      return;
    }
    if (outcome.kind !== "ok") {
      state.errors = outcome.kind === "conflict" ? [] : outcome.info.fields;
      state.message = `切换配置失败：${writeFailureReason(outcome)}`;
      api.render();
      return;
    }
    await api.refresh(() => {
      if (clearing) {
        state.message = "已清空作息：该课表只按节次参与比对，发布不再校验节次时间。";
      } else {
        state.message =
          invalid.length > 0
            ? `已切换时间配置；有 ${invalid.length} 门课程在新配置下节次未定义，发布会被服务器拒绝，请先调整。`
            : "已切换草稿时间配置。";
      }
      state.errors = [];
      state.conflictDiff = null;
    });
  }
  return box;
}

interface ImpactPreview {
  element: HTMLElement;
  report: ImpactAnalysisReport;
}

function buildImpactPreview(
  data: LoadedData,
  draft: Schedule,
  base: Schedule | null,
  entries: EntryWithWeeks[],
  baseEntries: EntryWithWeeks[],
  slots: TimeSlot[],
  baseSlots: TimeSlot[],
): ImpactPreview {
  const report = buildImpactReport(
    data,
    draft,
    base,
    entries,
    baseEntries,
    slots,
    baseSlots,
  );
  const counts = impactCounts(report);
  const box = el("section", "sv-block");
  box.appendChild(el("h2", "", "发布影响预览"));
  box.appendChild(
    el(
      "p",
      "sv-hint",
      "按服务器同一规则在本地计算；发布时服务器会再次分析。感想与留言同规则。",
    ),
  );
  const grid = el("div", "sv-impact-grid");
  const groups: Array<[string, string, ImpactAnalysisReport["unchanged"]]> = [
    ["未变化", "unchanged", report.unchanged],
    ["来源字段变化", "sourceChanged", report.sourceChanged],
    ["已脱钩", "detached", report.detached],
    ["歧义映射", "ambiguousMappings", report.ambiguousMappings],
  ];
  for (const [label, kind, items] of groups) {
    const col = el("div", `sv-impact-col${kind === "ambiguousMappings" && items.length > 0 ? " sv-danger" : ""}`);
    col.appendChild(el("h3", "", `${label}（${items.length}）`));
    if (items.length === 0) {
      col.appendChild(el("p", "", "无"));
    } else {
      const list = el("ul", "sv-impact-list");
      for (const item of items.slice(0, 8)) {
        const oldEntry = baseEntries.find(
          (e) => e.logical_entry_id === item.oldLogicalEntryId,
        );
        list.appendChild(
          el(
            "li",
            "",
            `${oldEntry?.course_name ?? shortId(item.oldLogicalEntryId)}・${describeImpactReason(
              item.reason,
            )}・${item.entryDate}`,
          ),
        );
      }
      if (items.length > 8) list.appendChild(el("li", "", `另有 ${items.length - 8} 条`));
      col.appendChild(list);
    }
    grid.appendChild(col);
  }
  box.appendChild(grid);
  box.appendChild(
    el(
      "p",
      "sv-meta tnum",
      `受影响讨论合计 ${counts.total} 条：未变化 ${counts.unchanged}，来源变化 ${counts.sourceChanged}，脱钩 ${counts.detached}，歧义 ${counts.ambiguousMappings}。`,
    ),
  );
  if (counts.total === 0) {
    box.appendChild(
      el("p", "sv-meta", "该学期暂无感想/留言受影响（或为首次发布）。"),
    );
  }
  if (blocksAutoPublish(report)) {
    box.appendChild(
      notice(
        "danger",
        `存在 ${report.ambiguousMappings.length} 条歧义映射，已阻断自动发布。请调整草稿条目消除拆分/合并歧义；当前版本未提供显式重关联接口，必要时请联系管理员。`,
      ),
    );
  }
  return { element: box, report };
}

function buildPublishSection(
  ctx: PluginContext,
  content: HTMLElement,
  data: LoadedData,
  state: PublishState,
  draft: Schedule,
  base: Schedule | null,
  report: ImpactAnalysisReport,
  entries: EntryWithWeeks[],
  api: PublishApi,
): HTMLElement {
  const box = el("section", "sv-block");
  box.appendChild(el("h2", "", "发布"));
  const blocked = blocksAutoPublish(report);
  box.appendChild(
    el(
      "p",
      "sv-meta tnum",
      `基线：${base ? `已发布 v${base.version}` : "无已发布版本"}；草稿 v${draft.version}；课程 ${entries.length} 门。`,
    ),
  );
  const actions = el("div", "sv-actions");
  const publishButton = button(
    `发布为当前版本（v${draft.version}）`,
    () => {
      void publish();
    },
    "",
  );
  publishButton.disabled = blocked;
  actions.appendChild(publishButton);
  if (blocked) actions.appendChild(el("span", "sv-meta", "歧义映射未解决，发布已禁用。"));
  box.appendChild(actions);
  box.appendChild(
    el(
      "p",
      "sv-hint",
      "发布携带 expectedBaseVersion；成功后旧当前版本归档为历史版本，历史不删除。",
    ),
  );
  if (state.conflictDiff) {
    box.appendChild(
      notice("danger", buildConflictNotice(state.conflictDiff)),
    );
    box.appendChild(buildDiffDetails(state.conflictDiff));
    const retry = el("div", "sv-actions");
    retry.appendChild(
      button("确认差异，重新发布", () => {
        void publish();
      }),
    );
    box.appendChild(retry);
  }

  async function publish(): Promise<void> {
    const latest = currentPublished(data, draft.term_name);
    const latestEntries = latest ? scheduleEntries(data, latest.id) : [];
    const latestSlots = latest ? configSlots(data, latest.time_config_id) : [];
    const latestReport = buildImpactReport(data, draft, latest, entries, latestEntries, configSlots(data, draft.time_config_id), latestSlots);
    const plan = buildPublishPlan({
      draftId: draft.id,
      expectedBaseVersion: latest?.version ?? 0,
      impact: latestReport,
    });
    if (plan.blocked) {
      state.errors = [];
      state.message = plan.reason ?? "存在歧义映射，不能自动发布。";
      state.conflictDiff = null;
      api.render();
      return;
    }
    ctx.states.renderLoading(content, "发布中");
    let outcome;
    try {
      outcome = await sendWrite(ctx, plan.request);
    } catch (error) {
      state.errors = [];
      state.message = `发布失败：${describeError(error)}`;
      api.render();
      return;
    }
    if (outcome.kind === "conflict") {
      await api.refresh((fresh) => {
        const freshBase = currentPublished(fresh, draft.term_name);
        const freshBaseEntries = freshBase ? scheduleEntries(fresh, freshBase.id) : [];
        const freshDraft = fresh.schedules.find((s) => s.id === draft.id) ?? draft;
        state.conflictDiff = diffEntrySets(
          freshBaseEntries,
          scheduleEntries(fresh, freshDraft.id),
        );
        state.message = "发布遇到 409 版本冲突：已重拉最新数据并展示草稿差异，请核对后重新发布。";
        state.errors = [];
        state.selectedId = draft.id;
      });
      return;
    }
    if (outcome.kind !== "ok") {
      state.errors = outcome.info.fields;
      state.message = `发布失败：${writeFailureReason(outcome)}`;
      state.conflictDiff = null;
      api.render();
      return;
    }
    const published = extractSchedule(outcome.body);
    await api.refresh(() => {
      state.message = `已发布 v${published?.version ?? draft.version} 为当前版本；旧版本已归档，历史保留。`;
      state.errors = [];
      state.conflictDiff = null;
      state.entryForm = null;
    });
  }
  return box;
}

function buildEntriesTable(
  entries: EntryWithWeeks[],
  slots: TimeSlot[],
  onEdit: ((entry: EntryWithWeeks) => void) | null,
  onDelete: ((entry: EntryWithWeeks) => void) | null,
  logicalId: ((entry: EntryWithWeeks) => string) | null,
): HTMLElement {
  if (entries.length === 0) {
    return el("p", "sv-meta", "暂无课程。");
  }
  const table = el("table", "sv-list");
  const thead = el("thead");
  const trh = el("tr");
  const headers = ["星期", "节次", "课程", "教师/地点", "时间与时长", "教学周"];
  if (onEdit || onDelete) headers.push("操作");
  for (const h of headers) trh.appendChild(el("th", "", h));
  thead.appendChild(trh);
  table.appendChild(thead);
  const tbodyEl = el("tbody");
  for (const entry of entries) {
    const tr = el("tr");
    tr.appendChild(el("td", "", weekdayShort(entry.weekday)));
    tr.appendChild(
      el(
        "td",
        "tnum",
        `${entry.start_slot_no === entry.end_slot_no ? entry.start_slot_no : `${entry.start_slot_no}–${entry.end_slot_no}`}`,
      ),
    );
    const course = el("td");
    course.appendChild(el("span", "sv-strong", entry.course_name));
    if (logicalId) {
      course.appendChild(
        el(
          "span",
          "sv-cell-sub tnum",
          `logical ${shortId(logicalId(entry))}・${slotLabelRange(
            slots,
            entry.weekday,
            entry.start_slot_no,
            entry.end_slot_no,
          )}`,
        ),
      );
    }
    tr.appendChild(course);
    const who = el("td");
    who.appendChild(el("span", "", entry.teacher ?? "—"));
    who.appendChild(el("span", "sv-cell-sub", entry.location ?? "—"));
    tr.appendChild(who);
    const time = el("td");
    time.appendChild(el("span", "tnum", formatInterval(entry, slots) ?? "—"));
    const duration = entryDurationDisplay(entry, slots);
    time.appendChild(el("span", "sv-cell-sub", duration?.text ?? "节次未在配置中定义"));
    tr.appendChild(time);
    tr.appendChild(el("td", "tnum", formatWeekRanges(entry.weeks)));
    if (onEdit || onDelete) {
      const ops = el("td", "sv-actions");
      if (onEdit) ops.appendChild(button("编辑", () => onEdit(entry)));
      if (onDelete) ops.appendChild(button("删除", () => onDelete(entry)));
      tr.appendChild(ops);
    }
    tbodyEl.appendChild(tr);
  }
  table.appendChild(tbodyEl);
  return table;
}

function buildEntryForm(
  form: EntryForm,
  slots: TimeSlot[],
  totalWeeks: number,
  errors: ValidationError[],
  onSubmit: (input: EntryInput, weeksText: string) => void,
  onCancel: () => void,
  onWeekdayChange: (weekday: number) => void,
): HTMLElement {
  const box = el("section", "sv-day-editor");
  const head = el("div", "sv-day-head");
  head.appendChild(
    el("h3", "", form.logicalId ? `编辑课程（logical ${shortId(form.logicalId)}）` : "添加课程"),
  );
  box.appendChild(head);
  if (errors.length > 0) box.appendChild(errorBox("课程校验未通过", errors));

  const grid = el("div", "sv-form-grid");
  const weekday = el("select");
  for (let w = 1; w <= 7; w += 1) {
    const opt = el("option", "", weekdayLabel(w));
    opt.value = String(w);
    weekday.appendChild(opt);
  }
  weekday.value = String(form.input.weekday);
  weekday.addEventListener("change", () => onWeekdayChange(Number(weekday.value)));
  grid.appendChild(field("星期", weekday));

  const day = slotsOfDay(slots, form.input.weekday);
  const start = el("select");
  const end = el("select");
  for (const slot of day) {
    const s1 = el("option", "", `${slot.slot_no}・${slot.label}`);
    s1.value = String(slot.slot_no);
    start.appendChild(s1);
    const s2 = el("option", "", `${slot.slot_no}・${slot.label}`);
    s2.value = String(slot.slot_no);
    end.appendChild(s2);
  }
  start.value = String(form.input.start_slot_no);
  end.value = String(form.input.end_slot_no);
  start.addEventListener("change", () => {
    form.input.start_slot_no = Number(start.value);
  });
  end.addEventListener("change", () => {
    form.input.end_slot_no = Number(end.value);
  });
  grid.appendChild(field("起始节", start));
  grid.appendChild(field("结束节", end));

  const course = textInput(form.input.course_name, (value) => {
    form.input.course_name = value;
  });
  grid.appendChild(field("课程名", course));
  const teacher = textInput(form.input.teacher ?? "", (value) => {
    form.input.teacher = value;
  });
  grid.appendChild(field("教师（可选）", teacher));
  const location = textInput(form.input.location ?? "", (value) => {
    form.input.location = value;
  });
  grid.appendChild(field("地点（可选）", location));
  const weeks = textInput(form.weeksText, (value) => {
    form.weeksText = value;
  });
  weeks.placeholder = "1-8,10";
  grid.appendChild(field(`教学周（1–${totalWeeks}，示例 1-8,10）`, weeks));
  box.appendChild(grid);

  const actions = el("div", "sv-actions");
  actions.appendChild(
    button(form.logicalId ? "保存修改" : "添加课程", () => {
      onSubmit({ ...form.input }, form.weeksText);
    }),
  );
  actions.appendChild(button("取消", onCancel));
  box.appendChild(actions);
  return box;
}

function buildCreateForm(
  ctx: PluginContext,
  content: HTMLElement,
  data: LoadedData,
  state: PublishState,
  api: PublishApi,
): HTMLElement {
  const box = el("section", "sv-block");
  box.appendChild(el("h2", "", "新建学期课表"));
  const configs = ownConfigs(data);
  if (configs.length === 0) {
    box.appendChild(
      notice(
        "warn",
        "还没有自己的节次时间配置。请先在「节次时间配置」创建并确认默认模板，再新建学期课表。",
      ),
    );
    const linkRow = el("div", "sv-actions");
    const a = el("a", "", "前往节次时间配置");
    a.href = "#/plugins/schedule-view/time-config";
    linkRow.appendChild(a);
    box.appendChild(linkRow);
    return box;
  }
  const grid = el("div", "sv-form-grid");
  const term = textInput(state.createForm.term_name, (v) => {
    state.createForm.term_name = v;
  });
  grid.appendChild(field("学期名称", term));
  const start = dateInput(state.createForm.term_start_date, (v) => {
    state.createForm.term_start_date = v;
  });
  grid.appendChild(field("学期开始日（YYYY-MM-DD）", start));
  const end = dateInput(state.createForm.term_end_date, (v) => {
    state.createForm.term_end_date = v;
  });
  grid.appendChild(field("学期结束日（YYYY-MM-DD）", end));
  const weeks = textInput(state.createForm.total_weeks, (v) => {
    state.createForm.total_weeks = v;
  });
  weeks.type = "number";
  grid.appendChild(field("教学周总数", weeks));
  const config = el("select");
  config.appendChild(new Option("不提供作息（按节次比对）", ""));
  for (const c of configs) {
    const opt = el("option", "", `${c.name}（v${c.version}）`);
    opt.value = c.id;
    config.appendChild(opt);
  }
  config.value = state.createForm.time_config_id || configs[0]?.id || "";
  config.addEventListener("change", () => {
    state.createForm.time_config_id = config.value;
  });
  grid.appendChild(field("时间配置", config));
  box.appendChild(grid);

  if (state.formErrors.length > 0) {
    box.appendChild(errorBox("新建课表校验未通过", state.formErrors));
  }
  const actions = el("div", "sv-actions");
  actions.appendChild(
    button("创建草稿", () => {
      void create();
    }),
  );
  actions.appendChild(
    button("取消", () => {
      state.createOpen = false;
      state.formErrors = [];
      api.render();
    }),
  );
  box.appendChild(actions);

  async function create(): Promise<void> {
    const input = {
      term_name: state.createForm.term_name.trim(),
      term_start_date: state.createForm.term_start_date,
      term_end_date: state.createForm.term_end_date,
      total_weeks: Number(state.createForm.total_weeks),
      time_config_id: config.value || null,
    };
    const errors = validateScheduleDraftInput(input);
    if (errors.length > 0) {
      state.formErrors = errors;
      state.message = "";
      api.render();
      return;
    }
    ctx.states.renderLoading(content, "创建学期草稿");
    let outcome;
    try {
      outcome = await sendWrite(ctx, buildScheduleCreateRequest(input));
    } catch (error) {
      state.formErrors = [];
      state.message = `创建失败：${describeError(error)}`;
      api.render();
      return;
    }
    if (outcome.kind !== "ok") {
      state.formErrors = outcome.kind === "conflict" ? [] : outcome.info.fields;
      state.message = `创建失败：${writeFailureReason(outcome)}`;
      api.render();
      return;
    }
    const created = extractSchedule(outcome.body);
    await api.refresh(() => {
      state.createOpen = false;
      state.createForm.term_name = "";
      state.createForm.term_start_date = "";
      state.createForm.term_end_date = "";
      state.createForm.total_weeks = "16";
      state.formErrors = [];
      state.term = created?.term_name ?? input.term_name;
      state.selectedId = created?.id ?? "";
      state.message = `已创建学期「${input.term_name}」草稿 v${created?.version ?? "?"}；可继续添加课程。`;
      state.errors = [];
      state.conflictDiff = null;
    });
  }
  return box;
}

function buildImpactReport(
  data: LoadedData,
  draft: Schedule,
  base: Schedule | null,
  entries: EntryWithWeeks[],
  baseEntries: EntryWithWeeks[],
  slots: TimeSlot[],
  baseSlots: TimeSlot[],
): ImpactAnalysisReport {
  const oldIds = new Set(baseEntries.map((e) => e.id));
  const discussions = base
    ? data.discussions.filter((d) =>
        baseEntries.some((e) => e.logical_entry_id === d.logical_entry_id),
      )
    : [];
  return analyzeImpactPreview({
    termStartDate: draft.term_start_date,
    discussions,
    oldEntries: baseEntries,
    oldWeeks: data.weeks.filter((w) => oldIds.has(w.entry_id)),
    newEntries: entries,
    newWeeks: data.weeks.filter((w) => entries.some((e) => e.id === w.entry_id)),
    oldTimeSlots: baseSlots,
    newTimeSlots: slots,
    mappings: proposeEntryMappings(baseEntries, entries),
  });
}

function entriesSummary(entries: EntryWithWeeks[], slots: TimeSlot[]): HTMLElement {
  const box = el("div", "sv-inline");
  box.appendChild(el("span", "sv-strong tnum", `${entries.length} 门课程`));
  const missing = entries.filter((e) => resolveEntryInterval(e, slots) === null).length;
  if (missing > 0) {
    box.appendChild(
      el("span", "sv-badge warn tnum", `${missing} 门节次未在配置中定义`),
    );
  }
  return box;
}

function currentPublished(data: LoadedData, term: string): Schedule | null {
  return (
    data.schedules.find(
      (s) =>
        s.term_name === term &&
        s.status === "published" &&
        s.is_current &&
        s.owner_id === currentUserId(data),
    ) ?? null
  );
}

function uniqueOwnTerms(schedules: readonly Schedule[]): string[] {
  return [...new Set(schedules.map((s) => s.term_name))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
}

function ownConfigs(data: LoadedData): TimeConfig[] {
  const me = currentUserId(data);
  return data.configs
    .filter((c) => c.user_id === me)
    .sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : b.version - a.version,
    );
}

function allConfigsFor(data: LoadedData, currentId: string | null): TimeConfig[] {
  const list = [...ownConfigs(data)];
  const current = data.configs.find((c) => c.id === currentId);
  if (current && !list.some((c) => c.id === current.id)) list.unshift(current);
  return list;
}

function defaultEntryInput(schedule: Schedule, slots: TimeSlot[]): EntryInput {
  const day = slotsOfDay(slots, 1);
  return {
    weekday: 1,
    start_slot_no: day[0]?.slot_no ?? 1,
    end_slot_no: day[day.length - 1]?.slot_no ?? 1,
    course_name: "",
    teacher: "",
    location: "",
    weeks: range(1, schedule.total_weeks),
  };
}

function range(start: number, end: number): number[] {
  const out: number[] = [];
  for (let i = start; i <= end; i += 1) out.push(i);
  return out;
}

function textInput(value: string, onInput: (value: string) => void): HTMLInputElement {
  const input = el("input");
  input.type = "text";
  input.value = value;
  input.addEventListener("input", () => onInput(input.value));
  return input;
}

function dateInput(value: string, onInput: (value: string) => void): HTMLInputElement {
  const input = el("input");
  input.type = "date";
  input.value = value;
  input.addEventListener("input", () => onInput(input.value));
  return input;
}

function errorBox(title: string, errors: ValidationError[]): HTMLElement {
  const box = el("div", "sv-errors");
  box.appendChild(el("p", "sv-strong", `${title}：${errors.length} 项`));
  const list = el("ul");
  for (const e of errors.slice(0, 20)) {
    list.appendChild(el("li", "", `${e.field}：${e.message}（${e.code}）`));
  }
  if (errors.length > 20) list.appendChild(el("li", "", `另有 ${errors.length - 20} 项`));
  box.appendChild(list);
  return box;
}

function buildDiffDetails(diff: EntrySetDiff): HTMLElement {
  const box = el("div", "sv-block");
  const list = el("ul", "sv-impact-list");
  for (const e of diff.added) list.appendChild(el("li", "", `新增：${e.course_name}`));
  for (const e of diff.removed) list.appendChild(el("li", "", `删除：${e.course_name}`));
  for (const c of diff.changed) {
    list.appendChild(
      el(
        "li",
        "",
        `修改：${c.draft.course_name}（${c.fields
          .map((f) => FIELD_LABELS[f] ?? f)
          .join("、")}）`,
      ),
    );
  }
  if (!diff.hasChanges) list.appendChild(el("li", "", "草稿与最新已发布版本内容一致。"));
  box.appendChild(list);
  box.appendChild(
    el(
      "p",
      "sv-hint",
      "若刚发生他人发布，客户端同步可能存在短暂延迟；请稍候刷新后再发布。",
    ),
  );
  return box;
}

function statusLabel(status: Schedule["status"]): string {
  switch (status) {
    case "draft":
      return "草稿";
    case "published":
      return "已发布";
    case "archived":
      return "已归档";
  }
}

function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

function asRecord(value: unknown): Row | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : null;
}

function extractSchedule(body: unknown): Schedule | null {
  const rec = asRecord(body);
  const raw = rec ? asRecord(rec["schedule"]) : null;
  if (!raw) return null;
  const status = String(raw["status"] ?? "draft");
  return {
    id: String(raw["id"] ?? ""),
    owner_id: String(raw["owner_id"] ?? ""),
    term_name: String(raw["term_name"] ?? ""),
    term_start_date: String(raw["term_start_date"] ?? ""),
    term_end_date: String(raw["term_end_date"] ?? ""),
    total_weeks: Number(raw["total_weeks"] ?? 1),
    time_config_id: String(raw["time_config_id"] ?? ""),
    status: status === "published" || status === "archived" ? status : "draft",
    is_current: raw["is_current"] === true || raw["is_current"] === 1,
    version: Number(raw["version"] ?? 1),
    published_at:
      typeof raw["published_at"] === "string" ? raw["published_at"] : null,
    created_at: typeof raw["created_at"] === "string" ? raw["created_at"] : "",
    updated_at: typeof raw["updated_at"] === "string" ? raw["updated_at"] : "",
  };
}
