// compare:v1 边界与规则单测（覆盖验收：08:45 首尾相接、真实比例/真实分钟、
// 阈值 0/60、空输入、单人、无数据区分、区间标准半开）。

import { describe, expect, it } from "vitest";
import {
  buildTimelineSegments,
  compare,
  findCommonBusy,
  findCommonFree,
  findPairwiseConflicts,
} from "./compare";
import { mergeIntervals, parseHhmm, toMinuteIntervals } from "./intervals";
import type {
  BusyByUser,
  CompareEntry,
  CompareInput,
  CompareParticipant,
  CompareSlot,
  MinuteInterval,
} from "./types";

function slot(weekday: number, slotNo: number, start: string, end: string): CompareSlot {
  return { weekday, slot_no: slotNo, label: `第${slotNo}节`, start_time: start, end_time: end };
}

function entry(
  id: string,
  weekday: number,
  from: number,
  to: number,
  weeks: number[],
  course = "课程",
): CompareEntry {
  return {
    id,
    weekday,
    start_slot_no: from,
    end_slot_no: to,
    course_name: course,
    teacher: null,
    weeks,
  };
}

function participant(
  userId: string,
  slots: CompareSlot[],
  entries: CompareEntry[],
  published = true,
): CompareParticipant {
  return { user_id: userId, display_name: userId, has_published_schedule: published, slots, entries };
}

function inputOf(
  participants: CompareParticipant[],
  startMinute: number,
  endMinute: number,
  minFreeMinutes = 30,
  weekNo = 3,
): CompareInput {
  return {
    week_no: weekNo,
    window: { start_minute: startMinute, end_minute: endMinute },
    min_free_minutes: minFreeMinutes,
    participants,
  };
}

function iv(start: number, end: number, ids: string[] = []): MinuteInterval {
  return { start, end, source_entry_ids: ids };
}

describe("区间标准", () => {
  it("parseHhmm 严格解析 HH:mm 并拒绝非法值", () => {
    expect(parseHhmm("08:45")).toBe(525);
    expect(parseHhmm("00:00")).toBe(0);
    expect(parseHhmm("23:59")).toBe(1439);
    expect(parseHhmm("8:45")).toBeNull();
    expect(parseHhmm("24:00")).toBeNull();
    expect(parseHhmm("08:60")).toBeNull();
    expect(parseHhmm("08-45")).toBeNull();
  });

  it("半开区间：08:45 结束与 08:45 开始首尾相接不算冲突", () => {
    const zhou = participant(
      "u-zhou",
      [slot(1, 1, "08:00", "08:45"), slot(1, 2, "08:45", "09:30")],
      [entry("e-z1", 1, 1, 1, [3]), entry("e-z2", 1, 2, 2, [3])],
    );
    const wu = participant(
      "u-wu",
      [slot(1, 1, "09:30", "10:15")],
      [entry("e-w1", 1, 1, 1, [3])],
    );
    const result = compare(inputOf([zhou, wu], 480, 660));
    expect(result.pairwise_conflicts).toEqual([]);
    // 本人首尾相接两节合并为一段，来源可回溯
    expect(result.busy_by_user["u-zhou"]).toEqual([iv(480, 570, ["e-z1", "e-z2"])]);
    expect(result.busy_by_user["u-wu"]).toEqual([iv(570, 615, ["e-w1"])]);
  });

  it("按各自时间配置换算真实分钟，禁止按节次编号比较", () => {
    const chen = participant("u-chen", [slot(1, 1, "08:00", "09:00")], [entry("e-c1", 1, 1, 1, [3])]);
    const li = participant("u-li", [slot(1, 1, "08:30", "09:30")], [entry("e-l1", 1, 1, 1, [3])]);
    const result = compare(inputOf([chen, li], 480, 600));
    expect(result.pairwise_conflicts).toEqual([
      {
        user_a: "u-chen",
        user_b: "u-li",
        start: 510,
        end: 540,
        source_entry_ids_a: ["e-c1"],
        source_entry_ids_b: ["e-l1"],
      },
    ]);
  });

  it("教学周过滤：不在生效周的条目不参与", () => {
    const alice = participant(
      "u-a",
      [slot(1, 1, "08:00", "09:00")],
      [entry("e-1", 1, 1, 1, [1, 2]), entry("e-2", 1, 1, 1, [3])],
    );
    const result = compare(inputOf([alice], 480, 600, 30, 3));
    expect(result.busy_by_user["u-a"]).toEqual([iv(480, 540, ["e-2"])]);
  });

  it("mergeIntervals 合并重叠与相接，source_entry_ids 去重排序", () => {
    const merged = mergeIntervals([
      iv(540, 600, ["b"]),
      iv(480, 540, ["a"]),
      iv(520, 580, ["c"]),
      iv(700, 700, ["zero"]),
    ]);
    expect(merged).toEqual([iv(480, 600, ["a", "b", "c"])]);
  });

  it("toMinuteIntervals 跳过缺节次/非法钟点/零时长条目", () => {
    const slots = [slot(1, 1, "08:00", "08:45"), slot(1, 2, "08:45", "08:45")];
    const out = toMinuteIntervals(
      [entry("ok", 1, 1, 1, [3]), entry("missing", 2, 1, 1, [3]), entry("zero", 1, 2, 2, [3])],
      slots,
      3,
    );
    expect(out).toEqual([iv(480, 525, ["ok"])]);
  });
});

describe("共同忙碌 / 共同空闲", () => {
  const aliceBusy: BusyByUser = [["u-a", [iv(540, 570, ["ea"])]]];
  const bothBusy: BusyByUser = [
    ["u-a", [iv(540, 570, ["ea"])]],
    ["u-b", [iv(600, 630, ["eb"])]],
  ];

  it("阈值 0 不过滤，阈值 60 过滤短空闲", () => {
    const free0 = findCommonFree(bothBusy, 480, 720, 0);
    expect(free0.map((x) => [x.start, x.end])).toEqual([
      [480, 540],
      [570, 600],
      [630, 720],
    ]);
    const free60 = findCommonFree(bothBusy, 480, 720, 60);
    expect(free60.map((x) => [x.start, x.end])).toEqual([
      [480, 540],
      [630, 720],
    ]);
    // 阈值相等保留（>=）
    expect(findCommonFree(bothBusy, 480, 720, 30).map((x) => x.end - x.start)).toEqual([60, 30, 90]);
  });

  it("共同忙碌是全员交集并裁剪到窗口", () => {
    expect(findCommonBusy(aliceBusy, 480, 600)).toEqual([iv(540, 570)]);
    expect(findCommonBusy(bothBusy, 480, 600)).toEqual([]);
  });

  it("非法窗口返回空（不崩溃）", () => {
    expect(findCommonBusy(bothBusy, 600, 600)).toEqual([]);
    expect(findCommonFree(bothBusy, 720, 480, 0)).toEqual([]);
    expect(buildTimelineSegments(bothBusy, 600, 600)).toEqual([]);
  });

  it("空输入：无冲突、无共同忙碌、整窗空闲、单段 ALL_FREE", () => {
    const result = compare(inputOf([], 480, 600));
    expect(result.no_data_user_ids).toEqual([]);
    expect(result.busy_by_user).toEqual({});
    expect(result.pairwise_conflicts).toEqual([]);
    expect(result.common_busy).toEqual([]);
    expect(result.common_free).toEqual([iv(480, 600)]);
    expect(result.timeline_segments).toEqual([
      { start: 480, end: 600, kind: "ALL_FREE", busy_user_ids: [] },
    ]);
  });

  it("单人：无冲突，忙碌段按单人计为 ALL_BUSY", () => {
    const only = participant(
      "u-solo",
      [slot(1, 1, "09:00", "10:00")],
      [entry("e-s", 1, 1, 1, [3])],
    );
    const result = compare(inputOf([only], 480, 600));
    expect(result.pairwise_conflicts).toEqual([]);
    expect(result.common_busy).toEqual([iv(540, 600)]);
    expect(result.common_free).toEqual([iv(480, 540)]);
    expect(result.timeline_segments).toEqual([
      { start: 480, end: 540, kind: "ALL_FREE", busy_user_ids: [] },
      { start: 540, end: 600, kind: "ALL_BUSY", busy_user_ids: ["u-solo"] },
    ]);
  });

  it("无数据 ≠ 空闲：无课表者不进 busy_by_user，也不参与共同空闲口径", () => {
    const ma = participant(
      "u-ma",
      [slot(1, 1, "08:00", "08:45")],
      [entry("e-ma", 1, 1, 1, [3])],
    );
    const hu = participant("u-hu", [slot(1, 1, "08:30", "09:30")], []);
    const deng = participant("u-deng", [], [], false);
    const result = compare(inputOf([ma, hu, deng], 480, 600));
    expect(result.no_data_user_ids).toEqual(["u-deng"]);
    expect(Object.keys(result.busy_by_user).sort()).toEqual(["u-hu", "u-ma"]);
    expect(result.busy_by_user["u-hu"]).toEqual([]);
    expect(result.common_free).toEqual([iv(525, 600)]);
    // 只有两名有数据者参与分段
    expect(result.timeline_segments).toEqual([
      { start: 480, end: 525, kind: "PARTIAL_BUSY", busy_user_ids: ["u-ma"] },
      { start: 525, end: 600, kind: "ALL_FREE", busy_user_ids: [] },
    ]);
  });

  it("全部无数据：不产生任何空闲声明（结果由展示层守护）", () => {
    const a = participant("u-a", [], [], false);
    const b = participant("u-b", [], [], false);
    const result = compare(inputOf([a, b], 480, 600));
    expect(result.no_data_user_ids).toEqual(["u-a", "u-b"]);
    expect(result.busy_by_user).toEqual({});
    // core 与 Rust 同构：零有数据参与者时 common_free 覆盖整窗
    expect(result.common_free).toEqual([iv(480, 600)]);
    expect(result.timeline_segments).toEqual([
      { start: 480, end: 600, kind: "ALL_FREE", busy_user_ids: [] },
    ]);
  });
});

describe("两两冲突", () => {
  it("三人重叠的每一对都报一次，按 (user_a,user_b,start,end) 排序", () => {
    const busy: BusyByUser = [
      ["u-c", [iv(540, 600, ["c1"])]],
      ["u-a", [iv(540, 580, ["a1"])]],
      ["u-b", [iv(560, 590, ["b1"])]],
    ];
    const conflicts = findPairwiseConflicts(busy);
    expect(conflicts.map((c) => [c.user_a, c.user_b, c.start, c.end])).toEqual([
      ["u-a", "u-b", 560, 580],
      ["u-a", "u-c", 540, 580],
      ["u-b", "u-c", 560, 590],
    ]);
  });
});
