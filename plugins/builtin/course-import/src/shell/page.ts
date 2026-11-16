// PDF 导入插件 —— effect shell / 页面编排（§8.1）。
// 只做四件事：调用主机 API、调用 pure core、把结果渲染到本插件 Shadow Root、响应用户操作。
// 业务规则（校验/映射/质量/去重/发布输入与响应解释）全部在 src/core/。
import type { PluginContext } from "../../../../../frontend/src/registry";
import type { RecentImportFile } from "../../../../../frontend/src/host";
import type { ErrorInfo } from "../../../../../frontend/src/ui/states";
import type {
  AlgorithmOutcome,
  DraftEntry,
  DraftState,
  FieldRow,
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
import { gridsToMarkdown, mapFromLayouts, markdownToHtml } from "../core/layout";
import {
  CONFIDENCE_THRESHOLDS,
  confidenceTier,
  dedupe,
  lowConfidenceFieldLabels,
  missingConfigSlots,
  qualityChecks,
  tierCriterionText,
  tierLabel,
} from "../core/quality";
import {
  buildDiagnostics,
  diagnosticsText,
  failureReasons,
  type ParseDiagnostics,
} from "../core/diagnostics";
import { parsePaste, pasteSummary, type PasteResult } from "../core/paste";
import {
  buildEduAgentBrief,
  DEFAULT_MENU_PATH,
  EMPTY_PROFILE,
  normalizeEduProfile,
  parseEduGridText,
  type EduProfile,
} from "../core/edu";
import { parseEduPageMeta, type EduPageMeta } from "../core/eduPage";
import { attachCourseExtras, extractCourseBlocks } from "../core/courseFields";
import { describeCoverageChoices, resolveSelectedConfigId } from "../core/configBinding";
import { DEFAULT_FIELD_ENABLED, fieldsFor } from "../core/optionalFields";
import {
  describePeriodStructure,
  inferPeriodStructure,
  type PeriodStructure,
} from "../core/periodStructure";
import { rowsFromGrid } from "../core/grid";
import { gridFromBytes, kindOf, readTableFile, TableFileError } from "./tableFiles";
import { gridFromHtml } from "../core/htmlTable";
import { gridFromDelimited } from "../core/grid";

/** 插件私有命名空间；必须与 manifest 的 pluginId 一致（§8.5）。 */
const PLUGIN_ID = "course-import";
/** 教务入口配置在私有存储里的键。 */
const EDU_PROFILE_KEY = "edu-profile";
/** 可选字段开关在私有存储里的键。 */
const FIELD_ENABLED_KEY = "field-enabled";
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
  publishedBaseVersion,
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
  is_current: boolean;
  /** 最近一次上传时间（服务器字段；没有就不编造）。 */
  published_at: string | null;
  /** 该学期课表里的课程门数；读不到时保持 null。 */
  course_count: number | null;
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
    is_current: value.is_current === true,
    published_at: asStr(value.published_at) || asStr(value.updated_at) || null,
    course_count: null,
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
  publishedSchedules: ScheduleRow[];
  selectedConfigId: string | null;

  manualMode: boolean;
  /** D-95：手工录入的「一行一课」批量文本与实时解析结果。 */
  manualText: string;
  manualResult: PasteResult | null;
  /** D-3：粘贴校对结果模式（与 manualMode 互斥）。 */
  pasteMode: boolean;
  pasteText: string;
  pasteResult: PasteResult | null;
  /** 教务入口配置（学校名 / 登录地址 / 菜单文字），存在插件私有命名空间。 */
  eduProfile: EduProfile;
  /** 下载目录里最近的课表候选文件（用户点「从下载目录找课表」后填充）。 */
  recentFiles: RecentImportFile[];
  /** 同格多节课的当前显示层：格子键 → 层序号。 */
  layerIndex: Record<string, number>;
  /** 抓取识别的页面元信息（学期/学年/学号等）；手工导入时为 null。 */
  eduMeta: EduPageMeta | null;
  /** 抓取结果推断出的节次结构（每天几节、上午/下午/晚上）；不含钟点。 */
  periodStructure: PeriodStructure | null;
  /** 可选字段开关：key → 是否显示/上传。 */
  fieldEnabled: Record<string, boolean>;
  /** 已展开“扩展字段”的草稿条目 id。 */
  extrasOpen: Set<string>;
  /** 学期级非 binding 字段（学年/学期序号/姓名/学号/班级/学院/专业），仅本机。 */
  termFields: Record<string, string>;
  fileName: string;
  meta: PdfMeta | null;
  validation: ValidationResult | null;
  textLayer: TextLayerInfo | null;
  normalized: NormalizedText | null;
  map: MapResult;
  /** 网格重建出的 Markdown；空串表示版面不是表格，已回退线性映射。 */
  gridMarkdown: string;
  gridPages: number;
  /** B-0：解析路径诊断（走向、门槛差在哪、未映射占比）。 */
  diagnostics: ParseDiagnostics | null;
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
  /** 上传成功的时间（本机时区 ISO）；回执只用这一处，不显示版本号。 */
  uploadedAt: string | null;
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

/** B-0：把诊断信息复制到剪贴板（失败时回退到选中文本，不打断流程）。 */
async function copyDiagnostics(state: PageState, anchor: HTMLElement): Promise<void> {
  const diagnostics = state.diagnostics;
  if (!diagnostics) return;
  const text = diagnosticsText(diagnostics);
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.appendChild(area);
    area.select();
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
  }
  const hint = el("span", "pi-muted", ok ? "已复制" : "复制失败：请手动选中下方文本");
  anchor.appendChild(hint);
  window.setTimeout(() => hint.remove(), 4000);
}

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

  /**
   * 正在进行中的动作（键 → 已开始）。
   *
   * 为什么要它：内置浏览器打开/抓取都是「一次点击 = 一次对教务的访问」。
   * 连点会让同一动作排队重复执行——既慢（每次都重新 spawn/等待），也会让教务那边
   * 看到密集请求。所以同一动作在飞的时候，后续点击直接忽略，按钮同时置灰。
   */
  private readonly inFlight = new Set<string>();
  /** 动作冷却：同一动作最短间隔，挡住"手快连按两下"。 */
  private readonly lastFiredAt = new Map<string, number>();
  private static readonly COOLDOWN_MS = 1200;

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
      publishedSchedules: [],
      selectedConfigId: null,
      manualMode: false,
      manualText: "",
      manualResult: null,
      pasteMode: false,
      pasteText: "",
      pasteResult: null,
      eduProfile: EMPTY_PROFILE,
      recentFiles: [],
      layerIndex: {},
      eduMeta: null,
      periodStructure: null,
      fieldEnabled: { ...DEFAULT_FIELD_ENABLED },
      extrasOpen: new Set<string>(),
      termFields: {},
      fileName: "",
      meta: null,
      validation: null,
      textLayer: null,
      normalized: null,
      map: emptyMap(),
      gridMarkdown: "",
      gridPages: 0,
      diagnostics: null,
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
      uploadedAt: null,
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
    await this.loadEduProfile();
    await this.loadFieldEnabled();

    this.state.stage = "select";
    this.render();
  }

  /** 读回上次填的教务入口；读不到就用空配置（说明文本会退化成通用步骤）。 */
  private async loadEduProfile(): Promise<void> {
    try {
      const raw = await this.ctx.host.dataStoreGet(PLUGIN_ID, EDU_PROFILE_KEY);
      this.state.eduProfile = normalizeEduProfile(raw);
    } catch {
      this.state.eduProfile = EMPTY_PROFILE;
    }
  }

  private async saveEduProfile(patch: Partial<EduProfile>): Promise<void> {
    const next = { ...this.state.eduProfile, ...patch };
    this.state.eduProfile = next;
    try {
      await this.ctx.host.dataStoreSet(PLUGIN_ID, EDU_PROFILE_KEY, next);
      this.addNotice("教务入口已保存在本机（插件私有存储，不同步、不上传）。");
    } catch (error) {
      this.addNotice(`教务入口未能写入本机存储：${String(error)}`);
    }
    this.render();
  }

  /** 读回可选字段开关；缺项用默认值，非法值忽略（不因为个别键坏掉就清空全部）。 */
  private async loadFieldEnabled(): Promise<void> {
    try {
      const raw = await this.ctx.host.dataStoreGet(PLUGIN_ID, FIELD_ENABLED_KEY);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
      const saved = raw as Record<string, unknown>;
      const merged: Record<string, boolean> = { ...DEFAULT_FIELD_ENABLED };
      for (const key of Object.keys(merged)) {
        if (typeof saved[key] === "boolean") merged[key] = saved[key] as boolean;
      }
      this.state.fieldEnabled = merged;
    } catch {
      // 私有存储不可用：沿用默认开关，不阻塞导入。
    }
  }

  /** 开关变更即落盘，刷新后保持上次选择（仅本机，不同步）。 */
  private async saveFieldEnabled(): Promise<void> {
    try {
      await this.ctx.host.dataStoreSet(PLUGIN_ID, FIELD_ENABLED_KEY, { ...this.state.fieldEnabled });
    } catch {
      // 写不进去时只在本次会话生效。
    }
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
        this.addNotice("没有作息时间配置：课表将只按节次比对（不映射真实分钟），仍可上传与发布。");
        return;
      }
      const keep = resolveSelectedConfigId(this.state.configs, this.state.selectedConfigId);
      this.state.selectedConfigId = keep;
      this.state.binding.timeConfigId = keep;
      if (keep) {
        await this.loadSlots();
      } else {
        // §6.3：不默认绑定第一份配置；用户可显式选择或保持「不提供作息」。
        this.state.slots = [];
        this.addNotice(
          "未自动绑定作息：可在「时间配置」里显式选择一份，或保持「不提供作息」按节次发布与比对。",
        );
      }
    } catch (error) {
      this.addNotice(`读取时间配置失败：${String(error)}。可继续解析，但无法映射真实时间。`);
    }
  }

  private async loadSchedules(): Promise<void> {
    const user = this.state.user;
    if (!user) return;
    try {
      const [draftRows, publishedRows] = await Promise.all([
        this.ctx.host.dataQuery("schedules", { owner_id: user.id, status: "draft" }),
        this.ctx.host.dataQuery("schedules", { owner_id: user.id, status: "published" }),
      ]);
      this.state.schedules = asRows(draftRows)
        .map(asSchedule)
        .filter((s): s is ScheduleRow => s !== null && s.status === "draft");
      this.state.publishedSchedules = asRows(publishedRows)
        .map(asSchedule)
        .filter((s): s is ScheduleRow => s !== null && s.status === "published");
      // 门数用于「本学期已有课表」与以往学期清单；读不到就留空，不编造 0。
      await Promise.all(
        this.state.publishedSchedules.map(async (s) => {
          try {
            const entries = await this.ctx.host.dataQuery("schedule_entries", { schedule_id: s.id });
            s.course_count = entries.length;
          } catch {
            s.course_count = null;
          }
        }),
      );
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

  /**
   * 节次超出当前作息覆盖范围时，只提示两条明确路径，**不自动解绑**。
   *
   * 节次与作息解耦：节次是课表自带事实，作息只是钟点表；缺钟点不该用
   * 十几条「阻止发布」把用户挡在门外，也不该替用户做绑定决定（§6.3 / ADR-14）。
   */
  private warnConfigCoverage(rows: readonly FieldRow[]): void {
    const configId = this.state.selectedConfigId;
    if (!configId || this.state.slots.length === 0) return;
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      for (const no of missingConfigSlots(this.state.slots, {
        weekday: row.weekday,
        startSlotNo: row.startSlotNo,
        endSlotNo: row.endSlotNo,
      })) {
        const key = `${row.weekday}-${no}`;
        if (seen.has(key)) continue;
        seen.add(key);
        missing.push(`${weekdayLabel(row.weekday as number)}第${no}节`);
      }
    }
    if (missing.length === 0) return;
    const config = this.state.configs.find((c) => c.id === configId);
    this.addNotice(describeCoverageChoices(missing, config?.name ?? "已选配置"));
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

    page.appendChild(el("h1", "", "课表的导入、修改和记录"));
    page.appendChild(
      el(
        "p",
        "pi-intro",
        "先确定目标学期，再导入课表。导入只在本机解析与校对，原文件不离开本机；上传之后才会同步到服务器并对他人可见",
      ),
    );

    if (state.stage === "denied") {
      const box = el("div");
      page.appendChild(box);
      this.ctx.states.renderEmpty(
        box,
        "需要登录",
        "导入结果要写入你的课表，请先登录。解析与校对仍在本机完成。",
        "去登录",
        () => this.ctx.navigate("/login"),
      );
      return;
    }

    if (state.stage === "parsing") {
      const box = el("div");
      page.appendChild(box);
      this.ctx.states.renderLoading(box, "正在本机解析课表");
      return;
    }

    page.appendChild(this.renderTargetTerm());

    if (state.stage === "select") {
      page.appendChild(this.renderNotices());
      page.appendChild(this.renderSelect());
      page.appendChild(this.renderHistory());
      return;
    }

    if (state.stage === "done") {
      page.appendChild(this.renderNotices());
      page.appendChild(this.renderDone());
      page.appendChild(this.renderHistory());
      return;
    }

    page.appendChild(this.renderNotices());
    page.appendChild(this.renderNormalize());
    const paste = this.renderPaste();
    if (paste) page.appendChild(paste);
    page.appendChild(this.renderMapping());
    page.appendChild(this.renderQuality());
    page.appendChild(this.renderDraft());
    page.appendChild(this.renderUpload());
  }

  /** 一个学期只有一行：优先 is_current，其次最近上传时间。 */
  private publishedTerms(): ScheduleRow[] {
    const byTerm = new Map<string, ScheduleRow>();
    for (const s of this.state.publishedSchedules) {
      const key = s.term_name || "未命名学期";
      const existing = byTerm.get(key);
      if (!existing) {
        byTerm.set(key, s);
        continue;
      }
      const better =
        (s.is_current && !existing.is_current) ||
        (s.is_current === existing.is_current && (s.published_at ?? "") > (existing.published_at ?? ""));
      if (better) byTerm.set(key, s);
    }
    return [...byTerm.values()].sort((a, b) => {
      if (a.is_current !== b.is_current) return a.is_current ? -1 : 1;
      return (b.published_at ?? "").localeCompare(a.published_at ?? "");
    });
  }

  private whenLabel(iso: string | null): string {
    if (!iso) return "上传时间未记录";
    return iso.replace("T", " ").replace(/\.\d+Z$/, "").replace(/Z$/, "");
  }

  /** 同名学期自动加 (1)…(N)：名字冲突由系统消歧，不弹归并确认（D-97）。 */
  private uniqueTermName(name: string): string {
    const trimmed = name.trim();
    if (!trimmed) return trimmed;
    const existing = new Set(this.state.publishedSchedules.map((s) => s.term_name));
    if (!existing.has(trimmed)) return trimmed;
    for (let i = 1; i < 100; i += 1) {
      const candidate = `${trimmed} (${i})`;
      if (!existing.has(candidate)) return candidate;
    }
    return `${trimmed} (100)`;
  }

  // -----------------------------------------------------------------------
  // ① 目标学期
  // -----------------------------------------------------------------------

  private renderTargetTerm(): HTMLElement {
    const section = el("section", "pi-section");
    section.appendChild(el("h2", "", "目标学期"));

    const terms = this.publishedTerms();
    const field = el("div", "pi-field");
    field.appendChild(el("label", "", "这次导入到哪个学期"));
    const select = el("select");
    select.setAttribute("aria-label", "目标学期");
    select.appendChild(new Option("新建学期", ""));
    for (const s of terms) {
      const count = s.course_count === null ? "门数未知" : `${s.course_count} 门`;
      select.appendChild(new Option(`${s.term_name}（已有课表 · ${count}）`, s.id));
    }
    select.value = this.state.binding.scheduleId ?? "";
    select.addEventListener("change", () => void this.onTargetChange(select.value));
    field.appendChild(select);
    section.appendChild(field);

    if (this.state.binding.scheduleId) {
      const current = terms.find((s) => s.id === this.state.binding.scheduleId) ?? null;
      const grid = el("div", "pi-form-grid");
      const add = (label: string, value: string): void => {
        const item = el("div", "pi-field");
        item.appendChild(el("label", "", label));
        item.appendChild(el("div", "", value));
        grid.appendChild(item);
      };
      add("学期", this.state.binding.termName || "未命名学期");
      add("最后上传", current ? this.whenLabel(current.published_at) : "上传时间未记录");
      add("门数", current && current.course_count !== null ? `${current.course_count} 门` : "门数未知");
      add("起止日", `${this.state.binding.termStartDate} 至 ${this.state.binding.termEndDate}`);
      add("总周数", String(this.state.binding.totalWeeks));
      add("时间配置", this.configLabel(this.state.binding.timeConfigId));
      section.appendChild(grid);
      section.appendChild(el("p", "pi-muted", "再次导入并上传就是修改这个学期的课表；上传会替换该学期当前那份"));
      return section;
    }

    section.appendChild(
      el("p", "pi-muted", "新建学期需要填写名称、起止日期与总周数；与已有学期重名时自动在名称后加 (1)…(N)"),
    );
    section.appendChild(this.renderNewTermFields());
    return section;
  }

  // -----------------------------------------------------------------------
  // ③ 以往学期
  // -----------------------------------------------------------------------

  private renderHistory(): HTMLElement {
    const section = el("section", "pi-section");
    section.appendChild(el("h2", "", "以往学期"));
    const terms = this.publishedTerms();
    if (terms.length === 0) {
      section.appendChild(el("p", "pi-muted", "还没有任何学期的课表；上传第一份之后，这里会按学期列出"));
      return section;
    }
    const table = el("table", "pi-table");
    const head = el("tr");
    for (const label of ["学期", "最后上传时间", "门数", "查看"]) head.appendChild(el("th", "", label));
    table.appendChild(head);
    for (const s of terms) {
      const tr = el("tr");
      tr.appendChild(el("td", "", `${s.term_name}${s.is_current ? "（本学期）" : ""}`));
      tr.appendChild(el("td", "tnum", this.whenLabel(s.published_at)));
      tr.appendChild(el("td", "tnum", s.course_count === null ? "—" : String(s.course_count)));
      const actionCell = el("td");
      actionCell.appendChild(
        button("查看", () =>
          this.ctx.navigate(`/plugins/schedule-view/t/${encodeURIComponent(s.term_name)}`),
          "link",
        ),
      );
      tr.appendChild(actionCell);
      table.appendChild(tr);
    }
    section.appendChild(table);
    section.appendChild(el("p", "pi-muted", "查看会跳到课表视图的对应历史学期，只读且不参与多人选择"));
    return section;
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
    const h2 = el("h2", "", "导入");
    // D-85：三条路不再同权，按推荐程度排序，顺序即显眼度。
    h2.appendChild(el("span", "pi-step-tag", "教务系统（推荐）/ 手工录入 / 文件（PDF 不推荐）"));
    section.appendChild(h2);

    if (this.state.fileError) {
      const status = el("div");
      section.appendChild(status);
      this.ctx.states.renderError(status, this.state.fileError);
    }

    // ---- 来源 A：教务系统（推荐）----
    // 粘贴走的是教务的第二种用法（整表复制后粘进来），因此归在这张卡片里，
    // 不再单独占一个与文件上传并列的按钮。
    const eduBox = this.renderEduSource();
    const eduPaste = el("div", "pi-actions");
    eduPaste.appendChild(button("粘贴从教务复制的文本", () => this.startPaste(), "secondary"));
    eduBox.appendChild(eduPaste);
    section.appendChild(eduBox);

    // ---- 来源 B：手工录入（中间）----
    const manualBox = el("div", "pi-source-card");
    const manualHead = el("div", "pi-source-head");
    manualHead.appendChild(el("h3", "", "手工录入"));
    manualHead.appendChild(el("span", "pi-step-tag", "既没有文件也没有文本时，逐条录入"));
    manualBox.appendChild(manualHead);
    const manualActions = el("div", "pi-actions");
    manualActions.appendChild(button("直接手工录入", () => this.startManual(), "secondary"));
    manualBox.appendChild(manualActions);
    section.appendChild(manualBox);

    // ---- 来源 C：上传课表文件（PDF 不推荐）----
    const pdfBox = el("div", "pi-source-card pi-source-demoted");
    const pdfHead = el("div", "pi-source-head");
    pdfHead.appendChild(el("h3", "", "上传课表文件"));
    pdfHead.appendChild(
      el("span", "pi-step-tag", "不推荐用 PDF · 支持 Excel / CSV / HTML，本机解析，原文件不出本机"),
    );
    pdfBox.appendChild(pdfHead);

    const drop = el("div", "pi-drop");
    const input = el("input");
    input.type = "file";
    input.accept = ".pdf,.xlsx,.csv,.tsv,.txt,.html,.htm";
    input.setAttribute("aria-label", "选择课表文件");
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
        "支持 .pdf（≤20MB、≤50 页、未加密）・.xlsx（教务导出的 Excel）・.csv / .tsv / .txt ・.html。PDF 走文本层解析；表格类文件直接读单元格。",
      ),
    );
    pdfBox.appendChild(drop);

    const privacy = el("ul", "pi-muted");
    privacy.appendChild(el("li", "", "原文件只在本机内存中解析，不上传服务器、不写入日志、不落盘。"));
    privacy.appendChild(el("li", "", "解析失败不会生成空课表，也不会编造课程；未识别的行会原样列出。"));
    privacy.appendChild(el("li", "", "可跳过文件，直接手工录入课程。"));
    pdfBox.appendChild(privacy);
    section.appendChild(pdfBox);
    return section;
  }

  /**
   * 来源 A：教务系统。
   *
   * 两条设计红线：
   * 1. **不内建代登录**——一旦代持第三方账密并发起登录，就把凭据与反爬风险搬进本程序
   *    （ADR-10 的诚实威胁模型），而且各校教务（正方/强智/URP）登录方式各不相同，
   *    写死一套必然很快失效。取数交给用户自己的 Agent 或本人，程序只消费结果。
   * 2. **不预置任何学校的地址**——学校和入口由用户填写，存在插件私有命名空间（§8.5）。
   */
  private renderEduSource(): HTMLElement {
    const box = el("div", "pi-source-card");
    const head = el("div", "pi-source-head");
    head.appendChild(el("h3", "", "从教务系统导入"));
    head.appendChild(el("span", "pi-step-tag", "推荐 · 不代持账号密码，不联网取数"));
    box.appendChild(head);

    box.appendChild(
      el(
        "p",
        "pi-muted",
        "两种操作方式：① 让本机 Agent 代你操作——把下面生成的说明交给它，它登录你学校的教务系统取课表并整理成结构化文本；② 你自己在教务网页里打开课表，整表复制后粘到本卡片下方的「粘贴从教务复制的文本」。两种方式都只在本机产生文本，原网页与账号密码都不进本程序。",
      ),
    );

    // 教务入口：只有「登录地址」会影响说明文本；填了才会写入具体地址。
    const profile = this.state.eduProfile;
    const fields = el("div", "pi-edu-fields");
    const input = (
      label: string,
      value: string,
      placeholder: string,
      onSave: (next: string) => void,
    ): HTMLElement => {
      const wrap = el("label", "pi-field");
      wrap.appendChild(el("span", "pi-field-label", label));
      const box = el("input", "pi-input");
      box.type = "text";
      box.value = value;
      box.placeholder = placeholder;
      box.addEventListener("change", () => onSave(box.value));
      wrap.appendChild(box);
      return wrap;
    };

    fields.appendChild(
      input("学校（可选）", profile.school, "例：某某大学", (v) => {
        void this.saveEduProfile({ school: v });
      }),
    );
    fields.appendChild(
      input("教务登录地址", profile.loginUrl, "https://教务地址/jwglxt/…", (v) => {
        void this.saveEduProfile({ loginUrl: v });
      }),
    );
    fields.appendChild(
      input("课表菜单路径", profile.menuPath, DEFAULT_MENU_PATH, (v) => {
        void this.saveEduProfile({ menuPath: v });
      }),
    );
    // 主操作紧跟卡片说明：打开 → 抓取，首屏可见；忙时按钮自己说明状态。
    const actions = el("div", "pi-actions");
    const busyOpen = this.inFlight.has("edu-open");
    const busyCapture = this.inFlight.has("edu-capture");
    const openButton = button(
      busyOpen ? "正在启动浏览器…" : "用内置浏览器打开教务",
      () => void this.openEduInAppBrowser(),
      "primary",
    );
    openButton.disabled = busyOpen;
    actions.appendChild(openButton);
    const captureButton = button(
      busyCapture ? "正在读取页面…" : "抓取当前页面",
      () => void this.captureFromBrowser(),
    );
    captureButton.disabled = busyCapture;
    actions.appendChild(captureButton);
    box.appendChild(actions);

    box.appendChild(fields);

    box.appendChild(
      el(
        "p",
        "pi-muted",
        profile.loginUrl.trim() === ""
          ? "没填教务入口也能用：说明文本会退化成通用步骤（自己找到学校教务系统即可）。填上地址后，说明里会带上具体入口。"
          : "教务入口只保存在本机（插件私有存储），不同步到服务器，也不会写进任何日志。",
      ),
    );

    // 说明文本按需展开：默认折叠，避免把主操作与配置挤出首屏。
    const brief = el("details", "pi-more");
    brief.appendChild(el("summary", "pi-more-title", "取数说明（可复制给 Agent）"));
    const briefArea = el("textarea", "pi-paste");
    briefArea.rows = 8;
    briefArea.value = buildEduAgentBrief({
      profile,
      termName: this.state.binding.termName,
      totalWeeks: this.state.binding.totalWeeks,
    });
    briefArea.setAttribute("aria-label", "教务取数说明（可复制给 Agent）");
    briefArea.readOnly = true;
    brief.appendChild(briefArea);
    const briefActions = el("div", "pi-actions");
    briefActions.appendChild(
      button("复制说明", () => {
        void this.copyText(briefArea.value, "教务取数说明已复制；交给本机 Agent 或自己照着做。");
      }),
    );
    brief.appendChild(briefActions);
    box.appendChild(brief);

    // 次级方式单独成块（不折进菜单）：主路径一行，其他方式一行，各自说明用途。
    const more = el("div", "pi-more");
    more.appendChild(el("p", "pi-more-title", "其他取数方式"));
    const moreActions = el("div", "pi-actions");
    moreActions.appendChild(button("从下载目录找课表", () => void this.scanDownloads()));
    more.appendChild(moreActions);
    box.appendChild(more);

    // 候选文件列表：导出完直接点，不用再去文件管理器里翻。
    if (this.state.recentFiles.length > 0) {
      const list = el("ul", "pi-issue-list");
      for (const file of this.state.recentFiles) {
        const item = el("li", "pi-issue");
        const head = el("div", "pi-issue-head");
        head.appendChild(el("span", "", file.name));
        head.appendChild(
          el("span", "pi-issue-ref tnum", `${Math.max(1, Math.round(file.size / 1024))} KB`),
        );
        item.appendChild(head);
        const op = el("div", "pi-actions");
        op.appendChild(
          button("用这个文件", () => void this.importRecentFile(file), "secondary"),
        );
        item.appendChild(op);
        list.appendChild(item);
      }
      box.appendChild(el("p", "pi-muted", "下载目录里最近的课表文件（按修改时间倒序）："));
      box.appendChild(list);
    }

    box.appendChild(
      el(
        "p",
        "pi-muted",
        "安全边界：本程序不接收、不保存、不转发你的教务账号与密码；也不会代你发起任何教务登录请求。",
      ),
    );
    return box;
  }

  /** 复制到剪贴板；webview 里 clipboard 可能被拒，降级为"选中文本，请按 Ctrl+C"。 */
  private async copyText(text: string, okMessage: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.addNotice(okMessage);
    } catch {
      this.addNotice("无法直接写入剪贴板：文本已选中，请按 Ctrl+C 复制。");
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        const active = document.activeElement;
        if (active instanceof HTMLTextAreaElement) active.select();
        else selection.removeAllRanges();
        void range;
      }
    }
    this.render();
  }

  private async onFile(file: File): Promise<void> {
    // 非 PDF：表格类文件（xlsx / csv / html）走另一条解析链，产物同样是 FieldRow[]。
    const kind = kindOf(file.name);
    if (kind !== null) {
      await this.onTableFile(file);
      return;
    }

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
      const gridMap = mapFromLayouts(output.layouts, {
        totalWeeks: this.state.binding.totalWeeks,
      });
      // B-0：两条路径都跑一遍，才有"网格 vs 线性 vs 未映射"的对比数字；
      // 线性映射本身很便宜，但对诊断价值极高（它说明降级会错成什么样）。
      const linearMap = mapFields(this.state.normalized, {
        totalWeeks: this.state.binding.totalWeeks,
      });
      const diagnostics = buildDiagnostics({
        pageCount: output.layouts.length,
        gridPages: gridMap.grids.length,
        gridRows: gridMap.rows.length,
        linearRows: linearMap.rows.length,
        unmappedCount: gridMap.rows.length > 0 ? gridMap.unmapped.length : linearMap.unmapped.length,
        pages: gridMap.diagnostics,
      });
      this.state.diagnostics = diagnostics;

      if (gridMap.rows.length > 0) {
        // 表格式版面：星期与节次直接来自坐标结构，比线性文本映射可靠得多。
        this.state.map = { rows: gridMap.rows, unmapped: gridMap.unmapped };
        this.state.gridMarkdown = gridsToMarkdown(gridMap.grids);
        this.state.gridPages = gridMap.grids.length;
      } else {
        // B-6：版面不受支持时不硬产出——宁可 0 行，也不给出会污染发布的错数据。
        this.state.map = diagnostics.unsupported
          ? { rows: [], unmapped: linearMap.unmapped }
          : linearMap;
        this.state.gridMarkdown = "";
        this.state.gridPages = 0;
      }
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

  /**
   * 表格类来源（xlsx / csv / tsv / txt / html）。
   *
   * 与 PDF 通道的唯一差别是"怎么拿到网格"：拿到之后同样进
   * createDraft → 质量检测 → 影响分析 → 发布，不另开一套流程。
   */
  private async onTableFile(file: File): Promise<void> {
    this.state.stage = "parsing";
    this.state.fileError = null;
    this.state.publishError = null;
    this.render();

    let grid: string[][];
    try {
      grid = await readTableFile(file);
    } catch (error) {
      const why = error instanceof TableFileError ? error.message : String(error);
      this.failFile("无法读取该文件", why, "换一个文件或改用粘贴", () => this.clearFileError());
      return;
    }

    this.applyTableGrid(file.name, grid);
  }

  /**
   * 单次点击的有效执行：在飞时忽略后续点击，冷却期内也忽略。
   *
   * 内置浏览器的「打开 / 抓取」都是**一次点击 = 一次对教务的实际访问**，
   * 连点没有意义，只会让同一动作排队重复执行。返回 false 表示这次点击被挡掉了。
   */
  private async runAction(key: string, work: () => Promise<void>): Promise<boolean> {
    if (this.inFlight.has(key)) return false;
    const now = Date.now();
    if (now - (this.lastFiredAt.get(key) ?? 0) < PdfImportPage.COOLDOWN_MS) return false;
    this.inFlight.add(key);
    this.lastFiredAt.set(key, now);
    this.render(); // 立刻把按钮切成"进行中"，用户知道点到了
    try {
      await work();
    } finally {
      this.inFlight.delete(key);
      this.render();
    }
    return true;
  }

  private async openEduInAppBrowser(): Promise<void> {
    const url = this.state.eduProfile.loginUrl.trim();
    if (url === "") {
      this.addNotice("先在「教务登录地址」里填上你学校的入口，再点内置浏览器打开。");
      this.render();
      return;
    }
    await this.runAction("edu-open", async () => {
      this.addNotice("正在启动内置浏览器（首次启动约 1–3 秒）…");
      this.render();
      try {
        const opened = await this.ctx.host.eduBrowserOpen(url);
        const ms = opened.elapsedMs ?? 0;
        // 慢的时候把耗时拆开写清楚（找端口 / 启动浏览器），下次定位不用再猜。
        const split =
          ms >= 1000 && (opened.probeMs ?? 0) + (opened.launchMs ?? 0) > 0
            ? `，其中找端口 ${opened.probeMs ?? 0} ms、启动浏览器 ${opened.launchMs ?? 0} ms`
            : "";
        this.addNotice(
          opened.reused === true
            ? `内置浏览器已在运行，已把窗口提到前台（${ms} ms${split}，端口 ${opened.port}）：登录并进入课表页后点「抓取当前页面」。`
            : `内置浏览器已打开（${ms} ms${split}，端口 ${opened.port}，独立配置目录）：登录并进入课表页，然后点「抓取当前页面」。`,
        );
      } catch (error) {
        this.addNotice(`启动内置浏览器失败：${String(error)}`);
      }
    });
  }

  /** 抓取内置浏览器当前页面的课表并直接进草稿。 */
  private async captureFromBrowser(): Promise<void> {
    await this.runAction("edu-capture", async () => {
      this.state.stage = "parsing";
      this.addNotice("正在读取浏览器当前页面（等页面加载完再取，最多 12 秒）…");
      this.render();
      try {
        const captured = await this.ctx.host.eduBrowserCapture();
        const content = captured.content ?? "";
        const where = captured.pageTitle?.trim() || captured.pageUrl || "";
        const ms = captured.elapsedMs ?? 0;
        if (content.trim() === "") {
          this.addNotice(
            where === ""
              ? `抓到的页面是空的（用了 ${ms} ms）：确认浏览器里已经打开了课表页面。`
              : `抓到的页面是空的（当前停在「${where}」，用了 ${ms} ms）：在这个窗口里进到课表页，再点一次「抓取当前页面」。`,
          );
          this.state.stage = "select";
          return;
        }
        const grid =
          captured.kind === "html"
            ? gridFromHtml(content)
            : gridFromDelimited(content);
        if (grid.length === 0) {
          this.addNotice(
            where === ""
              ? `抓到的页面里没有表格（用了 ${ms} ms）：请确认停在课表页，而不是登录页或首页。`
              : `「${where}」里没有可识别的表格（用了 ${ms} ms）：请确认停在课表页，而不是登录页或首页。`,
          );
          this.state.stage = "select";
          return;
        }
        this.addNotice(`已从「${where || "当前页面"}」抓取（${ms} ms）。`);
        // 页面上看得见的学期/学号/班级：抓取层已一并带回，这里解析成字段。
        const meta = parseEduPageMeta({
          text: captured.pageText,
          heads: captured.heads,
          form: captured.form,
        });
        // 课程格里的扩展字段（学分/考核方式/教学班…）按课程块解析后挂到行上。
        const blocks = captured.kind === "html" ? extractCourseBlocks(content) : [];
        // 节次结构（每天几节、上午/下午/晚上）由抓取结果自动识别；钟点不推断。
        const structure = captured.kind === "html" ? inferPeriodStructure(content) : null;
        this.state.periodStructure = structure;
        if (structure) {
          this.addNotice(
            `识别到节次结构：${describePeriodStructure(structure)}。作息时间需另行配置；不提供时课表只按节次比对。`,
          );
        }
        this.applyTableGrid(
          where === "" ? "内置浏览器抓取" : `内置浏览器抓取（${where}）`,
          grid,
          meta,
          blocks,
        );
      } catch (error) {
        this.addNotice(`抓取失败：${String(error)}`);
        this.state.stage = "select";
      }
    });
  }

  /** 扫描下载目录，列出最近 24 小时内的课表候选文件。 */
  private async scanDownloads(): Promise<void> {
    try {
      this.state.recentFiles = await this.ctx.host.recentImportFiles(10);
      if (this.state.recentFiles.length === 0) {
        this.addNotice(
          "下载目录里最近 24 小时没有课表文件（.xlsx/.csv/.tsv/.txt/.html）。若刚导出，确认文件确实存到了「下载」目录。",
        );
      }
    } catch (error) {
      this.addNotice(`扫描下载目录失败：${String(error)}`);
    }
    this.render();
  }

  /** 读回选中的候选文件并直接进草稿（PDF 仍走上传通道，因为它要文本层解析）。 */
  private async importRecentFile(file: RecentImportFile): Promise<void> {
    if (file.name.toLowerCase().endsWith(".pdf")) {
      this.addNotice("PDF 请用上面的「上传课表文件」入口，它需要走文本层解析。");
      this.render();
      return;
    }
    try {
      const read = await this.ctx.host.readImportFile(file.path);
      const grid = await gridFromBytes(read.name, new Uint8Array(read.bytes));
      this.applyTableGrid(read.name, grid);
    } catch (error) {
      this.addNotice(`读取「${file.name}」失败：${String(error)}`);
      this.render();
    }
  }

  /** 网格 → 草稿（表格类来源共用；PDF 走自己的 mapFromLayouts 路径）。 */
  private applyTableGrid(
    name: string,
    grid: string[][],
    meta?: EduPageMeta,
    blocks: ReturnType<typeof extractCourseBlocks> = [],
  ): void {
    const result = rowsFromGrid(grid, this.state.binding.totalWeeks);
    if (result.rows.length === 0) {
      this.failFile(
        "没有从表格里读出课程",
        result.issues[0]?.message ?? "表格里没有识别到「星期一…星期日」表头。",
        "改用粘贴文本",
        () => this.startPaste(),
      );
      return;
    }
    // 扩展字段按「课程名+教师+地点」挂到行；匹配不上就保留核心字段，不编造。
    const rows = blocks.length > 0 ? attachCourseExtras(result.rows, blocks) : result.rows;
    // 页面元信息只在界面层用：学期为空才自动填，已有值不覆盖；学号/姓名不写入草稿。
    const metaNotes: string[] = [];
    if (meta) {
      const pageTerm = meta.termName.trim();
      const currentTerm = this.state.binding.termName.trim();
      if (pageTerm !== "") {
        if (currentTerm === "") {
          this.state.binding = { ...this.state.binding, termName: pageTerm };
          metaNotes.push(`页面学期「${pageTerm}」已填入学期名称（可改）`);
        } else if (currentTerm !== pageTerm) {
          metaNotes.push(`页面学期是「${pageTerm}」，当前填写「${currentTerm}」，未覆盖`);
        }
      }
      const who = [meta.studentName, meta.studentId === "" ? "" : `学号 ${meta.studentId}`]
        .filter((part) => part !== "")
        .join("，");
      if (who !== "") metaNotes.push(`识别到 ${who}（仅本机显示，不写入课表）`);
      const termParts = [
        meta.academicYear === "" ? "" : `学年 ${meta.academicYear}`,
        meta.termNo === "" ? "" : `学期序号 ${meta.termNo}`,
      ].filter((part) => part !== "");
      if (termParts.length > 0) metaNotes.push(`页面表单：${termParts.join("，")}`);
    }
    this.state.eduMeta = meta ?? null;
    if (meta) {
      this.state.termFields = {
        ...this.state.termFields,
        academic_year: meta.academicYear,
        term_no: meta.termNo,
        student_name: meta.studentName,
        student_id: meta.studentId,
        class_name: meta.className || this.state.termFields["class_name"] || "",
      };
    }
    this.state.fileName = name;
    this.state.meta = null;
    this.state.validation = null;
    this.state.textLayer = null;
    this.state.normalized = null;
    this.state.diagnostics = null;
    this.state.gridMarkdown = "";
    this.state.gridPages = 0;
    this.state.manualMode = false;
    this.state.map = {
      rows,
      unmapped: result.issues.map((issue) => ({
        lineNo: issue.lineNo,
        rawText: issue.snippet,
        reason: issue.message,
      })),
    };
    this.state.draft = createDraft(this.state.map.rows);
    this.warnConfigCoverage(this.state.map.rows);
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.state.impact = null;
    this.state.stage = "review";
    this.rebuildAnalysis();
    this.addNotice(
      `已从「${name}」读出 ${rows.length} 门课${
        result.issues.length > 0 ? `；${result.issues.length} 处需人工确认` : ""
      }${metaNotes.length > 0 ? `；${metaNotes.join("；")}` : ""}。`,
    );
    this.render();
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
    this.state.pasteMode = false;
    this.state.pasteText = "";
    this.state.pasteResult = null;
    this.state.manualText = "";
    this.state.manualResult = null;
    this.state.fileName = "";
    this.state.meta = null;
    this.state.validation = null;
    this.state.textLayer = null;
    this.state.normalized = null;
    this.state.map = emptyMap();
    this.state.gridMarkdown = "";
    this.state.gridPages = 0;
    this.state.diagnostics = null;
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
    const h2 = el("h2", "", "解析结果");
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

    // B-0：解析走向与未映射占比必须在本步就可见，不能等到第 5 步才让用户发现不对。
    const diagnostics = this.renderDiagnostics();
    if (diagnostics) section.appendChild(diagnostics);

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
  // D-3 / D-5：粘贴通道
  // -----------------------------------------------------------------------

  /** 进入粘贴模式：清掉 PDF 解析状态，改由用户粘贴的文本产生草稿。 */
  private startPaste(): void {
    this.state.pasteMode = true;
    this.state.manualMode = false;
    this.state.pasteText = "";
    this.state.pasteResult = null;
    this.state.map = emptyMap();
    this.state.gridMarkdown = "";
    this.state.gridPages = 0;
    this.state.diagnostics = null;
    this.state.draft = createDraft([]);
    this.state.fileError = null;
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.state.stage = "review";
    this.rebuildAnalysis();
    this.render();
  }

  /**
   * 粘贴通道统一入口：先试「教务课表网格」（行=节次、列=星期，教务网页/Excel 复制出来的形态），
   * 识别不到课程再退回原有三条文法（JSON / Markdown 表 / 一行一门课）。
   * 判定在纯函数里做，这里只负责选路，不猜内容。
   */
  private parseAnyPaste(text: string): PasteResult {
    const totalWeeks = this.state.binding.totalWeeks;
    const grid = parseEduGridText(text, totalWeeks);
    if (grid.rows.length > 0) {
      return { format: "edu-grid", rows: grid.rows, issues: grid.issues };
    }
    return parsePaste(text, totalWeeks);
  }

  private renderPaste(): HTMLElement | null {
    if (!this.state.pasteMode) return null;
    const section = el("section", "pi-section");
    const h2 = el("h2", "", "粘贴校对结果");
    h2.appendChild(el("span", "pi-step-tag", "原 PDF 不离开本机；只处理你主动粘贴的文本"));
    section.appendChild(h2);
    section.appendChild(
      el(
        "p",
        "pi-muted",
        "支持四种输入，自动识别：教务课表整表复制（行=节次、列=星期）・JSON 数组（agent 输出契约）・Markdown 表格（含「课程/节次/星期」表头）・一行一门课（`周一 第1-2节 高数 6B-302 邓镇国 1-16周`）。",
      ),
    );

    const textarea = el("textarea", "pi-paste");
    textarea.rows = 8;
    textarea.value = this.state.pasteText;
    textarea.placeholder = `[{"weekday":1,"start_slot":1,"end_slot":2,"course_name":"高等数学A(上)","teacher":"邓镇国","location":"6B-302","weeks":[3,4,6,7,8]}]`;
    textarea.setAttribute("aria-label", "粘贴校对结果");
    textarea.addEventListener("input", () => {
      this.state.pasteText = textarea.value;
      this.state.pasteResult = this.parseAnyPaste(textarea.value);
      drawPreview();
    });
    section.appendChild(textarea);

    const preview = el("div", "pi-paste-preview");
    section.appendChild(preview);

    const drawPreview = (): void => {
      preview.replaceChildren();
      const result = this.state.pasteResult;
      if (!result) return;
      const summary = el("div", "pi-notice", pasteSummary(result));
      summary.dataset.kind = result.issues.length > 0 ? "warn" : result.rows.length > 0 ? "success" : "info";
      preview.appendChild(summary);

      if (result.issues.length > 0) {
        preview.appendChild(el("h3", "", `问题（${result.issues.length}）`));
        const list = el("ul", "pi-issue-list");
        for (const issue of result.issues) {
          const item = el("li", "pi-issue");
          const head = el("div", "pi-issue-head");
          head.appendChild(badge(`第 ${issue.lineNo} 行`, "error"));
          head.appendChild(el("span", "", issue.message));
          item.appendChild(head);
          if (issue.snippet) item.appendChild(el("div", "pi-raw", issue.snippet));
          list.appendChild(item);
        }
        preview.appendChild(list);
      }

      if (result.rows.length > 0) {
        const head = el("h3", "", `预览（${result.rows.length} 门课）`);
        preview.appendChild(head);
        const scroll = el("div", "pi-scroll");
        const table = el("table", "pi-table");
        const headRow = el("tr");
        for (const label of ["星期", "节次", "课程", "教师", "地点", "周次"]) {
          headRow.appendChild(el("th", "", label));
        }
        table.appendChild(headRow);
        for (const row of result.rows) {
          const tr = el("tr");
          tr.appendChild(el("td", "", weekdayLabel(row.weekday)));
          tr.appendChild(
            el("td", "", row.startSlotNo === null ? "—" : `第 ${row.startSlotNo}–${row.endSlotNo} 节`),
          );
          tr.appendChild(el("td", "", row.courseName || "—"));
          tr.appendChild(el("td", "", row.teacher ?? "—"));
          tr.appendChild(el("td", "", row.location ?? "—"));
          tr.appendChild(el("td", "tnum", formatWeeks(row.weeks) || "缺失"));
          table.appendChild(tr);
        }
        scroll.appendChild(table);
        preview.appendChild(scroll);
      }
    };
    drawPreview();

    const actions = el("div", "pi-actions");
    actions.appendChild(
      button(
        "应用到草稿",
        () => this.applyPaste(),
        "primary",
      ),
    );
    actions.appendChild(
      button(
        "重新选择文件",
        () => {
          this.state.pasteMode = false;
          this.state.stage = "select";
          this.render();
        },
        "secondary",
      ),
    );
    section.appendChild(actions);
    return section;
  }

  /** 一次点击把所有解析行装进草稿；有问题就不许应用，避免脏数据混进发布。 */
  private applyPaste(): void {
    const result = this.state.pasteResult;
    if (!result || result.rows.length === 0) {
      this.addNotice("粘贴内容里没有可应用的课程：请先修正下方问题。");
      this.render();
      return;
    }
    this.state.map = { rows: result.rows, unmapped: [] };
    this.state.draft = createDraft(result.rows);
    this.state.quality = qualityChecks(this.state.draft.entries, {
      unmapped: [],
      knownSlots: this.state.slots,
      totalWeeks: this.state.binding.totalWeeks,
    });
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.rebuildAnalysis();
    this.addNotice(
      `已应用 ${result.rows.length} 门课${result.issues.length > 0 ? `；仍有 ${result.issues.length} 处问题未修正` : ""}。`,
    );
    this.render();
  }

  // -----------------------------------------------------------------------
  // 第四步：字段映射
  // -----------------------------------------------------------------------

  private renderMapping(): HTMLElement {
    const section = el("section", "pi-section");
    const h2 = el("h2", "", "字段映射");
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

    if (this.state.gridMarkdown) {
      section.appendChild(this.renderGridPreview());
    }

    // B-0/B-6：降级路径必须当面说清；版面不受支持时直接改为"不产出 + 给出路"。
    const diagnostics = this.state.diagnostics;
    if (diagnostics && diagnostics.unsupported) {
      const blocked = el("div");
      section.appendChild(blocked);
      this.ctx.states.renderEmpty(
        blocked,
        "版面不受支持，已停止生成草稿",
        `${diagnostics.headline} 硬解析出的课程会污染发布数据，所以这里不产出任何条目。可改用「手工录入」或「粘贴校对结果」。`,
        "转手工录入",
        () => this.startManual(),
      );
      const alt = el("div", "pi-actions");
      alt.appendChild(button("粘贴校对结果（JSON / Markdown 表格）", () => this.startPaste(), "secondary"));
      section.appendChild(alt);
      return section;
    }
    if (diagnostics && diagnostics.path !== "grid") {
      const warn = el("div", "pi-notice", `注意：${diagnostics.headline} 请逐行核对下方映射表。`);
      warn.dataset.kind = "warn";
      section.appendChild(warn);
    }

    const rows = this.state.map.rows;
    if (this.state.manualMode) {
      section.appendChild(el("p", "pi-muted", "手工录入模式：没有解析行，请到可编辑课程明细里新增条目。"));
    } else if (this.state.pasteMode) {
      section.appendChild(el("p", "pi-muted", "粘贴模式：条目来自你粘贴的文本，请逐条核对。"));
    } else if (rows.length === 0) {
      const empty = el("div");
      section.appendChild(empty);
      this.ctx.states.renderEmpty(
        empty,
        "没有映射出课程行",
        "文本层可能存在，但没识别出「星期 + 节次 + 课程」结构。未映射行已全部列在质量检测下方；不会生成空课表。",
        "新增空白条目",
        () => this.onAddEntry(),
      );
    } else {
      section.appendChild(el("p", "pi-muted", tierCriterionText()));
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
        // B-4：先给三档，再按字段标注该核对哪一列（"教师？"），不再整行一个"低置信度"。
        const tier = confidenceTier(row.confidence);
        confidenceCell.appendChild(document.createTextNode(`${tierLabel(tier)}（${Math.round(row.confidence * 100)}%）`));
        if (row.lowConfidenceFields.length > 0) {
          const flag = badge(lowConfidenceFieldLabels(row.lowConfidenceFields).join(" "), tier === "low" ? "error" : "warn", "!");
          flag.title = `需核对的字段：${lowConfidenceFieldLabels(row.lowConfidenceFields).join("、")}`;
          confidenceCell.appendChild(document.createTextNode(" "));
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

  /**
   * B-0/B-6：解析诊断面板。三件事必须说清：
   * 1) 走的是坐标网格还是降级的线性映射；
   * 2) 未映射占多少、每页差在哪个门槛；
   * 3) 版面不受支持时明确"不产出"，并给手工录入/粘贴两条出路。
   */
  private renderDiagnostics(): HTMLElement | null {
    const d = this.state.diagnostics;
    if (!d || this.state.manualMode) return null;
    const box = el("details", "pi-diagnostics");
    box.open = true;
    box.appendChild(el("summary", "", "解析诊断 · 走哪条路径 / 未映射占比 / 逐页门槛"));

    const head = el("div", "pi-notice", d.headline);
    head.dataset.kind = d.unsupported ? "danger" : d.path === "grid" ? "success" : "warn";
    box.appendChild(head);

    const stats = el("div", "pi-stats");
    const addStat = (label: string, value: string): void => {
      const stat = el("div", "pi-stat");
      stat.appendChild(el("div", "pi-stat-label", label));
      stat.appendChild(el("div", "pi-stat-value", value));
      stats.appendChild(stat);
    };
    addStat("解析路径", d.path === "grid" ? "坐标网格" : d.path === "linear" ? "线性（降级）" : "未产出");
    addStat("网格页数", `${d.gridPages}/${d.pageCount}`);
    addStat("课程行", `${d.rows} 行`);
    addStat("未映射", `${d.unmappedCount} 行（${Math.round(d.unmappedRatio * 100)}%）`);
    box.appendChild(stats);

    const reasons = failureReasons(d);
    if (reasons.length > 0) {
      box.appendChild(el("h3", "", `未识别为网格的页（${reasons.length}）`));
      const ul = el("ul", "pi-issue-list");
      for (const reason of reasons) ul.appendChild(el("li", "pi-issue", reason));
      box.appendChild(ul);
    }

    const bar = el("div", "pi-actions");
    bar.appendChild(button("复制诊断信息", () => void copyDiagnostics(this.state, bar), "secondary"));
    box.appendChild(bar);
    box.appendChild(el("pre", "pi-pre", diagnosticsText(d)));
    return box;
  }

  /**
   * 第四步的结构预览：坐标网格 → Markdown → HTML。
   * 这是给人核对的中间产物；可发布数据来自下方映射表与草稿，不从 Markdown 反解。
   */
  private renderGridPreview(): HTMLElement {
    const box = el("details", "pi-grid-preview");
    box.open = true;
    box.appendChild(
      el("summary", "", `表格结构识别成功（${this.state.gridPages} 页）· 按坐标重建`),
    );
    box.appendChild(
      el(
        "p",
        "pi-muted",
        "下表由文本项坐标还原为「星期 × 节次」网格，并以 Markdown 渲染；可发布数据仍取自下方映射表。",
      ),
    );
    const body = el("div", "pi-md");
    body.innerHTML = markdownToHtml(this.state.gridMarkdown);
    box.appendChild(body);
    const source = el("details", "pi-raw");
    source.appendChild(el("summary", "", "查看 Markdown 源码"));
    const pre = el("pre", "pi-pre");
    pre.textContent = this.state.gridMarkdown;
    source.appendChild(pre);
    box.appendChild(source);
    return box;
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
    const h2 = el("h2", "", "质量检测");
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

  /** D-95：手工录入的「一行一课」批量输入；改了文本实时预览，逐条表单仍作为兜底。 */
  private renderManualBatch(): HTMLElement {
    const box = el("div", "pi-batch");
    box.appendChild(el("h3", "", "一行一课"));
    box.appendChild(
      el(
        "p",
        "pi-muted",
        "按位置认字段：星期 节次 课程名 地点 教师 周次。示例：周一 第1-2节 高等数学 6B-302 邓镇国 1-16周。改了文本会实时预览，确认无误再加入课程明细",
      ),
    );

    const textarea = el("textarea", "pi-paste");
    textarea.rows = 5;
    textarea.value = this.state.manualText;
    textarea.placeholder = "周一 第1-2节 高等数学 6B-302 邓镇国 1-16周";
    textarea.setAttribute("aria-label", "一行一课批量输入");
    box.appendChild(textarea);

    const preview = el("div", "pi-paste-preview");
    box.appendChild(preview);

    const drawPreview = (): void => {
      preview.replaceChildren();
      const result = this.state.manualResult;
      if (!result) return;
      const summary = el("div", "pi-notice", pasteSummary(result));
      summary.dataset.kind = result.issues.length > 0 ? "warn" : result.rows.length > 0 ? "success" : "info";
      preview.appendChild(summary);
      if (result.rows.length === 0) return;
      const table = el("table", "pi-table");
      const head = el("tr");
      for (const label of ["星期", "节次", "课程", "地点", "教师", "周次"]) head.appendChild(el("th", "", label));
      table.appendChild(head);
      for (const row of result.rows) {
        const tr = el("tr");
        tr.appendChild(el("td", "", weekdayLabel(row.weekday)));
        tr.appendChild(
          el("td", "", row.startSlotNo === null ? "—" : `第 ${row.startSlotNo}–${row.endSlotNo} 节`),
        );
        tr.appendChild(el("td", "", row.courseName || "—"));
        tr.appendChild(el("td", "", row.location ?? "—"));
        tr.appendChild(el("td", "", row.teacher ?? "—"));
        tr.appendChild(el("td", "tnum", formatWeeks(row.weeks) || "缺失"));
        table.appendChild(tr);
      }
      preview.appendChild(table);
    };

    textarea.addEventListener("input", () => {
      this.state.manualText = textarea.value;
      this.state.manualResult = textarea.value.trim() ? this.parseAnyPaste(textarea.value) : null;
      drawPreview();
    });
    drawPreview();

    const actions = el("div", "pi-actions");
    const add = button("加入课程明细", () => this.applyManualBatch(), "primary");
    add.disabled = !this.state.manualResult || this.state.manualResult.rows.length === 0;
    actions.appendChild(add);
    box.appendChild(actions);
    return box;
  }

  private applyManualBatch(): void {
    const result = this.state.manualResult;
    if (!result || result.rows.length === 0) return;
    const added = createDraft(result.rows, this.state.draft.seq);
    this.state.draft = {
      entries: [...this.state.draft.entries, ...added.entries],
      seq: added.seq,
    };
    this.state.map = {
      rows: [...this.state.map.rows, ...result.rows],
      unmapped: this.state.map.unmapped,
    };
    this.state.quality = qualityChecks(this.state.draft.entries, {
      unmapped: this.state.map.unmapped,
      knownSlots: this.state.slots,
      totalWeeks: this.state.binding.totalWeeks,
    });
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.rebuildAnalysis();
    this.addNotice(`已从一行一课加入 ${result.rows.length} 门课`);
    this.render();
  }

  private renderDraft(): HTMLElement {
    const section = el("section", "pi-section");
    const h2 = el("h2", "", "可编辑课程明细");
    h2.appendChild(el("span", "pi-step-tag", "逐条可编辑、可新增、可删除"));
    section.appendChild(h2);

    section.appendChild(
      el(
        "p",
        "pi-muted",
        "低置信度条目带「!」图标与文字标识；精确重复会阻止上传；个人课程重叠需在质量检测里确认保留。同一格有多节课时，格子右上角的 1/2 按钮可逐层切换，删除只删当前层",
      ),
    );

    if (this.state.manualMode) section.appendChild(this.renderManualBatch());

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

      // 同一格（星期 + 起止节次相同）的多节课折叠成一行，角落按钮逐层切换；
      // 其他格子各自独立，不受影响。
      for (const group of this.groupedDraftEntries()) {
        const index = Math.min(
          this.state.layerIndex[group.key] ?? 0,
          group.entries.length - 1,
        );
        const entry = group.entries[index]!;
        table.appendChild(
          this.renderDraftRow(entry, {
            index,
            total: group.entries.length,
            onCycle: () => {
              this.state.layerIndex[group.key] = (index + 1) % group.entries.length;
              this.render();
            },
          }),
        );
        if (this.state.extrasOpen.has(entry.id)) {
          table.appendChild(this.renderExtrasRow(entry));
        }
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

  /** 按「星期 + 起止节次」把草稿条目分组；顺序沿用首次出现的位置。 */
  private groupedDraftEntries(): Array<{ key: string; entries: DraftEntry[] }> {
    const groups = new Map<string, DraftEntry[]>();
    for (const entry of this.state.draft.entries) {
      const key = `${entry.weekday ?? "-"}|${entry.startSlotNo ?? "-"}|${entry.endSlotNo ?? "-"}`;
      const list = groups.get(key);
      if (list) list.push(entry);
      else groups.set(key, [entry]);
    }
    return [...groups.entries()].map(([key, entries]) => ({ key, entries }));
  }

  private renderDraftRow(
    entry: DraftEntry,
    layer?: { index: number; total: number; onCycle: () => void },
  ): HTMLElement {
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
    if (layer && layer.total > 1) {
      weekdayCell.classList.add("pi-layer-cell");
      const toggle = el("button", "pi-layer-toggle", `${layer.index + 1}/${layer.total}`);
      toggle.type = "button";
      toggle.title = "这一格有多节课：点一下切到下一层（只影响这一格）";
      toggle.setAttribute("aria-label", `第 ${layer.index + 1} 层，共 ${layer.total} 层，点击切换`);
      toggle.addEventListener("click", layer.onCycle);
      weekdayCell.appendChild(toggle);
    }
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
    // B-4：与映射表同一套三档口径，避免同一份数据在两处显示不同结论。
    const tier = confidenceTier(entry.confidence);
    confidenceCell.appendChild(
      el("span", "tnum", `${tierLabel(tier)}（${Math.round(entry.confidence * 100)}%）`),
    );
    if (low) {
      confidenceCell.appendChild(document.createElement("br"));
      const flag = badge(
        entry.lowConfidenceFields.length > 0
          ? lowConfidenceFieldLabels(entry.lowConfidenceFields).join(" ")
          : "整行？",
        tier === "low" ? "error" : "warn",
        "!",
      );
      flag.title = entry.lowConfidenceFields.length
        ? `低置信度字段：${entry.lowConfidenceFields.join("、")}`
        : `整体置信度低于 ${Math.round(CONFIDENCE_THRESHOLDS.high * 100)}%`;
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
    actionCell.appendChild(
      button(
        this.state.extrasOpen.has(entry.id) ? "收起字段" : "更多字段",
        () => {
          if (this.state.extrasOpen.has(entry.id)) this.state.extrasOpen.delete(entry.id);
          else this.state.extrasOpen.add(entry.id);
          this.render();
        },
        "secondary",
      ),
    );
    tr.appendChild(actionCell);
    return tr;
  }

  /**
   * 草稿行的扩展字段面板。
   *
   * 每个字段一行：勾选框（是否显示/上传）+ 输入框（值，空也保留框）。
   * 清空输入框 = 删掉值但保留字段位；取消勾选 = 不显示也不上传。
   */
  private renderExtrasRow(entry: DraftEntry): HTMLElement {
    const tr = el("tr", "pi-extras-row");
    const td = el("td");
    td.colSpan = 9;
    const box = el("div", "pi-extras");
    box.appendChild(
      el("p", "pi-muted", "扩展字段：抓到就填；清空值保留空框；取消勾选则不上传。"),
    );
    const defs = [...fieldsFor("course"), ...fieldsFor("reserved")];
    for (const def of defs) {
      const row = el("label", "pi-extra-field");
      const check = el("input");
      check.type = "checkbox";
      check.checked = this.state.fieldEnabled[def.key] !== false;
      check.addEventListener("change", () => {
        this.state.fieldEnabled[def.key] = check.checked;
        void this.saveFieldEnabled();
        this.render();
      });
      const input = textInput(entry.extras?.[def.key] ?? "", def.label);
      input.disabled = !check.checked;
      input.placeholder = def.scope === "reserved" ? "本页未提供，可手填" : "";
      input.addEventListener("change", () => {
        this.applyEntry(entry.id, {
          extras: { ...(entry.extras ?? {}), [def.key]: input.value.trim() },
        });
      });
      row.append(check, el("span", "pi-extra-label", def.label), input);
      box.appendChild(row);
    }
    td.appendChild(box);
    tr.appendChild(td);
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
  // 上传：整页只有导入与上传两个终态动作
  // -----------------------------------------------------------------------

  private renderUpload(): HTMLElement {
    const section = el("section", "pi-section");
    section.appendChild(el("h2", "", "上传"));
    section.appendChild(
      el(
        "p",
        "pi-muted",
        `上传到：${this.state.binding.termName || "未命名学期"}。上传即替换该学期当前课表，界面不保留旧版`,
      ),
    );

    if (!this.state.algorithmsAvailable) {
      const notice = el(
        "div",
        "pi-notice",
        "课表视图的发布算法不可用：上传按钮已禁用。本插件不会自行写共享数据，请先在插件管理中启用课表视图",
      );
      notice.dataset.kind = "danger";
      section.appendChild(notice);
    } else {
      section.appendChild(el("p", "pi-muted", "每次上传前都重新计算影响，不沿用上一次的结果"));
    }

    section.appendChild(this.renderImpact());

    const bindingIssues = validateBinding(this.state.binding);
    if (bindingIssues.length > 0) {
      const list = el("ul", "pi-confirm-reasons");
      for (const issue of bindingIssues) list.appendChild(el("li", "pi-danger-text", issue.message));
      section.appendChild(list);
    }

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
      section.appendChild(el("h3", "", "尚不能上传"));
      const list = el("ul", "pi-confirm-reasons");
      for (const reason of reasons) list.appendChild(el("li", "pi-danger-text", reason));
      section.appendChild(list);
    }

    const confirmBox = el("div", "pi-confirm-box");
    const uploadButton = button(
      this.state.publishLoading ? "正在上传…" : "上传",
      () => void this.doUpload(),
      "primary",
    );
    uploadButton.disabled = reasons.length > 0 || this.state.publishLoading;
    if (this.state.publishLoading) uploadButton.setAttribute("aria-busy", "true");
    const actions = el("div", "pi-actions");
    actions.appendChild(uploadButton);
    confirmBox.appendChild(actions);
    confirmBox.appendChild(
      el("p", "pi-muted", "确认后只提交结构化课程条目；原文件不上传、不离开本机"),
    );
    section.appendChild(confirmBox);

    if (this.state.publishError) {
      const status = el("div");
      section.appendChild(status);
      this.ctx.states.renderError(status, this.state.publishError);
    }
    return section;
  }

  /**
   * 学期级可选字段（学年/学期序号/姓名/学号/班级/学院/专业）。
   *
   * 与草稿行一致：勾选框控制是否显示，输入框空也保留；这些字段只在本机，
   * 不随课表发布（term_name/起止日/总周数仍走上面的正式输入框）。
   */
  private renderTermFields(): HTMLElement {
    const box = el("details", "pi-term-fields");
    box.appendChild(el("summary", "", "页面识别字段（可选，仅本机）"));
    box.appendChild(
      el("p", "pi-muted", "抓到就填；清空值保留空框；取消勾选不显示。这些字段不上传。"),
    );
    const grid = el("div", "pi-extras");
    const skip = new Set([
      "term_name",
      "term_start_date",
      "term_end_date",
      "total_weeks",
      "time_config_id",
    ]);
    for (const def of fieldsFor("term")) {
      if (skip.has(def.key)) continue;
      const row = el("label", "pi-extra-field");
      const check = el("input");
      check.type = "checkbox";
      check.checked = this.state.fieldEnabled[def.key] !== false;
      check.addEventListener("change", () => {
        this.state.fieldEnabled[def.key] = check.checked;
        void this.saveFieldEnabled();
        this.render();
      });
      const input = textInput(this.state.termFields[def.key] ?? "", def.label);
      input.disabled = !check.checked;
      input.addEventListener("change", () => {
        this.state.termFields = { ...this.state.termFields, [def.key]: input.value.trim() };
        this.render();
      });
      row.append(check, el("span", "pi-extra-label", def.label), input);
      grid.appendChild(row);
    }
    box.appendChild(grid);
    return box;
  }

  /** 新建学期时的正式字段；修改已有学期时不显示这些输入（学期信息以服务器现状为准）。 */
  private renderNewTermFields(): HTMLElement {
    const box = el("div");

    box.appendChild(this.renderTermFields());

    const grid = el("div", "pi-form-grid");
    const term = el("div", "pi-field");
    term.appendChild(el("label", "", "学期名称"));    const termName = textInput(this.state.binding.termName, "学期名称");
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
    const configSelect = el("select");
    configSelect.setAttribute("aria-label", "时间配置");
    configSelect.appendChild(new Option("不提供作息（按节次比对）", ""));
    for (const item of this.state.configs) {
      configSelect.appendChild(new Option(`${item.name} · v${item.version}`, item.id));
    }
    configSelect.value = this.state.binding.timeConfigId ?? "";
    configSelect.addEventListener("change", () => {
      this.state.selectedConfigId = configSelect.value || null;
      this.applyBinding({ timeConfigId: configSelect.value || null });
      if (configSelect.value) void this.loadSlots();
    });
    config.appendChild(configSelect);
    if (this.state.periodStructure && !this.state.selectedConfigId) {
      config.appendChild(
        el(
          "p",
          "pi-muted",
          `抓取到的节次结构：${describePeriodStructure(this.state.periodStructure)}；钟点未提供，按节次比对或另建作息。`,
        ),
      );
    }
    grid.appendChild(config);

    box.appendChild(grid);
    return box;
  }

  private configLabel(configId: string | null): string {
    if (!configId) return "未提供作息（按节次比对）";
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
      const schedule =
        this.state.publishedSchedules.find((s) => s.id === value) ??
        this.state.schedules.find((s) => s.id === value);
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
      this.state.baseVersion = publishedBaseVersion(this.state.publishedSchedules, {
        ownerId: schedule.owner_id,
        termName: schedule.term_name,
      });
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
    const next = { ...this.state.binding, ...patch };
    // 新建学期重名时自动加 (1)…(N)；修改已有学期不改名（名字就是覆盖目标）。
    if (patch.termName !== undefined && !next.scheduleId) {
      next.termName = this.uniqueTermName(patch.termName);
    }
    this.state.binding = next;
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
        this.state.fieldEnabled,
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
      reasons.push("存在重叠课程：请在质量检测里勾选“保留这些课程并标记冲突”。");
    }
    if (this.state.draft.entries.length === 0) reasons.push("草稿为空，不会上传空课表");
    if (!this.state.reviewedAck) reasons.push("请勾选“我已逐条校对”。");
    if (!this.state.algorithmsAvailable) {
      reasons.push("课表视图的发布算法不可用：上传已禁用，本插件不会自行写共享数据");
    }
    for (const issue of validateBinding(this.state.binding)) reasons.push(issue.message);
    return Array.from(new Set(reasons));
  }

  /** 上传失败的三态：未送达 / 被服务器拒绝 / 冲突，不混成「未知错误」。 */
  private classifyUploadError(error: unknown): ErrorInfo {
    const text = error instanceof Error ? error.message : String(error);
    if (/409|conflict|VERSION_CONFLICT/i.test(text)) {
      return {
        what: "服务器课表已变化",
        why: text,
        action: "重新取一次差异后再上传；不把旧结果当作最新结果",
        onAction: () => void this.doUpload(),
      };
    }
    if (/HOST_UNAVAILABLE|not running inside Tauri|network|fetch|ECONN|ETIMEDOUT|unreachable/i.test(text)) {
      return {
        what: "没有送达服务器",
        why: text,
        action: "检查网络与服务器地址后重试；本地校对结果仍在",
        onAction: () => void this.doUpload(),
      };
    }
    return {
      what: "服务器拒绝这次上传",
      why: text,
      action: "按提示回到对应校对位置修正后重试",
      onAction: () => void this.doUpload(),
    };
  }

  private async doUpload(): Promise<void> {
    if (this.state.publishLoading || this.confirmBlockers().length > 0) return;
    this.state.publishLoading = true;
    this.state.publishError = null;
    this.state.uploadedAt = null;
    this.render();
    try {
      const input = buildPublishInput(
        this.state.binding,
        this.state.draft.entries,
        this.state.baseVersion,
        this.state.fieldEnabled,
      );
      // 每次上传前都重新计算影响：不沿用预览时留下的旧结果。
      const fresh = await invokeImpact(this.ctx.host, input);
      this.state.impact = fresh;
      if (fresh.unavailable) {
        this.state.algorithmsAvailable = false;
        this.state.publishError = {
          what: "无法调用课表视图的发布流程",
          why: fresh.blockers.join("；") || "算法不可用",
          action: "先在插件管理中启用课表视图；本插件不会自行写共享数据",
        };
        return;
      }
      if (!fresh.ok || fresh.blockers.length > 0) {
        this.state.publishError = {
          what: "上传前的影响核对未通过",
          why: fresh.blockers.join("；") || "影响分析返回阻止项",
          action: "按上方影响核对修正后重试",
          onAction: () => void this.doUpload(),
        };
        return;
      }
      const outcome = await invokePublish(this.ctx.host, input);
      if (outcome.ok) {
        this.state.publishOutcome = outcome;
        this.state.uploadedAt = new Date().toISOString();
        this.state.stage = "done";
      } else {
        if (outcome.unavailable) this.state.algorithmsAvailable = false;
        this.state.publishError = {
          what: outcome.unavailable ? "无法调用课表视图的发布流程" : "上传未完成",
          why:
            outcome.blockers.join("；") ||
            "课表视图未返回可确认的成功状态；不会把未确认的结果当作已上传",
          action: outcome.unavailable
            ? "先在插件管理中启用课表视图；本插件不会自行写共享数据"
            : "检查质量检测与目标学期后重试",
          onAction: outcome.unavailable ? undefined : () => void this.doUpload(),
        };
      }
    } catch (error) {
      this.state.publishError = this.classifyUploadError(error);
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
    section.appendChild(el("h2", "", "已上传"));
    const count = this.state.draft.entries.length;
    section.appendChild(el("p", "pi-success-text", `已上传 ${count} 门课，现在可被比对`));
    section.appendChild(el("p", "pi-summary-line", `上传时间：${this.whenLabel(this.state.uploadedAt)}`));
    for (const warning of this.state.publishOutcome?.warnings ?? []) {
      section.appendChild(el("div", "pi-notice", `上传提示：${warning}`));
    }
    section.appendChild(
      el("p", "pi-muted", "可以继续在上方选择其他学期，或到课表视图查看这份课表"),
    );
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
    this.state.gridMarkdown = "";
    this.state.gridPages = 0;
    this.state.diagnostics = null;
    this.state.draft = createDraft([]);
    this.state.quality = qualityChecks([]);
    this.state.reviewedAck = false;
    this.state.overlapAck = false;
    this.state.impact = null;
    this.state.impactLoading = false;
    this.state.publishLoading = false;
    this.state.publishOutcome = null;
    this.state.uploadedAt = null;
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
