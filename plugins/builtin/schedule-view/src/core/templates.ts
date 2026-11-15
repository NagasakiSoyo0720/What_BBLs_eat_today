// 节次时间配置模板与编辑辅助 pure core（§6.2）。
// 模板只是数据；默认模板必须先由用户显式确认，壳层才可提交。

import type { TimeSlot, TimeSlotInput } from "./types";
import { parseHhmm } from "./time";

export const MIN_SLOTS_PER_DAY = 1;
export const MAX_SLOTS_PER_DAY = 30;

export interface TemplatePreset {
  id: string;
  name: string;
  description: string;
  weekdays: number[];
  slots: Array<Omit<TimeSlotInput, "weekday">>;
}

/** 默认作息：周一至周五，8 节，45 分钟/节，课间 10 分钟。 */
export const DEFAULT_TEMPLATE: TemplatePreset = {
  id: "default-weekday-45",
  name: "默认作息（周一至周五）",
  description: "周一至周五每天 8 节；每节 45 分钟，课间 10 分钟；周四下午不排课。",
  weekdays: [1, 2, 3, 4, 5],
  slots: [
    { slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
    { slot_no: 2, label: "第2节", start_time: "08:55", end_time: "09:40" },
    { slot_no: 3, label: "第3节", start_time: "10:00", end_time: "10:45" },
    { slot_no: 4, label: "第4节", start_time: "10:55", end_time: "11:40" },
    { slot_no: 5, label: "第5节", start_time: "14:00", end_time: "14:45" },
    { slot_no: 6, label: "第6节", start_time: "14:55", end_time: "15:40" },
    { slot_no: 7, label: "第7节", start_time: "16:00", end_time: "16:45" },
    { slot_no: 8, label: "第8节", start_time: "16:55", end_time: "17:40" },
  ],
};

/** 生成模板副本周（每次新对象，避免共享可变状态）。 */
export function buildDefaultTemplate(preset: TemplatePreset = DEFAULT_TEMPLATE): TimeSlot[] {
  const out: TimeSlot[] = [];
  for (const weekday of preset.weekdays) {
    for (const slot of preset.slots) {
      out.push({ weekday, ...slot });
    }
  }
  return sortSlots(out);
}

export function sortSlots<T extends TimeSlotInput>(slots: readonly T[]): T[] {
  return [...slots].sort(
    (a, b) =>
      a.weekday - b.weekday ||
      a.slot_no - b.slot_no ||
      (a.label < b.label ? -1 : a.label > b.label ? 1 : 0),
  );
}

export function slotsOfDay(slots: readonly TimeSlotInput[], weekday: number): TimeSlotInput[] {
  return slots.filter((s) => s.weekday === weekday).sort((a, b) => a.slot_no - b.slot_no);
}

/**
 * 将来源星期的节次复制到目标星期（覆盖目标当天，来源自身保持不变）。
 * "周一至周五" / "全周" 由调用方给 targets。返回新数组，不修改入参。
 */
export function copyDaySlots(
  slots: readonly TimeSlot[],
  sourceWeekday: number,
  targetWeekdays: readonly number[],
): TimeSlot[] {
  const source = slotsOfDay(slots, sourceWeekday).map((s) => ({
    slot_no: s.slot_no,
    label: s.label,
    start_time: s.start_time,
    end_time: s.end_time,
  }));
  const targets = new Set(targetWeekdays.filter((w) => w >= 1 && w <= 7 && w !== sourceWeekday));
  const kept = slots.filter((s) => !targets.has(s.weekday));
  for (const weekday of [...targets].sort((a, b) => a - b)) {
    for (const slot of source) {
      kept.push({ ...slot, weekday });
    }
  }
  return sortSlots(kept);
}

export interface AppendSlotResult {
  slots: TimeSlot[];
  added: TimeSlot | null;
  error: string | null;
}

/**
 * 追加节次：序号 = 当日最大序号 + 1（上限 30）；默认 45 分钟，
 * 开始时间 = 前一节结束 + 10 分钟课间（无前节用 08:00）。
 */
export function appendSlot(slots: readonly TimeSlot[], weekday: number): AppendSlotResult {
  const day = slotsOfDay(slots, weekday);
  if (day.length >= MAX_SLOTS_PER_DAY) {
    return { slots: [...slots], added: null, error: `每天最多 ${MAX_SLOTS_PER_DAY} 节` };
  }
  const slotNo = day.reduce((max, s) => Math.max(max, s.slot_no), 0) + 1;
  let start = 480;
  if (day.length > 0) {
    const lastEnd = parseHhmm(day[day.length - 1].end_time);
    if (lastEnd !== null) start = lastEnd + 10;
  }
  if (start + 45 > 23 * 60 + 59) {
    return { slots: [...slots], added: null, error: "当天时间不足以追加 45 分钟节次" };
  }
  const added: TimeSlot = {
    weekday,
    slot_no: slotNo,
    label: `第${slotNo}节`,
    start_time: clock(start),
    end_time: clock(start + 45),
  };
  return { slots: sortSlots([...slots, added]), added, error: null };
}

export function removeSlot(
  slots: readonly TimeSlot[],
  weekday: number,
  slotNo: number,
): TimeSlot[] {
  return slots.filter((s) => !(s.weekday === weekday && s.slot_no === slotNo));
}

/** 显式重排序号（从 1 连续）；不自动执行，避免改变既有条目的节次引用含义。 */
export function renumberDay(slots: readonly TimeSlot[], weekday: number): TimeSlot[] {
  const day = slotsOfDay(slots, weekday);
  const others = slots.filter((s) => s.weekday !== weekday);
  const renumbered = day.map((s, index) => ({ ...s, slot_no: index + 1 }));
  return sortSlots([...others, ...renumbered]);
}

function clock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** 配置是否被已发布（含历史发布）课表引用：提示"保存将复制为新版本"。 */
export function referencedByPublished(
  configId: string,
  schedules: ReadonlyArray<{ time_config_id: string | null; status: string }>,
): boolean {
  return schedules.some(
    (s) => s.time_config_id === configId && (s.status === "published" || s.status === "archived"),
  );
}

/** 配置是否被任意课表引用（含草稿）。 */
export function referencedByAnySchedule(
  configId: string,
  schedules: ReadonlyArray<{ time_config_id: string | null }>,
): boolean {
  return schedules.some((s) => s.time_config_id === configId);
}
