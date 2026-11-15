// ADR-17 17.2 严格解码（U3.1 实现；唯一事实来源见 fixtures/ui-contract/decode-whitelist.json）。
//
// 规则：
// - 必填字段缺失 = missing_field；类型不符 = wrong_type；范围外 = out_of_range；枚举外 = bad_enum；
//   非对象行 = not_object；白名单外未知字段忽略（ADR-7 精神）。
// - **禁止静默纠错**：不补 ""/0/"draft"；非法行不进入 DomainData，失败清单必须可见。
// - 纯函数：不 import host/DOM/网络/时钟。

import type { Schedule, TimeConfig } from "../core/types";

export type EntityKind =
  | "users"
  | "schedules"
  | "entries"
  | "weeks"
  | "time_configs"
  | "time_slots"
  | "reflections"
  | "schedule_messages";

export type DecodeFailureCode =
  | "missing_field"
  | "wrong_type"
  | "out_of_range"
  | "bad_enum"
  | "not_object";

export interface DecodeFailure {
  path: string;
  code: DecodeFailureCode;
  expected: string;
  received: string;
}

export type Decoded<T> =
  | { ok: true; data: T; failures: DecodeFailure[] }
  | { ok: false; data: null; failures: DecodeFailure[] };

export interface RowsDecoded<T> {
  items: T[];
  failures: DecodeFailure[];
}

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: "user" | "admin";
  status: "active" | "disabled";
  avatar_text: string | null;
}

export interface ScheduleEntryRow {
  id: string;
  logical_entry_id: string;
  schedule_id: string;
  weekday: number;
  start_slot_no: number;
  end_slot_no: number;
  course_name: string;
  teacher: string | null;
  location: string | null;
  confidence: number | null;
  extras: Record<string, unknown> | null;
  schema_version?: number;
}

export interface WeekRow {
  entry_id: string;
  week_no: number;
  schema_version?: number;
}

export interface TimeSlotRow {
  id: string;
  config_id: string;
  weekday: number;
  slot_no: number;
  label: string;
  start_time: string;
  end_time: string;
  schema_version?: number;
}

export interface DiscussionRow {
  id: string;
  logical_entry_id: string;
  entry_date: string;
  current_entry_revision_id: string | null;
  link_status: "active" | "source_changed" | "detached";
}

export interface DomainData {
  currentUser: UserRow | null;
  users: UserRow[];
  schedules: Schedule[];
  entries: ScheduleEntryRow[];
  weeks: WeekRow[];
  configs: TimeConfig[];
  slots: TimeSlotRow[];
  discussions: DiscussionRow[];
  decodeFailures: DecodeFailure[];
}

type FieldType =
  | "string"
  | "integer"
  | "number"
  | "boolean01"
  | "enum"
  | "hhmm"
  | "date"
  | "jsonObject";

interface FieldSpec {
  type: FieldType;
  required?: boolean;
  nullable?: boolean;
  nonEmpty?: boolean;
  values?: readonly string[];
  min?: number;
  max?: number;
  gteField?: string;
  gtTimeField?: string;
  maxLength?: number;
}

interface EntitySpec {
  key?: readonly string[];
  fields: Record<string, FieldSpec>;
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 与 fixtures/ui-contract/decode-whitelist.json 逐字段一致（契约测试机械核对）。
 * 字段顺序即失败清单顺序，测试夹具依赖这一顺序。
 */
export const ENTITY_SPECS: Record<EntityKind, EntitySpec> = {
  users: {
    fields: {
      id: { type: "string", required: true, nonEmpty: true },
      username: { type: "string", required: true, nonEmpty: true },
      display_name: { type: "string", required: true, nonEmpty: true },
      role: { type: "enum", required: true, values: ["user", "admin"] },
      status: { type: "enum", required: true, values: ["active", "disabled"] },
      avatar_text: { type: "string", nullable: true },
    },
  },
  schedules: {
    fields: {
      id: { type: "string", required: true, nonEmpty: true },
      owner_id: { type: "string", required: true, nonEmpty: true },
      term_name: { type: "string", required: true, nonEmpty: true },
      term_start_date: { type: "date" },
      term_end_date: { type: "date" },
      total_weeks: { type: "integer", required: true, min: 1, max: 60 },
      // null = 显式无作息；字段缺失 = missing_field（二者不得混同）。
      time_config_id: { type: "string", required: true, nullable: true },
      status: { type: "enum", required: true, values: ["draft", "published", "archived"] },
      is_current: { type: "boolean01" },
      version: { type: "integer", min: 1 },
      published_at: { type: "string", nullable: true },
      created_at: { type: "string" },
      updated_at: { type: "string" },
      schema_version: { type: "integer", min: 1 },
    },
  },
  entries: {
    fields: {
      id: { type: "string", required: true, nonEmpty: true },
      logical_entry_id: { type: "string", required: true, nonEmpty: true },
      schedule_id: { type: "string", required: true, nonEmpty: true },
      weekday: { type: "integer", required: true, min: 1, max: 7 },
      start_slot_no: { type: "integer", required: true, min: 1, max: 30 },
      end_slot_no: {
        type: "integer",
        required: true,
        min: 1,
        max: 30,
        gteField: "start_slot_no",
      },
      course_name: { type: "string", required: true, nonEmpty: true },
      teacher: { type: "string", nullable: true },
      location: { type: "string", nullable: true },
      confidence: { type: "number", nullable: true, min: 0, max: 1 },
      extras: { type: "jsonObject", nullable: true },
      created_at: { type: "string" },
      updated_at: { type: "string" },
      schema_version: { type: "integer", min: 1 },
    },
  },
  weeks: {
    key: ["entry_id", "week_no"],
    fields: {
      entry_id: { type: "string", required: true, nonEmpty: true },
      week_no: { type: "integer", required: true, min: 1, max: 60 },
      schema_version: { type: "integer", min: 1 },
    },
  },
  time_configs: {
    fields: {
      id: { type: "string", required: true, nonEmpty: true },
      user_id: { type: "string", required: true, nonEmpty: true },
      name: { type: "string", required: true, nonEmpty: true },
      version: { type: "integer", required: true, min: 1 },
      created_at: { type: "string" },
      schema_version: { type: "integer", min: 1 },
    },
  },
  time_slots: {
    fields: {
      id: { type: "string", required: true, nonEmpty: true },
      config_id: { type: "string", required: true, nonEmpty: true },
      weekday: { type: "integer", required: true, min: 1, max: 7 },
      slot_no: { type: "integer", required: true, min: 1, max: 30 },
      label: { type: "string", required: true, nonEmpty: true },
      start_time: { type: "hhmm", required: true },
      end_time: { type: "hhmm", required: true, gtTimeField: "start_time" },
      schema_version: { type: "integer", min: 1 },
    },
  },
  reflections: {
    fields: {
      id: { type: "string", required: true, nonEmpty: true },
      author_id: { type: "string", required: true, nonEmpty: true },
      logical_entry_id: { type: "string", required: true, nonEmpty: true },
      entry_date: { type: "date", required: true },
      schedule_id_at_creation: { type: "string", required: true, nonEmpty: true },
      source_entry_revision_id: { type: "string", required: true, nonEmpty: true },
      current_entry_revision_id: { type: "string", nullable: true },
      entry_snapshot: { type: "jsonObject", required: true },
      link_status: {
        type: "enum",
        required: true,
        values: ["active", "source_changed", "detached"],
      },
      content: { type: "string", required: true, nonEmpty: true, maxLength: 2000 },
      created_at: { type: "string" },
      updated_at: { type: "string" },
      deleted_at: { type: "string", nullable: true },
      schema_version: { type: "integer", min: 1 },
    },
  },
  schedule_messages: {
    fields: {
      id: { type: "string", required: true, nonEmpty: true },
      schedule_id: { type: "string", required: true, nonEmpty: true },
      logical_entry_id: { type: "string", required: true, nonEmpty: true },
      entry_date: { type: "date", required: true },
      author_id: { type: "string", required: true, nonEmpty: true },
      target_type: { type: "enum", required: true, values: ["entry", "reflection", "message"] },
      target_reflection_id: { type: "string", nullable: true },
      parent_message_id: { type: "string", nullable: true },
      root_message_id: { type: "string", nullable: true },
      depth: { type: "integer", min: 0 },
      target_snapshot: { type: "jsonObject", nullable: true },
      link_status: {
        type: "enum",
        required: true,
        values: ["active", "source_changed", "detached"],
      },
      content: { type: "string", required: true, nonEmpty: true, maxLength: 500 },
      created_at: { type: "string" },
      deleted_at: { type: "string", nullable: true },
      deleted_by: { type: "string", nullable: true },
      schema_version: { type: "integer", min: 1 },
    },
  },
};

/** 诊断用纯文本：转义 + 截断；只进日志/测试输出，禁止拼进 HTML/ARIA。 */
export function safeDisplay(value: unknown): string {
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else if (value === undefined) {
    text = "<missing>";
  } else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
  return escaped.length > 120 ? `${escaped.slice(0, 119)}…` : escaped;
}

function describeField(field: FieldSpec, includeNull = false): string {
  let base: string;
  switch (field.type) {
    case "integer":
      base =
        field.min !== undefined && field.max !== undefined
          ? `integer ${field.min}..${field.max}`
          : "integer";
      break;
    case "number":
      base =
        field.min !== undefined && field.max !== undefined
          ? `number ${field.min}..${field.max}`
          : "number";
      break;
    case "string":
      base = field.nonEmpty ? "非空字符串" : "string";
      break;
    case "enum":
      base = `enum(${(field.values ?? []).join(",")})`;
      break;
    case "boolean01":
      base = "boolean(0/1)";
      break;
    case "hhmm":
      base = "HH:mm";
      break;
    case "date":
      base = "YYYY-MM-DD";
      break;
    case "jsonObject":
      base = "json object";
      break;
  }
  if (includeNull && field.nullable && field.type !== "enum" && field.type !== "boolean01") {
    return `${base}|null`;
  }
  return base;
}

type CheckResult =
  | { ok: true; value: unknown }
  | { ok: false; code: DecodeFailureCode };

function checkField(value: unknown, field: FieldSpec): CheckResult {
  if (value === null) {
    return field.nullable ? { ok: true, value: null } : { ok: false, code: "wrong_type" };
  }
  switch (field.type) {
    case "string": {
      if (typeof value !== "string") return { ok: false, code: "wrong_type" };
      if (field.nonEmpty && value.length === 0) return { ok: false, code: "missing_field" };
      if (field.maxLength !== undefined && value.length > field.maxLength) {
        return { ok: false, code: "out_of_range" };
      }
      return { ok: true, value };
    }
    case "integer": {
      if (typeof value !== "number" || !Number.isInteger(value)) {
        return { ok: false, code: "wrong_type" };
      }
      if (field.min !== undefined && value < field.min) return { ok: false, code: "out_of_range" };
      if (field.max !== undefined && value > field.max) return { ok: false, code: "out_of_range" };
      return { ok: true, value };
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { ok: false, code: "wrong_type" };
      }
      if (field.min !== undefined && value < field.min) return { ok: false, code: "out_of_range" };
      if (field.max !== undefined && value > field.max) return { ok: false, code: "out_of_range" };
      return { ok: true, value };
    }
    case "boolean01": {
      if (value === 0 || value === 1) return { ok: true, value: value === 1 };
      if (typeof value === "boolean") return { ok: true, value };
      return { ok: false, code: "wrong_type" };
    }
    case "enum": {
      if (typeof value !== "string") return { ok: false, code: "wrong_type" };
      return (field.values ?? []).includes(value)
        ? { ok: true, value }
        : { ok: false, code: "bad_enum" };
    }
    case "hhmm":
      return typeof value === "string" && HHMM_RE.test(value)
        ? { ok: true, value }
        : { ok: false, code: "wrong_type" };
    case "date":
      return typeof value === "string" && DATE_RE.test(value)
        ? { ok: true, value }
        : { ok: false, code: "wrong_type" };
    case "jsonObject": {
      if (typeof value === "string") {
        try {
          const parsed: unknown = JSON.parse(value);
          if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
            return { ok: false, code: "wrong_type" };
          }
          return { ok: true, value: parsed };
        } catch {
          return { ok: false, code: "wrong_type" };
        }
      }
      if (typeof value !== "object" || Array.isArray(value)) {
        return { ok: false, code: "wrong_type" };
      }
      return { ok: true, value };
    }
  }
}

function timeToMinutes(value: string): number {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
}

function convert(kind: EntityKind, out: Record<string, unknown>): unknown {
  switch (kind) {
    case "users":
      return {
        id: out.id as string,
        username: out.username as string,
        display_name: out.display_name as string,
        role: out.role as UserRow["role"],
        status: out.status as UserRow["status"],
        avatar_text: (out.avatar_text ?? null) as string | null,
      } as UserRow;
    case "schedules":
      return {
        ...out,
        is_current: out.is_current ?? false,
        time_config_id: out.time_config_id ?? null,
      } as unknown as Schedule;
    case "entries":
      return {
        ...out,
        teacher: (out.teacher ?? null) as string | null,
        location: (out.location ?? null) as string | null,
        confidence: (out.confidence ?? null) as number | null,
        extras: (out.extras ?? null) as Record<string, unknown> | null,
      } as ScheduleEntryRow;
    case "weeks":
      return out as unknown as WeekRow;
    case "time_configs":
      return out as unknown as TimeConfig;
    case "time_slots":
      return out as unknown as TimeSlotRow;
    case "reflections":
    case "schedule_messages":
      return {
        id: out.id as string,
        logical_entry_id: out.logical_entry_id as string,
        entry_date: out.entry_date as string,
        current_entry_revision_id: (out.current_entry_revision_id ?? null) as string | null,
        link_status: out.link_status as DiscussionRow["link_status"],
      } as DiscussionRow;
  }
}

/** 集合解码：有效行继续产出，无效行只留失败清单（17.2 规则 3）。 */
export function decodeRows<T>(kind: EntityKind, rows: readonly unknown[]): RowsDecoded<T> {
  const spec = ENTITY_SPECS[kind];
  if (!spec) throw new Error(`UNKNOWN_ENTITY_KIND: ${String(kind)}`);

  const items: T[] = [];
  const failures: DecodeFailure[] = [];

  rows.forEach((raw, index) => {
    const base = `${kind}[${index}]`;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      failures.push({
        path: base,
        code: "not_object",
        expected: "object",
        received: safeDisplay(raw),
      });
      return;
    }
    const obj = raw as Record<string, unknown>;
    const rowFailures: DecodeFailure[] = [];
    const out: Record<string, unknown> = {};

    for (const [name, field] of Object.entries(spec.fields)) {
      const path = `${base}.${name}`;
      const present = Object.prototype.hasOwnProperty.call(obj, name);
      if (!present) {
        if (field.required) {
          rowFailures.push({
            path,
            code: "missing_field",
            expected: describeField(field, true),
            received: "<missing>",
          });
        }
        continue;
      }
      const checked = checkField(obj[name], field);
      if (!checked.ok) {
        rowFailures.push({
          path,
          code: checked.code,
          expected: describeField(field),
          received: safeDisplay(obj[name]),
        });
      } else {
        out[name] = checked.value;
      }
    }

    // 跨字段约束（白名单 gteField / gtTimeField）。
    for (const [name, field] of Object.entries(spec.fields)) {
      if (field.gteField && typeof out[name] === "number" && typeof out[field.gteField] === "number") {
        if ((out[name] as number) < (out[field.gteField] as number)) {
          rowFailures.push({
            path: `${base}.${name}`,
            code: "out_of_range",
            expected: describeField(field),
            received: safeDisplay(obj[name]),
          });
        }
      }
      if (field.gtTimeField && typeof out[name] === "string" && typeof out[field.gtTimeField] === "string") {
        if (timeToMinutes(out[name] as string) <= timeToMinutes(out[field.gtTimeField] as string)) {
          rowFailures.push({
            path: `${base}.${name}`,
            code: "out_of_range",
            expected: describeField(field),
            received: safeDisplay(obj[name]),
          });
        }
      }
    }

    if (rowFailures.length > 0) {
      failures.push(...rowFailures);
      return;
    }
    items.push(convert(kind, out) as T);
  });

  return { items, failures };
}

function decodeOne<T>(kind: EntityKind, raw: unknown): Decoded<T> {
  const result = decodeRows<T>(kind, [raw]);
  if (result.items.length === 1) {
    return { ok: true, data: result.items[0], failures: [] };
  }
  return { ok: false, data: null, failures: result.failures };
}

export function decodeSchedule(raw: unknown): Decoded<Schedule> {
  return decodeOne<Schedule>("schedules", raw);
}

export function decodeEntry(raw: unknown): Decoded<ScheduleEntryRow> {
  return decodeOne<ScheduleEntryRow>("entries", raw);
}

export function decodeTimeSlot(raw: unknown): Decoded<TimeSlotRow> {
  return decodeOne<TimeSlotRow>("time_slots", raw);
}

export function decodeUser(raw: unknown): Decoded<UserRow> {
  return decodeOne<UserRow>("users", raw);
}

export function decodeTimeConfig(raw: unknown): Decoded<TimeConfig> {
  return decodeOne<TimeConfig>("time_configs", raw);
}
