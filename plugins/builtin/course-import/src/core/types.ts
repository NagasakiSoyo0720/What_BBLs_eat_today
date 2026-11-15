// PDF 导入插件 —— pure core 数据类型（§8.1）。
// 本目录禁止 DOM / 主机 API / 网络 / 时间源 / 随机源；全部输入输出为可序列化纯数据。

/** 上传限制（§6.3 第 1 步）：≤20MB、≤50 页。 */
export const PDF_LIMITS = Object.freeze({
  maxBytes: 20 * 1024 * 1024,
  maxPages: 50,
});

/** 摘录自文件本身、供纯函数校验的元数据（字节只留在壳内，不进入 core）。 */
export interface PdfMeta {
  fileName: string;
  /** 浏览器/系统报告的 MIME（可能为空串）。 */
  mimeType: string;
  byteLength: number;
  /** 文件头前若干字节的 ASCII 解码（用于确认 %PDF 签名）。 */
  signature: string;
  /** 尚未打开 PDF 时为 null。 */
  pageCount: number | null;
  encrypted: boolean;
}

/** 校验严重级：error 阻止继续；warning 提示但可继续。 */
export type Severity = "error" | "warning" | "info";

export interface ValidationIssue {
  code: string;
  field?: string;
  severity: Severity;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  issues: ValidationIssue[];
  limits: { maxBytes: number; maxPages: number };
}

export interface TextLayerInfo {
  hasTextLayer: boolean;
  totalChars: number;
  emptyPageCount: number;
  pageCount: number;
}

/** 规范化结果：rawText 原样保留原文（§6.3 第 3 步）。 */
export interface NormalizedText {
  rawText: string;
  text: string;
  lines: string[];
  removedEmptyLines: number;
}

/** 时间配置中的单个节次（§4.2 time_slots 的纯数据投影）。 */
export interface TimeSlotLike {
  weekday: number;
  slot_no: number;
  start_time: string;
  end_time: string;
  label?: string;
}

/** 单行/单块的启发式映射结果。 */
export interface FieldRow {
  lineNo: number;
  rawText: string;
  weekday: number | null;
  startSlotNo: number | null;
  endSlotNo: number | null;
  courseName: string;
  teacher: string | null;
  location: string | null;
  weeks: number[];
  weeksSpecified: boolean;
  /** 0..1，启发式得分；不是“正确概率”的统计承诺。 */
  confidence: number;
  lowConfidenceFields: string[];
  warnings: string[];
  /**
   * 抓取到的可选字段（课程属性）。
   * 键是字段类型，值是原文；空串表示「保留字段框但值已清空」。
   * 这些字段只在本机草稿里使用，是否上传由字段开关决定。
   */
  extras?: Record<string, string>;
}

/** 未能映射为课程的行；必须原样展示给用户（§6.3 第 5 步、验收 11.6）。 */
export interface UnmappedLine {
  lineNo: number;
  rawText: string;
  reason: string;
}

export interface MapResult {
  rows: FieldRow[];
  unmapped: UnmappedLine[];
}

/** 草稿条目：逐条可编辑/新增/删除（§6.3 第 6 步）。 */
export interface DraftEntry {
  id: string;
  weekday: number | null;
  startSlotNo: number | null;
  endSlotNo: number | null;
  courseName: string;
  teacher: string | null;
  location: string | null;
  weeks: number[];
  confidence: number;
  lowConfidenceFields: string[];
  rawText: string;
  source: "parsed" | "manual";
  /** 个人课程重叠且用户明确保留后置 true（§6.3 第 6 步）。 */
  conflict: boolean;
  /** 可选字段（同 FieldRow.extras）；空串代表空框，是否上传由字段开关决定。 */
  extras?: Record<string, string>;
}

export interface DraftState {
  entries: DraftEntry[];
  seq: number;
}

export type QualityCode =
  | "NO_ENTRIES"
  | "UNKNOWN_WEEKDAY"
  | "UNKNOWN_SLOT"
  | "INVALID_SLOT_RANGE"
  | "MISSING_WEEKS"
  | "WEEK_OUT_OF_RANGE"
  | "MISSING_COURSE"
  | "LOW_CONFIDENCE_FIELD"
  | "DUPLICATE"
  | "OVERLAP"
  | "UNMAPPED_LINE";

export interface QualityIssue {
  code: QualityCode;
  severity: Severity;
  message: string;
  entryIds: string[];
  fields?: string[];
  lineRefs?: number[];
}

export interface QualityReport {
  issues: QualityIssue[];
  /** 无 error 级问题即可提交；重叠另需用户显式确认。 */
  canConfirm: boolean;
  blockers: string[];
  duplicateGroups: string[][];
  overlapPairs: Array<{ a: string; b: string }>;
  lowConfidenceEntryIds: string[];
  unmapped: UnmappedLine[];
}

/** 发布目标绑定（学期 + 时间配置 + 可选既有草稿）。 */
export interface ScheduleBinding {
  scheduleId: string | null;
  ownerId: string | null;
  termName: string;
  termStartDate: string;
  termEndDate: string;
  totalWeeks: number;
  timeConfigId: string | null;
}

export interface PublishEntry {
  weekday: number | null;
  start_slot_no: number | null;
  end_slot_no: number | null;
  course_name: string;
  teacher: string | null;
  location: string | null;
  confidence: number;
  weeks: number[];
  /**
   * 复核态：个人课程重叠且用户已确认保留。`review_` 前缀表示**不持久化**，
   * 接收端只用于复核提示，服务器不存该字段（§6.3 第 6 条）。
   */
  review_conflict: boolean;
  /** 可选扩展字段的 JSON 文本；null/缺省表示不上传。 */
  extras?: string | null;
}

/** 传给 `schedule-view:publish:v1` / `schedule-view:impact:v1` 的输入契约。 */
export interface PublishInput {
  source: "course-import";
  schedule_id: string | null;
  base_version: number | null;
  schedule: {
    owner_id: string | null;
    term_name: string;
    term_start_date: string;
    term_end_date: string;
    total_weeks: number;
    /** null = 未提供作息，只按节次比对。 */
    time_config_id: string | null;
  };
  entries: PublishEntry[];
}

export interface AlgorithmOutcome {
  ok: boolean;
  blockers: string[];
  warnings: string[];
  raw: unknown;
  /** true 表示算法缺失/主机能力不可用，调用方应转手工录入（§8.3）。 */
  unavailable?: boolean;
  version?: number;
  archivedScheduleId?: string;
}
