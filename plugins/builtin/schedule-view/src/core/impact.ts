// 发布前影响分析 pure core（镜像 core/src/discussion.rs analyze_discussion_impact；
// §6.2 影响矩阵七行，ADR-MAIN-36）。永不自动转移；歧义映射必须阻断自动发布。

import { locateInstance, normalizeWeeks } from "./dates";
import type {
  DiscussionRef,
  EntryWithWeeks,
  ScheduleEntry,
  ScheduleEntryWeek,
  TimeSlot,
} from "./types";

export type LinkStatus = "active" | "source_changed" | "detached";

export type ImpactReason =
  | { kind: "no_change" }
  | { kind: "source_field_changed"; fields: string[] }
  | { kind: "clock_times_changed" }
  | { kind: "moved_to_other_date" }
  | { kind: "entry_deleted" }
  | { kind: "week_removed" }
  | { kind: "ambiguous_mapping" };

export interface ImpactItem {
  discussionId: string;
  oldLogicalEntryId: string;
  newLogicalEntryId: string | null;
  entryDate: string;
  resultingLinkStatus: LinkStatus;
  resultingCurrentRevisionId: string | null;
  reason: ImpactReason;
}

export interface ImpactAnalysisReport {
  unchanged: ImpactItem[];
  sourceChanged: ImpactItem[];
  detached: ImpactItem[];
  ambiguousMappings: ImpactItem[];
}

export interface EntryMappingCandidate {
  oldLogicalEntryId: string;
  newLogicalEntryId: string | null;
  /** 0..=1；同 logical_entry_id 直接映射为 1.0。 */
  confidence: number;
  /** 拆分/合并/相似度不确定：不做自动决定。 */
  ambiguous: boolean;
}

export interface ImpactPreviewInput {
  termStartDate: string;
  discussions: DiscussionRef[];
  oldEntries: ScheduleEntry[];
  oldWeeks: ScheduleEntryWeek[];
  newEntries: ScheduleEntry[];
  newWeeks: ScheduleEntryWeek[];
  oldTimeSlots: TimeSlot[];
  newTimeSlots: TimeSlot[];
  mappings: EntryMappingCandidate[];
}

export function blocksAutoPublish(report: ImpactAnalysisReport): boolean {
  return report.ambiguousMappings.length > 0;
}

function weeksOf(weeks: readonly ScheduleEntryWeek[], entryId: string): number[] {
  const out = [
    ...new Set(weeks.filter((w) => w.entry_id === entryId).map((w) => w.week_no)),
  ].sort((a, b) => a - b);
  return out;
}

function slotTimes(
  slots: readonly TimeSlot[],
  weekday: number,
  startSlotNo: number,
  endSlotNo: number,
): [string, string] | null {
  const start = slots.find((s) => s.weekday === weekday && s.slot_no === startSlotNo);
  const end = slots.find((s) => s.weekday === weekday && s.slot_no === endSlotNo);
  if (!start || !end) return null;
  return [start.start_time, end.end_time];
}

function fieldDiff(oldEntry: ScheduleEntry, newEntry: ScheduleEntry): string[] {
  const fields: string[] = [];
  if (oldEntry.course_name !== newEntry.course_name) fields.push("course_name");
  if ((oldEntry.teacher ?? null) !== (newEntry.teacher ?? null)) fields.push("teacher");
  if ((oldEntry.location ?? null) !== (newEntry.location ?? null)) fields.push("location");
  if (
    oldEntry.start_slot_no !== newEntry.start_slot_no ||
    oldEntry.end_slot_no !== newEntry.end_slot_no
  ) {
    fields.push("slot_no");
  }
  return fields;
}

/**
 * 逐条讨论记录判定影响（矩阵行 1–7）：
 * 1/2 字段（课程名/教师/地点/节次）变化 → sourceChanged；
 * 3 移动到其他日期 → detached；
 * 4 条目删除或目标周被移除 → detached（当前修订引用置空）；
 * 5 拆分/合并/映射不确定 → ambiguousMappings（阻断发布）；
 * 6 仅时间配置钟点变化 → sourceChanged；
 * 7 新增无关课程/未变化 → unchanged。
 */
export function analyzeImpactPreview(input: ImpactPreviewInput): ImpactAnalysisReport {
  const report: ImpactAnalysisReport = {
    unchanged: [],
    sourceChanged: [],
    detached: [],
    ambiguousMappings: [],
  };

  for (const discussion of input.discussions) {
    const oldEntry = input.oldEntries.find(
      (e) => e.logical_entry_id === discussion.logical_entry_id,
    );
    const base: ImpactItem = {
      discussionId: discussion.id,
      oldLogicalEntryId: discussion.logical_entry_id,
      newLogicalEntryId: null,
      entryDate: discussion.entry_date,
      resultingLinkStatus: "detached",
      resultingCurrentRevisionId: null,
      reason: { kind: "entry_deleted" },
    };
    if (!oldEntry) {
      report.detached.push(base);
      continue;
    }
    const instance = locateInstance(input.termStartDate, discussion.entry_date);

    const candidates = input.mappings.filter(
      (m) => m.oldLogicalEntryId === discussion.logical_entry_id,
    );
    const chosen = candidates.find(
      (c) => !c.ambiguous && c.newLogicalEntryId !== null,
    )?.newLogicalEntryId;
    const ambiguousCandidate = candidates.find((c) => c.ambiguous);

    if (chosen === undefined && ambiguousCandidate) {
      report.ambiguousMappings.push({
        ...base,
        newLogicalEntryId: ambiguousCandidate.newLogicalEntryId,
        reason: { kind: "ambiguous_mapping" },
      });
      continue;
    }
    if (chosen === undefined || chosen === null) {
      report.detached.push(base);
      continue;
    }
    const newEntry = input.newEntries.find((e) => e.logical_entry_id === chosen);
    if (!newEntry) {
      report.detached.push({ ...base, newLogicalEntryId: chosen });
      continue;
    }
    if (!instance) {
      report.ambiguousMappings.push({
        ...base,
        newLogicalEntryId: chosen,
        reason: { kind: "ambiguous_mapping" },
      });
      continue;
    }
    const newWeeks = weeksOf(input.newWeeks, newEntry.id);
    if (instance.weekday !== newEntry.weekday || !newWeeks.includes(instance.weekNo)) {
      report.detached.push({
        ...base,
        newLogicalEntryId: chosen,
        reason: {
          kind: instance.weekday !== newEntry.weekday ? "moved_to_other_date" : "week_removed",
        },
      });
      continue;
    }

    const diff = fieldDiff(oldEntry, newEntry);
    if (diff.length > 0) {
      report.sourceChanged.push({
        discussionId: discussion.id,
        oldLogicalEntryId: discussion.logical_entry_id,
        newLogicalEntryId: chosen,
        entryDate: discussion.entry_date,
        resultingLinkStatus: "source_changed",
        resultingCurrentRevisionId: newEntry.id,
        reason: { kind: "source_field_changed", fields: diff },
      });
      continue;
    }
    const oldClock = slotTimes(
      input.oldTimeSlots,
      oldEntry.weekday,
      oldEntry.start_slot_no,
      oldEntry.end_slot_no,
    );
    const newClock = slotTimes(
      input.newTimeSlots,
      newEntry.weekday,
      newEntry.start_slot_no,
      newEntry.end_slot_no,
    );
    if (JSON.stringify(oldClock) !== JSON.stringify(newClock)) {
      report.sourceChanged.push({
        discussionId: discussion.id,
        oldLogicalEntryId: discussion.logical_entry_id,
        newLogicalEntryId: chosen,
        entryDate: discussion.entry_date,
        resultingLinkStatus: "source_changed",
        resultingCurrentRevisionId: newEntry.id,
        reason: { kind: "clock_times_changed" },
      });
      continue;
    }
    report.unchanged.push({
      discussionId: discussion.id,
      oldLogicalEntryId: discussion.logical_entry_id,
      newLogicalEntryId: chosen,
      entryDate: discussion.entry_date,
      resultingLinkStatus: "active",
      resultingCurrentRevisionId: newEntry.id,
      reason: { kind: "no_change" },
    });
  }
  return report;
}

// ---------------------------------------------------------------------------
// 跨插件发布输入的基线对照（course-import 发布契约）
// ---------------------------------------------------------------------------

/** 外部发布方给出的条目（无跨版本逻辑身份，需经映射候选判定延续关系）。 */
export interface IncomingEntryLike {
  weekday: number;
  start_slot_no: number;
  end_slot_no: number;
  course_name: string;
  teacher?: string | null;
  location?: string | null;
  confidence?: number | null;
  weeks: readonly number[];
}

/** 发布前基线快照：当前已发布版本的条目、教学周、讨论与节次钟点。 */
export interface ImpactBaseSnapshot {
  termStartDate: string;
  entries: readonly ScheduleEntry[];
  weeks: readonly ScheduleEntryWeek[];
  discussions: readonly DiscussionRef[];
  slots: readonly TimeSlot[];
}

/** 外部条目在影响分析内部的确定性临时身份（不是服务器逻辑身份）。 */
export function incomingEntryId(index: number): string {
  return `incoming-${index}`;
}

/**
 * 用基线快照 + 外部草稿条目组装 analyzeImpactPreview 输入：
 * 外部条目不携带逻辑身份，故按其与基线条目的相似度提出映射候选
 * （同 core propose_entry_mappings）；歧义候选交给 analyzeImpactPreview
 * 归入 ambiguousMappings，从而阻断自动发布。
 */
export function buildImpactPreviewInput(
  base: ImpactBaseSnapshot,
  incoming: readonly IncomingEntryLike[],
  options: { draftScheduleId?: string | null; newSlots?: readonly TimeSlot[] } = {},
): ImpactPreviewInput {
  const draftScheduleId = options.draftScheduleId ?? "";
  const newEntries: ScheduleEntry[] = incoming.map((entry, index) => ({
    id: incomingEntryId(index),
    logical_entry_id: incomingEntryId(index),
    schedule_id: draftScheduleId,
    weekday: entry.weekday,
    start_slot_no: entry.start_slot_no,
    end_slot_no: entry.end_slot_no,
    course_name: entry.course_name,
    teacher: entry.teacher ?? null,
    location: entry.location ?? null,
    confidence: entry.confidence ?? null,
  }));
  const newWeeks: ScheduleEntryWeek[] = [];
  incoming.forEach((entry, index) => {
    const id = incomingEntryId(index);
    for (const weekNo of normalizeWeeks(entry.weeks)) {
      newWeeks.push({ entry_id: id, week_no: weekNo });
    }
  });
  return {
    termStartDate: base.termStartDate,
    discussions: [...base.discussions],
    oldEntries: [...base.entries],
    oldWeeks: [...base.weeks],
    newEntries,
    newWeeks,
    oldTimeSlots: [...base.slots],
    newTimeSlots: [...(options.newSlots ?? base.slots)],
    mappings: proposeContractMappings(base.entries, incoming),
  };
}

// ---------------------------------------------------------------------------
// 条目映射候选（镜像 core propose_entry_mappings；只做建议）
// ---------------------------------------------------------------------------

function charSet(text: string): string[] {
  return [...new Set([...text].filter((c) => !/\s/.test(c)))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
}

export function nameSimilarity(a: string, b: string): number {
  const sa = charSet(a);
  const sb = charSet(b);
  if (sa.length === 0 || sb.length === 0) return 0;
  const sbSet = new Set(sb);
  const inter = sa.filter((c) => sbSet.has(c)).length;
  const union = sa.length + sb.length - inter;
  return union === 0 ? 0 : inter / union;
}

/** 节次区间 IoU（闭区间，与 Rust slot_iou 一致）。 */
export function slotIou(o1: number, e1: number, o2: number, e2: number): number {
  const lo = Math.max(o1, o2);
  const hi = Math.min(e1, e2);
  const inter = Math.max(0, hi - lo + 1);
  const union = Math.max(0, Math.max(e1, e2) - Math.min(o1, o2) + 1);
  return union === 0 ? 0 : inter / union;
}

export function pairScore(o: ScheduleEntry, n: ScheduleEntry): number {
  const weekday = o.weekday === n.weekday ? 1 : 0;
  const slots = slotIou(o.start_slot_no, o.end_slot_no, n.start_slot_no, n.end_slot_no);
  const name = nameSimilarity(o.course_name, n.course_name);
  return 0.35 * weekday + 0.25 * slots + 0.4 * name;
}

export const CONFIDENT_SCORE = 0.6;
export const CONFIDENT_MARGIN = 0.15;
export const WEAK_SCORE = 0.35;

/**
 * 课表修订间条目映射候选：
 * 同 logical_entry_id 直接映射（1.0，非歧义）；其余按 weekday/节次重叠/名称相似度
 * 打分，高分且领先足够 → 单一非歧义；否则给出至多 top-2 并标 ambiguous；
 * 无 ≥0.35 证据不产出候选（视为未延续）。
 */
export function proposeEntryMappings(
  oldEntries: readonly ScheduleEntry[],
  newEntries: readonly ScheduleEntry[],
): EntryMappingCandidate[] {
  const consumedNew = new Set<string>();
  const out: EntryMappingCandidate[] = [];

  for (const oldEntry of oldEntries) {
    const match = newEntries.find(
      (n) =>
        n.logical_entry_id === oldEntry.logical_entry_id &&
        !consumedNew.has(n.logical_entry_id),
    );
    if (match) {
      consumedNew.add(match.logical_entry_id);
      out.push({
        oldLogicalEntryId: oldEntry.logical_entry_id,
        newLogicalEntryId: match.logical_entry_id,
        confidence: 1,
        ambiguous: false,
      });
    }
  }

  for (const oldEntry of oldEntries) {
    if (out.some((c) => c.oldLogicalEntryId === oldEntry.logical_entry_id)) continue;
    const scored = newEntries
      .filter((n) => !consumedNew.has(n.logical_entry_id))
      .map((n) => ({ score: pairScore(oldEntry, n), candidate: n }))
      .filter((x) => x.score >= WEAK_SCORE)
      .sort(
        (a, b) =>
          b.score - a.score ||
          (a.candidate.logical_entry_id < b.candidate.logical_entry_id ? -1 : 1),
      );
    if (scored.length === 0) continue;
    const best = scored[0];
    const second = scored[1]?.score ?? 0;
    const confident = best.score >= CONFIDENT_SCORE && best.score - second >= CONFIDENT_MARGIN;
    if (confident) {
      out.push({
        oldLogicalEntryId: oldEntry.logical_entry_id,
        newLogicalEntryId: best.candidate.logical_entry_id,
        confidence: best.score,
        ambiguous: false,
      });
    } else {
      for (const item of scored.slice(0, 2)) {
        out.push({
          oldLogicalEntryId: oldEntry.logical_entry_id,
          newLogicalEntryId: item.candidate.logical_entry_id,
          confidence: item.score,
          ambiguous: true,
        });
      }
    }
  }
  return out;
}

/**
 * 外部草稿（无逻辑身份）→ 基线条目的一对一映射候选。
 * 与 proposeEntryMappings 的差别：外部条目没有 logical_entry_id，无法靠身份直配，
 * 因此先按互相最优（mutual best）配对，再贪心消费剩余候选，保证一门基线课程
 * 最多延续到一门外部课程；同分竞争（拆分/合并/重复）才判为歧义。
 * 歧义条目只产出 ambiguous 候选——analyzeImpactPreview 见到非歧义候选会优先采用，
 * 因此这里不能同时给出两者。
 */
export function proposeContractMappings(
  oldEntries: readonly ScheduleEntry[],
  incoming: readonly IncomingEntryLike[],
): EntryMappingCandidate[] {
  const ids = incoming.map((_, index) => incomingEntryId(index));
  const newEntries: ScheduleEntry[] = incoming.map((entry, index) => ({
    id: ids[index],
    logical_entry_id: ids[index],
    schedule_id: "",
    weekday: entry.weekday,
    start_slot_no: entry.start_slot_no,
    end_slot_no: entry.end_slot_no,
    course_name: entry.course_name,
    teacher: entry.teacher ?? null,
    location: entry.location ?? null,
    confidence: entry.confidence ?? null,
  }));
  const scores: number[][] = oldEntries.map((oldEntry) =>
    newEntries.map((newEntry) => pairScore(oldEntry, newEntry)),
  );
  const bestNewForOld: number[] = scores.map((row) => {
    let best = -1;
    row.forEach((score, index) => {
      if (best === -1 || score > row[best]) best = index;
    });
    return best;
  });
  const bestOldForNew: number[] = newEntries.map((_, newIndex) => {
    let best = -1;
    oldEntries.forEach((_, oldIndex) => {
      if (best === -1 || scores[oldIndex][newIndex] > scores[best][newIndex]) best = oldIndex;
    });
    return best;
  });

  const matchedOld = new Map<number, number>();
  const consumedNew = new Set<number>();
  // 1) 互相最优：双方的第一选择都是对方 → 直接确认延续关系。
  oldEntries.forEach((_, oldIndex) => {
    const newIndex = bestNewForOld[oldIndex];
    if (newIndex < 0 || consumedNew.has(newIndex)) return;
    if (bestOldForNew[newIndex] !== oldIndex) return;
    if (scores[oldIndex][newIndex] < WEAK_SCORE) return;
    matchedOld.set(oldIndex, newIndex);
    consumedNew.add(newIndex);
  });
  // 2) 剩余基线条目按分数贪心取剩余候选；同分接近则歧义。
  const remaining = oldEntries
    .map((_, oldIndex) => oldIndex)
    .filter((oldIndex) => !matchedOld.has(oldIndex))
    .sort(
      (a, b) =>
        (scores[b][bestNewForOld[b]] ?? 0) - (scores[a][bestNewForOld[a]] ?? 0) || a - b,
    );
  for (const oldIndex of remaining) {
    const open = newEntries
      .map((_, newIndex) => newIndex)
      .filter((newIndex) => !consumedNew.has(newIndex))
      .map((newIndex) => ({ newIndex, score: scores[oldIndex][newIndex] }))
      .filter((item) => item.score >= WEAK_SCORE)
      .sort((a, b) => b.score - a.score || a.newIndex - b.newIndex);
    if (open.length === 0) continue;
    const best = open[0];
    const second = open[1];
    if (
      second &&
      best.score - second.score <= CONFIDENT_MARGIN &&
      second.score >= CONFIDENT_SCORE
    ) {
      continue; // 留待下方歧义判定
    }
    matchedOld.set(oldIndex, best.newIndex);
    consumedNew.add(best.newIndex);
  }

  const out: EntryMappingCandidate[] = [];
  oldEntries.forEach((oldEntry, oldIndex) => {
    const chosen = matchedOld.get(oldIndex);
    if (chosen === undefined) {
      const nearby = newEntries
        .map((_, newIndex) => ({ newIndex, score: scores[oldIndex][newIndex] }))
        .filter((item) => item.score >= WEAK_SCORE)
        .sort((a, b) => b.score - a.score || a.newIndex - b.newIndex);
      if (nearby.length === 0) return;
      for (const item of nearby.slice(0, 2)) {
        out.push({
          oldLogicalEntryId: oldEntry.logical_entry_id,
          newLogicalEntryId: ids[item.newIndex],
          confidence: item.score,
          ambiguous: true,
        });
      }
      return;
    }
    const topScore = scores[oldIndex][chosen];
    const rival = newEntries
      .map((_, newIndex) => ({ newIndex, score: scores[oldIndex][newIndex] }))
      .filter(
        (item) =>
          item.newIndex !== chosen &&
          !consumedNew.has(item.newIndex) &&
          item.score >= CONFIDENT_SCORE,
      )
      .sort((a, b) => b.score - a.score || a.newIndex - b.newIndex)[0];
    if (rival && topScore - rival.score <= CONFIDENT_MARGIN) {
      // 拆分/合并/重复：不自动决定延续关系。
      for (const item of [chosen, rival.newIndex]) {
        out.push({
          oldLogicalEntryId: oldEntry.logical_entry_id,
          newLogicalEntryId: ids[item],
          confidence: scores[oldIndex][item],
          ambiguous: true,
        });
      }
      return;
    }
    out.push({
      oldLogicalEntryId: oldEntry.logical_entry_id,
      newLogicalEntryId: ids[chosen],
      confidence: topScore,
      ambiguous: false,
    });
  });
  return out;
}

/** 影响明细计数（UI 摘要，不参与判定）。 */export interface ImpactCounts {
  unchanged: number;
  sourceChanged: number;
  detached: number;
  ambiguousMappings: number;
  total: number;
}

export function impactCounts(report: ImpactAnalysisReport): ImpactCounts {
  return {
    unchanged: report.unchanged.length,
    sourceChanged: report.sourceChanged.length,
    detached: report.detached.length,
    ambiguousMappings: report.ambiguousMappings.length,
    total:
      report.unchanged.length +
      report.sourceChanged.length +
      report.detached.length +
      report.ambiguousMappings.length,
  };
}

/** 影响原因的中文短描述（列表用）。 */
export function describeImpactReason(reason: ImpactReason): string {
  switch (reason.kind) {
    case "no_change":
      return "未变化";
    case "source_field_changed": {
      const map: Record<string, string> = {
        course_name: "课程名",
        teacher: "教师",
        location: "地点",
        slot_no: "节次",
      };
      return `课程字段变化：${reason.fields.map((f) => map[f] ?? f).join("、")}`;
    }
    case "clock_times_changed":
      return "作息钟点变化";
    case "moved_to_other_date":
      return "移动到其他日期";
    case "entry_deleted":
      return "课程已删除/无延续";
    case "week_removed":
      return "教学周被移除";
    case "ambiguous_mapping":
      return "映射不确定（拆分/合并）";
  }
}

/** 讨论记录转为带 weeks 的旧条目（便于 UI 关联标题）。 */
export function discussionEntryTitle(
  discussion: DiscussionRef,
  oldEntries: readonly EntryWithWeeks[],
): string {
  return (
    oldEntries.find((e) => e.logical_entry_id === discussion.logical_entry_id)?.course_name ??
    discussion.logical_entry_id
  );
}
