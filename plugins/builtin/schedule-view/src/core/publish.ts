// 发布请求组装与写结果判定 pure core（§6.2 / §11.8）。
// 路径含 /api/v1 前缀（host.dataWrite 直连服务器写通道）。
// 409 表示乐观锁冲突：壳层重拉最新版本、展示差异并提示重放，不自动重试。

import { normalizeWeeks } from "./dates";
import type { ImpactAnalysisReport, IncomingEntryLike } from "./impact";
import { blocksAutoPublish, incomingEntryId, proposeContractMappings } from "./impact";
import type {
  EntryInput,
  EntryWithWeeks,
  Schedule,
  TimeSlot,
  ValidationError,
} from "./types";

export type WriteMethod = "POST" | "PUT" | "PATCH" | "DELETE";

export interface WriteRequest {
  method: WriteMethod;
  path: string;
  body?: unknown;
}

export interface WriteResultLike {
  status: number;
  body: unknown;
}

export interface PublishPlan {
  blocked: boolean;
  reason: string | null;
  request: WriteRequest;
}

export interface PublishAlgorithmInput {
  draftId: string;
  expectedBaseVersion: number;
  impact: ImpactAnalysisReport;
}

export function buildPublishRequest(
  draftId: string,
  expectedBaseVersion: number,
): WriteRequest {
  return {
    method: "POST",
    path: `/api/v1/schedules/${draftId}/publish`,
    body: { expectedBaseVersion },
  };
}

/** 发布算法：歧义映射存在时 blocked=true，请求仍可展示但不得发送。 */
export function buildPublishPlan(input: PublishAlgorithmInput): PublishPlan {
  const blocked = blocksAutoPublish(input.impact);
  return {
    blocked,
    reason: blocked
      ? `存在 ${input.impact.ambiguousMappings.length} 条歧义映射；需显式重新关联后才能发布`
      : null,
    request: buildPublishRequest(input.draftId, input.expectedBaseVersion),
  };
}

/** 编辑已发布课表：PATCH 触发服务器基于当前版本建草稿（已有草稿则复用）。 */
export function buildDraftFromPublishedRequest(scheduleId: string): WriteRequest {
  return { method: "PATCH", path: `/api/v1/schedules/${scheduleId}`, body: {} };
}

/**
 * 换绑草稿的作息配置（PATCH 只校验配置存在，不校验条目）。
 * 场景：用户在导入页把作息补到 9–13 节（PUT 会克隆出新 config id），
 * 已存在的草稿仍绑旧配置——不换绑就会在发布时因「节次未定义」恒 400。
 */
export function buildDraftRebindRequest(
  scheduleId: string,
  timeConfigId: string | null,
): WriteRequest {
  return {
    method: "PATCH",
    path: `/api/v1/schedules/${scheduleId}`,
    body: { time_config_id: timeConfigId },
  };
}

export interface CreateScheduleInput {
  term_name: string;
  term_start_date: string;
  term_end_date: string;
  total_weeks: number;
  /** null = 不提供作息，只按节次比对。 */
  time_config_id: string | null;
}

export function buildScheduleCreateRequest(
  input: CreateScheduleInput,
  entries: readonly EntryInput[] = [],
): WriteRequest {
  return {
    method: "POST",
    path: "/api/v1/schedules",
    body: { ...input, entries: entries.map(entryBody) },
  };
}

export function entryBody(input: EntryInput): Record<string, unknown> {
  return {
    weekday: input.weekday,
    start_slot_no: input.start_slot_no,
    end_slot_no: input.end_slot_no,
    course_name: input.course_name,
    teacher: input.teacher ?? null,
    location: input.location ?? null,
    weeks: normalizeWeeks(input.weeks),
  };
}

export function entryInputFrom(entry: EntryWithWeeks): EntryInput {
  return {
    weekday: entry.weekday,
    start_slot_no: entry.start_slot_no,
    end_slot_no: entry.end_slot_no,
    course_name: entry.course_name,
    teacher: entry.teacher ?? null,
    location: entry.location ?? null,
    weeks: [...entry.weeks],
  };
}

export function buildEntryCreateRequest(scheduleId: string, input: EntryInput): WriteRequest {
  return {
    method: "POST",
    path: `/api/v1/schedules/${scheduleId}/entries`,
    body: entryBody(input),
  };
}

/** 修改已有课程：路径使用跨版本稳定的 logical_entry_id。 */
export function buildEntryUpdateRequest(
  scheduleId: string,
  logicalEntryId: string,
  patch: Partial<EntryInput>,
): WriteRequest {
  const body: Record<string, unknown> = {};
  for (const key of [
    "weekday",
    "start_slot_no",
    "end_slot_no",
    "course_name",
    "teacher",
    "location",
  ] as const) {
    if (patch[key] !== undefined) body[key] = patch[key];
  }
  if (patch.weeks !== undefined) body["weeks"] = normalizeWeeks(patch.weeks);
  return {
    method: "PATCH",
    path: `/api/v1/schedules/${scheduleId}/entries/${logicalEntryId}`,
    body,
  };
}

/** 删除课程：服务器保留逻辑身份（§6.2）。 */
export function buildEntryDeleteRequest(
  scheduleId: string,
  logicalEntryId: string,
): WriteRequest {
  return {
    method: "DELETE",
    path: `/api/v1/schedules/${scheduleId}/entries/${logicalEntryId}`,
  };
}

function serializableSlots(slots: readonly TimeSlot[]): Array<Record<string, unknown>> {
  return slots.map((s) => ({
    weekday: s.weekday,
    slot_no: s.slot_no,
    label: s.label,
    start_time: s.start_time,
    end_time: s.end_time,
  }));
}

export function buildTimeConfigCreateRequest(
  name: string,
  slots: readonly TimeSlot[],
): WriteRequest {
  return {
    method: "POST",
    path: "/api/v1/time-configs",
    body: { name, slots: serializableSlots(slots) },
  };
}

/** 修改配置：PUT 一律克隆新版本（服务器行为；历史课表不受影响）。 */
export function buildTimeConfigUpdateRequest(
  configId: string,
  name: string,
  slots: readonly TimeSlot[],
): WriteRequest {
  return {
    method: "PUT",
    path: `/api/v1/time-configs/${configId}`,
    body: { name, slots: serializableSlots(slots) },
  };
}

export interface ErrorInfo {
  code: string | null;
  message: string | null;
  fields: ValidationError[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function extractErrorInfo(body: unknown): ErrorInfo {
  const rec = asRecord(body);
  if (!rec) return { code: null, message: null, fields: [] };
  const code = typeof rec["code"] === "string" ? rec["code"] : null;
  const message = typeof rec["message"] === "string" ? rec["message"] : null;
  const fieldsRaw = rec["fields"];
  const fields: ValidationError[] = [];
  if (Array.isArray(fieldsRaw)) {
    for (const item of fieldsRaw) {
      const f = asRecord(item);
      if (!f) continue;
      fields.push({
        field: typeof f["field"] === "string" ? f["field"] : "",
        code:
          typeof f["code"] === "string"
            ? (f["code"] as ValidationError["code"])
            : "CONSTRAINT_VIOLATION",
        message: typeof f["message"] === "string" ? f["message"] : "",
      });
    }
  }
  return { code, message, fields };
}

export type WriteOutcome =
  | { kind: "ok"; status: number; body: unknown }
  | { kind: "conflict"; status: number; info: ErrorInfo }
  | { kind: "error"; status: number; info: ErrorInfo };

export function classifyWriteResult(result: WriteResultLike): WriteOutcome {
  if (result.status >= 200 && result.status < 300) {
    return { kind: "ok", status: result.status, body: result.body };
  }
  if (result.status === 409) {
    return { kind: "conflict", status: 409, info: extractErrorInfo(result.body) };
  }
  return { kind: "error", status: result.status, info: extractErrorInfo(result.body) };
}

export interface ChangedEntry {
  base: EntryWithWeeks;
  draft: EntryWithWeeks;
  fields: string[];
}

export interface EntrySetDiff {
  added: EntryWithWeeks[];
  removed: EntryWithWeeks[];
  changed: ChangedEntry[];
  hasChanges: boolean;
}

function weeksText(weeks: readonly number[]): string {
  return [...new Set(weeks)].sort((a, b) => a - b).join(",");
}

function entryFieldsDiff(base: EntryWithWeeks, draft: EntryWithWeeks): string[] {
  const fields: string[] = [];
  if (base.course_name !== draft.course_name) fields.push("course_name");
  if ((base.teacher ?? null) !== (draft.teacher ?? null)) fields.push("teacher");
  if ((base.location ?? null) !== (draft.location ?? null)) fields.push("location");
  if (base.weekday !== draft.weekday) fields.push("weekday");
  if (base.start_slot_no !== draft.start_slot_no) fields.push("start_slot_no");
  if (base.end_slot_no !== draft.end_slot_no) fields.push("end_slot_no");
  if (weeksText(base.weeks) !== weeksText(draft.weeks)) fields.push("weeks");
  return fields;
}

/** 两版课表条目差异（409 后重拉提示用）。 */
export function diffEntrySets(
  baseEntries: readonly EntryWithWeeks[],
  draftEntries: readonly EntryWithWeeks[],
): EntrySetDiff {
  const baseMap = new Map(baseEntries.map((e) => [e.logical_entry_id, e]));
  const draftMap = new Map(draftEntries.map((e) => [e.logical_entry_id, e]));
  const added = draftEntries.filter((e) => !baseMap.has(e.logical_entry_id));
  const removed = baseEntries.filter((e) => !draftMap.has(e.logical_entry_id));
  const changed: ChangedEntry[] = [];
  for (const [id, base] of baseMap) {
    const draft = draftMap.get(id);
    if (!draft) continue;
    const fields = entryFieldsDiff(base, draft);
    if (fields.length > 0) changed.push({ base, draft, fields });
  }
  return {
    added,
    removed,
    changed,
    hasChanges: added.length > 0 || removed.length > 0 || changed.length > 0,
  };
}

export const FIELD_LABELS: Record<string, string> = {
  course_name: "课程名",
  teacher: "教师",
  location: "地点",
  weekday: "星期",
  start_slot_no: "起始节",
  end_slot_no: "结束节",
  weeks: "教学周",
};

/** 409 冲突提示：重拉最新版本后的差异摘要 + 重放指引。 */
export function buildConflictNotice(diff: EntrySetDiff): string {
  const parts: string[] = [];
  if (diff.added.length > 0) parts.push(`新增 ${diff.added.length} 门`);
  if (diff.removed.length > 0) parts.push(`删除 ${diff.removed.length} 门`);
  if (diff.changed.length > 0) {
    const fields = new Set<string>();
    for (const c of diff.changed) for (const f of c.fields) fields.add(FIELD_LABELS[f] ?? f);
    parts.push(`修改 ${diff.changed.length} 门（${[...fields].join("、")}）`);
  }
  const summary = parts.length > 0 ? parts.join("，") : "条目内容无差异（仅版本基线变化）";
  return `当前版本已被更新（409 乐观锁冲突）。已重拉最新版本；草稿相对最新版本：${summary}。请核对后重新发布，系统不会自动重放。`;
}

/** 回滚说明：生成新版本，历史保留。 */
export const ROLLBACK_NOTE =
  "回滚会以所选历史版本的内容创建新草稿版本并重新发布；历史版本保留，不物理删除。";

/**
 * 回滚请求：按历史版本内容新建草稿（服务器未提供保留逻辑身份的专用回滚端点）。
 * 注意：新建条目会生成新的逻辑身份（服务端 POST 行为），详见 README「未尽事项」。
 */
export function buildRollbackCreateRequest(
  archived: Schedule,
  entries: readonly EntryWithWeeks[],
): WriteRequest {
  return buildScheduleCreateRequest(
    {
      term_name: archived.term_name,
      term_start_date: archived.term_start_date,
      term_end_date: archived.term_end_date,
      total_weeks: archived.total_weeks,
      time_config_id: archived.time_config_id,
    },
    entries.map(entryInputFrom),
  );
}

/** 写操作失败的三要素文本（what/why/action 的 why 部分）。 */
export function writeFailureReason(outcome: WriteOutcome): string {
  if (outcome.kind === "conflict") {
    return outcome.info.message ?? "版本冲突（409）";
  }
  if (outcome.kind === "error") {
    const detail =
      outcome.info.fields.length > 0
        ? outcome.info.fields.map((f) => f.message).filter(Boolean).join("；")
        : outcome.info.message;
    return `${detail ?? "服务器拒绝写入"}（HTTP ${outcome.status}${
      outcome.info.code ? `，${outcome.info.code}` : ""
    }）`;
  }
  return "写入成功";
}

// ---------------------------------------------------------------------------
// 跨插件发布契约（ADR-MAIN-37；输入形状见 course-import README §五）
// ---------------------------------------------------------------------------

export interface PublishScheduleInfo {
  owner_id: string | null;
  term_name: string;
  term_start_date: string;
  term_end_date: string;
  total_weeks: number;
  time_config_id: string | null;
}

export interface PublishContractInput {
  source: string;
  scheduleId: string | null;
  baseVersion: number | null;
  schedule: PublishScheduleInfo;
  entries: IncomingEntryLike[];
}

function asObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function integer(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function weekList(value: unknown, totalWeeks: number): number[] {
  const raw = Array.isArray(value) ? value.filter((w): w is number => typeof w === "number") : [];
  return normalizeWeeks(raw, totalWeeks > 0 ? totalWeeks : undefined);
}

function normalizeIncomingEntry(raw: unknown, totalWeeks: number): IncomingEntryLike {
  const r = asObject(raw);
  return {
    weekday: integer(r["weekday"]),
    start_slot_no: integer(r["start_slot_no"] ?? r["startSlotNo"]),
    end_slot_no: integer(r["end_slot_no"] ?? r["endSlotNo"]),
    course_name: text(r["course_name"] ?? r["courseName"]),
    teacher: optionalText(r["teacher"]),
    location: optionalText(r["location"]),
    confidence: typeof r["confidence"] === "number" ? r["confidence"] : null,
    weeks: weekList(r["weeks"], totalWeeks),
  };
}

/**
 * 归一化外部发布输入（course-import）：接受 snake_case / camelCase，
 * 未知字段忽略；缺失字段取中性值，由服务器与影响分析再次拒绝。
 */
export function normalizePublishContractInput(raw: unknown): PublishContractInput {
  const r = asObject(raw);
  const scheduleRaw = asObject(r["schedule"]);
  const totalWeeks = integer(
    scheduleRaw["total_weeks"] ?? scheduleRaw["totalWeeks"] ?? r["total_weeks"] ?? r["totalWeeks"],
    0,
  );
  const entriesRaw = Array.isArray(r["entries"]) ? r["entries"] : [];
  return {
    source: text(r["source"]),
    scheduleId:
      (r["schedule_id"] ?? r["scheduleId"]) === null
        ? null
        : text(r["schedule_id"] ?? r["scheduleId"]) || null,
    baseVersion:
      typeof (r["base_version"] ?? r["baseVersion"]) === "number"
        ? integer(r["base_version"] ?? r["baseVersion"])
        : null,
    schedule: {
      owner_id: optionalText(scheduleRaw["owner_id"] ?? scheduleRaw["ownerId"]),
      term_name: text(scheduleRaw["term_name"] ?? scheduleRaw["termName"]),
      term_start_date: text(scheduleRaw["term_start_date"] ?? scheduleRaw["termStartDate"]),
      term_end_date: text(scheduleRaw["term_end_date"] ?? scheduleRaw["termEndDate"]),
      total_weeks: totalWeeks,
      time_config_id: optionalText(scheduleRaw["time_config_id"] ?? scheduleRaw["timeConfigId"]),
    },
    entries: entriesRaw.map((entry) => normalizeIncomingEntry(entry, totalWeeks)),
  };
}

/**
 * 基线版本选择：同 (owner, term) 的当前已发布版本；草稿发布时取版本号更小的
 * 已发布版本（乐观锁基线）。找不到返回 null（首次发布）。
 */
export function pickBaseSchedule(
  schedules: readonly Schedule[],
  scope: { ownerId: string; termName: string },
  draftId: string | null,
): Schedule | null {
  const pool = schedules.filter(
    (s) => s.owner_id === scope.ownerId && s.term_name === scope.termName,
  );
  const target = draftId ? pool.find((s) => s.id === draftId) : undefined;
  if (target && target.status !== "draft") return target;
  const published = pool
    .filter((s) => s.status === "published")
    .sort((a, b) => b.version - a.version);
  const eligible = target ? published.filter((s) => s.version < target.version) : published;
  const candidates = eligible.length > 0 ? eligible : published;
  return candidates.find((s) => s.is_current) ?? candidates[0] ?? null;
}

export interface CreateScheduleContractBody {
  term_name: string;
  term_start_date: string;
  term_end_date: string;
  total_weeks: number;
  time_config_id: string | null;
  entries: Array<Record<string, unknown>>;
}

/** 首次发布（无既有草稿）：POST /schedules 一次性创建带条目的草稿。 */
export function buildContractCreateRequest(input: PublishContractInput): WriteRequest {
  const body: CreateScheduleContractBody = {
    term_name: input.schedule.term_name,
    term_start_date: input.schedule.term_start_date,
    term_end_date: input.schedule.term_end_date,
    total_weeks: input.schedule.total_weeks,
    time_config_id: input.schedule.time_config_id,
    entries: input.entries.map((entry) =>
      entryBody({
        weekday: entry.weekday,
        start_slot_no: entry.start_slot_no,
        end_slot_no: entry.end_slot_no,
        course_name: entry.course_name,
        teacher: entry.teacher ?? null,
        location: entry.location ?? null,
        weeks: [...entry.weeks],
      }),
    ),
  };
  return { method: "POST", path: "/api/v1/schedules", body };
}

/** 发布请求：id 为草稿课表 ID；expectedBaseVersion 为当前已发布版本号。 */
export function buildContractPublishRequest(
  scheduleId: string,
  expectedBaseVersion: number,
): WriteRequest {
  return buildPublishRequest(scheduleId, expectedBaseVersion);
}

function syntheticEntry(
  scheduleId: string,
  entry: IncomingEntryLike,
  index: number,
): EntryWithWeeks {
  const id = incomingEntryId(index);
  return {
    id,
    logical_entry_id: id,
    schedule_id: scheduleId,
    weekday: entry.weekday,
    start_slot_no: entry.start_slot_no,
    end_slot_no: entry.end_slot_no,
    course_name: entry.course_name,
    teacher: entry.teacher ?? null,
    location: entry.location ?? null,
    confidence: entry.confidence ?? null,
    weeks: normalizeWeeks(entry.weeks),
  };
}

export interface DraftEntrySyncPlan {
  requests: WriteRequest[];
  updated: number;
  created: number;
  deleted: number;
  unchanged: number;
}

/**
 * 草稿条目同步计划（外部发布方不写共享数据，发布方负责落地）：
 * 与已有草稿条目按相似度映射 → 同一课程 PATCH（沿用 logical_entry_id），
 * 新课程 POST（新逻辑身份），草稿中未出现的 DELETE（服务器保留逻辑身份）。
 */
export function planDraftEntrySync(
  scheduleId: string,
  draftEntries: readonly EntryWithWeeks[],
  incoming: readonly IncomingEntryLike[],
): DraftEntrySyncPlan {
  const synthetic = incoming.map((entry, index) => syntheticEntry(scheduleId, entry, index));
  const byLogical = new Map(draftEntries.map((entry) => [entry.logical_entry_id, entry]));
  // 外部条目无逻辑身份 → 一对一相似度映射（同分竞争视为歧义，按新增处理）。
  const mapping = new Map<string, string>();
  const usedOld = new Set<string>();
  for (const candidate of proposeContractMappings(draftEntries, incoming)) {
    if (candidate.ambiguous || candidate.newLogicalEntryId === null) continue;
    if (mapping.has(candidate.newLogicalEntryId)) continue;
    if (usedOld.has(candidate.oldLogicalEntryId)) continue;
    mapping.set(candidate.newLogicalEntryId, candidate.oldLogicalEntryId);
    usedOld.add(candidate.oldLogicalEntryId);
  }

  const plan: DraftEntrySyncPlan = {
    requests: [],
    updated: 0,
    created: 0,
    deleted: 0,
    unchanged: 0,
  };
  for (const entry of synthetic) {
    const oldLogicalId = mapping.get(entry.logical_entry_id);
    const old = oldLogicalId ? byLogical.get(oldLogicalId) : undefined;
    if (old && oldLogicalId) {
      if (entryFieldsDiff(old, entry).length === 0) {
        plan.unchanged += 1;
        continue;
      }
      plan.requests.push(
        buildEntryUpdateRequest(scheduleId, oldLogicalId, entryInputFrom(entry)),
      );
      plan.updated += 1;
    } else {
      plan.requests.push(buildEntryCreateRequest(scheduleId, entryInputFrom(entry)));
      plan.created += 1;
    }
  }
  for (const entry of draftEntries) {
    if (usedOld.has(entry.logical_entry_id)) continue;
    plan.requests.push(buildEntryDeleteRequest(scheduleId, entry.logical_entry_id));
    plan.deleted += 1;
  }
  return plan;
}

/** 发布算法响应（course-import 解释器接受的显式成功/失败信号）。 */
export interface PublishContractResponse {
  ok: boolean;
  status?: number;
  body?: unknown;
  error?: string;
  blocked?: boolean;
  blockers?: string[];
  impact?: ImpactAnalysisReport;
}

/** 创建课表响应中取课表 ID（顶层或嵌套 schedule）。 */
export function createdScheduleId(body: unknown): string | null {
  const rec = asObject(body);
  const schedule = asObject(rec["schedule"]);
  const id = rec["id"] ?? schedule["id"];
  return typeof id === "string" && id.length > 0 ? id : null;
}

export function shapePublishResult(result: WriteResultLike): PublishContractResponse {
  const ok = result.status >= 200 && result.status < 300;
  const response: PublishContractResponse = { ok, status: result.status, body: result.body };
  if (!ok) response.error = `发布返回 HTTP ${result.status}：${httpErrorMessage(result.body)}`;
  return response;
}

export function shapePublishFailure(status: number, body: unknown): PublishContractResponse {
  return {
    ok: false,
    status,
    body,
    error: `写入返回 HTTP ${status}：${httpErrorMessage(body)}`,
  };
}

/** 歧义映射：不发送发布请求，返回阻断明细。 */
export function shapePublishBlocked(report: ImpactAnalysisReport): PublishContractResponse {
  return {
    ok: false,
    blocked: true,
    blockers: impactBlockers(report),
    impact: report,
  };
}

export function impactBlockers(report: ImpactAnalysisReport): string[] {
  if (report.ambiguousMappings.length === 0) return [];
  return [
    `存在 ${report.ambiguousMappings.length} 条歧义映射（课程拆分/合并或无法确定的延续），` +
      "需在课表视图中显式重新关联后才能发布；系统不会自动转移感想与留言归属。",
  ];
}

function httpErrorMessage(body: unknown): string {
  const info = extractErrorInfo(body);
  if (info.fields.length > 0) {
    const detail = info.fields.map((f) => f.message).filter(Boolean).join("；");
    if (detail) return detail;
  }
  return info.message ?? "服务器拒绝写入";
}
