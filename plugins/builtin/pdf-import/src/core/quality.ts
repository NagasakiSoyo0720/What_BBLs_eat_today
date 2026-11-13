// 第五步：质量检测（§6.3）。全部问题列出，重复项阻止确认，重叠项警告。
import type {
  DraftEntry,
  QualityIssue,
  QualityReport,
  TimeSlotLike,
  UnmappedLine,
} from "./types";
import { weekdayLabel } from "./fields";

export interface QualityInput {
  unmapped?: UnmappedLine[];
  knownSlots?: TimeSlotLike[];
  totalWeeks?: number;
}

function courseKey(entry: DraftEntry): string {
  return entry.courseName.trim().replace(/\s+/g, " ").toLowerCase();
}

function weeksKey(weeks: number[]): string {
  return Array.from(new Set(weeks)).sort((a, b) => a - b).join(",");
}

/** 精确重复键：同星期、同节次、同课程/教师/地点、同周次集合。 */
export function entryDuplicateKey(entry: DraftEntry): string {
  return [
    entry.weekday ?? "?",
    entry.startSlotNo ?? "?",
    entry.endSlotNo ?? "?",
    courseKey(entry),
    (entry.teacher ?? "").trim().toLowerCase(),
    (entry.location ?? "").trim().toLowerCase(),
    weeksKey(entry.weeks),
  ].join("|");
}

export function findDuplicateGroups(entries: DraftEntry[]): DraftEntry[][] {
  const byKey = new Map<string, DraftEntry[]>();
  for (const entry of entries) {
    const key = entryDuplicateKey(entry);
    const group = byKey.get(key);
    if (group) group.push(entry);
    else byKey.set(key, [entry]);
  }
  return Array.from(byKey.values()).filter((group) => group.length > 1);
}

/** 去重：每组保留第一条，其余移除；返回被移除条目供 UI 展示。 */
export function dedupe(entries: DraftEntry[]): {
  entries: DraftEntry[];
  removed: DraftEntry[];
} {
  const seen = new Set<string>();
  const kept: DraftEntry[] = [];
  const removed: DraftEntry[] = [];
  for (const entry of entries) {
    const key = entryDuplicateKey(entry);
    if (seen.has(key)) {
      removed.push(entry);
      continue;
    }
    seen.add(key);
    kept.push(entry);
  }
  return { entries: kept, removed };
}

function intersects(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

function sharedWeeks(a: number[], b: number[]): number[] {
  const set = new Set(b);
  return Array.from(new Set(a)).filter((w) => set.has(w)).sort((x, y) => x - y);
}

export interface OverlapPair {
  a: string;
  b: string;
  sharedWeeks: number[];
}

export function findOverlaps(entries: DraftEntry[]): OverlapPair[] {
  const pairs: OverlapPair[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i];
      const b = entries[j];
      if (a.weekday === null || b.weekday === null) continue;
      if (a.weekday !== b.weekday) continue;
      if (a.startSlotNo === null || a.endSlotNo === null || b.startSlotNo === null || b.endSlotNo === null) {
        continue;
      }
      // 精确重复单独归为 DUPLICATE，不重复报重叠。
      if (entryDuplicateKey(a) === entryDuplicateKey(b)) continue;
      if (!intersects(a.startSlotNo, a.endSlotNo, b.startSlotNo, b.endSlotNo)) continue;
      const shared = sharedWeeks(a.weeks, b.weeks);
      if (shared.length === 0) continue;
      pairs.push({ a: a.id, b: b.id, sharedWeeks: shared });
    }
  }
  return pairs;
}

function slotKnown(slots: TimeSlotLike[], weekday: number, slotNo: number): boolean {
  return slots.some((s) => s.weekday === weekday && s.slot_no === slotNo);
}

function missingConfigSlots(
  slots: TimeSlotLike[],
  entry: DraftEntry,
): number[] {
  if (entry.weekday === null || entry.startSlotNo === null || entry.endSlotNo === null) return [];
  const missing: number[] = [];
  for (let no = entry.startSlotNo; no <= entry.endSlotNo; no += 1) {
    if (!slotKnown(slots, entry.weekday, no)) missing.push(no);
  }
  return missing;
}

/**
 * 质量检测。canConfirm=false 表示有 error；重叠只产生 warning，
 * 由 UI 要求用户显式确认“保留并标记冲突”后才允许发布。
 */
export function qualityChecks(entries: DraftEntry[], input: QualityInput = {}): QualityReport {
  const issues: QualityIssue[] = [];
  const unmapped = input.unmapped ?? [];
  const knownSlots = input.knownSlots ?? [];
  const totalWeeks = input.totalWeeks ?? 0;

  if (entries.length === 0) {
    issues.push({
      code: "NO_ENTRIES",
      severity: "error",
      message: "草稿中没有任何课程条目；不会生成空课表。请校正映射或手工新增。",
      entryIds: [],
    });
  }

  for (const entry of entries) {
    if (entry.weekday === null || entry.weekday < 1 || entry.weekday > 7) {
      issues.push({
        code: "UNKNOWN_WEEKDAY",
        severity: "error",
        message: `${entry.courseName || "未命名课程"}：星期未知或无效。`,
        entryIds: [entry.id],
        fields: ["weekday"],
      });
    }

    if (entry.startSlotNo === null || entry.endSlotNo === null) {
      issues.push({
        code: "UNKNOWN_SLOT",
        severity: "error",
        message: `${entry.courseName || "未命名课程"}：缺少起止节次。`,
        entryIds: [entry.id],
        fields: ["slots"],
      });
    } else if (
      entry.startSlotNo < 1 ||
      entry.endSlotNo > 30 ||
      entry.startSlotNo > entry.endSlotNo
    ) {
      issues.push({
        code: "INVALID_SLOT_RANGE",
        severity: "error",
        message: `${entry.courseName || "未命名课程"}：节次区间 ${entry.startSlotNo}–${entry.endSlotNo} 无效。`,
        entryIds: [entry.id],
        fields: ["slots"],
      });
    } else if (knownSlots.length > 0) {
      const missing = missingConfigSlots(knownSlots, entry);
      if (missing.length > 0) {
        issues.push({
          code: "UNKNOWN_SLOT",
          severity: "warning",
          message: `${entry.courseName || "未命名课程"}：${weekdayLabel(entry.weekday)}的时间配置缺少第 ${missing.join(", ")} 节，无法映射真实时间。`,
          entryIds: [entry.id],
          fields: ["slots"],
        });
      }
    }

    if (entry.weeks.length === 0) {
      issues.push({
        code: "MISSING_WEEKS",
        severity: "error",
        message: `${entry.courseName || "未命名课程"}：缺少生效周次。`,
        entryIds: [entry.id],
        fields: ["weeks"],
      });
    } else if (totalWeeks > 0) {
      const outOfRange = entry.weeks.filter((w) => w > totalWeeks || w < 1);
      if (outOfRange.length > 0) {
        issues.push({
          code: "WEEK_OUT_OF_RANGE",
          severity: "warning",
          message: `${entry.courseName || "未命名课程"}：周次 ${outOfRange.join(", ")} 超出学期总周数 ${totalWeeks}。`,
          entryIds: [entry.id],
          fields: ["weeks"],
        });
      }
    }

    if (entry.courseName.trim().length === 0) {
      issues.push({
        code: "MISSING_COURSE",
        severity: "error",
        message: "存在条目缺少课程名。",
        entryIds: [entry.id],
        fields: ["courseName"],
      });
    }

    if (entry.lowConfidenceFields.length > 0 || entry.confidence < 0.8) {
      const fields =
        entry.lowConfidenceFields.length > 0 ? entry.lowConfidenceFields : ["row"];
      issues.push({
        code: "LOW_CONFIDENCE_FIELD",
        severity: "warning",
        message: `${entry.courseName || "未命名课程"}：低置信度字段（${fields.join("、")}），请人工核对。`,
        entryIds: [entry.id],
        fields,
      });
    }
  }

  const duplicateGroups = findDuplicateGroups(entries).map((group) => group.map((e) => e.id));
  for (const group of duplicateGroups) {
    const first = entries.find((e) => e.id === group[0]);
    issues.push({
      code: "DUPLICATE",
      severity: "error",
      message: `存在完全重复的课程条目（${first ? first.courseName || "未命名课程" : "条目"}，共 ${group.length} 条）；请去重后再发布。`,
      entryIds: group,
    });
  }

  const overlapPairs = findOverlaps(entries);
  for (const pair of overlapPairs) {
    const a = entries.find((e) => e.id === pair.a);
    const b = entries.find((e) => e.id === pair.b);
    if (!a || !b) continue;
    issues.push({
      code: "OVERLAP",
      severity: "warning",
      message: `${a.courseName || "未命名课程"} 与 ${b.courseName || "未命名课程"} 在${weekdayLabel(a.weekday)}第 ${a.startSlotNo}–${a.endSlotNo} 节重叠（共同周次 ${pair.sharedWeeks.join(",")}）。确认保留后将标记为冲突。`,
      entryIds: [pair.a, pair.b],
    });
  }

  for (const line of unmapped) {
    issues.push({
      code: "UNMAPPED_LINE",
      severity: "warning",
      message: `第 ${line.lineNo} 行未映射：${line.reason}。原文：${line.rawText}`,
      entryIds: [],
      lineRefs: [line.lineNo],
    });
  }

  const blockers = issues.filter((i) => i.severity === "error").map((i) => i.message);
  const lowConfidenceEntryIds = Array.from(
    new Set(
      entries
        .filter((e) => e.lowConfidenceFields.length > 0 || e.confidence < 0.8)
        .map((e) => e.id),
    ),
  );

  return {
    issues,
    canConfirm: blockers.length === 0,
    blockers,
    duplicateGroups,
    overlapPairs: overlapPairs.map((p) => ({ a: p.a, b: p.b })),
    lowConfidenceEntryIds,
    unmapped,
  };
}
