// 课表视图插件 —— pure core 数据类型（§8.1：可 JSON 序列化，无宿主依赖）。
// 字段命名与内核表结构一致（snake_case），算法/纯函数内部参数使用 camelCase。

export type ValidationErrorCode =
  | "MISSING_FIELD"
  | "TYPE_ERROR"
  | "INVALID_FORMAT"
  | "OUT_OF_RANGE"
  | "CONSTRAINT_VIOLATION"
  | "PERMISSION_DENIED"
  | "NOT_FOUND"
  | "SCHEDULE_VERSION_CONFLICT";

export interface ValidationError {
  field: string;
  code: ValidationErrorCode;
  message: string;
}

/** time_slots 行；编辑态可暂缺 id/config_id（服务器保存时重发 id）。 */
export interface TimeSlot {
  id?: string;
  config_id?: string;
  weekday: number;
  slot_no: number;
  label: string;
  start_time: string;
  end_time: string;
  schema_version?: number;
}

/** 仅参与校验/换算的节次输入（可缺全部元数据）。 */
export type TimeSlotInput = Pick<TimeSlot, "weekday" | "slot_no" | "label" | "start_time" | "end_time">;

export interface TimeConfig {
  id: string;
  user_id: string;
  name: string;
  version: number;
  created_at?: string;
  schema_version?: number;
}

export type ScheduleStatus = "draft" | "published" | "archived";

export interface Schedule {
  id: string;
  owner_id: string;
  term_name: string;
  term_start_date: string;
  term_end_date: string;
  total_weeks: number;
  /** null = 未提供作息，课表只按节次比对。 */
  time_config_id: string | null;
  status: ScheduleStatus;
  is_current: boolean;
  version: number;
  published_at?: string | null;
  created_at?: string;
  updated_at?: string;
  schema_version?: number;
}

/** schedule_entries 当前修订。 */
export interface ScheduleEntry {
  id: string;
  logical_entry_id: string;
  schedule_id: string;
  weekday: number;
  start_slot_no: number;
  end_slot_no: number;
  course_name: string;
  teacher?: string | null;
  location?: string | null;
  confidence?: number | null;
  /**
   * 可选扩展字段：导入插件写入的 JSON 对象，内核不解释（ADR-7 只增不改）。
   * 数据库列为 TEXT；归一化时解析为对象，缺失或非法为 null。
   */
  extras?: Record<string, unknown> | null;
  weeks?: number[];
  created_at?: string;
  updated_at?: string;
  schema_version?: number;
}

/** schedule_entry_weeks 行。 */
export interface ScheduleEntryWeek {
  entry_id: string;
  week_no: number;
  schema_version?: number;
}

/** 条目 + 教学周（查询/视图 ViewModel 的基本单位）。 */
export interface EntryWithWeeks extends ScheduleEntry {
  weeks: number[];
}

/** 新建/修改条目的请求体形状（服务器 parse_entry_input）。 */
export interface EntryInput {
  weekday: number;
  start_slot_no: number;
  end_slot_no: number;
  course_name: string;
  teacher?: string | null;
  location?: string | null;
  confidence?: number | null;
  weeks: number[];
}

/** 讨论记录的最小投影（感想与留言同规则，§6.2）。 */
export interface DiscussionRef {
  id: string;
  logical_entry_id: string;
  entry_date: string;
  current_entry_revision_id?: string | null;
  link_status?: string;
}

export interface UserRef {
  id: string;
  username?: string;
  display_name?: string;
  role?: string;
  status?: string;
}

export function cloneEntryWithWeeks(e: EntryWithWeeks): EntryWithWeeks {
  return { ...e, weeks: [...e.weeks] };
}
