// 第七步：发布输入构造与算法响应解释（纯函数）。
// 契约：发布与影响分析由壳层经主机算法接口调用
// （schedule-view:impact:v1 / schedule-view:publish:v1）；本插件不自行写共享数据、
// 不改变已发布课表。响应解释一律防御式：只有显式成功信号才算发布成功。
import type {
  AlgorithmOutcome,
  DraftEntry,
  PublishEntry,
  PublishInput,
  ScheduleBinding,
  ValidationIssue,
} from "./types";
import { DEFAULT_FIELD_ENABLED, serializeExtras } from "./optionalFields";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function validateBinding(binding: ScheduleBinding): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (code: string, field: string, message: string): void => {
    issues.push({ code, field, severity: "error", message });
  };

  if (!binding.termName.trim()) {
    add("TERM_NAME_REQUIRED", "termName", "缺少学期名称。");
  }
  if (!DATE_RE.test(binding.termStartDate)) {
    add("TERM_START_INVALID", "termStartDate", "学期起始日应为 YYYY-MM-DD。");
  }
  if (!DATE_RE.test(binding.termEndDate)) {
    add("TERM_END_INVALID", "termEndDate", "学期结束日应为 YYYY-MM-DD。");
  }
  if (
    DATE_RE.test(binding.termStartDate) &&
    DATE_RE.test(binding.termEndDate) &&
    binding.termStartDate > binding.termEndDate
  ) {
    add("TERM_RANGE_INVALID", "termEndDate", "学期结束日早于起始日。");
  }
  if (!Number.isInteger(binding.totalWeeks) || binding.totalWeeks < 1 || binding.totalWeeks > 30) {
    add("TOTAL_WEEKS_INVALID", "totalWeeks", "学期总周数应为 1–30 的整数。");
  }
  if (!binding.timeConfigId) {
    add("TIME_CONFIG_REQUIRED", "timeConfigId", "未绑定作息时间配置。");
  }
  if (!binding.ownerId) {
    add("OWNER_REQUIRED", "ownerId", "缺少课表所有者（请先登录）。");
  }
  return issues;
}

export function toPublishEntries(
  entries: DraftEntry[],
  fieldEnabled: Record<string, boolean> = DEFAULT_FIELD_ENABLED,
): PublishEntry[] {
  return entries.map((entry) => ({
    weekday: entry.weekday,
    start_slot_no: entry.startSlotNo,
    end_slot_no: entry.endSlotNo,
    course_name: entry.courseName.trim(),
    teacher: entry.teacher,
    location: entry.location,
    confidence: entry.confidence,
    weeks: Array.from(new Set(entry.weeks)).sort((a, b) => a - b),
    conflict: entry.conflict,
    extras: serializeExtras(entry.extras, fieldEnabled),
  }));
}

/** 已发布课表的最小投影（只用于推导发布基线）。 */
export interface PublishedScheduleLike {
  owner_id: string;
  term_name: string;
  status: string;
  version: number;
  is_current?: boolean;
}

/**
 * §6.2/§11.8：`expectedBaseVersion` 的语义是「被替换的已发布版本」，首次发布为 0。
 * 不能拿草稿自身的 version 当基线——向导新建的草稿就是 v1，会造成恒 409。
 */
export function publishedBaseVersion(
  published: readonly PublishedScheduleLike[],
  scope: { ownerId: string; termName: string },
): number {
  const same = published.filter(
    (s) =>
      s.status === "published" &&
      s.owner_id === scope.ownerId &&
      s.term_name === scope.termName,
  );
  const current = same.find((s) => s.is_current === true);
  if (current) return current.version;
  return same.reduce((max, s) => Math.max(max, s.version), 0);
}

export function buildPublishInput(
  binding: ScheduleBinding,
  entries: DraftEntry[],
  baseVersion: number | null = null,
  fieldEnabled: Record<string, boolean> = DEFAULT_FIELD_ENABLED,
): PublishInput {
  return {
    source: "course-import",
    schedule_id: binding.scheduleId,
    base_version: baseVersion,
    schedule: {
      owner_id: binding.ownerId,
      term_name: binding.termName.trim(),
      term_start_date: binding.termStartDate,
      term_end_date: binding.termEndDate,
      total_weeks: binding.totalWeeks,
      time_config_id: binding.timeConfigId,
    },
    entries: toPublishEntries(entries, fieldEnabled),
  };
}

// ---------------------------------------------------------------------------
// 算法响应解释：对未知实现保持宽容，但只在出现明确成功信号时才判定成功。
// ---------------------------------------------------------------------------

type Obj = Record<string, unknown>;

function asObject(value: unknown): Obj | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Obj)
    : null;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item : JSON.stringify(item)))
    .filter((item) => item.length > 0);
}

function numericStatus(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function collectBlockers(obj: Obj, raw: unknown): string[] {
  const blockers: string[] = [];
  const direct = stringList(obj.blockers);
  blockers.push(...direct);

  const impact = asObject(obj.impact);
  const ambiguousSource = impact
    ? impact.ambiguousMappings ?? impact.ambiguous_mappings
    : obj.ambiguousMappings ?? obj.ambiguous_mappings;
  if (Array.isArray(ambiguousSource) && ambiguousSource.length > 0) {
    blockers.push(`有 ${ambiguousSource.length} 条讨论记录需要重新关联，发布会改变他人感想归属。`);
  } else if (typeof ambiguousSource === "number" && ambiguousSource > 0) {
    blockers.push(`有 ${ambiguousSource} 条讨论记录需要重新关联，发布会改变他人感想归属。`);
  }

  if (obj.blocks_publish === true || obj.blocksPublish === true) {
    blockers.push("课程表插件判定当前草稿不可发布。");
  }
  if (obj.ok === false && stringList(obj.blockers).length === 0) {
    const message = typeof obj.message === "string" ? obj.message : "课程表插件返回失败。";
    blockers.push(message);
  }
  if (typeof obj.error === "string" && obj.error.length > 0) {
    blockers.push(obj.error);
  }
  if (typeof raw === "string" && raw.length > 0 && blockers.length === 0) {
    blockers.push(raw);
  }
  return Array.from(new Set(blockers));
}

function collectWarnings(obj: Obj): string[] {
  const warnings = stringList(obj.warnings);
  const impact = asObject(obj.impact);
  if (impact) warnings.push(...stringList(impact.warnings));
  return Array.from(new Set(warnings));
}

function failureOutcome(raw: unknown, blocker: string): AlgorithmOutcome {
  return { ok: false, blockers: [blocker], warnings: [], raw };
}

/**
 * 从服务器错误体里取出人能读的明细：优先逐字段 message，其次顶层 message / error。
 * 只有状态码、没有明细的错误对使用者没有价值——那正是「发布返回 HTTP 400」的由来。
 */
function httpErrorDetail(...candidates: unknown[]): string | null {
  for (const candidate of candidates) {
    const obj = asObject(candidate);
    if (!obj) continue;
    const fields = Array.isArray(obj.fields) ? obj.fields : [];
    const messages: string[] = [];
    for (const field of fields) {
      const f = asObject(field);
      const message = f && typeof f.message === "string" ? f.message : null;
      if (message && !messages.includes(message)) messages.push(message);
    }
    if (messages.length > 0) return messages.join("；");
    for (const key of ["message", "error", "detail"] as const) {
      const text = obj[key];
      if (typeof text === "string" && text.length > 0) return text;
    }
  }
  return null;
}

function httpFailure(raw: unknown, label: string, status: number, ...bodies: unknown[]): AlgorithmOutcome {
  let detail = httpErrorDetail(...bodies);
  if (!detail) {
    // 兜底：宁可贴出原始报文，也不要只留一个状态码。
    for (const body of bodies) {
      if (body === null || body === undefined) continue;
      const text = typeof body === "string" ? body : JSON.stringify(body);
      if (text && text !== "{}" && text !== "null") {
        detail = text.length > 400 ? `${text.slice(0, 400)}…` : text;
        break;
      }
    }
  }
  return {
    ok: false,
    blockers: [detail ? `${label}返回 HTTP ${status}：${detail}` : `${label}返回 HTTP ${status}`],
    warnings: [],
    raw,
  };
}

/** 影响分析响应：无 blockers 即视为可发布。 */
export function interpretImpact(raw: unknown): AlgorithmOutcome {
  if (raw === null || raw === undefined) {
    return failureOutcome(raw, "课程表插件未返回影响分析结果。");
  }
  if (raw === true) return { ok: true, blockers: [], warnings: [], raw };
  if (typeof raw === "string") return failureOutcome(raw, raw);

  const obj = asObject(raw);
  if (!obj) return failureOutcome(raw, "影响分析结果格式无法识别。");

  const status = numericStatus(obj.status);
  if (status !== null && (status < 200 || status >= 300)) {
    return httpFailure(raw, "影响分析", status, obj.body, obj);
  }

  const blockers = collectBlockers(obj, raw);
  return {
    ok: blockers.length === 0,
    blockers,
    warnings: collectWarnings(obj),
    raw,
  };
}

/** 发布响应：必须有明确成功信号（ok=true / status=published / 2xx），否则如实报失败。 */
export function interpretPublish(raw: unknown): AlgorithmOutcome {
  if (raw === null || raw === undefined) {
    return failureOutcome(raw, "课程表插件未返回发布结果。");
  }
  if (raw === true) return { ok: true, blockers: [], warnings: [], raw };
  if (typeof raw === "string") return failureOutcome(raw, raw);

  const obj = asObject(raw);
  if (!obj) return failureOutcome(raw, "发布结果格式无法识别。");

  const body = asObject(obj.body);
  const effective = body ?? obj;
  const statusText = effective.status;
  const statusNumber = numericStatus(obj.status) ?? numericStatus(effective.status);

  if (statusNumber !== null && (statusNumber < 200 || statusNumber >= 300)) {
    return httpFailure(raw, "发布", statusNumber, effective, obj);
  }

  const blockers = collectBlockers(effective, raw);
  const explicitlyPublished = statusText === "published";
  const okFlag = effective.ok === true || obj.ok === true;
  const httpOk = statusNumber !== null && statusNumber >= 200 && statusNumber < 300;

  if (!explicitlyPublished && !okFlag && !httpOk) {
    const reason =
      typeof statusText === "string" && statusText.length > 0
        ? `发布后状态为 ${statusText}，未确认已发布。`
        : "课程表插件未返回明确的发布成功状态。";
    return {
      ok: false,
      blockers: [...blockers, reason],
      warnings: collectWarnings(effective),
      raw,
    };
  }

  if (blockers.length > 0) {
    return { ok: false, blockers, warnings: collectWarnings(effective), raw };
  }

  const versionSource =
    typeof effective.version === "number"
      ? effective.version
      : typeof obj.version === "number"
        ? obj.version
        : null;
  const archivedSource = effective.archivedScheduleId ?? effective.archived_schedule_id ?? obj.archivedScheduleId;

  return {
    ok: true,
    blockers: [],
    warnings: collectWarnings(effective),
    raw,
    version: versionSource ?? undefined,
    archivedScheduleId:
      typeof archivedSource === "string" ? archivedSource : undefined,
  };
}

export interface ImpactRow {
  label: string;
  value: string;
}

function displayValue(value: unknown): string | null {
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return String(value.length);
  return null;
}

/** 把服务器/插件的影响字段转成可读行（§6.6 同一影响分析机制）。 */
export function impactSummary(raw: unknown): ImpactRow[] {
  const obj = asObject(raw);
  if (!obj) return [];
  const impact = asObject(obj.impact) ?? obj;
  const fields: Array<[string, string, string]> = [
    ["unchanged", "未变化的感想", "unchanged"],
    ["sourceChanged", "来源变化的感想", "source_changed"],
    ["detached", "已脱离的感想", "detached"],
    ["ambiguousMappings", "需重新关联的感想", "ambiguous_mappings"],
  ];
  const rows: ImpactRow[] = [];
  for (const [camel, label, snake] of fields) {
    const value = displayValue(impact[camel] ?? impact[snake]);
    if (value !== null) rows.push({ label, value });
  }
  return rows;
}
