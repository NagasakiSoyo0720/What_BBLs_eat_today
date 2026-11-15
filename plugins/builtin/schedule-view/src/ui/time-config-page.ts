// 节次时间配置编辑页（effect shell）：0..30 节/天、可命名、默认模板需确认、
// 复制到周一至周五/全周、PUT 克隆新版本提示（§6.2）。
import type { PluginContext } from "../../../../../frontend/src/registry";
import {
  buildTimeConfigCreateRequest,
  buildTimeConfigUpdateRequest,
  writeFailureReason,
} from "../core/publish";
import {
  appendSlot,
  buildDefaultTemplate,
  copyDaySlots,
  DEFAULT_TEMPLATE,
  referencedByAnySchedule,
  referencedByPublished,
  removeSlot,
  renumberDay,
  slotsOfDay,
  sortSlots,
} from "../core/templates";
import {
  hasErrors,
  summarizeValidationErrors,
  validateTimeConfig,
} from "../core/validate";
import { weekdayLabel } from "../core/time";
import type { TimeConfig, TimeSlot, ValidationError } from "../core/types";
import {
  configSlots,
  currentUserId,
  describeError,
  loadData,
  sendWrite,
  type LoadedData,
  type Row,
} from "./data";
import { button, el, field, notice } from "./dom";
import { mountPage, renderLoadFailure, requireLogin } from "./shell";
import { isConfigDraftDirty } from "./page-state";

interface ConfigState {
  selectedId: string;
  nameDraft: string;
  slots: TimeSlot[];
  createName: string;
  createConfirmed: boolean;
  message: string;
  errors: ValidationError[];
}

interface ConfigApi {
  render(): void;
  afterWrite(message: string, selectedId?: string, errors?: ValidationError[]): Promise<void>;
}

function ownConfigs(data: LoadedData): TimeConfig[] {
  const me = currentUserId(data);
  return data.configs
    .filter((c) => c.user_id === me)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : b.version - a.version));
}

function initialState(data: LoadedData): ConfigState {
  const configs = ownConfigs(data);
  const selected = configs[0];
  return {
    selectedId: selected?.id ?? "",
    nameDraft: selected?.name ?? "",
    slots: selected ? configSlots(data, selected.id) : [],
    createName: "",
    createConfirmed: false,
    message: "",
    errors: [],
  };
}

export async function renderTimeConfigPage(
  ctx: PluginContext,
  root: HTMLElement,
): Promise<void> {
  const { content } = mountPage(ctx, root, "config");
  ctx.states.renderLoading(content, "加载节次时间配置");
  let data: LoadedData;
  try {
    data = await loadData(ctx);
  } catch (error) {
    renderLoadFailure(ctx, content, describeError(error), () => {
      void renderTimeConfigPage(ctx, root);
    });
    return;
  }
  if (!(await requireLogin(ctx, data, content))) return;

  const state = initialState(data);
  const api: ConfigApi = {
    render: () => renderConfigBody(ctx, content, data, state, api),
    afterWrite: async (message, selectedId, errors = []) => {
      ctx.states.renderLoading(content, "刷新配置");
      try {
        data = await loadData(ctx);
      } catch (error) {
        renderLoadFailure(ctx, content, describeError(error), () => {
          void renderTimeConfigPage(ctx, root);
        });
        return;
      }
      if (selectedId !== undefined) {
        state.selectedId = selectedId;
        const config = data.configs.find((c) => c.id === selectedId);
        state.nameDraft = config?.name ?? state.nameDraft;
        state.slots = config ? configSlots(data, config.id) : [];
      }
      state.message = message;
      state.errors = errors;
      api.render();
    },
  };
  api.render();
}

function renderConfigBody(
  ctx: PluginContext,
  content: HTMLElement,
  data: LoadedData,
  state: ConfigState,
  api: ConfigApi,
): void {
  content.replaceChildren();
  if (data.decodeFailures.length > 0) {
    content.appendChild(
      notice(
        "warn",
        `有 ${data.decodeFailures.length} 条数据未能载入：这些条目已跳过；可刷新重试或联系课表所有者修正数据。`,
      ),
    );
  }
  if (state.message) content.appendChild(notice("success", state.message));
  if (state.errors.length > 0) content.appendChild(errorBox(state.errors));
  // C-1：先渲染空态会调用 replaceChildren()，把随后 append 的建表表单一起清掉，
  // 结果是"零配置 → 空白页 → 用户无路可走"。表单先挂上，空态渲染到独立容器。
  content.appendChild(buildCreateForm(ctx, content, state, api));

  const configs = ownConfigs(data);
  if (configs.length === 0) {
    const slot = el("div");
    content.appendChild(slot);
    ctx.states.renderEmpty(
      slot,
      "还没有节次时间配置",
      "先确认默认作息模板创建一份配置；之后可在编辑器中改为自己的作息。",
    );
    return;
  }
  if (!configs.some((c) => c.id === state.selectedId)) {
    const first = configs[0];
    state.selectedId = first.id;
    state.nameDraft = first.name;
    state.slots = configSlots(data, first.id);
  }
  const layout = el("div", "sv-config-layout");
  const list = el("div", "sv-config-list");
  for (const config of configs) {
    const b = button("", () => selectConfig(config), "sv-config-item");
    b.appendChild(el("span", "sv-strong", config.name));
    b.appendChild(
      el(
        "span",
        "sv-meta tnum",
        `v${config.version}・${configSlots(data, config.id).length} 节`,
      ),
    );
    if (config.id === state.selectedId) b.setAttribute("aria-current", "true");
    list.appendChild(b);
  }
  layout.appendChild(list);
  layout.appendChild(buildEditor(ctx, content, data, state, api, configs));
  content.appendChild(layout);

  function selectConfig(config: TimeConfig): void {
    // U5.8：切换配置前保护未保存草稿，禁止静默丢弃。
    const savedConfig = configs.find((c) => c.id === state.selectedId);
    const dirty = isConfigDraftDirty(
      { name: state.nameDraft, slots: sortSlots(state.slots) as unknown as Record<string, unknown>[] },
      {
        name: savedConfig?.name ?? "",
        slots: sortSlots(configSlots(data, state.selectedId)) as unknown as Record<string, unknown>[],
      },
    );
    if (config.id !== state.selectedId && dirty && !window.confirm("当前配置有未保存修改，切换会丢弃。继续？")) {
      return;
    }
    state.selectedId = config.id;
    state.nameDraft = config.name;
    state.slots = configSlots(data, config.id);
    state.message = "";
    state.errors = [];
    api.render();
  }
}

function buildCreateForm(
  ctx: PluginContext,
  content: HTMLElement,
  state: ConfigState,
  api: ConfigApi,
): HTMLElement {
  const box = el("section", "sv-block");
  box.appendChild(el("h2", "", "新建节次时间配置"));
  const grid = el("div", "sv-form-grid");
  const name = el("input");
  name.type = "text";
  name.placeholder = "例如：2026 春季作息";
  name.value = state.createName;
  name.addEventListener("input", () => {
    state.createName = name.value;
  });
  grid.appendChild(field("配置名称（用户可命名）", name));
  box.appendChild(grid);

  const summary = el("div", "sv-warn");
  summary.append(
    el("p", "sv-strong", `默认模板：${DEFAULT_TEMPLATE.name}`),
    el(
      "p",
      "sv-meta",
      `${DEFAULT_TEMPLATE.description} 共 ${DEFAULT_TEMPLATE.weekdays.length} 天 × ${DEFAULT_TEMPLATE.slots.length} 节。`,
    ),
  );
  box.appendChild(summary);

  const preview = el("table");
  const thead = el("thead");
  const trh = el("tr");
  for (const h of ["节次", "显示名", "开始", "结束"]) trh.appendChild(el("th", "", h));
  thead.appendChild(trh);
  preview.appendChild(thead);
  const tbody = el("tbody");
  for (const slot of DEFAULT_TEMPLATE.slots) {
    const tr = el("tr");
    tr.appendChild(el("td", "tnum", String(slot.slot_no)));
    tr.appendChild(el("td", "", slot.label));
    tr.appendChild(el("td", "tnum", slot.start_time));
    tr.appendChild(el("td", "tnum", slot.end_time));
    tbody.appendChild(tr);
  }
  preview.appendChild(tbody);
  box.appendChild(preview);

  const confirmBox = el("label", "sv-inline");
  const check = el("input");
  check.type = "checkbox";
  check.checked = state.createConfirmed;
  check.addEventListener("change", () => {
    state.createConfirmed = check.checked;
  });
  confirmBox.append(check, el("span", "", "我已确认使用上述默认模板创建配置"));
  box.appendChild(confirmBox);

  const actions = el("div", "sv-actions");
  const create = button(
    "创建配置",
    () => {
      void createConfig();
    },
    "",
  );
  create.disabled = !state.createConfirmed;
  actions.appendChild(create);
  box.appendChild(actions);

  async function createConfig(): Promise<void> {
    if (!state.createConfirmed) return;
    const slots = buildDefaultTemplate();
    const errors = validateTimeConfig(slots);
    if (hasErrors(errors)) {
      state.errors = errors;
      state.message = "默认模板校验失败：";
      api.render();
      return;
    }
    ctx.states.renderLoading(content, "创建配置");
    let outcome;
    try {
      outcome = await sendWrite(
        ctx,
        buildTimeConfigCreateRequest(state.createName.trim() || DEFAULT_TEMPLATE.name, slots),
      );
    } catch (error) {
      state.errors = [];
      state.message = `创建失败：${describeError(error)}`;
      api.render();
      return;
    }
    if (outcome.kind !== "ok") {
      state.errors = outcome.kind === "conflict" ? [] : outcome.info.fields;
      state.message = `创建失败：${writeFailureReason(outcome)}`;
      api.render();
      return;
    }
    const config = extractConfig(outcome.body);
    state.createName = "";
    state.createConfirmed = false;
    await api.afterWrite(
      config
        ? `已创建配置「${config.name}」v${config.version}`
        : "配置已创建",
      config?.id,
    );
  }
  return box;
}

function buildEditor(
  ctx: PluginContext,
  content: HTMLElement,
  data: LoadedData,
  state: ConfigState,
  api: ConfigApi,
  configs: TimeConfig[],
): HTMLElement {
  const config = configs.find((c) => c.id === state.selectedId) ?? configs[0];
  const box = el("div");
  const heading = el("div", "sv-day-head");
  const left = el("div", "sv-inline");
  const name = el("input");
  name.type = "text";
  name.value = state.nameDraft;
  name.addEventListener("input", () => {
    state.nameDraft = name.value;
  });
  left.append(el("span", "sv-strong", "配置名称"), name);
  heading.appendChild(left);
  heading.appendChild(
    el("span", "sv-meta tnum", `版本 v${config.version}・共 ${state.slots.length} 节`),
  );
  box.appendChild(heading);

  const publishedRef = referencedByPublished(config.id, data.schedules);
  const anyRef = referencedByAnySchedule(config.id, data.schedules);
  if (publishedRef) {
    box.appendChild(
      notice(
        "warn",
        "该配置被已发布课表引用：保存将经 PUT 复制为新版本，历史课表继续引用旧版本，不受影响。",
      ),
    );
  } else if (anyRef) {
    box.appendChild(
      notice("notice", "该配置被课表（含草稿）引用。保存仍会生成新版本；如需套用请在课表草稿中切换配置版本。"),
    );
  }
  box.appendChild(
    el(
      "p",
      "sv-hint",
      "每天 0–30 节；每节可不同时长；课间休息不建节次，节与节之间留空即可。修改不会自动保存。",
    ),
  );

  for (let weekday = 1; weekday <= 7; weekday += 1) {
    box.appendChild(buildDay(state, api, weekday));
  }

  const actions = el("div", "sv-actions");
  actions.appendChild(
    button(
      "保存（PUT 克隆新版本）",
      () => {
        void saveConfig();
      },
      "",
    ),
  );
  actions.appendChild(
    button(
      "撤销未保存修改",
      () => {
        state.slots = configSlots(data, config.id);
        state.nameDraft = config.name;
        state.errors = [];
        state.message = "";
        api.render();
      },
    ),
  );
  box.appendChild(actions);

  async function saveConfig(): Promise<void> {
    const sorted = sortSlots(state.slots);
    const errors = validateTimeConfig(sorted);
    if (hasErrors(errors)) {
      state.errors = errors;
      state.message = `未保存：${summarizeValidationErrors(errors)}`;
      api.render();
      return;
    }
    ctx.states.renderLoading(content, "保存配置");
    let outcome;
    try {
      outcome = await sendWrite(
        ctx,
        buildTimeConfigUpdateRequest(config.id, state.nameDraft.trim(), sorted),
      );
    } catch (error) {
      state.errors = [];
      state.message = `保存失败：${describeError(error)}`;
      api.render();
      return;
    }
    if (outcome.kind !== "ok") {
      state.errors = outcome.kind === "conflict" ? [] : outcome.info.fields;
      state.message = `保存失败：${writeFailureReason(outcome)}`;
      api.render();
      return;
    }
    const body = asRecord(outcome.body);
    const cloned = body?.["cloned"] === true;
    const created = extractConfig(outcome.body);
    await api.afterWrite(
      cloned
        ? `已复制为新版本${created ? `「${created.name}」v${created.version}` : ""}；历史课表不受影响。`
        : "配置已保存",
      created?.id,
    );
  }
  return box;
}

function buildDay(
  state: ConfigState,
  api: ConfigApi,
  weekday: number,
): HTMLElement {
  const box = el("section", "sv-day-editor");
  const head = el("div", "sv-day-head");
  const title = el("h3", "", weekdayLabel(weekday));
  head.appendChild(title);
  const actions = el("div", "sv-actions");
  const count = slotsOfDay(state.slots, weekday).length;
  head.appendChild(el("span", "sv-meta tnum", `${count} 节`));

  actions.appendChild(
    button("追加节次", () => {
      const result = appendSlot(state.slots, weekday);
      if (result.error) {
        state.message = result.error;
        state.errors = [];
      } else {
        state.slots = result.slots;
        state.message = "";
      }
      api.render();
    }),
  );
  actions.appendChild(
    button("复制到周一至周五", () => {
      copyFrom(weekday, [1, 2, 3, 4, 5], "周一至周五");
    }),
  );
  actions.appendChild(
    button("复制到全周", () => {
      copyFrom(weekday, [1, 2, 3, 4, 5, 6, 7], "全周");
    }),
  );
  actions.appendChild(
    button("重新编号", () => {
      state.slots = renumberDay(state.slots, weekday);
      state.message = `已重排${weekdayLabel(weekday)}序号为 1..n`;
      api.render();
    }),
  );
  head.appendChild(actions);
  box.appendChild(head);

  const daySlots = slotsOfDay(state.slots, weekday);
  if (daySlots.length === 0) {
    box.appendChild(el("p", "sv-empty-day", "当天暂无节次。"));
    return box;
  }
  const table = el("table", "sv-slot-table");
  const thead = el("thead");
  const trh = el("tr");
  for (const h of ["序号", "显示名", "开始 HH:mm", "结束 HH:mm", "操作"]) {
    trh.appendChild(el("th", "", h));
  }
  thead.appendChild(trh);
  table.appendChild(thead);
  const tbody = el("tbody");
  for (const slot of daySlots) {
    const tr = el("tr");
    const index = state.slots.findIndex((s) => s === slot);
    const invalid = state.errors.length > 0;
    tr.appendChild(inputCell("number", String(slot.slot_no), "sv-num", (value) => {
      updateSlot(index, { slot_no: Number(value) });
    }, invalid));
    tr.appendChild(inputCell("text", slot.label, "", (value) => {
      updateSlot(index, { label: value });
    }, invalid));
    tr.appendChild(inputCell("time", slot.start_time, "sv-time", (value) => {
      updateSlot(index, { start_time: value });
    }, invalid));
    tr.appendChild(inputCell("time", slot.end_time, "sv-time", (value) => {
      updateSlot(index, { end_time: value });
    }, invalid));
    const op = el("td", "sv-op");
    op.appendChild(
      button("删除", () => {
        state.slots = removeSlot(state.slots, weekday, slot.slot_no);
        state.message = "已删除节次（未保存）；如出现序号断档，可点「重新编号」。";
        api.render();
      }),
    );
    tr.appendChild(op);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  box.appendChild(table);

  function updateSlot(index: number, patch: Partial<TimeSlot>): void {
    if (index < 0 || index >= state.slots.length) return;
    state.slots = state.slots.map((s, i) => (i === index ? { ...s, ...patch } : s));
    state.message = "";
  }

  function copyFrom(source: number, targets: number[], label: string): void {
    const affected = targets.filter((w) => w !== source && slotsOfDay(state.slots, w).length > 0);
    if (affected.length > 0 && !window.confirm(`将覆盖${label}中已有的节次，继续？`)) return;
    state.slots = copyDaySlots(state.slots, source, targets);
    state.message = `已将${weekdayLabel(source)}复制到${label}（未保存）`;
    state.errors = [];
    api.render();
  }
  return box;
}

function inputCell(
  type: string,
  value: string,
  cls: string,
  onInput: (value: string) => void,
  invalid = false,
): HTMLTableCellElement {
  const td = el("td", cls);
  const input = el("input");
  input.type = type;
  if (type === "time") input.step = "60";
  input.value = value;
  if (invalid) {
    input.setAttribute("aria-invalid", "true");
    input.setAttribute("aria-describedby", "tc-error-summary");
  }
  input.addEventListener("input", () => onInput(input.value));
  td.appendChild(input);
  return td;
}

function errorBox(errors: ValidationError[]): HTMLElement {
  const box = el("div", "sv-errors");
  box.id = "tc-error-summary";
  box.setAttribute("role", "alert");
  box.setAttribute("aria-live", "assertive");
  box.appendChild(el("p", "sv-strong", `校验未通过：${errors.length} 项`));
  const list = el("ul");
  for (const e of errors.slice(0, 20)) {
    list.appendChild(el("li", "", `${e.field}：${e.message}（${e.code}）`));
  }
  if (errors.length > 20) list.appendChild(el("li", "", `另有 ${errors.length - 20} 项`));
  box.appendChild(list);
  return box;
}

function asRecord(value: unknown): Row | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : null;
}

function extractConfig(body: unknown): TimeConfig | null {
  const rec = asRecord(body);
  const raw = rec ? asRecord(rec["config"]) : null;
  if (!raw) return null;
  return {
    id: String(raw["id"] ?? ""),
    user_id: String(raw["user_id"] ?? ""),
    name: String(raw["name"] ?? ""),
    version: Number(raw["version"] ?? 1),
    created_at: String(raw["created_at"] ?? ""),
  };
}
