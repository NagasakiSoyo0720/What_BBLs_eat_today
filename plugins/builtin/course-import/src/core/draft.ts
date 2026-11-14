// 第六步：草稿模型（§6.3）。逐条可编辑/新增/删除；纯函数返回新状态。
import type { DraftEntry, DraftState, FieldRow } from "./types";

function toEntry(row: FieldRow, id: string): DraftEntry {
  return {
    id,
    weekday: row.weekday,
    startSlotNo: row.startSlotNo,
    endSlotNo: row.endSlotNo,
    courseName: row.courseName,
    teacher: row.teacher,
    location: row.location,
    weeks: [...row.weeks],
    confidence: row.confidence,
    lowConfidenceFields: [...row.lowConfidenceFields],
    rawText: row.rawText,
    extras: row.extras ? { ...row.extras } : undefined,
    source: "parsed",
    conflict: false,
  };
}

export function createDraft(rows: FieldRow[], startSeq = 1): DraftState {
  let seq = startSeq;
  const entries = rows.map((row) => toEntry(row, `e${seq++}`));
  return { entries, seq };
}

/** 新增空白手工条目：不预填任何课程内容，避免伪造。 */
export function addEntry(draft: DraftState): DraftState {
  const id = `e${draft.seq}`;
  const entry: DraftEntry = {
    id,
    weekday: 1,
    startSlotNo: 1,
    endSlotNo: 1,
    courseName: "",
    teacher: null,
    location: null,
    weeks: [],
    confidence: 1,
    lowConfidenceFields: [],
    rawText: "",
    source: "manual",
    conflict: false,
  };
  return { entries: [...draft.entries, entry], seq: draft.seq + 1 };
}

export type DraftPatch = Partial<
  Pick<
    DraftEntry,
    | "weekday"
    | "startSlotNo"
    | "endSlotNo"
    | "courseName"
    | "teacher"
    | "location"
    | "weeks"
    | "lowConfidenceFields"
    | "conflict"
    | "rawText"
    | "extras"
  >
>;

export function updateEntry(draft: DraftState, id: string, patch: DraftPatch): DraftState {
  return {
    entries: draft.entries.map((entry) =>
      entry.id === id
        ? {
            ...entry,
            ...patch,
            weeks: patch.weeks ? [...patch.weeks] : entry.weeks,
            lowConfidenceFields: patch.lowConfidenceFields
              ? [...patch.lowConfidenceFields]
              : entry.lowConfidenceFields,
          }
        : entry,
    ),
    seq: draft.seq,
  };
}

export function removeEntry(draft: DraftState, id: string): DraftState {
  return { entries: draft.entries.filter((entry) => entry.id !== id), seq: draft.seq };
}

/** 根据重叠对设置冲突标记；传入空数组会清除全部冲突标记。 */
export function markConflicts(
  entries: DraftEntry[],
  pairs: Array<{ a: string; b: string }>,
): DraftEntry[] {
  const ids = new Set<string>();
  for (const pair of pairs) {
    ids.add(pair.a);
    ids.add(pair.b);
  }
  return entries.map((entry) => ({ ...entry, conflict: ids.has(entry.id) }));
}

/** 周次显示：连续区间压缩为 1-8,10-16。 */
export function formatWeeks(weeks: number[]): string {
  const sorted = Array.from(new Set(weeks)).sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  const parts: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i <= sorted.length; i += 1) {
    const current = sorted[i];
    if (i < sorted.length && current === prev + 1) {
      prev = current;
      continue;
    }
    parts.push(start === prev ? String(start) : `${start}-${prev}`);
    if (i < sorted.length) {
      start = current;
      prev = current;
    }
  }
  return parts.join(",");
}

/**
 * 草稿“周次”输入解析：兼容 1-16 / 1-16周 / 1,3,5 / 单周 / 双周。
 * 超范围周次保留并由质量检测提示；不静默夹紧数据。
 */
export function parseWeeksInput(text: string, totalWeeks?: number): number[] {
  let source = text.trim();
  if (source.length === 0) return [];

  const parity = /单周|双周|\(\s*(单|双)\s*\)/.exec(source);
  const parityMode = parity
    ? parity[0] === "双周" || parity[1] === "双"
      ? "even"
      : "odd"
    : null;

  source = source.replace(/周/g, " ");

  const weeks = new Set<number>();
  const rangeRe = /(\d{1,2})\s*[-~—–至到]\s*(\d{1,2})/g;
  let match: RegExpExecArray | null = rangeRe.exec(source);
  while (match) {
    const start = Number(match[1]);
    const end = Number(match[2]);
    for (let w = start; w <= end; w += 1) weeks.add(w);
    match = rangeRe.exec(source);
  }
  source = source.replace(rangeRe, " ");

  const numberRe = /\d{1,2}/g;
  match = numberRe.exec(source);
  while (match) {
    weeks.add(Number(match[0]));
    match = numberRe.exec(source);
  }

  let values = Array.from(weeks)
    .filter((w) => Number.isInteger(w) && w >= 1 && w <= 30)
    .sort((a, b) => a - b);

  if (values.length === 0 && parityMode && totalWeeks && totalWeeks > 0) {
    values = [];
    for (let w = 1; w <= totalWeeks; w += 1) values.push(w);
  }

  if (parityMode === "odd") values = values.filter((w) => w % 2 === 1);
  if (parityMode === "even") values = values.filter((w) => w % 2 === 0);

  return values;
}
