// 节次结构（与作息解耦）：只回答「每天上几节、怎么分段」，不含任何钟点。
// 来源是课表条目本身——抓取/导入结果里每条课程都带 weekday 与起止节次号，
// 因此即使没有任何作息配置，也能推出节次结构用于展示与校验。

export interface SlotStructure {
  /** 每个星期的最大节次；0 = 当天没有课。 */
  perWeekday: Record<number, number>;
  /** 全周最大节次（决定行数）。 */
  maxSlot: number;
  /** 有课的天数。 */
  activeDays: number;
}

export interface SlotStructureEntry {
  weekday: number;
  start_slot_no: number;
  end_slot_no: number;
}

/**
 * 从条目推导节次结构。只取最大结束节次，不补默认值、不推测作息时间。
 * 输入为空时返回全 0 结构（调用方据此显示空态）。
 */
export function deriveSlotStructure(entries: readonly SlotStructureEntry[]): SlotStructure {
  const perWeekday: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
  let maxSlot = 0;
  for (const entry of entries) {
    const weekday = Number(entry.weekday);
    const end = Number(entry.end_slot_no);
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) continue;
    if (!Number.isFinite(end) || end < 1) continue;
    if (end > (perWeekday[weekday] ?? 0)) perWeekday[weekday] = end;
    if (end > maxSlot) maxSlot = end;
  }
  const activeDays = Object.values(perWeekday).filter((n) => n > 0).length;
  return { perWeekday, maxSlot, activeDays };
}

/** 节次结构的一句话描述，用于界面提示：每天 8 节（4 天有课）。 */
export function describeSlotStructure(structure: SlotStructure): string {
  if (structure.maxSlot === 0) return "没有可用的节次结构";
  return `最多 ${structure.maxSlot} 节/天，${structure.activeDays} 天有课`;
}
