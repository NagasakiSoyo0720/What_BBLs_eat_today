// PDF 导入插件 —— effect shell / 页面编排（§8.1）。
// 只做四件事：调用主机 API、调用 pure core、把结果渲染到本插件 Shadow Root、响应用户操作。
// 业务规则（校验/映射/质量/去重/发布输入与响应解释）全部在 src/core/。
import type { PluginContext } from "../../../../../frontend/src/registry";
import type { ErrorInfo } from "../../../../../frontend/src/ui/states";
import type {
  AlgorithmOutcome,
  DraftEntry,
  DraftState,
  MapResult,
  NormalizedText,
  PdfMeta,
  QualityReport,
  ScheduleBinding,
  TextLayerInfo,
  TimeSlotLike,
  UnmappedLine,
  ValidationResult,
} from "../core/types";
import { describeIssues, noTextLayerIssue, validatePdfMeta } from "../core/validate";
import { normalizeText } from "../core/normalize";
import { formatTimeRange, mapFields, resolveTimes, weekdayLabel } from "../core/fields";
import { qualityChecks, dedupe } from "../core/quality";
import {
  addEntry,
  createDraft,
  formatWeeks,
  markConflicts,
  parseWeeksInput,
  removeEntry,
  updateEntry,
  type DraftPatch,
} from "../core/draft";
import {
  buildPublishInput,
  impactSummary,
  validateBinding,
} from "../core/publish";
import { PdfExtractionError, extractPdf, signatureOf } from "./extract";
import { PLUGIN_CSS } from "./styles";
import {
  invokeImpact,
  invokePublish,
  probeAlgorithms,
  probeDataQuery,
} from "./publisher";

// ---------------------------------------------------------------------------
// 主机返回值的防御性读取（内核数据视为不可信输入）
// ---------------------------------------------------------------------------

interface UserRow {
  id: string;
  username: string;
  display_name: string;
}

interface ConfigRow {
  id: string;
  name: string;
  version: number;
}

interface SlotRow extends TimeSlotLike {
  id: string;
  config_id: string;
}

interface ScheduleRow {
  id: string;
  owner_id: string;
  term_name: string;
  term_start_date: string;
  term_end_date: string;
  total_weeks: number;
  time_config_id: string;
  status: string;
  version: number;
}

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asStr(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asInt(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asRows(value: unknown): Obj[] {
  return Array.isArray(value) ? value.filter(isObj) : [];
}

function asUser(value: unknown): UserRow | null {
  if (!isObj(value) || typeof value.id !== "string") return null;
  return {
    id: value.id,
    username: asStr(value.username),
    display_name: asStr(value.display_name) || asStr(value.username),
  };
}

function asConfig(value: Obj): ConfigRow | null {
  const id = asStr(value.id);
  if (!id) return null;
  return { id, name: asStr(value.name) || "未命名配置", version: asInt(value.version, 1) };
}

function asSlot(value: Obj): SlotRow | null {
  const id = asStr(value.id);
  const configId = asStr(value.config_id);
  const weekday = asInt(value.weekday);
  const slotNo = asInt(value.slot_no);
  const start = asStr(value.start_time);
  const end = asStr(value.end_time);
  if (!id || !configId || weekday < 1 || weekday > 7 || slotNo < 1) return null;
  return {
    id,
    config_id: configId,
    weekday,
    slot_no: slotNo,
    start_time: start,
    end_time: end,
    label: asStr(value.label),
  };
}

function asSchedule(value: Obj): ScheduleRow | null {
  const id = asStr(value.id);
  const owner = asStr(value.owner_id);
  if (!id || !owner) return null;
  return {
    id,
    owner_id: owner,
    term_name: asStr(value.term_name),
    term_start_date: asStr(value.term_start_date),
    term_end_date: asStr(value.term_end_date),
    total_weeks: asInt(value.total_weeks, 16),
    time_config_id: asStr(value.time_config_id),
    status: asStr(value.status),
    version: asInt(value.version, 1),
  };
}

// ---------------------------------------------------------------------------
// 状态
// ---------------------------------------------------------------------------

type Stage = "booting" | "select" | "parsing" | "review" | "done" | "denied";

interface PageState {
  stage: Stage;
  user: UserRow | null;
  dataQueryAvailable: boolean;
  algorithmsAvailable: boolean;
  configs: ConfigRow[];
  slots: SlotRow[];
  schedules: ScheduleRow[];
  selectedConfigId: string | null;

  manualMode: boolean;
  fileName: string;
  meta: PdfMeta | null;
  validation: ValidationResult | null;
  textLayer: TextLayerInfo | null;
  normalized: NormalizedText | null;
  map: MapResult;
  draft: DraftState;
  quality: QualityReport;

  binding: ScheduleBinding;
  baseVersion: number | null;
  reviewedAck: boolean;
  overlapAck: boolean;

  impact: AlgorithmOutcome | null;
  impactLoading: boolean;
  publishLoading: boolean;
  publishOutcome: AlgorithmOutcome | null;
  publishError: ErrorInfo | null;
  fileError: ErrorInfo | null;

  notices: string[];
}

function emptyMap(): MapResult {
  return { rows: [], unmapped: [] };
}

// ---------------------------------------------------------------------------
// DOM 小工具（仅壳内）
// ---------------------------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, onClick: () => void, cls = ""): HTMLButtonElement {
  const node = el("button", cls, label);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function textInput(value: string, ariaLabel: string): HTMLInputElement {
  const node = el("input");
  node.type = "text";
  node.value = value;
  node.setAttribute("aria-label", ariaLabel);
  return node;
}

function numberInput(value: number | null, ariaLabel: string): HTMLInputElement {
  const node = el("input");
  node.type = "number";
  node.min = "1";
  node.max = "30";
  node.value = value === null ? "" : String(value);
  node.setAttribute("aria-label", ariaLabel);
  return node;
}

function dateInput(value: string, ariaLabel: string): HTMLInputElement {
  const node = el("input");
  node.type = "date";
  node.value = value;
  node.setAttribute("aria-label", ariaLabel);
  return node;
}

function badge(text: string, kind: "error" | "warn" | "info" | "success", icon = ""): HTMLElement {
  const node = el("span", "pi-badge");
  node.dataset.kind = kind;
  if (icon) {
    const symbol = el("span", "pi-flag-icon", icon);
    symbol.setAttribute("aria-hidden", "true");
    node.append(symbol);
  }
  node.append(document.createTextNode(text));
  return node;
}

function stepStatusText(state: string): string {
  if (state === "done") return "完成";
  if (state === "active") return "当前";
  if (state === "blocked") return "待处理";
  if (state === "skipped") return "跳过";
  return "等待";
}

function severityLabel(severity: "error" | "warning" | "info"): { text: string; kind: "error" | "warn" | "info" } {
  if (severity === "error") return { text: "阻止发布", kind: "error" };
  if (severity === "warning") return { text: "警告", kind: "warn" };
  return { text: "提示", kind: "info" };
}

// ---------------------------------------------------------------------------
// 页面
// ---------------------------------------------------------------------------

export function mountPdfImport(root: HTMLElement, ctx: PluginContext): void {
  const surface = ctx.createSurface(root);
  const style = el("style");
  style.textContent = PLUGIN_CSS;
  surface.shadow.appendChild(style);
  const view = new PdfImportPage(surface.root, ctx);
  void view.init();
}

class PdfImportPage {
  private state: PageState;

  constructor(
    private readonly root: HTMLElement,
    private readonly ctx: PluginContext,
  ) {
    this.state = {
      stage: "booting",
      user: null,
      dataQueryAvailable: false,
      algorithmsAvailable: false,
      configs: [],
      slots: [],
      schedules: [],
      selectedConfigId: null,
      manualMode: false,
      fileName: "",
      meta: null,
      validation: null,
      textLayer: null,
      normalized: null,
      map: emptyMap(),
      draft: createDraft([]),
      quality: qualityChecks([]),
      binding: {
        scheduleId: null,
        ownerId: null,
        termName: "",
        termStartDate: "",
        termEndDate: "",
        totalWeeks: 16,
        timeConfigId: null,
      },
      baseVersion: null,
      reviewedAck: false,
      overlapAck: false,
      impact: null,
      impactLoading: false,
      publishLoading: false,
      publishOutcome: null,
      publishError: null,
      fileError: null,
      notices: [],
    };
  }

  // -----------------------------------------------------------------------
  // 生命周期
  // -----------------------------------------------------------------------

  async init(): Promise<void> {
    this.state.stage = "booting";
    this.render();
    this.state.dataQueryAvailable = await probeDataQuery(this.ctx.host);
    this.state.algorithmsAvailable = await probeAlgorithms(this.ctx.host);

    try {
      this.state.user = asUser(await this.ctx.host.sessionCurrent());
    } catch {
      this.state.user = null;
    }

    if (!this.state.user) {
      this.state.stage = "denied";
      this.render();
      return;
    }
    this.state.binding.ownerId = this.state.user.id;

    if (this.state.dataQueryAvailable) {
      await this.loadConfigs();
      await this.loadSchedules();
    } else {
      this.addNotice(
        "data.query 不可用：无法读取作息时间配置与草稿课表。PDF 仍可在本机解析与校正，但无法映射真实时间或发布。",
      );
    }
    if (!this.state.algorithmsAvailable) {
      this.addNotice(
        "algorithms.invoke 不可用：无法调用课表视图的发布与影响分析（§8.3）。确认后请按草稿手工录入。",
      );
    }

    this.state.stage = "select";
    this.render();
  }

  private async loadConfigs(): Promise<void> {
    const user = this.state.user;
    if (!user) return;
    try {
      const rows = asRows(await this.ctx.host.dataQuery("time_configs", { user_id: user.id }));
      this.state.configs = rows
        .map(asConfig)
        .filter((c): c is ConfigRow => c !== null)
        .sort((a, b) => a.name.localeCompare(b.name, "zh"));
      if (this.state.configs.length === 0) {
        this.state.selectedConfigId = null;
        this.state.binding.timeConfigId = null;
        this.addNotice("没有可用的作息时间配置。请先在课表视图创建时间配置，否则无法映射真实时间与发布。");
        return;
      }
      const keep = this.state.configs.find((c) => c.id === this.state.selectedConfigId);
      const chosen = keep ?? this.state.configs[0];
      this.state.selectedConfigId = chosen.id;
      this.state.binding.timeConfigId = chosen.id;
      await this.loadSlots();
    } catch (error) {
      this.addNotice(`读取时间配置失败：${String(error)}。可继续解析，但无法映射真实时间。`);
    }
  }

  private async loadSchedules(): Promise<void> {
    const user = this.state.user;
    if (!user) return;
    try {
      const rows = asRows(
        await this.ctx.host.dataQuery("schedules", { owner_id: user.id, status: "draft" }),
      );
      this.state.schedules = rows
        .map(asSchedule)
        .filter((s): s is ScheduleRow => s !== null && s.status === "draft");
    } catch (error) {
      this.addNotice(`读取草稿课表失败：${String(error)}。可继续解析，发布时需填写学期信息。`);
    }
  }

  private async loadSlots(): Promise<void> {
    const configId = this.state.selectedConfigId;
    if (!configId || !this.state.dataQueryAvailable) {
      this.state.slots = [];
      return;
    }
    try {
      const rows = asRows(await this.ctx.host.dataQuery("time_slots", { config_id: configId }));
      this.state.slots = rows
        .map(asSlot)
        .filter((s): s is SlotRow => s !== null)
        .sort((a, b) => a.weekday - b.weekday || a.slot_no - b.slot_no);
    } catch (error) {
      this.state.slots = [];
      this.addNotice(`读取节次时间失败：${String(error)}。将只显示节次序号。`);
    }
  }

  private addNotice(text: string): void {
    if (!this.state.notices.includes(text)) this.state.notices.push(text);
  }

  // -----------------------------------------------------------------------
  // 渲染入口
  // -----------------------------------------------------------------------

  private render(): void {
    const { state } = this;
    this.root.replaceChildren();
    const page = el("div", "pi-page");
    this.root.appendChild(page);

    if (state.stage === "booting") {
      this.ctx.states.renderLoading(page, "加载 PDF 导入");
      return;
    }

    page.appendChild(el("h1", "", "导入 PDF 课表"));
    page.appendChild(
      el(
        "p",
        "pi-intro",
        "全程在本机完成：上传、解析、预览、校正都不联网，原文件不离开本机；只有你确认后的结构化课程条目才会经课表视图的发布流程提交。",
      ),
    );
    page.appendChild(this.renderStepper());

    if (state.stage === "denied") {
      const box = el("div");
      page.appendChild(box);
      this.ctx.states.renderEmpty(
        box,
        "需要登录",
        "导入结果要写入你的课表，请先登录。PDF 解析本身在本机完成。",
        "去登录",
        () => this.ctx.navigate("/login"),
      );
      return;
    }

    if (state.stage === "parsing") {
      const box = el("div");
      page.appendChild(box);
      this.ctx.states.renderLoading(box, "正在本机解析 PDF 文本层");
      return;
    }

    if (state.stage === "select") {
      page.appendChild(this.renderNotices());
      page.appendChild(this.renderSelect());
      return;
    }

    if (state.stage === "done") {
      page.appendChild(this.renderNotices());
      page.appendChild(this.renderDone());
      return;
    }

    page.appendChild(this.renderNotices());
    page.appendChild(this.renderNormalize());
    page.appendChild(this.renderMapping());
    page.appendChild(this.renderQuality());
    page.appendChild(this.renderDraft());
    page.appendChild(this.renderPublish());
  }

  private renderStepper(): HTMLElement {
    const labels = [
      "校验文件",
      "提取文本层",
      "规范化",
      "字段映射",
      "质量检测",
      "草稿校正",
      "确认发布",
    ];
    const statuses = this.stepStatuses();
    const list = el("ol", "pi-steps");
    labels.forEach((label, index) => {
      const item = el("li", "pi-step");
      item.dataset.state = statuses[index];
      item.appendChild(el("span", "pi-step-no", `第 ${index + 1} 步`));
      item.appendChild(el("span", "", label));
      item.appendChild(el("span", "pi-muted", stepStatusText(statuses[index])));
      list.appendChild(item);
    });
    return list;
  }

  private stepStatuses(): string[] {
    const states = ["waiting", "waiting", "waiting", "waiting", "waiting", "waiting", "waiting"];
    // 未登录（denied）时流程尚未开始：所有步骤一律「等待」，
    // 不得展示「字段映射 完成」这类未发生的进度（§6.7 真实内容规则）。
    if (this.state.stage === "denied") {
      return states;
    }
    if (this.state.stage === "select") {
      states[0] = "active";
      return states;
    }
    if (this.state.stage === "parsing") {
      states[0] = "done";
      states[1] = "active";
      return states;
    }
    if (this.state.stage === "done") {
      return states.map(() => "done");
    }
    const parsed = !this.state.manualMode && this.state.meta !== null;
    states[0] = parsed ? "done" : "skipped";
    states[1] = parsed ? "done" : "skipped";
    states[2] = parsed ? "done" : "skipped";
    states[3] = "done";
    states[4] = this.state.quality.blockers.length > 0 ? "blocked" : "done";
    states[5] = "active";
    return states;
  }

  private renderNotices(): HTMLElement {
    const box = el("div");
    for (const notice of this.state.notices) {
      const node = el("div", "pi-notice", notice);
      if (/不可用|失败|无法/.test(notice)) node.dataset.kind = "danger";
      box.appendChild(node);
    }
    return box;
  }

  // -----------------------------------------------------------------------
  // 第一步：选择文件
  // -----------------------------------------------------------------------

  private renderSelect(): HTMLElement {
    const section = el("section", "pi-section");
    const h2 = el("h2", "", "第 1 步 · 校验并选择 PDF");
    section.appendChild(h2);

    if (this.state.fileError) {
      const status = el("div");
      section.appendChild(status);
      this.ctx.states.renderError(status, this.state.fileError);
    }

    const drop = el("div", "pi-drop");
    const input = el("input");
    input.type = "file";
    input.accept = ".pdf,application/pdf";
    input.setAttribute("aria-label", "选择 PDF 文件");
    input.addEventListener("change", () => {
      const file = input.files && input.files[0];
      input.value = "";
      if (file) void this.onFile(file);
    });
    drop.appendChild(input);
    drop.appendChild(
      el(
        "p",
        "pi-muted",
        "接受 .pdf，≤20MB、≤50 页、未加密；文件头必须是 %PDF。扫描件没有文本层时会明确提示转手工录入。",
      ),
    );
    section.appendChild(drop);

    const privacy = el("ul", "pi-muted");
    privacy.appendChild(el("li", "", "原文件只在本机内存中解析，不上传服务器、不写入日志、不落盘。"));
    privacy.appendChild(el("li", "", "解析失败不会生成空课表，也不会编造课程；未识别的行会原样列出。"));
    privacy.appendChild(el("li", "", "可跳过文件，直接手工录入课程。"));
    section.appendChild(privacy);

    const actions = el("div", "pi-actions");
    actions.appendChild(button("直接手工录入", () => this.startManual(), "secondary"));
    section.appendChild(actions);
    return section;
  }

  private async onFile(file: File): Promise<void> {
    this.state.stage = "parsing";
    this.state.fileError = null;
    this.state.publishError = null;
    this.render();

    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      this.failFile(
        "无法读取文件",
        `浏览器未能读取该文件：${String(error)}`,
        "重新选择文件",
        () => this.clearFileError(),
      );
      return;
    }

    const quickMeta: PdfMeta = {
      fileName: file.name,
      mimeType: file.type,
      byteLength: bytes.byteLength,
      signature: signatureOf(bytes),
      pageCount: null,
      encrypted: false,
    };
    const quick = validatePdfMeta(quickMeta);
    if (!quick.ok) {
      this.failFile(
        "文件未通过校验",
        describeIssues(quick.issues),
        "重新选择文件",
        () => this.clearFileError(),
      );
      return;
    }

    try {
      const output = await extractPdf(file, bytes);
      const validation = validatePdfMeta(output.meta);
      this.state.meta = output.meta;
      this.state.validation = validation;
      this.state.fileName = file.name;
      this.state.textLayer = output.textLayer;

      if (!validation.ok) {
        this.failFile(
          "文件未通过校验",
          describeIssues(validation.issues),
          "重新选择文件",
          () => this.clearFileError(),
        );
        return;
      }

      if (!output.textLayer.hasTextLayer) {
        this.state.fileError = {
          what: "没有可提取的文本层",
          why: noTextLayerIssue(output.textLayer).message,
          action: "转手工录入",
          onAction: () => this.startManual(),
        };
        this.state.stage = "select";
        this.render();
        return;
      }

      this.state.manualMode = false;
      this.state.normalized = normalizeText(output.text);
      this.state.map = mapFields(this.state.normalized, {
        totalWeeks: this.state.binding.totalWeeks,
      });
      this.state.draft = createDraft(this.state.map.rows);
      this.state.reviewedAck = false;
      this.state.overlapAck = false;
      this.state.impact = null;
      this.state.stage = "review";
      this.rebuildAnalysis();
      this.render();
    } catch (error) {
      if (error instanceof PdfExtractionError) {
        const manualCodes = error.code === "PDFJS_LOAD_FAILED";
        this.failFile(
          error.code === "ENCRYPTED" ? "PDF 已加密" : "无法解析 PDF",
          error.message,
          manualCodes ? "转手工录入" : "重新选择文件",
          manualCodes ? () => this.startManual() : () => this.clearFileError(),
        );
      } else {
        this.failFile(
          "无法解析 PDF",
          String(error),
          "重新选择文件",
          () => this.clearFileError(),
        );
      }
    }
  }

  private failFile(what: string, why: string, action: string, onAction: () => void): void {
    this.state.fileError = { what, why, action, onAction };
    this.state.stage = "select";
    this.render();
  }

  private clearFileError(): void {
    this.state.fileError = null;
    this.state.stage = "select";
    this.render();
  }

  private startManual(): void {
    this.state.manualMode = true;
    this.state.fileName = "";
    this.state.meta = null;
    this.state.validation = null;
    this.state.textLayer = null;
    this.state.normalized = null;
    this.state.map = emptyMap();
    this.state.draft = createDraft([]);
    this.state.fileError = null;
    this.state.impact = null;
    this.state.publishError = null;
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.state.stage = "review";
    this.rebuildAnalysis();
    this.render();
  }

  // -----------------------------------------------------------------------
  // 第三步：规范化摘要
  // -----------------------------------------------------------------------

  private renderNormalize(): HTMLElement {
    const section = el("section", "pi-section");
    const h2 = el("h2", "", "第 3 步 · 规范化");
    h2.appendChild(el("span", "pi-step-tag", "保留原文，清理换行/全半角/重复空格"));
    section.appendChild(h2);

    if (this.state.manualMode) {
      section.appendChild(el("p", "pi-muted", "已跳过 PDF 解析，使用手工录入。"));
      return section;
    }

    const stats = el("div", "pi-stats");
    const addStat = (label: string, value: string): void => {
      const stat = el("div", "pi-stat");
      stat.appendChild(el("div", "pi-stat-label", label));
      stat.appendChild(el("div", "pi-stat-value", value));
      stats.appendChild(stat);
    };
    addStat("文件", this.state.fileName);
    addStat("页数", String(this.state.meta?.pageCount ?? "—"));
    addStat("提取字符", String(this.state.textLayer?.totalChars ?? "—"));
    addStat("规范化行数", String(this.state.normalized?.lines.length ?? 0));
    addStat("移除空行", String(this.state.normalized?.removedEmptyLines ?? 0));
    section.appendChild(stats);

    if (this.state.validation && this.state.validation.issues.length > 0) {
      for (const issue of this.state.validation.issues) {
        section.appendChild(el("div", "pi-notice", issue.message));
      }
    }

    const lines = this.state.normalized?.lines ?? [];
    if (lines.length > 0) {
      const details = el("details");
      details.appendChild(el("summary", "", `查看规范化文本（前 30 行 / 共 ${lines.length} 行）`));
      const preview = lines.slice(0, 30).join("\n");
      details.appendChild(
        el("pre", "pi-pre", lines.length > 30 ? `${preview}\n…` : preview),
      );
      section.appendChild(details);
    }

    const actions = el("div", "pi-actions");
    actions.appendChild(
      button("重新选择 PDF（当前草稿将清空）", () => this.resetAll(), "secondary"),
    );
    section.appendChild(actions);
    return section;
  }

  // -----------------------------------------------------------------------
  // 第四步：字段映射
  // -----------------------------------------------------------------------

  private renderMapping(): HTMLElement {
    const section = el("section", "pi-section");
    const h2 = el("h2", "", "第 4 步 · 字段映射");
    h2.appendChild(el("span", "pi-step-tag", "绑定时间配置后映射真实上课时间"));
    section.appendChild(h2);

    const form = el("div", "pi-form-grid");
    const configField = el("div", "pi-field");
    configField.appendChild(el("label", "", "作息时间配置"));
    const select = el("select");
    select.setAttribute("aria-label", "作息时间配置");
    select.appendChild(new Option("未绑定时间配置", ""));
    for (const config of this.state.configs) {
      select.appendChild(new Option(`${config.name} · v${config.version}`, config.id));
    }
    select.value = this.state.selectedConfigId ?? "";
    select.addEventListener("change", () => void this.onConfigChange(select.value));
    configField.appendChild(select);
    form.appendChild(configField);

    const configInfo = el("div", "pi-field");
    configInfo.appendChild(el("label", "", "节次时间"));
    configInfo.appendChild(
      el(
        "div",
        "pi-muted",
        this.state.slots.length > 0
          ? `已加载 ${this.state.slots.length} 个节次时间`
          : "未加载节次时间；只显示节次序号",
      ),
    );
    form.appendChild(configInfo);
    section.appendChild(form);

    if (!this.state.dataQueryAvailable) {
      section.appendChild(
        el("div", "pi-notice", "data.query 不可用：无法读取时间配置。节次可手工校正，但无法映射真实时间。"),
      );
    } else if (this.state.configs.length === 0) {
      section.appendChild(
        el("div", "pi-notice", "没有可用时间配置：请先在课表视图创建，再回来绑定。"),
      );
    }

    const rows = this.state.map.rows;
    if (this.state.manualMode) {
      section.appendChild(el("p", "pi-muted", "手工录入模式：没有解析行，请到第 6 步新增条目。"));
    } else if (rows.length === 0) {
      const empty = el("div");
      section.appendChild(empty);
      this.ctx.states.renderEmpty(
        empty,
        "没有映射出课程行",
        "文本层可能存在，但没识别出「星期 + 节次 + 课程」结构。未映射行已全部列在第 5 步；不会生成空课表。",
        "新增空白条目",
        () => this.onAddEntry(),
      );
    } else {
      const scroll = el("div", "pi-scroll");
      const table = el("table", "pi-table");
      const head = el("tr");
      for (const label of ["行", "解析提示", "星期", "节次", "真实时间", "课程", "教师", "地点", "周次", "置信度", "原文"]) {
        head.appendChild(el("th", "", label));
      }
      table.appendChild(head);

      for (const row of rows) {
        const tr = el("tr");
        tr.appendChild(el("td", "", String(row.lineNo)));
        tr.appendChild(el("td", "pi-muted", row.warnings.join("；") || "—"));
        tr.appendChild(el("td", "", weekdayLabel(row.weekday)));
        tr.appendChild(
          el(
            "td",
            "",
            row.startSlotNo !== null && row.endSlotNo !== null
              ? `第 ${row.startSlotNo}–${row.endSlotNo} 节`
              : "未识别",
          ),
        );
        tr.appendChild(
          el(
            "td",
            "tnum",
            formatTimeRange(resolveTimes(this.state.slots, row.weekday, row.startSlotNo, row.endSlotNo)),
          ),
        );
        tr.appendChild(el("td", "", row.courseName || "—"));
        tr.appendChild(el("td", "", row.teacher ?? "—"));
        tr.appendChild(el("td", "", row.location ?? "—"));
        tr.appendChild(el("td", "tnum", formatWeeks(row.weeks) || "缺失"));
        const confidenceCell = el("td");
        confidenceCell.appendChild(document.createTextNode(`${Math.round(row.confidence * 100)}%`));
        if (row.lowConfidenceFields.length > 0) {
          confidenceCell.appendChild(document.createTextNode(" "));
          const flag = badge("低置信度", "warn", "!");
          flag.title = `低置信度字段：${row.lowConfidenceFields.join("、")}`;
          confidenceCell.appendChild(flag);
        }
        tr.appendChild(confidenceCell);
        const rawCell = el("td");
        const details = el("details", "pi-raw");
        details.appendChild(el("summary", "", "查看"));
        details.appendChild(el("div", "", row.rawText));
        rawCell.appendChild(details);
        tr.appendChild(rawCell);
        table.appendChild(tr);
      }
      scroll.appendChild(table);
      section.appendChild(scroll);
    }

    return section;
  }

  private async onConfigChange(value: string): Promise<void> {
    this.state.selectedConfigId = value || null;
    this.state.binding.timeConfigId = value || null;
    this.state.impact = null;
    await this.loadSlots();
    this.rebuildAnalysis();
    this.render();
  }

  // -----------------------------------------------------------------------
  // 第五步：质量检测
  // -----------------------------------------------------------------------

  private renderQuality(): HTMLElement {
    const section = el("section", "pi-section");
    const h2 = el("h2", "", "第 5 步 · 质量检测");
    h2.appendChild(el("span", "pi-step-tag", "所有问题全部列出"));
    section.appendChild(h2);

    const quality = this.state.quality;
    const counts = { error: 0, warning: 0, info: 0 };
    for (const issue of quality.issues) counts[issue.severity] += 1;

    const summary = el("div", "pi-actions");
    summary.appendChild(badge(`阻止 ${counts.error}`, counts.error > 0 ? "error" : "info"));
    summary.appendChild(badge(`警告 ${counts.warning}`, counts.warning > 0 ? "warn" : "info"));
    summary.appendChild(badge(`提示 ${counts.info}`, "info"));
    summary.appendChild(
      badge(quality.canConfirm ? "可提交" : "不可提交", quality.canConfirm ? "success" : "error"),
    );
    section.appendChild(summary);

    const listed = quality.issues.filter((issue) => issue.code !== "UNMAPPED_LINE");
    if (listed.length === 0 && quality.unmapped.length === 0) {
      section.appendChild(el("p", "pi-muted", "未发现质量问题。"));
    } else if (listed.length > 0) {
      const list = el("ul", "pi-issue-list");
      for (const issue of listed) {
        const item = el("li", "pi-issue");
        const head = el("div", "pi-issue-head");
        const sev = severityLabel(issue.severity);
        head.appendChild(badge(sev.text, sev.kind));
        head.appendChild(el("span", "", issue.message));
        list.appendChild(head);
        const refs = issue.entryIds
          .map((id) => this.entryIndex(id))
          .filter((index) => index > 0);
        if (refs.length > 0) {
          const refText = `涉及草稿第 ${refs.join("、")} 条`;
          item.appendChild(el("div", "pi-issue-ref", refText));
        }
        list.appendChild(item);
      }
      section.appendChild(list);
    }

    if (quality.duplicateGroups.length > 0) {
      section.appendChild(
        el(
          "div",
          "pi-notice",
          `检测到 ${quality.duplicateGroups.length} 组完全重复的课程。精确重复会阻止发布；可一键去重（每组保留第一条）。`,
        ),
      );
      const actions = el("div", "pi-actions");
      actions.appendChild(button("移除全部重复项", () => this.onDedupe()));
      section.appendChild(actions);
    }

    if (quality.overlapPairs.length > 0) {
      section.appendChild(
        el(
          "div",
          "pi-notice",
          `检测到 ${quality.overlapPairs.length} 对个人课程重叠。重叠默认警告；你必须明确确认保留后，发布时才会标记为冲突。`,
        ),
      );
      const label = el("label", "pi-check");
      const checkbox = el("input");
      checkbox.type = "checkbox";
      checkbox.checked = this.state.overlapAck;
      checkbox.addEventListener("change", () => this.onOverlapAck(checkbox.checked));
      label.append(checkbox, document.createTextNode(" 我已了解重叠，保留这些课程并在发布时标记冲突"));
      section.appendChild(label);
    }

    const unmapped = quality.unmapped;
    if (unmapped.length > 0) {
      section.appendChild(el("h3", "", `未映射行（${unmapped.length}）`));
      section.appendChild(
        el("p", "pi-muted", "以下行未能映射为课程，原文保留如下；不会静默丢弃，也不会编造课程。"),
      );
      const list = el("ul", "pi-issue-list");
      for (const line of unmapped) {
        list.appendChild(this.renderUnmapped(line));
      }
      section.appendChild(list);
    }

    return section;
  }

  private renderUnmapped(line: UnmappedLine): HTMLElement {
    const item = el("li", "pi-issue");
    const head = el("div", "pi-issue-head");
    head.appendChild(badge(`第 ${line.lineNo} 行`, "warn"));
    head.appendChild(el("span", "", line.reason));
    item.appendChild(head);
    item.appendChild(el("div", "pi-raw", line.rawText));
    const actions = el("div", "pi-actions");
    actions.appendChild(button("据此新增条目", () => this.onAddFromUnmapped(line), "secondary"));
    item.appendChild(actions);
    return item;
  }

  // -----------------------------------------------------------------------
  // 第六步：草稿校正
  // -----------------------------------------------------------------------

  private renderDraft(): HTMLElement {
    const section = el("section", "pi-section");
    const h2 = el("h2", "", "第 6 步 · 草稿校正");
    h2.appendChild(el("span", "pi-step-tag", "逐条可编辑、可新增、可删除"));
    section.appendChild(h2);

    section.appendChild(
      el(
        "p",
        "pi-muted",
        "低置信度条目带「!」图标与文字标识；精确重复会阻止发布；个人课程重叠需在第 5 步确认保留。",
      ),
    );

    if (this.state.draft.entries.length === 0) {
      const empty = el("div");
      section.appendChild(empty);
      this.ctx.states.renderEmpty(
        empty,
        "草稿为空",
        "尚未映射或新增任何课程。请先校正映射，或手工新增一条。",
        "新增空白条目",
        () => this.onAddEntry(),
      );
    } else {
      const scroll = el("div", "pi-scroll");
      const table = el("table", "pi-table pi-draft-table");
      const head = el("tr");
      for (const label of ["星期", "开始节", "结束节", "课程名", "教师", "地点", "周次", "置信度", "操作"]) {
        head.appendChild(el("th", "", label));
      }
      table.appendChild(head);

      for (const entry of this.state.draft.entries) {
        table.appendChild(this.renderDraftRow(entry));
      }
      scroll.appendChild(table);
      section.appendChild(scroll);
    }

    const actions = el("div", "pi-actions");
    actions.appendChild(button("新增空白条目", () => this.onAddEntry(), "secondary"));
    if (this.state.draft.entries.length > 0) {
      actions.appendChild(
        button("移除全部重复项", () => this.onDedupe(), "secondary"),
      );
    }
    section.appendChild(actions);
    return section;
  }

  private renderDraftRow(entry: DraftEntry): HTMLElement {
    const low = entry.lowConfidenceFields.length > 0 || entry.confidence < 0.8;
    const tr = el("tr", "pi-draft-row");
    tr.dataset.low = String(low);
    tr.dataset.conflict = String(entry.conflict);

    const weekdayCell = el("td");
    const weekday = el("select");
    weekday.setAttribute("aria-label", "星期");
    weekday.appendChild(new Option("未识别", ""));
    for (let day = 1; day <= 7; day += 1) {
      weekday.appendChild(new Option(weekdayLabel(day), String(day)));
    }
    weekday.value = entry.weekday === null ? "" : String(entry.weekday);
    weekday.addEventListener("change", () =>
      this.applyEntry(entry.id, { weekday: weekday.value ? Number(weekday.value) : null }),
    );
    weekdayCell.appendChild(weekday);
    tr.appendChild(weekdayCell);

    const startCell = el("td");
    const start = numberInput(entry.startSlotNo, "开始节次");
    start.addEventListener("change", () =>
      this.applyEntry(entry.id, { startSlotNo: start.value ? Number(start.value) : null }),
    );
    startCell.appendChild(start);
    tr.appendChild(startCell);

    const endCell = el("td");
    const end = numberInput(entry.endSlotNo, "结束节次");
    end.addEventListener("change", () =>
      this.applyEntry(entry.id, { endSlotNo: end.value ? Number(end.value) : null }),
    );
    endCell.appendChild(end);
    tr.appendChild(endCell);

    const courseCell = el("td");
    const course = textInput(entry.courseName, "课程名");
    course.addEventListener("change", () =>
      this.applyEntry(entry.id, { courseName: course.value.trim() }),
    );
    courseCell.appendChild(course);
    if (entry.rawText) {
      const details = el("details", "pi-raw");
      details.appendChild(el("summary", "", "原文"));
      details.appendChild(el("div", "", entry.rawText));
      courseCell.appendChild(details);
    }
    tr.appendChild(courseCell);

    const teacherCell = el("td");
    const teacher = textInput(entry.teacher ?? "", "教师");
    teacher.addEventListener("change", () =>
      this.applyEntry(entry.id, { teacher: teacher.value.trim() || null }),
    );
    teacherCell.appendChild(teacher);
    tr.appendChild(teacherCell);

    const locationCell = el("td");
    const location = textInput(entry.location ?? "", "地点");
    location.addEventListener("change", () =>
      this.applyEntry(entry.id, { location: location.value.trim() || null }),
    );
    locationCell.appendChild(location);
    tr.appendChild(locationCell);

    const weeksCell = el("td");
    const weeks = textInput(formatWeeks(entry.weeks), "周次，例如 1-16");
    weeks.placeholder = "如 1-16";
    weeks.addEventListener("change", () =>
      this.applyEntry(entry.id, {
        weeks: parseWeeksInput(weeks.value, this.state.binding.totalWeeks),
      }),
    );
    weeksCell.appendChild(weeks);
    tr.appendChild(weeksCell);

    const confidenceCell = el("td");
    confidenceCell.appendChild(
      el("span", "tnum", `${Math.round(entry.confidence * 100)}%`),
    );
    if (low) {
      confidenceCell.appendChild(document.createElement("br"));
      const flag = badge("低置信度", "warn", "!");
      flag.title = entry.lowConfidenceFields.length
        ? `低置信度字段：${entry.lowConfidenceFields.join("、")}`
        : "整体置信度低于 80%";
      confidenceCell.appendChild(flag);
    }
    if (entry.conflict) {
      confidenceCell.appendChild(document.createElement("br"));
      confidenceCell.appendChild(badge("冲突", "error"));
    }
    if (entry.source === "manual") {
      confidenceCell.appendChild(document.createElement("br"));
      confidenceCell.appendChild(badge("手工", "info"));
    }
    tr.appendChild(confidenceCell);

    const actionCell = el("td");
    actionCell.appendChild(
      button("删除", () => this.onRemoveEntry(entry.id), "secondary"),
    );
    tr.appendChild(actionCell);
    return tr;
  }

  private applyEntry(id: string, patch: DraftPatch): void {
    this.state.draft = updateEntry(this.state.draft, id, patch);
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.state.impact = null;
    this.rebuildAnalysis();
    this.render();
  }

  private onAddEntry(): void {
    this.state.draft = addEntry(this.state.draft);
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.state.impact = null;
    this.rebuildAnalysis();
    this.render();
  }

  private onAddFromUnmapped(line: UnmappedLine): void {
    this.state.draft = addEntry(this.state.draft);
    const last = this.state.draft.entries[this.state.draft.entries.length - 1];
    if (last) {
      this.state.draft = updateEntry(this.state.draft, last.id, { rawText: line.rawText });
    }
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.rebuildAnalysis();
    this.render();
  }

  private onRemoveEntry(id: string): void {
    this.state.draft = removeEntry(this.state.draft, id);
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.state.impact = null;
    this.rebuildAnalysis();
    this.render();
  }

  private onDedupe(): void {
    const result = dedupe(this.state.draft.entries);
    if (result.removed.length === 0) return;
    this.state.draft = { entries: result.entries, seq: this.state.draft.seq };
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.state.impact = null;
    this.rebuildAnalysis();
    this.render();
  }

  private onOverlapAck(checked: boolean): void {
    this.state.overlapAck = checked;
    this.state.impact = null;
    this.rebuildAnalysis();
    this.render();
  }

  private rebuildAnalysis(): void {
    let entries = this.state.draft.entries;
    entries = markConflicts(entries, this.state.overlapAck ? (this.state.quality?.overlapPairs ?? []) : []);
    this.state.draft = { ...this.state.draft, entries };

    const quality = qualityChecks(entries, {
      unmapped: this.state.map.unmapped,
      knownSlots: this.state.slots,
      totalWeeks: this.state.binding.totalWeeks,
    });
    if (this.state.overlapAck) {
      this.state.draft = {
        ...this.state.draft,
        entries: markConflicts(entries, quality.overlapPairs),
      };
    }
    this.state.quality = quality;
  }

  // -----------------------------------------------------------------------
  // 第七步：确认发布
  // -----------------------------------------------------------------------

  private renderPublish(): HTMLElement {
    const section = el("section", "pi-section");
    const h2 = el("h2", "", "第 7 步 · 确认发布");
    h2.appendChild(el("span", "pi-step-tag", "经课表视图的发布流程"));
    section.appendChild(h2);

    if (!this.state.algorithmsAvailable) {
      const notice = el(
        "div",
        "pi-notice",
        "降级提示：algorithms.invoke 不可用，无法调用课表视图的 impact/publish 流程。已解析的草稿保留在下方；请按草稿在课表视图中手工录入。本插件不会自行写共享数据。",
      );
      notice.dataset.kind = "danger";
      section.appendChild(notice);
    } else {
      section.appendChild(
        el(
          "p",
          "pi-muted",
          "发布前不会写入任何数据，也不会改变当前已发布课表；确认后调用 schedule-view:impact:v1 / schedule-view:publish:v1（同一影响分析与版本机制）。",
        ),
      );
    }

    section.appendChild(this.renderBinding());

    const bindingIssues = validateBinding(this.state.binding);
    if (bindingIssues.length > 0) {
      const list = el("ul", "pi-confirm-reasons");
      for (const issue of bindingIssues) list.appendChild(el("li", "pi-danger-text", issue.message));
      section.appendChild(list);
    }

    section.appendChild(this.renderImpact());

    const reviewLabel = el("label", "pi-check");
    const reviewBox = el("input");
    reviewBox.type = "checkbox";
    reviewBox.checked = this.state.reviewedAck;
    reviewBox.addEventListener("change", () => {
      this.state.reviewedAck = reviewBox.checked;
      this.render();
    });
    reviewLabel.append(
      reviewBox,
      document.createTextNode(" 我已逐条校对上述草稿，确认课程、星期、节次、周次没有伪造或错配"),
    );
    section.appendChild(reviewLabel);

    const reasons = this.confirmBlockers();
    if (reasons.length > 0) {
      section.appendChild(el("h3", "", "尚不能发布"));
      const list = el("ul", "pi-confirm-reasons");
      for (const reason of reasons) list.appendChild(el("li", "pi-danger-text", reason));
      section.appendChild(list);
    }

    const confirmBox = el("div", "pi-confirm-box");
    const publishButton = button(
      this.state.publishLoading ? "正在提交…" : "确认并发布",
      () => void this.doPublish(),
    );
    publishButton.disabled = reasons.length > 0 || this.state.publishLoading;
    if (this.state.publishLoading) publishButton.setAttribute("aria-busy", "true");
    const actions = el("div", "pi-actions");
    actions.appendChild(publishButton);
    confirmBox.appendChild(actions);
    confirmBox.appendChild(
      el("p", "pi-muted", "确认后只提交结构化课程条目；原 PDF 不上传、不离开本机。"),
    );
    section.appendChild(confirmBox);

    if (this.state.publishError) {
      const status = el("div");
      section.appendChild(status);
      this.ctx.states.renderError(status, this.state.publishError);
    }
    return section;
  }

  private renderBinding(): HTMLElement {
    const box = el("div");
    box.appendChild(el("h3", "", "发布目标"));

    if (this.state.schedules.length > 0) {
      const field = el("div", "pi-field");
      field.appendChild(el("label", "", "目标学期草稿"));
      const select = el("select");
      select.setAttribute("aria-label", "目标学期草稿");
      select.appendChild(new Option("新建学期（在下方填写）", ""));
      for (const schedule of this.state.schedules) {
        const label = `${schedule.term_name || "未命名学期"} · 草稿 v${schedule.version}`;
        select.appendChild(new Option(label, schedule.id));
      }
      select.value = this.state.binding.scheduleId ?? "";
      select.addEventListener("change", () => void this.onTargetChange(select.value));
      field.appendChild(select);
      box.appendChild(field);
    }

    if (this.state.binding.scheduleId) {
      const grid = el("div", "pi-form-grid");
      const add = (label: string, value: string): void => {
        const field = el("div", "pi-field");
        field.appendChild(el("label", "", label));
        field.appendChild(el("div", "", value || "—"));
        grid.appendChild(field);
      };
      add("学期", this.state.binding.termName);
      add("起止日", `${this.state.binding.termStartDate} 至 ${this.state.binding.termEndDate}`);
      add("总周数", String(this.state.binding.totalWeeks));
      add("时间配置", this.configLabel(this.state.binding.timeConfigId));
      box.appendChild(grid);
      box.appendChild(
        el(
          "p",
          "pi-muted",
          `使用既有草稿，基线版本 v${this.state.baseVersion ?? "?"}；修改学期信息请在课表视图中进行。`,
        ),
      );
      return box;
    }

    const grid = el("div", "pi-form-grid");
    const term = el("div", "pi-field");
    term.appendChild(el("label", "", "学期名称"));
    const termName = textInput(this.state.binding.termName, "学期名称");
    termName.placeholder = "如 2026-2027 第一学期";
    termName.addEventListener("change", () =>
      this.applyBinding({ termName: termName.value }),
    );
    term.appendChild(termName);
    grid.appendChild(term);

    const start = el("div", "pi-field");
    start.appendChild(el("label", "", "学期起始日"));
    const startDate = dateInput(this.state.binding.termStartDate, "学期起始日");
    startDate.addEventListener("change", () =>
      this.applyBinding({ termStartDate: startDate.value }),
    );
    start.appendChild(startDate);
    grid.appendChild(start);

    const end = el("div", "pi-field");
    end.appendChild(el("label", "", "学期结束日"));
    const endDate = dateInput(this.state.binding.termEndDate, "学期结束日");
    endDate.addEventListener("change", () =>
      this.applyBinding({ termEndDate: endDate.value }),
    );
    end.appendChild(endDate);
    grid.appendChild(end);

    const weeks = el("div", "pi-field");
    weeks.appendChild(el("label", "", "学期总周数"));
    const totalWeeks = numberInput(this.state.binding.totalWeeks, "学期总周数");
    totalWeeks.max = "30";
    totalWeeks.min = "1";
    totalWeeks.addEventListener("change", () =>
      this.applyBinding({ totalWeeks: totalWeeks.value ? Number(totalWeeks.value) : 0 }),
    );
    weeks.appendChild(totalWeeks);
    grid.appendChild(weeks);

    const config = el("div", "pi-field");
    config.appendChild(el("label", "", "时间配置"));
    config.appendChild(el("div", "", this.configLabel(this.state.binding.timeConfigId)));
    grid.appendChild(config);

    box.appendChild(grid);
    return box;
  }

  private configLabel(configId: string | null): string {
    if (!configId) return "未绑定";
    const config = this.state.configs.find((c) => c.id === configId);
    return config ? `${config.name} · v${config.version}` : configId;
  }

  private async onTargetChange(value: string): Promise<void> {
    const user = this.state.user;
    if (!user) return;
    if (!value) {
      this.state.binding = {
        scheduleId: null,
        ownerId: user.id,
        termName: "",
        termStartDate: "",
        termEndDate: "",
        totalWeeks: 16,
        timeConfigId: this.state.selectedConfigId,
      };
      this.state.baseVersion = null;
    } else {
      const schedule = this.state.schedules.find((s) => s.id === value);
      if (!schedule) return;
      this.state.binding = {
        scheduleId: schedule.id,
        ownerId: schedule.owner_id,
        termName: schedule.term_name,
        termStartDate: schedule.term_start_date,
        termEndDate: schedule.term_end_date,
        totalWeeks: schedule.total_weeks,
        timeConfigId: schedule.time_config_id || this.state.selectedConfigId,
      };
      this.state.baseVersion = schedule.version;
      this.state.selectedConfigId = schedule.time_config_id || this.state.selectedConfigId;
      await this.loadSlots();
    }
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.state.impact = null;
    this.rebuildAnalysis();
    this.render();
  }

  private applyBinding(patch: Partial<ScheduleBinding>): void {
    this.state.binding = { ...this.state.binding, ...patch };
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.state.impact = null;
    this.rebuildAnalysis();
    this.render();
  }

  private renderImpact(): HTMLElement {
    const box = el("div");
    box.appendChild(el("h3", "", "影响分析预览"));
    const actions = el("div", "pi-actions");
    const preview = button(
      this.state.impactLoading ? "正在调用…" : "预览影响分析（只读）",
      () => void this.doImpact(),
      "secondary",
    );
    preview.disabled =
      !this.state.algorithmsAvailable ||
      this.state.impactLoading ||
      this.state.draft.entries.length === 0 ||
      validateBinding(this.state.binding).length > 0;
    actions.appendChild(preview);
    box.appendChild(actions);

    const outcome = this.state.impact;
    if (outcome) {
      if (outcome.unavailable) {
        box.appendChild(
          el("div", "pi-notice", "课表视图插件不可用，无法预览影响；已降级为手工录入。"),
        );
        box.lastElementChild?.setAttribute("data-kind", "danger");
      }
      for (const blocker of outcome.blockers) {
        box.appendChild(el("div", "pi-notice", `影响分析阻止：${blocker}`));
        box.lastElementChild?.setAttribute("data-kind", "danger");
      }
      for (const warning of outcome.warnings) {
        box.appendChild(el("div", "pi-notice", `影响分析提示：${warning}`));
      }
      const rows = impactSummary(outcome.raw);
      if (rows.length > 0) {
        const table = el("table", "pi-table pi-impact-table");
        const head = el("tr");
        head.appendChild(el("th", "", "影响项"));
        head.appendChild(el("th", "", "数量"));
        table.appendChild(head);
        for (const row of rows) {
          const tr = el("tr");
          tr.appendChild(el("td", "", row.label));
          tr.appendChild(el("td", "tnum", row.value));
          table.appendChild(tr);
        }
        box.appendChild(table);
      } else if (outcome.ok && outcome.blockers.length === 0) {
        box.appendChild(el("p", "pi-muted", "影响分析未返回明细；发布时仍会执行同一影响分析。"));
      }
    }
    return box;
  }

  private async doImpact(): Promise<void> {
    if (this.state.impactLoading) return;
    this.state.impactLoading = true;
    this.state.impact = null;
    this.render();
    try {
      const input = buildPublishInput(
        this.state.binding,
        this.state.draft.entries,
        this.state.baseVersion,
      );
      this.state.impact = await invokeImpact(this.ctx.host, input);
      if (this.state.impact.unavailable) this.state.algorithmsAvailable = false;
    } finally {
      this.state.impactLoading = false;
      this.render();
    }
  }

  private confirmBlockers(): string[] {
    const reasons: string[] = [];
    if (!this.state.quality.canConfirm) reasons.push(...this.state.quality.blockers);
    if (this.state.quality.overlapPairs.length > 0 && !this.state.overlapAck) {
      reasons.push("存在重叠课程：请在第 5 步勾选“保留这些课程并标记冲突”。");
    }
    if (this.state.draft.entries.length === 0) reasons.push("草稿为空，不会发布空课表。");
    if (!this.state.reviewedAck) reasons.push("请勾选“我已逐条校对”。");
    if (!this.state.algorithmsAvailable) {
      reasons.push("algorithms.invoke 不可用：发布已降级为手工录入。");
    }
    for (const issue of validateBinding(this.state.binding)) reasons.push(issue.message);
    return Array.from(new Set(reasons));
  }

  private async doPublish(): Promise<void> {
    if (this.state.publishLoading || this.confirmBlockers().length > 0) return;
    this.state.publishLoading = true;
    this.state.publishError = null;
    this.render();
    try {
      const input = buildPublishInput(
        this.state.binding,
        this.state.draft.entries,
        this.state.baseVersion,
      );
      const outcome = await invokePublish(this.ctx.host, input);
      if (outcome.ok) {
        this.state.publishOutcome = outcome;
        this.state.stage = "done";
      } else {
        if (outcome.unavailable) this.state.algorithmsAvailable = false;
        this.state.publishError = {
          what: outcome.unavailable ? "无法调用课表视图的发布流程" : "发布未完成",
          why:
            outcome.blockers.join("；") ||
            "课程表插件未返回可确认的成功状态；不会把未确认的结果当作已发布。",
          action: outcome.unavailable
            ? "按草稿在课表视图手工录入；本插件不自行写共享数据。"
            : "检查质量检测、发布绑定后重试。",
          onAction: outcome.unavailable ? undefined : () => void this.doPublish(),
        };
      }
    } catch (error) {
      this.state.publishError = {
        what: "发布请求失败",
        why: String(error),
        action: "重试；若持续失败请转手工录入。",
        onAction: () => void this.doPublish(),
      };
    } finally {
      this.state.publishLoading = false;
      this.render();
    }
  }

  // -----------------------------------------------------------------------
  // 完成态
  // -----------------------------------------------------------------------

  private renderDone(): HTMLElement {
    const section = el("section", "pi-section");
    section.appendChild(el("h2", "", "已提交发布"));
    section.appendChild(
      el(
        "p",
        "pi-success-text",
        "课表视图已确认发布。当前已发布课表以课表视图为准；本插件未上传原 PDF。",
      ),
    );

    const outcome = this.state.publishOutcome;
    if (outcome?.version !== undefined) {
      section.appendChild(el("p", "pi-summary-line", `发布版本：v${outcome.version}`));
    }
    if (outcome?.archivedScheduleId) {
      section.appendChild(
        el("p", "pi-summary-line", `旧版本已归档：${outcome.archivedScheduleId}`),
      );
    }
    for (const warning of outcome?.warnings ?? []) {
      section.appendChild(el("div", "pi-notice", `发布提示：${warning}`));
    }

    const rows = impactSummary(outcome?.raw);
    if (rows.length > 0) {
      const table = el("table", "pi-table pi-impact-table");
      const head = el("tr");
      head.appendChild(el("th", "", "影响项"));
      head.appendChild(el("th", "", "数量"));
      table.appendChild(head);
      for (const row of rows) {
        const tr = el("tr");
        tr.appendChild(el("td", "", row.label));
        tr.appendChild(el("td", "tnum", row.value));
        table.appendChild(tr);
      }
      section.appendChild(table);
    } else {
      section.appendChild(
        el("p", "pi-muted", "课程表插件未返回影响明细；影响分析已在发布流程内执行。"),
      );
    }

    const actions = el("div", "pi-actions");
    actions.appendChild(button("导入另一个 PDF", () => this.resetAll(), "secondary"));
    actions.appendChild(
      button("前往课表视图", () => this.ctx.navigate("/plugins/schedule-view")),
    );
    section.appendChild(actions);
    return section;
  }

  // -----------------------------------------------------------------------
  // 杂项
  // -----------------------------------------------------------------------

  private entryIndex(id: string): number {
    return this.state.draft.entries.findIndex((entry) => entry.id === id) + 1;
  }

  private resetAll(): void {
    const user = this.state.user;
    this.state.stage = "select";
    this.state.manualMode = false;
    this.state.fileName = "";
    this.state.meta = null;
    this.state.validation = null;
    this.state.textLayer = null;
    this.state.normalized = null;
    this.state.map = emptyMap();
    this.state.draft = createDraft([]);
    this.state.quality = qualityChecks([]);
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.state.impact = null;
    this.state.impactLoading = false;
    this.state.publishLoading = false;
    this.state.publishOutcome = null;
    this.state.publishError = null;
    this.state.fileError = null;
    this.state.baseVersion = null;
    this.state.binding = {
      scheduleId: null,
      ownerId: user?.id ?? null,
      termName: "",
      termStartDate: "",
      termEndDate: "",
      totalWeeks: 16,
      timeConfigId: this.state.selectedConfigId,
    };
    this.render();
  }
}
