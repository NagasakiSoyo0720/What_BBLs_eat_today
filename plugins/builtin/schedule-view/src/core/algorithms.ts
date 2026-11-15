// 跨插件算法契约的 pure core 部分（ADR-MAIN-37）：算法名、输入归一化与响应整形。
// 宿主绑定（dataQuery / dataWrite）在 effect shell（src/ui/algorithm-provider.ts），
// 本模块不感知宿主，可脱离插件其余部分单独测试。
//
// 契约（course-import README §五）：
// - schedule-view:impact:v1  → 输入 = 发布输入或影响分析输入；输出 = 四类明细
// - schedule-view:publish:v1 → 输入 = 发布输入；输出 = {ok, status, body}

import {
  analyzeImpactPreview,
  type EntryMappingCandidate,
  type ImpactAnalysisReport,
  type ImpactPreviewInput,
} from "./impact";
import type {
  DiscussionRef,
  ScheduleEntry,
  ScheduleEntryWeek,
  TimeSlot,
  TimeSlotInput,
  ValidationError,
} from "./types";
import { validateTimeConfig } from "./validate";

export const ALGORITHM_IMPACT = "schedule-view:impact:v1";
export const ALGORITHM_PUBLISH = "schedule-view:publish:v1";
/** §6.3 第 3 条：作息保存是**纯函数**——校验草稿并构造写请求，自身零 IO。 */
export const ALGORITHM_TIME_CONFIG_SAVE = "schedule-view:time-config:save:v1";

export const SCHEDULE_ALGORITHM_NAMES: readonly string[] = [
  ALGORITHM_IMPACT,
  ALGORITHM_PUBLISH,
  ALGORITHM_TIME_CONFIG_SAVE,
];

export type AlgorithmRunner = (input: unknown) => Promise<unknown> | unknown;
export type AlgorithmRegistrar = (name: string, runner: AlgorithmRunner) => void;

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function pick(rec: Record<string, unknown>, camel: string, snake: string): unknown {
  return rec[camel] ?? rec[snake];
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function normalizeDiscussion(raw: unknown): DiscussionRef {
  const r = asRecord(raw);
  return {
    id: str(r["id"] ?? r["reflection_id"] ?? r["message_id"]),
    logical_entry_id: str(r["logical_entry_id"] ?? r["logicalEntryId"]),
    entry_date: str(r["entry_date"] ?? r["entryDate"]),
    current_entry_revision_id:
      (r["current_entry_revision_id"] ?? r["currentEntryRevisionId"] ?? null) as string | null,
    link_status: (r["link_status"] ?? r["linkStatus"]) as string | undefined,
  };
}

function normalizeEntry(raw: unknown): ScheduleEntry {
  const r = asRecord(raw);
  return {
    id: str(r["id"] ?? r["entry_id"]),
    logical_entry_id: str(r["logical_entry_id"] ?? r["logicalEntryId"]),
    schedule_id: str(r["schedule_id"] ?? r["scheduleId"]),
    weekday: num(r["weekday"]),
    start_slot_no: num(r["start_slot_no"] ?? r["startSlotNo"]),
    end_slot_no: num(r["end_slot_no"] ?? r["endSlotNo"]),
    course_name: str(r["course_name"] ?? r["courseName"]),
    teacher: (r["teacher"] ?? null) as string | null,
    location: (r["location"] ?? null) as string | null,
    confidence: typeof r["confidence"] === "number" ? r["confidence"] : null,
    weeks: Array.isArray(r["weeks"])
      ? r["weeks"].filter((w): w is number => typeof w === "number")
      : undefined,
  };
}

function normalizeWeekRow(raw: unknown): ScheduleEntryWeek {
  const r = asRecord(raw);
  return {
    entry_id: str(r["entry_id"] ?? r["entryId"]),
    week_no: num(r["week_no"] ?? r["weekNo"]),
  };
}

function normalizeSlot(raw: unknown): TimeSlot {
  const r = asRecord(raw);
  return {
    id: str(r["id"]),
    config_id: str(r["config_id"] ?? r["configId"]),
    weekday: num(r["weekday"]),
    slot_no: num(r["slot_no"] ?? r["slotNo"]),
    label: str(r["label"]),
    start_time: str(r["start_time"] ?? r["startTime"]),
    end_time: str(r["end_time"] ?? r["endTime"]),
  };
}

function normalizeMapping(raw: unknown): EntryMappingCandidate {
  const r = asRecord(raw);
  return {
    oldLogicalEntryId: str(r["oldLogicalEntryId"] ?? r["old_logical_entry_id"]),
    newLogicalEntryId:
      r["newLogicalEntryId"] === null
        ? null
        : str(r["newLogicalEntryId"] ?? r["new_logical_entry_id"]) || null,
    confidence: num(r["confidence"]),
    ambiguous: r["ambiguous"] === true,
  };
}

/** 影响分析直接输入（含讨论与新旧条目），与 course-import 发布输入区分。 */
export function isImpactAnalysisInput(raw: unknown): boolean {
  const r = asRecord(raw);
  return (
    Array.isArray(r["discussions"]) ||
    Array.isArray(r["reflections"]) ||
    Array.isArray(r["oldEntries"]) ||
    Array.isArray(r["old_entries"])
  );
}

/** 算法输入归一化（接受 camelCase 与内核 snake_case；未知字段忽略）。 */
export function normalizeImpactInput(raw: unknown): ImpactPreviewInput {
  const r = asRecord(raw);
  return {
    termStartDate: str(pick(r, "termStartDate", "term_start_date")),
    discussions: asArray(pick(r, "discussions", "reflections") ?? r["discussions"]).map(
      normalizeDiscussion,
    ),
    oldEntries: asArray(pick(r, "oldEntries", "old_entries")).map(normalizeEntry),
    oldWeeks: asArray(pick(r, "oldWeeks", "old_weeks")).map(normalizeWeekRow),
    newEntries: asArray(pick(r, "newEntries", "new_entries")).map(normalizeEntry),
    newWeeks: asArray(pick(r, "newWeeks", "new_weeks")).map(normalizeWeekRow),
    oldTimeSlots: asArray(pick(r, "oldTimeSlots", "old_time_slots") ?? r["oldSlots"]).map(
      normalizeSlot,
    ),
    newTimeSlots: asArray(pick(r, "newTimeSlots", "new_time_slots") ?? r["newSlots"]).map(
      normalizeSlot,
    ),
    mappings: asArray(r["mappings"]).map(normalizeMapping),
  };
}

export const EMPTY_IMPACT_REPORT: ImpactAnalysisReport = Object.freeze({
  unchanged: [],
  sourceChanged: [],
  detached: [],
  ambiguousMappings: [],
}) as ImpactAnalysisReport;

export function emptyImpactReport(): ImpactAnalysisReport {
  return { unchanged: [], sourceChanged: [], detached: [], ambiguousMappings: [] };
}

/** 直接输入路径：影响分析数据 → 四类明细（纯函数，无宿主）。 */
export function runImpactAlgorithm(raw: unknown): ImpactAnalysisReport {
  return analyzeImpactPreview(normalizeImpactInput(raw));
}

/** 响应整形：只输出约定的四个字段（不夹带内部摘要）。 */
export function shapeImpactReport(report: ImpactAnalysisReport): ImpactAnalysisReport {
  return {
    unchanged: report.unchanged,
    sourceChanged: report.sourceChanged,
    detached: report.detached,
    ambiguousMappings: report.ambiguousMappings,
  };
}

// ---------------------------------------------------------------------------
// §6.3 第 3-4 条：作息保存 / 绑定 / 解绑的纯构造
//
// 三个函数都只做「校验 + 构造写请求」，不落库、不调 Host、不发网络。
// 实际写由调用方 shell 经既有 data.write 打到既有端点（不新增服务器端点）。
// ---------------------------------------------------------------------------

export interface WriteRequest {
  method: "POST" | "PATCH";
  path: string;
  body: Record<string, unknown>;
}

export interface TimeConfigSaveResult {
  ok: boolean;
  errors: ValidationError[];
  /** 校验通过时的写请求构造；失败为 null。 */
  request: WriteRequest | null;
}

function normalizeDraftSlots(raw: unknown): TimeSlotInput[] {
  return asArray(raw).map((item) => {
    const r = asRecord(item);
    return {
      weekday: num(r["weekday"]),
      slot_no: num(r["slot_no"] ?? r["slotNo"]),
      label: str(r["label"]),
      start_time: str(r["start_time"] ?? r["startTime"]),
      end_time: str(r["end_time"] ?? r["endTime"]),
    };
  });
}

/**
 * `schedule-view:time-config:save:v1`
 * 输入：`{ name, slots: [{weekday, slot_no, label, start_time, end_time}] }`
 * 输出：`{ok, errors, request}`；request 指向现有 `POST /api/v1/time-configs`。
 *
 * 纯函数：相同输入必得相同输出；不读取时钟、不生成 id（服务器分配）。
 */
export function runTimeConfigSaveAlgorithm(raw: unknown): TimeConfigSaveResult {
  const r = asRecord(raw);
  const name = str(r["name"] ?? r["draftName"]).trim();
  const slots = normalizeDraftSlots(r["slots"]);

  const errors: ValidationError[] = [];
  if (!name) {
    errors.push({
      field: "name",
      code: "MISSING_FIELD",
      message: "作息草稿必须有名称",
    });
  }
  errors.push(...validateTimeConfig(slots));
  if (errors.length > 0) {
    return { ok: false, errors, request: null };
  }
  return {
    ok: true,
    errors: [],
    request: {
      method: "POST",
      path: "/api/v1/time-configs",
      body: {
        name,
        slots: slots.map((slot) => ({
          weekday: slot.weekday,
          slot_no: slot.slot_no,
          label: slot.label,
          start_time: slot.start_time,
          end_time: slot.end_time,
        })),
      },
    },
  };
}

/** 绑定/解绑作息：`PATCH /api/v1/schedules/{id}`，null 表示显式不提供作息。 */
export function buildBindTimeConfigRequest(
  scheduleId: string,
  timeConfigId: string | null,
): WriteRequest {
  return {
    method: "PATCH",
    path: `/api/v1/schedules/${scheduleId}`,
    body: { time_config_id: timeConfigId },
  };
}

/** 解绑：只经用户显式动作调用，禁止在导入流程里静默触发。 */
export function buildUnbindTimeConfigRequest(scheduleId: string): WriteRequest {
  return buildBindTimeConfigRequest(scheduleId, null);
}
