// 首次使用向导的 pure core（spec §6.1）：步骤顺序、指纹判定、学期/作息校验、
// 默认模板生成与复制、提交载荷组装。无 DOM / 主机 API / 时钟 / 随机源。

export type StepId = "server" | "semester" | "source" | "periods" | "done";

/** §6.1 顺序固定：服务器与登录 → 学期 → 课表来源 → 节次时间（可选）→ 完成。 */
export const STEP_ORDER: readonly StepId[] = ["server", "semester", "source", "periods", "done"];

export const STEP_LABELS: Record<StepId, string> = {
  server: "1 服务器与登录",
  semester: "2 学期",
  source: "3 课表来源",
  periods: "4 节次时间（可选）",
  done: "5 完成",
};

export interface Issue {
  field: string;
  message: string;
}

export interface ServerInput {
  serverUrl: string;
  username: string;
  password: string;
  /** 用户从服务器管理员处核对的指纹（可空：沿用当前配置）。 */
  fingerprint: string;
  /** 指纹不一致时必须由用户显式勾选确认（TOFU，ADR-13）。 */
  fingerprintConfirmed: boolean;
}

export interface SemesterInput {
  name: string;
  startDate: string;
  endDate: string;
  totalWeeks: number;
}

export interface PeriodRow {
  /** 1 = 周一 … 7 = 周日（与 core TimeSlot.weekday 一致）。 */
  weekday: number;
  count: number;
  /** 首节开始时间 HH:mm。 */
  startTime: string;
  lessonMinutes: number;
  /** 大节内部的课间（同一大节相邻两小节之间）。 */
  breakMinutes: number;
  /**
   * E-1：大节分组，逗号分隔的每段小节数，如 `2,2,2,2`。
   * 空串表示不分组（逐节连排，等价于旧模型）。
   */
  groups?: string;
  /**
   * E-1：大节之间的休息分钟，逗号分隔，如 `20,140,20`（第三段是午休）。
   * 缺省用 `sectionBreakMinutes`。
   */
  sectionBreaks?: string;
  /** 段间休息的兜底值（`sectionBreaks` 缺项时用）。 */
  sectionBreakMinutes?: number;
}

export interface PeriodInput {
  /**
   * 是否提供作息：false = 不提供，课表只按节次参与比对（§6.4 slots 模式）。
   * 首次引导不强制创建作息，默认 false。
   */
  provided: boolean;
  name: string;
  rows: PeriodRow[];
  /** 是否基于默认模板；默认模板必须用户确认（§6.1）。 */
  templateUsed: boolean;
  templateConfirmed: boolean;
}

export type SourceId = "course-import" | "schedule-view";

export interface SourceOption {
  id: SourceId;
  label: string;
  description: string;
  route: string;
}

/** 第 4 步可跳转的两个内置插件路由（§6.1）。 */
export const SOURCE_OPTIONS: readonly SourceOption[] = [
  {
    id: "course-import",
    label: "导入课表（教务导出 / PDF）",
    description: "教务系统导出的 Excel、CSV、HTML 或打印的 PDF，交给课表导入插件识别。",
    route: "/plugins/course-import",
  },
  {
    id: "schedule-view",
    label: "直接进入我的课表",
    description: "先创建学期空课表，稍后手动录入或再导入。",
    route: "/plugins/schedule-view",
  },
];

export interface CommitState {
  timeConfigId: string;
  scheduleId: string;
  /** 草稿按 term_name 分组，名称变化时需新建草稿而非原地改。 */
  scheduleTermName: string;
}

export interface WizardState {
  step: StepId;
  server: ServerInput;
  semester: SemesterInput;
  periods: PeriodInput;
  source: SourceId | null;
  commit: CommitState | null;
}

export const WEEKDAY_LABELS: Record<number, string> = {
  1: "周一",
  2: "周二",
  3: "周三",
  4: "周四",
  5: "周五",
  6: "周六",
  7: "周日",
};

/** 语义化校验：HH:mm 必须零填充（与 core parse_hhmm 一致）。 */
export function parseHhmm(text: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(text);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

export function formatHhmm(totalMinutes: number): string {
  const t = ((totalMinutes % 1440) + 1440) % 1440;
  const h = Math.floor(t / 60);
  const m = t % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export interface SlotDraft {
  weekday: number;
  slot_no: number;
  label: string;
  start_time: string;
  end_time: string;
}

/**
 * E-1：把「大节分组」文本解析成每段的小节数。
 *
 * 教务作息不是"8 节等距连排"：1-2 节、3-4 节各成一段（中间 20 分钟），
 * 第 2、3 段之间是午休（100+ 分钟）。旧模型只有"每节分钟 + 课间分钟"，
 * 配出来的第 5 节永远落在上午，周视图整体错位。
 */
export function parseGroups(groups: string | undefined, count: number): number[] | null {
  const text = (groups ?? "").trim();
  if (text === "") {
    // 不分组：每小节单独成段，段间休息 = 课间（与旧行为一致）。
    return Array.from({ length: Math.max(0, count) }, () => 1);
  }
  const parts = text
    .split(/[,，\s]+/)
    .map((p) => p.trim())
    .filter((p) => p !== "");
  const sizes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,2}$/.test(part)) return null;
    const n = Number(part);
    if (n < 1) return null;
    sizes.push(n);
  }
  const sum = sizes.reduce((a, b) => a + b, 0);
  if (sum !== count) return null;
  return sizes;
}

/** 段间休息：按 `sectionBreaks` 取，缺项回落到 sectionBreakMinutes（默认 10）。 */
export function parseSectionBreaks(
  breaks: string | undefined,
  fallback: number | undefined,
  blockCount: number,
): number[] {
  const def = Number.isInteger(fallback) && (fallback as number) >= 0 ? (fallback as number) : 10;
  const text = (breaks ?? "").trim();
  const out: number[] = [];
  const parts = text === "" ? [] : text.split(/[,，\s]+/).filter((p) => p !== "");
  for (let i = 0; i < Math.max(0, blockCount - 1); i += 1) {
    const raw = parts[i];
    const n = raw === undefined ? NaN : Number(raw);
    out.push(Number.isInteger(n) && n >= 0 ? n : def);
  }
  return out;
}

/**
 * 单日行 → 节次序列（纯算术）；入参非法或跨日返回 null。
 * 分组时：段内用课间，段间用 sectionBreaks（午休即一个大的段间休息）。
 */
export function buildDaySlots(row: PeriodRow): SlotDraft[] | null {
  const start = parseHhmm(row.startTime);
  if (start === null) return null;
  if (row.count < 0) return null;
  if (row.count === 0) return [];
  if (!Number.isInteger(row.lessonMinutes) || row.lessonMinutes < 1) return null;
  if (!Number.isInteger(row.breakMinutes) || row.breakMinutes < 0) return null;
  const groups = parseGroups(row.groups, row.count);
  if (groups === null) return null;
  // 未分组时（groups 为空）等同于旧模型：段落即单节，段间休息＝课间。
  const grouped = (row.groups ?? "").trim() !== "";
  const sectionBreaks = parseSectionBreaks(
    row.sectionBreaks,
    grouped ? row.sectionBreakMinutes : row.breakMinutes,
    groups.length,
  );

  const out: SlotDraft[] = [];
  let cursor = start;
  let slotNo = 1;
  groups.forEach((size, blockIndex) => {
    for (let i = 0; i < size; i += 1) {
      const end = cursor + row.lessonMinutes;
      if (end > 1439) return; // 不跨日（core 约束）
      out.push({
        weekday: row.weekday,
        slot_no: slotNo,
        label: `第${slotNo}节`,
        start_time: formatHhmm(cursor),
        end_time: formatHhmm(end),
      });
      cursor = end;
      // 同一大节内部：课间；大节末尾：段间休息。
      const lastInBlock = i === size - 1;
      if (!lastInBlock) cursor += row.breakMinutes;
      slotNo += 1;
    }
    const breakMinutes = sectionBreaks[blockIndex];
    if (breakMinutes !== undefined) cursor += breakMinutes;
  });
  if (out.length !== row.count) return null;
  return out;
}

/** 单日最后一节的结束时间（用于界面测算展示）；非法返回 null。 */
export function dayEndTime(row: PeriodRow): string | null {
  const slots = buildDaySlots(row);
  if (!slots || slots.length === 0) return null;
  return slots[slots.length - 1].end_time;
}

/** 默认作息：周一至周五 8 节，4 个大节连排 + 午休，与教务原文一致（08:00–17:40）。 */
export const DEFAULT_GROUPS = "2,2,2,2";
/** 段间休息：大节之间 20 分钟，第 2、3 大节之间 140 分钟（午休）。 */
export const DEFAULT_SECTION_BREAKS = "20,140,20";

export function defaultPeriodRows(): PeriodRow[] {
  const rows: PeriodRow[] = [];
  for (let weekday = 1; weekday <= 7; weekday++) {
    rows.push({
      weekday,
      count: weekday <= 5 ? 8 : 0,
      startTime: "08:00",
      lessonMinutes: 45,
      breakMinutes: 10,
      groups: DEFAULT_GROUPS,
      sectionBreaks: DEFAULT_SECTION_BREAKS,
      sectionBreakMinutes: 20,
    });
  }
  return rows;
}

export function periodNameFor(termName: string): string {
  return `${termName.trim() || "默认"}作息`;
}

export function defaultPeriodInput(termName: string): PeriodInput {
  return {
    // 首启不预置作息：用户显式选择「配置节次时间」才创建（§6.1）。
    provided: false,
    name: periodNameFor(termName),
    rows: defaultPeriodRows(),
    // 初始即默认模板：未经确认不得继续（§6.1「默认模板必须用户确认」）。
    templateUsed: true,
    templateConfirmed: false,
  };
}

/** 复制某天到周一至周五 / 全周（§6.1 提供复制入口）。 */
export function copyPeriodDay(rows: PeriodRow[], fromWeekday: number, mode: "mon-fri" | "all-week"): PeriodRow[] {
  const src = rows.find((r) => r.weekday === fromWeekday);
  if (!src) return rows.map((r) => ({ ...r }));
  const targets = mode === "mon-fri" ? [1, 2, 3, 4, 5] : [1, 2, 3, 4, 5, 6, 7];
  return rows.map((r) =>
    targets.includes(r.weekday)
      ? {
          ...r,
          count: src.count,
          startTime: src.startTime,
          lessonMinutes: src.lessonMinutes,
          breakMinutes: src.breakMinutes,
          groups: src.groups,
          sectionBreaks: src.sectionBreaks,
          sectionBreakMinutes: src.sectionBreakMinutes,
        }
      : { ...r },
  );
}

/** 默认模板生成结果的镜像自检（与 core validate_time_config 的节次规则一致）。 */
export function validateSlotDrafts(slots: SlotDraft[]): Issue[] {
  const issues: Issue[] = [];
  if (slots.length === 0) {
    issues.push({ field: "$record", message: "作息必须至少包含一节" });
    return issues;
  }
  const byDay = new Map<number, SlotDraft[]>();
  for (const s of slots) {
    if (s.weekday < 1 || s.weekday > 7) {
      issues.push({ field: "weekday", message: `weekday 必须在 1–7，得到 ${s.weekday}` });
      continue;
    }
    const list = byDay.get(s.weekday) ?? [];
    list.push(s);
    byDay.set(s.weekday, list);
  }
  for (const [weekday, day] of byDay) {
    const numbers = day.map((s) => s.slot_no).sort((a, b) => a - b);
    numbers.forEach((n, i) => {
      if (n !== i + 1) issues.push({ field: "slot_no", message: `周${weekday} 节次号需从 1 连续递增` });
    });
    const labels = new Set<string>();
    let maxEnd = -1;
    const intervals = day
      .map((s) => ({ start: parseHhmm(s.start_time), end: parseHhmm(s.end_time), label: s.label }))
      .filter((x): x is { start: number; end: number; label: string } => x.start !== null && x.end !== null)
      .sort((a, b) => a.start - b.start);
    for (const iv of intervals) {
      if (iv.end <= iv.start) issues.push({ field: "end_time", message: `「${iv.label}」结束时间必须晚于开始时间` });
      if (labels.has(iv.label)) issues.push({ field: "label", message: `周${weekday} 节次名重复：${iv.label}` });
      labels.add(iv.label);
      if (iv.start < maxEnd) issues.push({ field: "overlap", message: `周${weekday} 节次时间重叠：${iv.label}` });
      maxEnd = Math.max(maxEnd, iv.end);
    }
  }
  return issues;
}

/**
 * 第 3 步校验。节数上限 20、单节 1–240 分钟、课间 0–120 分钟属界面输入护栏
 * （防止误输入造成空白页面），不是服务器业务规则。
 */
export function validatePeriods(input: PeriodInput): Issue[] {
  // 不提供作息：跳过全部节次校验，课表只按节次比对。
  if (!input.provided) return [];
  const issues: Issue[] = [];
  if (input.name.trim() === "") issues.push({ field: "name", message: "请填写作息配置名称" });
  const seen = new Set<number>();
  const slots: SlotDraft[] = [];
  let total = 0;
  for (const row of input.rows) {
    if (!Number.isInteger(row.weekday) || row.weekday < 1 || row.weekday > 7) {
      issues.push({ field: "weekday", message: `非法星期值：${row.weekday}` });
      continue;
    }
    if (seen.has(row.weekday)) issues.push({ field: "weekday", message: `重复的星期值：${row.weekday}` });
    seen.add(row.weekday);
    if (!Number.isInteger(row.count) || row.count < 0 || row.count > 20) {
      issues.push({ field: "count", message: `${WEEKDAY_LABELS[row.weekday] ?? row.weekday}节数需为 0–20 的整数` });
      continue;
    }
    total += row.count;
    if (row.count === 0) continue;
    if (parseHhmm(row.startTime) === null) {
      issues.push({ field: "startTime", message: `${WEEKDAY_LABELS[row.weekday] ?? row.weekday}开始时间需为零填充 HH:mm` });
    }
    if (!Number.isInteger(row.lessonMinutes) || row.lessonMinutes < 1 || row.lessonMinutes > 240) {
      issues.push({ field: "lessonMinutes", message: `${WEEKDAY_LABELS[row.weekday] ?? row.weekday}每节时长需为 1–240 分钟` });
    }
    if (!Number.isInteger(row.breakMinutes) || row.breakMinutes < 0 || row.breakMinutes > 120) {
      issues.push({ field: "breakMinutes", message: `${WEEKDAY_LABELS[row.weekday] ?? row.weekday}课间需为 0–120 分钟` });
    }
    // E-1：分组必须加起来等于节数，否则节次表会和用户的直觉不符。
    if (parseGroups(row.groups, row.count) === null) {
      issues.push({
        field: "groups",
        message: `${WEEKDAY_LABELS[row.weekday] ?? row.weekday}大节分组 ${row.groups ?? ""} 不合法：需为逗号分隔的正整数且合计等于 ${row.count}`,
      });
    }
    const breakParts = (row.sectionBreaks ?? "").split(/[,，\s]+/).filter((p) => p !== "");
    for (const part of breakParts) {
      if (!/^\d{1,3}$/.test(part)) {
        issues.push({
          field: "sectionBreaks",
          message: `${WEEKDAY_LABELS[row.weekday] ?? row.weekday}段间休息需为逗号分隔的非负整数（分钟）`,
        });
        break;
      }
    }
    const day = buildDaySlots(row);
    if (day === null) {
      issues.push({ field: "range", message: `${WEEKDAY_LABELS[row.weekday] ?? row.weekday}的节次超出当日 23:59，请减少节数或提前开始` });
    } else {
      slots.push(...day);
    }
  }
  if (input.rows.length !== 7) issues.push({ field: "rows", message: "作息需要覆盖周一至周日七行" });
  if (total === 0) issues.push({ field: "$record", message: "至少为一天配置节次" });
  if (input.templateUsed && !input.templateConfirmed) {
    issues.push({ field: "templateConfirmed", message: "默认模板需你确认后才能继续" });
  }
  if (issues.length === 0) issues.push(...validateSlotDrafts(slots));
  return issues;
}

export function isIsoDate(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1];
}

export function validateSemester(s: SemesterInput): Issue[] {
  const issues: Issue[] = [];
  if (s.name.trim() === "") issues.push({ field: "name", message: "请填写学期名称" });
  if (!isIsoDate(s.startDate)) issues.push({ field: "startDate", message: "开始日期需为 YYYY-MM-DD" });
  if (!isIsoDate(s.endDate)) issues.push({ field: "endDate", message: "结束日期需为 YYYY-MM-DD" });
  if (isIsoDate(s.startDate) && isIsoDate(s.endDate) && s.endDate < s.startDate) {
    issues.push({ field: "endDate", message: "结束日期不得早于开始日期" });
  }
  if (!Number.isInteger(s.totalWeeks) || s.totalWeeks < 1) {
    issues.push({ field: "totalWeeks", message: "总周数需为不小于 1 的整数" });
  }
  return issues;
}

// ---------------------------------------------------------------------------
// 指纹（TOFU，ADR-13）
// ---------------------------------------------------------------------------

export function normalizeFingerprint(raw: string): string {
  return raw.replace(/[\s:\-]/g, "").toLowerCase();
}

export function isFingerprint(raw: string): boolean {
  return /^[0-9a-f]{64}$/.test(normalizeFingerprint(raw));
}

/** 安装包内置占位指纹：全零（阶段四首启配置）。 */
export function isPlaceholderFingerprint(raw: string): boolean {
  return normalizeFingerprint(raw) === "0".repeat(64);
}

/** 供核对展示：大写、每两个十六进制字符一组。 */
export function formatFingerprint(raw: string): string {
  const hex = normalizeFingerprint(raw).toUpperCase();
  if (hex.length !== 64) return raw.trim();
  const groups: string[] = [];
  for (let i = 0; i < hex.length; i += 2) groups.push(hex.slice(i, i + 2));
  return groups.join(":");
}

export type FingerprintVerdict = "absent" | "invalid" | "placeholder" | "match" | "mismatch";

export function fingerprintVerdict(current: string, entered: string): FingerprintVerdict {
  if (entered.trim() === "") return isPlaceholderFingerprint(current) ? "placeholder" : "absent";
  if (!isFingerprint(entered)) return "invalid";
  return normalizeFingerprint(entered) === normalizeFingerprint(current) ? "match" : "mismatch";
}

export interface ServerStepValidation {
  ok: boolean;
  issues: Issue[];
  verdict: FingerprintVerdict;
  /** 提交给 host.configSet 的指纹（未输入时沿用当前配置）。 */
  nextFingerprint: string;
  normalizedUrl: string;
}

/**
 * 第 1 步校验：服务器地址/用户名/固定密码必填；指纹不一致必须显式确认，
 * 否则禁止继续（§6.1「指纹不匹配明确警告并禁止继续」）。
 */
export function validateServerStep(input: ServerInput, currentFingerprint: string): ServerStepValidation {
  const issues: Issue[] = [];
  const url = input.serverUrl.trim();
  if (url === "") {
    issues.push({ field: "serverUrl", message: "请填写服务器地址" });
  } else if (!/^https?:\/\/[^\s]+$/i.test(url)) {
    issues.push({ field: "serverUrl", message: "服务器地址需以 http:// 或 https:// 开头且不含空白" });
  }
  if (input.username.trim() === "") issues.push({ field: "username", message: "请填写用户名" });
  if (input.password === "") issues.push({ field: "password", message: "请填写固定密码" });
  const verdict = fingerprintVerdict(currentFingerprint, input.fingerprint);
  if (verdict === "invalid") {
    issues.push({ field: "fingerprint", message: "证书指纹需为 64 位十六进制（可含冒号分隔）" });
  }
  if (verdict === "mismatch" && !input.fingerprintConfirmed) {
    issues.push({
      field: "fingerprintConfirmed",
      message: "证书指纹与当前配置不一致：请与服务器管理员核对后勾选确认，否则不能继续",
    });
  }
  const nextFingerprint =
    verdict === "invalid" || verdict === "absent" || verdict === "placeholder"
      ? normalizeFingerprint(currentFingerprint)
      : normalizeFingerprint(input.fingerprint);
  return { ok: issues.length === 0, issues, verdict, nextFingerprint, normalizedUrl: url };
}

/** 指纹判定的界面文案（纯数据，渲染由壳负责）。 */
export function fingerprintHint(verdict: FingerprintVerdict): string {
  switch (verdict) {
    case "placeholder":
      return "当前为安装包内置占位指纹（全零），尚未与服务器建立信任。";
    case "absent":
      return "未输入新指纹，沿用当前配置中的指纹。";
    case "invalid":
      return "输入内容不是 64 位十六进制指纹。";
    case "match":
      return "输入指纹与当前配置一致。";
    case "mismatch":
      return "输入指纹与当前配置不一致。指纹变化可能意味着服务器被替换，必须显式确认。";
  }
}

// ---------------------------------------------------------------------------
// 提交载荷（§5.4 写路径）
// ---------------------------------------------------------------------------

export function buildTimeConfigPayload(input: PeriodInput, fallbackName: string): {
  name: string;
  slots: SlotDraft[];
} {
  const slots: SlotDraft[] = [];
  for (const row of [...input.rows].sort((a, b) => a.weekday - b.weekday)) {
    const day = buildDaySlots(row);
    if (day) slots.push(...day);
  }
  return { name: input.name.trim() || fallbackName, slots };
}

export function buildSchedulePayload(semester: SemesterInput, timeConfigId: string | null): {
  term_name: string;
  term_start_date: string;
  term_end_date: string;
  total_weeks: number;
  time_config_id: string | null;
} {
  return {
    term_name: semester.name.trim(),
    term_start_date: semester.startDate,
    term_end_date: semester.endDate,
    total_weeks: semester.totalWeeks,
    time_config_id: timeConfigId,
  };
}

/** 草稿字段更新（PATCH /schedules/{id} 只接受这些字段）；null = 清空作息。 */
export function buildSchedulePatch(semester: SemesterInput, timeConfigId: string | null): {
  term_start_date: string;
  term_end_date: string;
  total_weeks: number;
  time_config_id: string | null;
} {
  return {
    term_start_date: semester.startDate,
    term_end_date: semester.endDate,
    total_weeks: semester.totalWeeks,
    time_config_id: timeConfigId,
  };
}

/** 已提交后再改学期名称：term_name 是版本分组键，不能原地改，需新建草稿。 */
export function shouldCreateNewSchedule(commit: CommitState | null, semester: SemesterInput): boolean {
  return commit === null || commit.scheduleTermName !== semester.name.trim();
}

// ---------------------------------------------------------------------------
// 完成步按钮（A-6）
// ---------------------------------------------------------------------------

export interface FinishAction {
  /** 按钮真实文案：必须与点击后的落点一致。 */
  label: string;
  /** 落点说明，渲染在按钮旁边。 */
  hint: string;
}

/**
 * A-6：第 5 步按钮文案过去恒为"进入我的课表"，但选 PDF 来源时实际跳的是导入页。
 * 文案必须由「所选来源 + 是否已提交」两者共同决定，不能写死。
 */
export function finishActionLabel(source: SourceId | null, committed: boolean): FinishAction {
  const option = SOURCE_OPTIONS.find((o) => o.id === source);
  if (!option) {
    return {
      label: committed ? "进入我的课表" : "保存并进入我的课表",
      hint: "尚未选择课表来源：保存后进入课表视图，可稍后手工录入或导入。",
    };
  }
  if (option.id === "course-import") {
    return {
      label: committed ? "前往课表导入" : "保存并开始导入课表",
      hint: "保存学期草稿后跳到课表导入页；未提供作息时，导入与发布仍照常，比对按节次进行。",
    };
  }
  return {
    label: committed ? "进入我的课表" : "保存并进入我的课表",
    hint: "保存学期草稿后进入课表视图，可在其中手工录入课程。",
  };
}

/** 步骤导航 */

export function stepIndex(step: StepId): number {
  return STEP_ORDER.indexOf(step);
}

export function nextStep(step: StepId): StepId {
  const i = stepIndex(step);
  return STEP_ORDER[Math.min(i + 1, STEP_ORDER.length - 1)];
}

export function prevStep(step: StepId): StepId {
  const i = stepIndex(step);
  return STEP_ORDER[Math.max(i - 1, 0)];
}

/** 每步可返回；首步没有上一步。 */
export function canGoBack(step: StepId): boolean {
  return stepIndex(step) > 0;
}

export function initialWizardState(): WizardState {
  return {
    step: "server",
    server: { serverUrl: "", username: "", password: "", fingerprint: "", fingerprintConfirmed: false },
    // 16 周为常见学期默认值，用户可改（服务器只要求 >= 1）。
    semester: { name: "", startDate: "", endDate: "", totalWeeks: 16 },
    periods: defaultPeriodInput(""),
    source: null,
    commit: null,
  };
}

const STEP_VALUES: readonly string[] = STEP_ORDER;
const SOURCE_VALUES: readonly string[] = SOURCE_OPTIONS.map((o) => o.id);

function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function str(v: unknown, fallback: string): string {
  return typeof v === "string" ? v : fallback;
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

/** 从 data.store 读回的进度做防御性解码（损坏即回退默认值）。 */
export function decodeWizardState(raw: unknown): WizardState {
  const base = initialWizardState();
  if (typeof raw !== "object" || raw === null) return base;
  const o = raw as Record<string, unknown>;
  const step = typeof o.step === "string" && STEP_VALUES.includes(o.step) ? (o.step as StepId) : base.step;

  const serverRaw = (o.server ?? {}) as Record<string, unknown>;
  const server: ServerInput = {
    serverUrl: str(serverRaw.serverUrl, base.server.serverUrl),
    username: str(serverRaw.username, base.server.username),
    password: "",
    fingerprint: str(serverRaw.fingerprint, ""),
    fingerprintConfirmed: bool(serverRaw.fingerprintConfirmed, false),
  };

  const semesterRaw = (o.semester ?? {}) as Record<string, unknown>;
  const semester: SemesterInput = {
    name: str(semesterRaw.name, base.semester.name),
    startDate: str(semesterRaw.startDate, base.semester.startDate),
    endDate: str(semesterRaw.endDate, base.semester.endDate),
    totalWeeks: num(semesterRaw.totalWeeks, base.semester.totalWeeks),
  };

  const periodsRaw = (o.periods ?? {}) as Record<string, unknown>;
  const periodsBase = defaultPeriodInput(semester.name);
  const rowsRaw = Array.isArray(periodsRaw.rows) ? periodsRaw.rows : [];
  const rows: PeriodRow[] = periodsBase.rows.map((def, i) => {
    const r = (rowsRaw[i] ?? {}) as Record<string, unknown>;
    return {
      weekday: num(r.weekday, def.weekday),
      count: num(r.count, def.count),
      startTime: str(r.startTime, def.startTime),
      lessonMinutes: num(r.lessonMinutes, def.lessonMinutes),
      breakMinutes: num(r.breakMinutes, def.breakMinutes),
      groups: str(r.groups, def.groups ?? ""),
      sectionBreaks: str(r.sectionBreaks, def.sectionBreaks ?? ""),
      sectionBreakMinutes: num(r.sectionBreakMinutes, def.sectionBreakMinutes ?? 20),
    };
  });
  const periods: PeriodInput = {
    // 旧进度的作息已经填过，按「提供」解码；新进度缺省不提供。
    provided: bool(periodsRaw.provided, true),
    name: str(periodsRaw.name, periodsBase.name),
    rows,
    templateUsed: bool(periodsRaw.templateUsed, periodsBase.templateUsed),
    templateConfirmed: bool(periodsRaw.templateConfirmed, false),
  };

  const source = typeof o.source === "string" && SOURCE_VALUES.includes(o.source) ? (o.source as SourceId) : null;

  let commit: CommitState | null = null;
  const commitRaw = o.commit;
  if (typeof commitRaw === "object" && commitRaw !== null) {
    const c = commitRaw as Record<string, unknown>;
    const timeConfigId = str(c.timeConfigId, "");
    const scheduleId = str(c.scheduleId, "");
    // timeConfigId 可为空（不提供作息），只要有草稿 id 即视为已提交。
    if (scheduleId) {
      commit = { timeConfigId, scheduleId, scheduleTermName: str(c.scheduleTermName, "") };
    }
  }

  return { step, server, semester, periods, source, commit };
}
