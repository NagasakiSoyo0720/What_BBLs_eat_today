// 讨论领域数据类型（§6.5）：与服务器行结构一一对应（snake_case）。
// 本文件无副作用，可被 pure core 与壳共同引用。

export type LinkStatus = "active" | "source_changed" | "detached";
export type TargetType = "entry" | "reflection" | "message";
export type Role = "user" | "admin";

/** schedules 行（只取讨论所需字段）。 */
export interface ScheduleRow {
  id: string;
  owner_id: string;
  term_name?: string;
  term_start_date?: string;
  status?: string;
}

/** schedule_entries 行（当前修订）。 */
export interface EntryRow {
  id: string;
  logical_entry_id: string;
  schedule_id: string;
  weekday: number;
  start_slot_no: number;
  end_slot_no: number;
  course_name: string;
  teacher?: string | null;
  location?: string | null;
}

/** reflections 行。 */
export interface ReflectionRow {
  id: string;
  author_id: string;
  logical_entry_id: string;
  entry_date: string;
  schedule_id_at_creation?: string;
  source_entry_revision_id?: string;
  current_entry_revision_id?: string | null;
  /** 创建时日程条目快照（JSON 文本） */
  entry_snapshot?: string | null;
  link_status: LinkStatus;
  content: string;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
}

/** schedule_messages 行。 */
export interface MessageRow {
  id: string;
  schedule_id: string;
  logical_entry_id: string;
  entry_date: string;
  author_id: string;
  target_type: TargetType;
  target_reflection_id?: string | null;
  parent_message_id?: string | null;
  root_message_id?: string | null;
  depth?: number;
  /** 目标（感想）快照（JSON 文本） */
  target_snapshot?: string | null;
  link_status?: LinkStatus;
  content: string;
  created_at: string;
  deleted_at?: string | null;
  deleted_by?: string | null;
}

/** users 行（只取显示所需字段）。 */
export interface UserRow {
  id: string;
  username?: string;
  display_name?: string;
  role?: string;
  avatar_text?: string | null;
}

/** 当前会话用户（session.current 的输出子集）。 */
export interface SessionRow {
  id: string;
  username?: string;
  display_name?: string;
  role?: string;
}

/** 一次课程发生实例的定位键（§6.5：感想/留言均锚定此三元组）。 */
export interface InstanceKey {
  scheduleId: string;
  logicalEntryId: string;
  entryDate: string;
}
