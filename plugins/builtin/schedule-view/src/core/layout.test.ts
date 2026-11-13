import { describe, expect, it } from "vitest";
import {
  DEFAULT_MIN_HIT_HEIGHT_PX,
  DEFAULT_PX_PER_MINUTE,
  PX_PER_MINUTE_MAX,
  PX_PER_MINUTE_MIN,
  ZOOM_LEVELS,
  buildMobileCards,
  buildTimeRuler,
  buildWeekLayout,
  clampPxPerMinute,
  heightByMinutes,
  positionByMinute,
  resolveViewport,
  zoomLevelIndex,
} from "./layout";
import type { EntryWithWeeks, TimeSlot } from "./types";

const slots: TimeSlot[] = [
  { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
  { weekday: 1, slot_no: 2, label: "第2节", start_time: "08:55", end_time: "09:40" },
  { weekday: 1, slot_no: 3, label: "第3节", start_time: "10:00", end_time: "10:45" },
  { weekday: 1, slot_no: 4, label: "第4节", start_time: "11:00", end_time: "11:30" },
  { weekday: 1, slot_no: 5, label: "第5节", start_time: "12:00", end_time: "12:20" },
];

function entry(
  id: string,
  start: number,
  end: number,
  overrides: Partial<EntryWithWeeks> = {},
): EntryWithWeeks {
  return {
    id,
    logical_entry_id: `l-${id}`,
    schedule_id: "s1",
    weekday: 1,
    start_slot_no: start,
    end_slot_no: end,
    course_name: `课程 ${id}`,
    weeks: [1],
    ...overrides,
  };
}

describe("比例布局数值", () => {
  it("45 分钟 @ 0.8 = 36px，top 按分钟差线性", () => {
    const layout = buildWeekLayout([entry("a", 1, 1)], slots, {
      pxPerMinute: 0.8,
      weekdays: [1],
      viewportStartMinute: 480,
      viewportEndMinute: 525,
    });
    expect(layout.pxPerMinute).toBe(0.8);
    expect(layout.viewportStartMinute).toBe(480);
    expect(layout.viewportEndMinute).toBe(525);
    expect(layout.totalHeightPx).toBe(36);
    expect(layout.entries[0].heightPx).toBe(36);
    expect(layout.entries[0].topPx).toBe(0);
  });

  it("positionByMinute / heightByMinutes 是纯线性", () => {
    expect(positionByMinute(600, 480, 1.2)).toBeCloseTo(144);
    expect(heightByMinutes(100, 1.1)).toBeCloseTo(110);
  });

  it("缩放只改垂直比例，不改变水平分道", () => {
    const a = buildWeekLayout([entry("a", 3, 3)], slots, { pxPerMinute: 1.0 });
    const b = buildWeekLayout([entry("a", 3, 3)], slots, { pxPerMinute: 1.2 });
    expect(a.entries[0].heightPx).toBeCloseTo(45);
    expect(b.entries[0].heightPx).toBeCloseTo(54);
    expect(a.entries[0].topPx).toBeCloseTo(120);
    expect(b.entries[0].topPx / a.entries[0].topPx).toBeCloseTo(1.2);
    expect(a.entries[0].leftPct).toBe(b.entries[0].leftPct);
    expect(a.entries[0].widthPct).toBe(b.entries[0].widthPct);
    expect(a.entries[0].lane).toBe(b.entries[0].lane);
  });

  it("clamp / zoom 档位", () => {
    expect(DEFAULT_PX_PER_MINUTE).toBe(1.0);
    expect(clampPxPerMinute(0.5)).toBe(PX_PER_MINUTE_MIN);
    expect(clampPxPerMinute(2)).toBe(PX_PER_MINUTE_MAX);
    expect(clampPxPerMinute(Number.NaN)).toBe(1.0);
    expect(ZOOM_LEVELS).toEqual([0.8, 0.9, 1.0, 1.1, 1.2]);
    expect(zoomLevelIndex(0.8)).toBe(0);
    expect(zoomLevelIndex(1.19)).toBe(4);
  });

  it("长课不被压平：不施加最小高度", () => {
    const layout = buildWeekLayout([entry("a", 1, 3)], slots, { pxPerMinute: 0.8 });
    expect(layout.entries[0].elapsedMinutes).toBe(165);
    expect(layout.entries[0].heightPx).toBe(132);
  });
});

describe("课间与短课热区", () => {
  it("课间空白进入分段且相对课程顶部定位", () => {
    const layout = buildWeekLayout([entry("a", 1, 2)], slots, { pxPerMinute: 1.0 });
    const segments = layout.entries[0].segments;
    expect(segments.map((s) => s.kind)).toEqual(["teaching", "break", "teaching"]);
    expect(segments[1]).toMatchObject({ topPx: 45, heightPx: 10, startMinute: 525, endMinute: 535 });
    expect(layout.entries[0].durationText).toBe("跨度 100 分钟，授课 90 分钟");
    expect(layout.entries[0].dualDuration).toBe(true);
  });

  it("短课保持真实高度，透明热区扩展到最小 24px", () => {
    const layout = buildWeekLayout([entry("short", 5, 5)], slots, {
      pxPerMinute: 1.0,
      viewportStartMinute: 700,
      viewportEndMinute: 800,
    });
    const item = layout.entries[0];
    expect(item.elapsedMinutes).toBe(20);
    expect(item.heightPx).toBe(20);
    expect(item.hitHeightPx).toBe(DEFAULT_MIN_HIT_HEIGHT_PX);
    expect(item.hitExpanded).toBe(true);
    expect(layout.hasExpandedHit).toBe(true);
    // 真实块 top=20；热区围绕真实块居中
    expect(item.topPx).toBe(20);
    expect(item.hitTopPx).toBe(18);
  });
});

describe("同用户重叠与冲突", () => {
  it("重叠课程水平分道并标记冲突", () => {
    const layout = buildWeekLayout([entry("a", 1, 2), entry("b", 2, 2)], slots);
    const byId = new Map(layout.entries.map((e) => [e.entry.id, e]));
    expect(byId.get("a")?.laneCount).toBe(2);
    expect(byId.get("b")?.laneCount).toBe(2);
    expect(byId.get("a")?.leftPct).toBe(0);
    expect(byId.get("b")?.leftPct).toBe(50);
    expect(byId.get("a")?.widthPct).toBe(50);
    expect(byId.get("a")?.conflict).toBe(true);
    expect(byId.get("b")?.conflict).toBe(true);
    expect(layout.conflictGroups).toBe(1);
  });

  it("08:45 首尾相接不冲突，可共用一列", () => {
    const adjacentSlots: TimeSlot[] = [
      { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
      { weekday: 1, slot_no: 2, label: "第2节", start_time: "08:45", end_time: "09:30" },
    ];
    const layout = buildWeekLayout(
      [entry("a", 1, 1), entry("b", 2, 2)],
      adjacentSlots,
    );
    expect(layout.entries.every((e) => e.conflict === false)).toBe(true);
    expect(layout.conflictGroups).toBe(0);
    expect(layout.entries.every((e) => e.laneCount === 1)).toBe(true);
  });

  it("重叠链条中每门都至少与另一门冲突，并复用可用的最早列", () => {
    const bridgeSlots: TimeSlot[] = [
      { weekday: 1, slot_no: 1, label: "A", start_time: "08:00", end_time: "09:00" },
      { weekday: 1, slot_no: 2, label: "B", start_time: "08:30", end_time: "10:00" },
      { weekday: 1, slot_no: 3, label: "C", start_time: "09:30", end_time: "10:30" },
    ];
    const layout = buildWeekLayout(
      [entry("a", 1, 1), entry("b", 2, 2), entry("c", 3, 3)],
      bridgeSlots,
    );
    const byId = new Map(layout.entries.map((e) => [e.entry.id, e]));
    // A 与 B 重叠、B 与 C 重叠；A 与 C 不重叠，但三者同属一个冲突组。
    expect(byId.get("a")?.conflict).toBe(true);
    expect(byId.get("b")?.conflict).toBe(true);
    expect(byId.get("c")?.conflict).toBe(true);
    expect(byId.get("a")?.lane).toBe(0);
    expect(byId.get("b")?.lane).toBe(1);
    expect(byId.get("c")?.lane).toBe(0);
    expect(layout.conflictGroups).toBe(1);
  });
});

describe("时间轴与窄窗卡片", () => {
  it("resolveViewport 取可见星期最早/最晚，支持显式覆盖", () => {
    expect(resolveViewport([], slots, [1])).toEqual({
      startMinute: 480,
      endMinute: 740,
    });
    expect(resolveViewport([], slots, [2], 600, 700)).toEqual({
      startMinute: 600,
      endMinute: 700,
    });
  });

  it("buildTimeRuler 从整点开始", () => {
    const ticks = buildTimeRuler(480, 600, 1, 60);
    expect(ticks.map((t) => t.label)).toEqual(["08:00", "09:00", "10:00"]);
    expect(ticks[1].topPx).toBe(60);
  });

  it("窄窗卡片按开始时间排序并给出比例条", () => {
    const layout = buildWeekLayout(
      [entry("b", 3, 3), entry("a", 1, 2)],
      slots,
      { viewportStartMinute: 480, viewportEndMinute: 600 },
    );
    const cards = buildMobileCards(layout, 1);
    expect(cards.map((c) => c.entry.id)).toEqual(["a", "b"]);
    expect(cards[0].timeRange).toBe("08:00–09:40");
    expect(cards[0].barLeftPct).toBe(0);
    expect(cards[0].barWidthPct).toBeCloseTo((100 / 120) * 100);
    expect(cards[1].barLeftPct).toBeCloseTo(100);
    expect(cards[0].durationText).toBe("跨度 100 分钟，授课 90 分钟");
  });
});
