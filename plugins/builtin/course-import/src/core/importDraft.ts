// 统一导入产物（SPEC-3.2 §6.3 / ADR-14）：`ImportDraft { courses, timeConfig, issues, sourceEvidence }`。
//
// 这是本插件对外的唯一权威形状：教务导出、网页抓取、PDF、粘贴、手工录入五条来源
// 都先归一到这里，再进入复核与分步保存。课程与作息是两份**互不依赖**的草稿：
// 作息识别失败只追加 `kind="timeConfig"` 的问题，不清空 `courses`，也不阻断课程复核。
//
// 纯函数：不碰 DOM / 主机 API / 文件系统 / 时钟；所有来源证据只在本机流转。

import { createDraft } from "./draft";
import { rowsFromGrid } from "./grid";
import { gridFromHtml } from "./htmlTable";
import type { PasteIssue } from "./paste";
import type { DraftEntry, FieldRow, TimeSlotLike, UnmappedLine } from "./types";

export type ImportSourceKind = "xlsx" | "csv" | "paste" | "web" | "pdf" | "manual";

export type ImportIssueKind = "course" | "timeConfig";

/** 复核问题：课程问题与作息问题分别标注，互不吞并。 */
export interface ImportIssue {
  kind: ImportIssueKind;
  code: string;
  message: string;
  /** true = 只影响复核提示，不阻断发布（如低置信度）。 */
  reviewOnly: boolean;
  lineNo?: number;
}

/** 来源证据：页码/区域/表格标识/可见文本片段；仅本机复核，不进发布数据。 */
export interface SourceEvidence {
  kind: "table" | "page" | "region" | "text";
  ref: string;
  excerpt: string;
  localOnly: true;
}

/** 作息草稿：字段语义与 time_configs/time_slots 对齐，不进入 extras、不形成第二权威。 */
export interface TimeConfigDraft {
  name: string;
  slots: TimeSlotLike[];
}

export interface ImportDraft {
  courses: DraftEntry[];
  timeConfig: TimeConfigDraft | null;
  issues: ImportIssue[];
  sourceEvidence: SourceEvidence[];
}

const EXCERPT_LIMIT = 200;

function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT_LIMIT ? `${flat.slice(0, EXCERPT_LIMIT)}…` : flat;
}

export function emptyImportDraft(): ImportDraft {
  return { courses: [], timeConfig: null, issues: [], sourceEvidence: [] };
}

export function evidence(
  kind: SourceEvidence["kind"],
  ref: string,
  text: string,
): SourceEvidence {
  return { kind, ref, excerpt: excerpt(text), localOnly: true };
}

/** 未映射行 → 课程问题（必须原样可见，不得静默丢弃）。 */
export function courseIssuesFromUnmapped(unmapped: readonly UnmappedLine[]): ImportIssue[] {
  return unmapped.map((line) => ({
    kind: "course",
    code: "UNMAPPED_LINE",
    message: `第 ${line.lineNo} 行未能识别：${line.reason}`,
    reviewOnly: true,
    lineNo: line.lineNo,
  }));
}

export function issuesFromGrid(issues: readonly PasteIssue[]): ImportIssue[] {
  return issues.map((issue) => ({
    kind: "course",
    code: "GRID_PARSE",
    message: issue.message,
    reviewOnly: true,
    lineNo: issue.lineNo,
  }));
}

/** 五条来源共用：字段行 → 课程草稿。 */
export function importDraftFromRows(
  rows: readonly FieldRow[],
  options: {
    issues?: readonly ImportIssue[];
    evidence?: readonly SourceEvidence[];
    seqStart?: number;
  } = {},
): ImportDraft {
  const draft = createDraft([...rows], options.seqStart ?? 1);
  return {
    courses: draft.entries,
    timeConfig: null,
    issues: [...(options.issues ?? [])],
    sourceEvidence: [...(options.evidence ?? [])],
  };
}

/** 表格网格来源（xlsx / csv / tsv / txt / 教务整表复制）。 */
export function importDraftFromGrid(
  grid: readonly (readonly string[])[],
  totalWeeks = 0,
  evidenceRef = "grid",
): ImportDraft {
  const result = rowsFromGrid(grid, totalWeeks);
  return importDraftFromRows(result.rows, {
    issues: issuesFromGrid(result.issues),
    evidence: [evidence("table", evidenceRef, grid.flat().join(" "))],
  });
}

export interface WebCaptureLike {
  content: string;
  pageText?: string;
  heads?: readonly string[];
  pageUrl?: string;
}

/**
 * 网页抓取直映射：抓取层产物（表格 HTML + 周边可见文本 + 标题）直接进草稿，
 * 没有"复制 → 再粘贴"二次中转。不执行脚本、不读 cookie/隐藏输入。
 */
export function importDraftFromWeb(capture: WebCaptureLike, totalWeeks = 0): ImportDraft {
  const grid = gridFromHtml(capture.content);
  const merged = importDraftFromGrid(grid, totalWeeks, capture.pageUrl ?? "capture");
  const evidenceList: SourceEvidence[] = [
    evidence("table", capture.pageUrl ?? "capture", capture.content),
  ];
  if (capture.pageText) {
    evidenceList.push(evidence("text", capture.pageUrl ?? "capture", capture.pageText));
  }
  if (capture.heads && capture.heads.length > 0) {
    evidenceList.push(evidence("text", "heads", capture.heads.join(" / ")));
  }
  return { ...merged, sourceEvidence: [...merged.sourceEvidence, ...evidenceList] };
}

/** 挂载作息草稿（可来自手填 / 网页 / PDF 文本层 / 区域转录）。 */
export function withTimeConfig(
  draft: ImportDraft,
  timeConfig: TimeConfigDraft,
  issues: readonly ImportIssue[] = [],
): ImportDraft {
  return { ...draft, timeConfig, issues: [...draft.issues, ...issues] };
}

/**
 * 作息识别失败：保持 `timeConfig: null` 并追加作息问题，
 * **不触碰** `courses`——课程复核照常完成（ADR-14）。
 */
export function withTimeConfigFailure(
  draft: ImportDraft,
  code: string,
  message: string,
): ImportDraft {
  return {
    ...draft,
    timeConfig: null,
    issues: [
      ...draft.issues,
      { kind: "timeConfig", code, message, reviewOnly: true },
    ],
  };
}

export function addSourceEvidence(draft: ImportDraft, item: SourceEvidence): ImportDraft {
  return { ...draft, sourceEvidence: [...draft.sourceEvidence, item] };
}

/** 有课程且无阻断级课程问题即可进入复核/发布；作息缺失不阻断。 */
export function importDraftIsPublishable(draft: ImportDraft): boolean {
  if (draft.courses.length === 0) return false;
  return !draft.issues.some((issue) => issue.kind === "course" && !issue.reviewOnly);
}

export interface ImportDraftSummary {
  courseCount: number;
  hasTimeConfig: boolean;
  timeSlotCount: number;
  courseIssueCount: number;
  timeConfigIssueCount: number;
  evidenceCount: number;
}

export function summarizeImportDraft(draft: ImportDraft): ImportDraftSummary {
  return {
    courseCount: draft.courses.length,
    hasTimeConfig: draft.timeConfig !== null,
    timeSlotCount: draft.timeConfig?.slots.length ?? 0,
    courseIssueCount: draft.issues.filter((i) => i.kind === "course").length,
    timeConfigIssueCount: draft.issues.filter((i) => i.kind === "timeConfig").length,
    evidenceCount: draft.sourceEvidence.length,
  };
}
