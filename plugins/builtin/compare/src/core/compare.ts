// 比对五函数与整条流水线（§6.4，compare:v1）。
// 纯函数：无 DOM、无 host、无 fetch、无 Date.now、无 Math.random。
// 与 core/src/compare.rs 对齐；fixtures/compare/*.json 为共同契约。
//
// 无数据规则（ADR-MAIN-8）：has_published_schedule=false 的参与者不进入计算，
// 只记入 no_data_user_ids，UI 标「无数据」，绝不当作空闲。
// 有课表但当天/本周无课 = 忙碌区间为空 = 真实空闲。
//
// 注意：本模块按「单日分钟窗口」计算，调用方需先按 weekday 过滤条目
// （见 assemble.ts#scopeToWeekday）。零参与者时 common_free 覆盖整窗，
// 展示层必须用 data 参与者数量守护，不得把它解释为「空闲」。

import {
  busyUnion,
  clipToWindow,
  complement,
  intersectIntervalSets,
  mergeIntervals,
  normalizeIntervals,
  toMinuteIntervals,
  toSlotIntervals,
} from "./intervals";
import type {
  BusyByUser,
  CompareInput,
  CompareResult,
  MinuteInterval,
  PairwiseConflict,
  SegmentKind,
  TimelineSegment,
} from "./types";

/**
 * 两两冲突：对每对参与者求正时长交集 max(a.start,b.start) < min(a.end,b.end)。
 * 输入为已合并忙碌区间；无数据参与者不在输入中。
 * 每对只报一次，user_a 取 id 字典序较小者；输出按 (user_a,user_b,start,end) 排序。
 */
export function findPairwiseConflicts(busyByUser: BusyByUser): PairwiseConflict[] {
  const out: PairwiseConflict[] = [];
  for (let i = 0; i < busyByUser.length; i += 1) {
    for (let j = i + 1; j < busyByUser.length; j += 1) {
      const [userA, a] = busyByUser[i][0] <= busyByUser[j][0] ? busyByUser[i] : busyByUser[j];
      const [userB, b] = busyByUser[i][0] <= busyByUser[j][0] ? busyByUser[j] : busyByUser[i];
      const na = mergeIntervals(a);
      const nb = mergeIntervals(b);
      for (const x of na) {
        for (const y of nb) {
          const start = Math.max(x.start, y.start);
          const end = Math.min(x.end, y.end);
          if (end > start) {
            out.push({
              user_a: userA,
              user_b: userB,
              start,
              end,
              source_entry_ids_a: [...x.source_entry_ids],
              source_entry_ids_b: [...y.source_entry_ids],
            });
          }
        }
      }
    }
  }
  out.sort((p, q) => {
    if (p.user_a !== q.user_a) return p.user_a < q.user_a ? -1 : 1;
    if (p.user_b !== q.user_b) return p.user_b < q.user_b ? -1 : 1;
    if (p.start !== q.start) return p.start - q.start;
    return p.end - q.end;
  });
  return out;
}

/** 全员忙碌交集，裁剪到窗口；source_entry_ids 置空；空输入或非法窗口返回空。 */
export function findCommonBusy(
  busyByUser: BusyByUser,
  windowStart: number,
  windowEnd: number,
): MinuteInterval[] {
  if (windowStart >= windowEnd || busyByUser.length === 0) return [];
  let acc: MinuteInterval[] = [
    { start: windowStart, end: windowEnd, source_entry_ids: [] },
  ];
  for (const [, intervals] of busyByUser) {
    acc = intersectIntervalSets(acc, normalizeIntervals(intervals));
    if (acc.length === 0) break;
  }
  return acc;
}

/**
 * 共同空闲 = 窗口内全员忙碌并集的补集，过滤时长 < minFreeMinutes 的区间
 * （阈值 0 表示不过滤；边界相等保留）。
 */
export function findCommonFree(
  busyByUser: BusyByUser,
  windowStart: number,
  windowEnd: number,
  minFreeMinutes: number,
): MinuteInterval[] {
  if (windowStart >= windowEnd) return [];
  const union = busyUnion(busyByUser, windowStart, windowEnd);
  return complement(union, windowStart, windowEnd).filter(
    (iv) => iv.end - iv.start >= minFreeMinutes,
  );
}

/**
 * 以所有区间端点（裁剪到窗口后）切分共享时间轴，逐段分类：
 * 无人忙碌 → ALL_FREE；全体忙碌 → ALL_BUSY；其余 → PARTIAL_BUSY。
 * busy_user_ids 按 id 字典序排序，输出与输入顺序无关。
 */
export function buildTimelineSegments(
  busyByUser: BusyByUser,
  windowStart: number,
  windowEnd: number,
): TimelineSegment[] {
  if (windowStart >= windowEnd) return [];
  const points: number[] = [windowStart, windowEnd];
  const perUser = new Map<string, MinuteInterval[]>();
  for (const [user, intervals] of busyByUser) {
    const clipped = clipToWindow(normalizeIntervals(intervals), windowStart, windowEnd);
    for (const iv of clipped) {
      points.push(iv.start, iv.end);
    }
    perUser.set(user, clipped);
  }
  points.sort((a, b) => a - b);
  const uniquePoints = points.filter((p, i) => i === 0 || p !== points[i - 1]);
  const ids = Array.from(perUser.keys()).sort();
  const userCount = perUser.size;

  const out: TimelineSegment[] = [];
  for (let i = 0; i + 1 < uniquePoints.length; i += 1) {
    const start = uniquePoints[i];
    const end = uniquePoints[i + 1];
    if (end <= start) continue;
    const busy = ids.filter((id) =>
      (perUser.get(id) ?? []).some((iv) => iv.start <= start && end <= iv.end),
    );
    let kind: SegmentKind;
    if (busy.length === 0) kind = "ALL_FREE";
    else if (busy.length === userCount) kind = "ALL_BUSY";
    else kind = "PARTIAL_BUSY";
    out.push({ start, end, kind, busy_user_ids: busy });
  }
  return out;
}

/** 整条流水线：过滤 → 换算 → 合并 → 两两冲突 → 共同忙碌/空闲 → 时间轴分段。 */
export function compare(input: CompareInput): CompareResult {
  const participants = Array.isArray(input?.participants) ? input.participants : [];
  const weekNo = Number(input?.week_no);
  const window = input?.window ?? { start_minute: 0, end_minute: 0 };
  const windowStart = Number(window.start_minute);
  const windowEnd = Number(window.end_minute);
  const minFree = Number(input?.min_free_minutes ?? 0);
  // slots 模式：任一参与者没有作息时由调用方指定；所有人统一按节次区间算，
  // 禁止把「分钟」和「节次」混在一条轴上。
  const mode = input?.mode === "slots" ? "slots" : "minutes";

  const noDataUserIds: string[] = [];
  const busyByUser: BusyByUser = [];
  for (const p of participants) {
    if (!p.has_published_schedule) {
      noDataUserIds.push(p.user_id);
      continue;
    }
    const intervals =
      mode === "slots"
        ? toSlotIntervals(p.entries ?? [], weekNo)
        : toMinuteIntervals(p.entries ?? [], p.slots ?? [], weekNo);
    busyByUser.push([p.user_id, mergeIntervals(intervals)]);
  }

  const busyByUserRecord: Record<string, MinuteInterval[]> = {};
  for (const [user, intervals] of busyByUser) busyByUserRecord[user] = intervals;

  return {
    no_data_user_ids: noDataUserIds,
    busy_by_user: busyByUserRecord,
    pairwise_conflicts: findPairwiseConflicts(busyByUser),
    common_busy: findCommonBusy(busyByUser, windowStart, windowEnd),
    common_free: findCommonFree(busyByUser, windowStart, windowEnd, minFree),
    timeline_segments: buildTimelineSegments(busyByUser, windowStart, windowEnd),
  };
}
