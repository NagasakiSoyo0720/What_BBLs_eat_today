// 呈现几何（纯函数）：轴选择、纵向范围、密度阈值与课程块位置。
// 规则：不写死时间边界；两种刻度不混用；空间不足先隐字，不由块内文字反向决定高度。
import type { DomainData } from "../decoder";
import type { Axis } from "./state";
import { blocksOf, type CourseBlock, type ParticipantColumn } from "./select";

/** 带宽达到该值才显示块内课程名（D-77，起始阈值，真机复核后可调）。 */
export const BAND_TEXT_MIN_PX = 48;

export interface AxisModel {
  axis: Axis;
  startMinute: number;
  endMinute: number;
  maxSlot: number;
}

export interface Rect {
  top: number;
  height: number;
  left: number;
  width: number;
}

export interface PlacedBlock {
  block: CourseBlock;
  rect: Rect;
  lane: number;
  laneCount: number;
}

export function densityFor(bandWidthPx: number): "full" | "compact" {
  return bandWidthPx >= BAND_TEXT_MIN_PX ? "full" : "compact";
}

export function bandWidthPx(dayAreaWidthPx: number, bandCount: number): number {
  if (bandCount <= 0) return 0;
  return Math.max(0, dayAreaWidthPx) / 7 / bandCount;
}

/**
 * 轴选择：所有参与者都有有效作息与节次 → 分钟轴；
 * 任一参与者缺作息或缺 slots → 整页节次轴。
 */
export function buildAxis(domain: DomainData, columns: ReadonlyArray<ParticipantColumn>): AxisModel {
  const usable = columns.filter((c) => c.available);
  const allMinutes = usable.length > 0 && usable.every((c) => c.axis === "minutes");
  let startMinute = Number.POSITIVE_INFINITY;
  let endMinute = Number.NEGATIVE_INFINITY;
  let maxSlot = 0;

  for (const column of usable) {
    const schedule = domain.schedules.find((s) => s.id === column.scheduleId);
    if (!schedule) continue;
    for (const block of blocksOf(domain, schedule)) {
      maxSlot = Math.max(maxSlot, block.endSlotNo);
    }
    if (!schedule.time_config_id) continue;
    for (const slot of domain.slots) {
      if (slot.config_id !== schedule.time_config_id) continue;
      const start = toMinutes(slot.start_time);
      const end = toMinutes(slot.end_time);
      if (start === null || end === null) continue;
      startMinute = Math.min(startMinute, start);
      endMinute = Math.max(endMinute, end);
    }
  }

  const minutesValid = allMinutes && Number.isFinite(startMinute) && Number.isFinite(endMinute) && endMinute > startMinute;
  return {
    axis: minutesValid ? "minutes" : "slots",
    startMinute: minutesValid ? startMinute : 0,
    endMinute: minutesValid ? endMinute : 0,
    maxSlot: Math.max(1, maxSlot),
  };
}

function toMinutes(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h > 23 || min > 59) return null;
  return h * 60 + min;
}

function verticalOf(block: CourseBlock, axis: AxisModel): { top: number; height: number } {
  if (axis.axis === "minutes") {
    const start = block.startMinute;
    const end = block.endMinute;
    const span = axis.endMinute - axis.startMinute;
    if (start === null || end === null || span <= 0) return { top: 0, height: 0 };
    const top = ((start - axis.startMinute) / span) * 100;
    const height = Math.max(0.4, ((end - start) / span) * 100);
    return { top, height };
  }
  const rows = axis.maxSlot;
  const top = ((block.startSlotNo - 1) / rows) * 100;
  const height = (Math.max(1, block.endSlotNo - block.startSlotNo + 1) / rows) * 100;
  return { top, height };
}

interface LaneItem {
  block: CourseBlock;
  lane: number;
}

/**
 * 同一人同一天的重叠课程在该人带内水平错开，不静默合并。
 * 不重叠的课程占满整条带宽。
 */
export function layoutDay(blocks: ReadonlyArray<CourseBlock>, axis: AxisModel): PlacedBlock[] {
  const sorted = [...blocks].sort(
    (a, b) => a.startSlotNo - b.startSlotNo || a.endSlotNo - b.endSlotNo,
  );
  const placed: PlacedBlock[] = [];
  let cluster: LaneItem[] = [];
  let clusterEnd = -1;
  let laneEnds: number[] = [];

  const flush = (): void => {
    const laneCount = laneEnds.length;
    for (const item of cluster) {
      const vertical = verticalOf(item.block, axis);
      placed.push({
        block: item.block,
        rect: {
          top: vertical.top,
          height: vertical.height,
          left: (item.lane / laneCount) * 100,
          width: (1 / laneCount) * 100,
        },
        lane: item.lane,
        laneCount,
      });
    }
    cluster = [];
    laneEnds = [];
    clusterEnd = -1;
  };

  for (const block of sorted) {
    if (clusterEnd !== -1 && block.startSlotNo > clusterEnd) flush();
    let lane = laneEnds.findIndex((end) => end < block.startSlotNo);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(block.endSlotNo);
    } else {
      laneEnds[lane] = block.endSlotNo;
    }
    cluster.push({ block, lane });
    clusterEnd = Math.max(clusterEnd, block.endSlotNo);
  }
  if (cluster.length > 0) flush();
  return placed;
}

export interface DayLayout {
  weekday: number;
  bands: Array<{ column: ParticipantColumn; blocks: PlacedBlock[] }>;
}

/** 7 天 × N 带：每天按参与者顺序分带，序号 Y 固定在第 Y 带。 */
export function layoutWeek(
  domain: DomainData,
  columns: ReadonlyArray<ParticipantColumn>,
  weekNo: number,
  axis: AxisModel,
): DayLayout[] {
  const days: DayLayout[] = [];
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    const bands = columns.map((column) => {
      if (!column.available) return { column, blocks: [] };
      const schedule = domain.schedules.find((s) => s.id === column.scheduleId);
      if (!schedule) return { column, blocks: [] };
      const blocks = blocksOf(domain, schedule).filter(
        (b) => b.weekday === weekday && (b.weeks.length === 0 || b.weeks.includes(weekNo)),
      );
      return { column, blocks: layoutDay(blocks, axis) };
    });
    days.push({ weekday, bands });
  }
  return days;
}
