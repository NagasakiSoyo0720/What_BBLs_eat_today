// 比对插件的纯数据类型（§8.1）：输入输出均可 JSON 序列化，与
// fixtures/compare/*.json 的 input/expected 契约一一对应（compare:v1）。
//
// 时间一律为「自 00:00 起的分钟整数」，区间为半开 [start, end)。

/** 节次定义（来自某用户自己的时间配置，weekday 1..=7）。 */
export interface CompareSlot {
  weekday: number;
  slot_no: number;
  label?: string;
  /** "HH:mm" */
  start_time: string;
  /** "HH:mm" */
  end_time: string;
}

/** 课程条目（已按教学周展开为 weeks 数组；换算用 start/end_slot_no）。 */
export interface CompareEntry {
  id: string;
  weekday: number;
  start_slot_no: number;
  end_slot_no: number;
  course_name: string;
  teacher?: string | null;
  location?: string | null;
  weeks: number[];
}

/** 比对参与者。has_published_schedule=false 表示「无数据」，绝不当作空闲。 */
export interface CompareParticipant {
  user_id: string;
  display_name?: string;
  has_published_schedule: boolean;
  slots: CompareSlot[];
  entries: CompareEntry[];
}

export interface CompareWindow {
  start_minute: number;
  end_minute: number;
}

/** 比对模式：minutes = 按真实分钟（默认）；slots = 只按节次（缺作息时降级）。 */
export type CompareMode = "minutes" | "slots";

/** compare:v1 输入（黄金夹具 input 字段同构）。 */
export interface CompareInput {
  /** 缺省 minutes；slots 模式下 window/min_free_minutes 的单位都是「节」。 */
  mode?: CompareMode;
  week_no: number;
  window: CompareWindow;
  min_free_minutes: number;
  participants: CompareParticipant[];
}

/** 分钟粒度半开区间 [start, end)，source_entry_ids 供回溯原始课程项。 */
export interface MinuteInterval {
  start: number;
  end: number;
  source_entry_ids: string[];
}

/** 两两冲突明细（每对只报一次，user_a 为 id 字典序较小者）。 */
export interface PairwiseConflict {
  user_a: string;
  user_b: string;
  start: number;
  end: number;
  source_entry_ids_a: string[];
  source_entry_ids_b: string[];
}

export type SegmentKind = "ALL_FREE" | "PARTIAL_BUSY" | "ALL_BUSY";

/** 共享时间轴的一段：区间内忙碌人群恒定。 */
export interface TimelineSegment {
  start: number;
  end: number;
  kind: SegmentKind;
  busy_user_ids: string[];
}

/** compare:v1 输出（黄金夹具 expected 字段同构）。 */
export interface CompareResult {
  no_data_user_ids: string[];
  busy_by_user: Record<string, MinuteInterval[]>;
  pairwise_conflicts: PairwiseConflict[];
  common_busy: MinuteInterval[];
  common_free: MinuteInterval[];
  timeline_segments: TimelineSegment[];
}

/** 内部形态：保持输入顺序的 (user_id, 已合并忙碌区间) 列表。 */
export type BusyByUser = Array<[string, MinuteInterval[]]>;
