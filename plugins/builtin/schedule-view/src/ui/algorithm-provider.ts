// 算法提供器 effect shell（ADR-MAIN-37）：只做宿主取数/写入、调用 pure core、
// 返回契约响应。业务判定（映射、影响矩阵、请求组装）全部在 src/core/。
// 外部调用方：course-import 经 host.algorithmsInvoke("schedule-view:impact:v1" |
// "schedule-view:publish:v1", 发布输入)。

import {
  ALGORITHM_IMPACT,
  ALGORITHM_PUBLISH,
  ALGORITHM_TIME_CONFIG_SAVE,
  emptyImpactReport,
  isImpactAnalysisInput,
  runImpactAlgorithm as runDirectImpact,
  runTimeConfigSaveAlgorithm,
  shapeImpactReport,
  type AlgorithmRegistrar,
} from "../core/algorithms";
import {
  analyzeImpactPreview,
  buildImpactPreviewInput,
  type ImpactAnalysisReport,
  type ImpactBaseSnapshot,
} from "../core/impact";
import {
  buildContractCreateRequest,
  buildContractPublishRequest,
  buildDraftRebindRequest,
  createdScheduleId,
  normalizePublishContractInput,
  pickBaseSchedule,
  planDraftEntrySync,
  shapePublishBlocked,
  shapePublishFailure,
  shapePublishResult,
  type PublishContractInput,
  type PublishContractResponse,
} from "../core/publish";
import { entriesWithWeeks } from "../core/query";
import type {
  DiscussionRef,
  Schedule,
  ScheduleEntry,
  ScheduleEntryWeek,
  TimeSlot,
} from "../core/types";
import {
  decodeRows,
  type DiscussionRow,
  type ScheduleEntryRow,
  type TimeSlotRow,
  type WeekRow,
} from "./decoder";

export interface AlgorithmHost {
  dataQuery(entity: string, filter?: Record<string, unknown>): Promise<unknown[]>;
  dataWrite(
    method: string,
    path: string,
    body: unknown,
  ): Promise<{ status: number; body: unknown }>;
}

export interface AlgorithmSnapshot {
  schedules: Schedule[];
  entries: ScheduleEntry[];
  weeks: ScheduleEntryWeek[];
  slots: TimeSlot[];
  discussions: DiscussionRef[];
}

function is2xx(status: number): boolean {
  return status >= 200 && status < 300;
}

/** 一次取回全部实体（6 人规模，客户端过滤）；严格解码，非法行不进入算法输入。 */
export async function loadSnapshot(host: AlgorithmHost): Promise<AlgorithmSnapshot> {
  const [schedulesRaw, entriesRaw, weeksRaw, reflectionsRaw, messagesRaw, slotsRaw] =
    await Promise.all([
      host.dataQuery("schedules"),
      host.dataQuery("schedule_entries"),
      host.dataQuery("schedule_entry_weeks"),
      host.dataQuery("reflections"),
      host.dataQuery("schedule_messages"),
      host.dataQuery("time_slots"),
    ]);
  const entries = decodeRows<ScheduleEntryRow>("entries", entriesRaw).items;
  const byRevision = new Map(entries.map((e) => [e.id, e.logical_entry_id]));
  const reflections = decodeRows<DiscussionRow>("reflections", reflectionsRaw).items;
  const messages = decodeRows<DiscussionRow>("schedule_messages", messagesRaw).items.map((m) => ({
    ...m,
    // 留言行的 logical_entry_id 存的是物理修订 id，需解析回逻辑身份。
    logical_entry_id: byRevision.get(m.logical_entry_id) ?? m.logical_entry_id,
  }));
  return {
    schedules: decodeRows<Schedule>("schedules", schedulesRaw).items,
    entries,
    weeks: decodeRows<WeekRow>("weeks", weeksRaw).items,
    slots: decodeRows<TimeSlotRow>("time_slots", slotsRaw).items,
    discussions: [...reflections, ...messages],
  };
}

interface BaseContext {
  snapshot: AlgorithmSnapshot;
  base: Schedule;
  impactBase: ImpactBaseSnapshot;
  newSlots: TimeSlot[];
}

function scopeOf(
  snapshot: AlgorithmSnapshot,
  input: PublishContractInput,
): { ownerId: string; termName: string } {
  const draft = input.scheduleId
    ? snapshot.schedules.find((s) => s.id === input.scheduleId)
    : undefined;
  return {
    ownerId: draft?.owner_id ?? input.schedule.owner_id ?? "",
    termName: draft?.term_name || input.schedule.term_name,
  };
}

/** 取影响分析基线（当前已发布版本）与新旧节次钟点。 */
async function loadBaseContext(
  contract: PublishContractInput,
  host: AlgorithmHost,
): Promise<BaseContext | null> {
  if (!contract.scheduleId) return null;
  const snapshot = await loadSnapshot(host);
  const base = pickBaseSchedule(
    snapshot.schedules,
    scopeOf(snapshot, contract),
    contract.scheduleId,
  );
  if (!base) return null;
  const baseEntries = snapshot.entries.filter((e) => e.schedule_id === base.id);
  const baseEntryIds = new Set(baseEntries.map((e) => e.id));
  const baseSlots = snapshot.slots.filter((s) => s.config_id === base.time_config_id);
  const configured = snapshot.slots.filter(
    (s) => s.config_id === contract.schedule.time_config_id,
  );
  return {
    snapshot,
    base,
    impactBase: {
      termStartDate: base.term_start_date || contract.schedule.term_start_date,
      entries: baseEntries,
      weeks: snapshot.weeks.filter((w) => baseEntryIds.has(w.entry_id)),
      discussions: snapshot.discussions,
      slots: baseSlots,
    },
    newSlots: configured.length > 0 ? configured : baseSlots,
  };
}

function analyzeWith(
  context: BaseContext,
  contract: PublishContractInput,
): ImpactAnalysisReport {
  return analyzeImpactPreview(
    buildImpactPreviewInput(context.impactBase, contract.entries, {
      draftScheduleId: contract.scheduleId,
      newSlots: context.newSlots,
    }),
  );
}

/** impact 算法：直接输入原样分析；发布输入则对照当前基线分析。 */
export async function runImpactAlgorithm(
  input: unknown,
  host: AlgorithmHost,
): Promise<ImpactAnalysisReport> {
  if (isImpactAnalysisInput(input)) return shapeImpactReport(runDirectImpact(input));
  const contract = normalizePublishContractInput(input);
  const context = await loadBaseContext(contract, host);
  if (!context) return emptyImpactReport();
  return shapeImpactReport(analyzeWith(context, contract));
}

async function writeAll(
  requests: ReadonlyArray<{ method: string; path: string; body?: unknown }>,
  host: AlgorithmHost,
): Promise<PublishContractResponse | null> {
  for (const request of requests) {
    const result = await host.dataWrite(request.method, request.path, request.body ?? null);
    if (!is2xx(result.status)) return shapePublishFailure(result.status, result.body);
  }
  return null;
}

/** 无既有草稿：先建草稿（含条目），再发布。 */
async function createThenPublish(
  contract: PublishContractInput,
  host: AlgorithmHost,
): Promise<PublishContractResponse> {
  let expected = contract.baseVersion;
  if (expected === null) {
    const schedules = decodeRows<Schedule>("schedules", await host.dataQuery("schedules")).items;
    const base = pickBaseSchedule(
      schedules,
      { ownerId: contract.schedule.owner_id ?? "", termName: contract.schedule.term_name },
      null,
    );
    expected = base ? base.version : 0;
  }
  const createRequest = buildContractCreateRequest(contract);
  const created = await host.dataWrite(
    createRequest.method,
    createRequest.path,
    createRequest.body ?? null,
  );
  if (!is2xx(created.status)) return shapePublishFailure(created.status, created.body);
  const scheduleId = createdScheduleId(created.body);
  if (!scheduleId) {
    return {
      ok: false,
      status: created.status,
      body: created.body,
      error: "创建课表后响应缺少课表 ID，未执行发布。",
    };
  }
  const publishRequest = buildContractPublishRequest(scheduleId, expected);
  const published = await host.dataWrite(
    publishRequest.method,
    publishRequest.path,
    publishRequest.body ?? null,
  );
  return shapePublishResult(published);
}

async function publishExistingDraft(
  contract: PublishContractInput,
  scheduleId: string,
  host: AlgorithmHost,
): Promise<PublishContractResponse> {
  const context = await loadBaseContext(contract, host);
  const report = context ? analyzeWith(context, contract) : emptyImpactReport();
  if (report.ambiguousMappings.length > 0) return shapePublishBlocked(report);
  // 该学期首次发布时 loadBaseContext 为 null（没有已发布基线），
  // 但条目仍必须写进草稿，否则会静默发布出一张空课表。
  const snapshot = context ? context.snapshot : await loadSnapshot(host);
  const desiredConfig = contract.schedule.time_config_id;
  const draftRow = snapshot.schedules.find((s) => s.id === scheduleId);
  if (draftRow && (draftRow.time_config_id ?? null) !== (desiredConfig ?? null)) {
    // 用户补节次后服务器给的是新配置 id（PUT 一律克隆），草稿还绑着旧的 →
    // 不换绑的话发布时会因「节次未定义」恒 400；desiredConfig 为 null 时同样要清空。
    const failed = await writeAll(
      [buildDraftRebindRequest(scheduleId, desiredConfig)],
      host,
    );
    if (failed) return failed;
  }
  if (contract.entries.length > 0) {
    const draftEntries = entriesWithWeeks(snapshot.entries, snapshot.weeks, scheduleId);
    const plan = planDraftEntrySync(scheduleId, draftEntries, contract.entries);
    const failed = await writeAll(plan.requests, host);
    if (failed) return failed;
  }
  const expected = context?.base.version ?? contract.baseVersion ?? 0;
  const publishRequest = buildContractPublishRequest(scheduleId, expected);
  const published = await host.dataWrite(
    publishRequest.method,
    publishRequest.path,
    publishRequest.body ?? null,
  );
  return shapePublishResult(published);
}

/**
 * publish 算法：草稿条目落地（沿用逻辑身份）→ 歧义阻断 → POST publish
 * （携带 expectedBaseVersion）→ 显式成功/失败响应。
 */
export async function runPublishAlgorithm(
  input: unknown,
  host: AlgorithmHost,
): Promise<PublishContractResponse> {
  const contract = normalizePublishContractInput(input);
  if (!contract.scheduleId) return createThenPublish(contract, host);
  return publishExistingDraft(contract, contract.scheduleId, host);
}

/** 注册入口：由 src/index.ts 绑定 ctx.host 后调用。 */
export function registerScheduleAlgorithms(
  register: AlgorithmRegistrar,
  host: AlgorithmHost,
): void {
  register(ALGORITHM_IMPACT, (input) => runImpactAlgorithm(input, host));
  register(ALGORITHM_PUBLISH, (input) => runPublishAlgorithm(input, host));
  // §6.3 第 3 条：作息保存是纯构造——不碰 host、不落库；实际写由调用方执行。
  register(ALGORITHM_TIME_CONFIG_SAVE, (input) => runTimeConfigSaveAlgorithm(input));
}
