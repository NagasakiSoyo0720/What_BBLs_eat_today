// 感想域纯函数（§6.5）：草稿校验、状态徽章、快照对比、唯一感想选取。
// 所有输入为纯数据；不做 IO，不取当前时间。

import type { EntryRow, LinkStatus, ReflectionRow } from "./types";

/** 感想正文长度上限（1~2000 纯文本，保留换行）。 */
export const REFLECTION_CONTENT_MAX = 2000;
/** 留言正文长度上限（1~500 纯文本，禁 HTML）。 */
export const MESSAGE_CONTENT_MAX = 500;
/** 软删除留言的正文占位（§6.5）。 */
export const DELETED_MESSAGE_TEXT = "该留言已删除";
/** 原感想被删除后，回复线程的目标提示（§6.5）。 */
export const DELETED_REFLECTION_NOTE_TEXT = "原感想已删除";

export interface DraftValidation {
  ok: boolean;
  length: number;
  message: string | null;
}

/** 按 Unicode 码点计数（与服务器 chars().count() 对齐）。 */
export function countChars(text: string): number {
  return Array.from(text).length;
}

/** 1..max 纯文本校验；返回可直接展示的中文提示。 */
export function validateDraft(text: string, max: number): DraftValidation {
  const length = countChars(text);
  if (length < 1) {
    return { ok: false, length, message: `内容不能为空（1~${max} 字）` };
  }
  if (length > max) {
    return { ok: false, length, message: `内容最多 ${max} 字，当前 ${length} 字` };
  }
  return { ok: true, length, message: null };
}

export function validateReflectionDraft(text: string): DraftValidation {
  return validateDraft(text, REFLECTION_CONTENT_MAX);
}

export function validateMessageDraft(text: string): DraftValidation {
  return validateDraft(text, MESSAGE_CONTENT_MAX);
}

export type BadgeTone = "success" | "warning" | "danger";

export interface StatusBadge {
  status: LinkStatus;
  label: string;
  tone: BadgeTone;
  hint: string;
  action: string | null;
}

/**
 * 来源状态徽章数据（ACTIVE / SOURCE_CHANGED / DETACHED）。
 * 状态来自服务器判定，本函数只做展示映射，不推断。
 */
export function reflectionStatusBadge(status: LinkStatus): StatusBadge {
  switch (status) {
    case "active":
      return {
        status,
        label: "当前有效",
        tone: "success",
        hint: "课程条目未变更，感想仍锚定本次课程。",
        action: null,
      };
    case "source_changed":
      return {
        status,
        label: "来源已变更",
        tone: "warning",
        hint: "课程信息在课表修订中发生变化，感想保留，不自动改写内容。",
        action: "重新关联",
      };
    case "detached":
      return {
        status,
        label: "已脱离",
        tone: "danger",
        hint: "原课程发生实例在新修订中不再成立，感想不会被自动转移。",
        action: "重新关联",
      };
  }
}

export interface SnapshotChange {
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface SnapshotComparison {
  /** entry_snapshot 是否可解析 */
  available: boolean;
  /** 当前修订中找不到条目 */
  currentMissing: boolean;
  changes: SnapshotChange[];
}

const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

export function formatWeekday(weekday: number | null | undefined): string {
  if (typeof weekday !== "number" || weekday < 1 || weekday > 7) return "—";
  return WEEKDAY_LABELS[weekday - 1];
}

function formatSlot(slot: number | null | undefined): string {
  if (typeof slot !== "number" || slot <= 0) return "—";
  return `第${slot}节`;
}

function formatField(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (field === "weekday") return formatWeekday(Number(value));
  if (field === "start_slot_no" || field === "end_slot_no") return formatSlot(Number(value));
  return String(value);
}

const COMPARE_FIELDS: Array<[string, string]> = [
  ["course_name", "课程名"],
  ["teacher", "教师"],
  ["location", "地点"],
  ["weekday", "星期"],
  ["start_slot_no", "开始节次"],
  ["end_slot_no", "结束节次"],
];

function parseSnapshot(text: string | null | undefined): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 快照对比（§6.5：SOURCE_CHANGED / DETACHED 时展示创建时与当前修订的差异）。
 * 只比较展示相关字段；当前条目缺失时 currentMissing=true。
 */
export function compareSnapshots(
  entrySnapshot: string | null | undefined,
  current: EntryRow | null | undefined,
): SnapshotComparison {
  const before = parseSnapshot(entrySnapshot);
  if (before === null) {
    return { available: false, currentMissing: current === null || current === undefined, changes: [] };
  }
  if (!current) {
    return { available: true, currentMissing: true, changes: [] };
  }
  const after = current as unknown as Record<string, unknown>;
  const changes: SnapshotChange[] = [];
  for (const [field, label] of COMPARE_FIELDS) {
    const b = formatField(field, before[field]);
    const a = formatField(field, after[field]);
    if (b !== a) changes.push({ field, label, before: b, after: a });
  }
  return { available: true, currentMissing: false, changes };
}

/** 条目标题："周三 第1-2节 · 高等数学"。 */
export function formatEntryLabel(entry: EntryRow | null | undefined): string {
  if (!entry) return "—";
  const weekday = formatWeekday(entry.weekday);
  const slots =
    entry.start_slot_no === entry.end_slot_no
      ? formatSlot(entry.start_slot_no)
      : `第${entry.start_slot_no}-${entry.end_slot_no}节`;
  return `${weekday} ${slots} · ${entry.course_name}`;
}

/** 感想是否仍存活（未软删除）。 */
export function isReflectionAlive(reflection: ReflectionRow | null | undefined): boolean {
  return !!reflection && !reflection.deleted_at;
}

/**
 * 所有者对当前实例的唯一未删除感想（重复提交即更新，§4.3 不变量 2）。
 * 多条异常数据时取 updated_at 最新、id 最大者，保证确定性。
 */
export function pickOwnerReflection(
  reflections: ReflectionRow[],
  ownerId: string,
): ReflectionRow | null {
  let picked: ReflectionRow | null = null;
  for (const row of reflections) {
    if (row.author_id !== ownerId || row.deleted_at) continue;
    if (picked === null) {
      picked = row;
      continue;
    }
    if (row.updated_at > picked.updated_at) picked = row;
    else if (row.updated_at === picked.updated_at && row.id > picked.id) picked = row;
  }
  return picked;
}

/** 所有者最近一条感想（含已软删除），用于"原感想已删除"判定。 */
export function pickLatestOwnerReflection(
  reflections: ReflectionRow[],
  ownerId: string,
): ReflectionRow | null {
  let picked: ReflectionRow | null = null;
  for (const row of reflections) {
    if (row.author_id !== ownerId) continue;
    if (picked === null) {
      picked = row;
      continue;
    }
    if (row.updated_at > picked.updated_at) picked = row;
    else if (row.updated_at === picked.updated_at && row.id > picked.id) picked = row;
  }
  return picked;
}
