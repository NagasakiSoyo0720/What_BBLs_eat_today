// ViewModel 单测：列布局、段分类文字标签（非颜色载体）、无数据列、
// 真实比例几何、默认窗口、共同空闲清单。

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compare } from "./compare";
import type { CompareInput, CompareResult } from "./types";
import {
  buildCompareView,
  computeDefaultWindow,
  computeDefaultWindowRange,
  currentWeekOfTerm,
  formatDuration,
  weekdayLabel,
} from "./viewmodel";

interface FixtureFile {
  name: string;
  input: CompareInput;
  expected: CompareResult;
}

function loadFixture(name: string): FixtureFile {
  const url = new URL(`../../../../../fixtures/compare/${name}`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as FixtureFile;
}

const three = loadFixture("three-heterogeneous-configs.json");
const noData = loadFixture("no-data-versus-empty-day.json");

describe("段分类与文字标签", () => {
  it("三人：2/3 人忙碌、全员忙碌、全员空闲均有文字标签", () => {
    const view = buildCompareView(compare(three.input), three.input, {
      weekday: 1,
      week_label: "第 3 周",
      display_names: { "u-chen": "陈", "u-li": "李", "u-wang": "王" },
    });
    expect(view.data_participants).toBe(3);
    expect(view.columns.map((c) => c.display_name)).toEqual(["陈", "李", "王"]);

    const labels = view.segments.map((s) => `${s.time_label} ${s.label}`);
    expect(labels).toContain("08:30–09:00 2/3 人忙碌");
    expect(labels).toContain("09:00–09:30 全员忙碌");
    expect(labels).toContain("12:30–13:00 全员空闲");

    const partial = view.segments.find((s) => s.start === 510 && s.end === 540);
    expect(partial?.kind).toBe("PARTIAL_BUSY");
    expect(partial?.busy_names).toEqual(["陈", "李"]);
    expect(partial?.aria_label).toBe("2/3 人忙碌 08:30–09:00（陈、李）");
  });

  it("时间轴几何按真实分钟比例（不是按节数）", () => {
    const view = buildCompareView(compare(three.input), three.input, { weekday: 1 });
    const chen = view.columns[0];
    expect(chen.user_id).toBe("u-chen");
    // 08:00–09:40 在 08:00–13:00 窗口：高度 100/300
    const first = chen.blocks[0];
    expect(first.start).toBe(480);
    expect(first.end).toBe(580);
    expect(first.top_pct).toBe(0);
    expect(first.height_pct).toBeCloseTo(33.3333, 3);
    // 11:00–11:35 在窗口内的位置
    const second = chen.blocks[1];
    expect(second.top_pct).toBeCloseTo(40, 3);
    expect(second.height_pct).toBeCloseTo(15, 3);
  });

  it("冲突块携带非颜色载体：冲突标记 + 涉及人员文字", () => {
    const view = buildCompareView(compare(three.input), three.input, {
      weekday: 1,
      display_names: { "u-chen": "陈", "u-li": "李", "u-wang": "王" },
    });
    const chen = view.columns[0];
    const conflicted = chen.blocks.filter((b) => b.conflict);
    expect(conflicted).toHaveLength(2);
    expect(conflicted[0].conflict_with).toEqual(["李", "王"]);
    expect(conflicted[0].conflict_label).toBe("冲突：李、王");
    expect(chen.conflict_count).toBe(2);
  });

  it("共同忙碌与共同空闲都有文字 + 时长", () => {
    const view = buildCompareView(compare(three.input), three.input, { weekday: 1 });
    expect(view.common_busy.map((b) => b.aria_label)).toEqual(["09:00–09:30，30 分钟"]);
    expect(view.common_free.map((f) => f.time_label)).toEqual(["12:30–13:00"]);
    expect(view.common_free[0].duration_label).toBe("30 分钟");
  });
});

describe("无数据与空态守护", () => {
  it("无课表参与者单独成列并标「无数据」，且不计入空闲口径", () => {
    const view = buildCompareView(compare(noData.input), noData.input, { weekday: 1 });
    expect(view.data_participants).toBe(2);
    const deng = view.columns.find((c) => c.user_id === "u-deng");
    expect(deng?.has_data).toBe(false);
    expect(deng?.no_data_label).toBe("无数据");
    expect(deng?.blocks).toEqual([]);
    expect(view.no_data).toEqual([{ user_id: "u-deng", display_name: "u-deng", label: "无数据" }]);
    // 有课表但当天无课者 = 真实空闲，参与共同空闲
    expect(view.common_free.map((f) => f.time_label)).toEqual(["08:45–10:00"]);
    expect(view.narrow.free_slots).toEqual(view.common_free);
  });

  it("全部无数据：不产出任何空闲/忙碌声明与分段", () => {
    const input: CompareInput = {
      week_no: 3,
      window: { start_minute: 480, end_minute: 600 },
      min_free_minutes: 30,
      participants: [
        { user_id: "u-x", has_published_schedule: false, slots: [], entries: [] },
        { user_id: "u-y", has_published_schedule: false, slots: [], entries: [] },
      ],
    };
    const view = buildCompareView(compare(input), input, { weekday: 1 });
    expect(view.data_participants).toBe(0);
    expect(view.segments).toEqual([]);
    expect(view.common_free).toEqual([]);
    expect(view.common_busy).toEqual([]);
    expect(view.narrow.free_slots).toEqual([]);
    expect(view.summary).toContain("不产生空闲结论");
    expect(view.no_data).toHaveLength(2);
  });

  it("窄窗口模型：参与者清单 + 共同空闲清单", () => {
    const view = buildCompareView(compare(three.input), three.input, { weekday: 1 });
    expect(view.narrow.participants.map((p) => p.display_name)).toEqual([
      "u-chen",
      "u-li",
      "u-wang",
    ]);
    expect(view.narrow.free_slots.map((f) => f.time_label)).toEqual(["12:30–13:00"]);
    expect(view.narrow.free_note).toBe("共 1 段达到 30 分钟");
    expect(view.narrow.participants[0].busy_label).toBe("2 节课");
  });

  it("窗口外课程计入 outside_count，不冒充窗口内课时", () => {
    const input: CompareInput = {
      week_no: 3,
      window: { start_minute: 480, end_minute: 540 },
      min_free_minutes: 30,
      participants: [
        {
          user_id: "u-x",
          has_published_schedule: true,
          slots: [
            { weekday: 1, slot_no: 1, start_time: "08:00", end_time: "09:00" },
            { weekday: 1, slot_no: 2, start_time: "14:00", end_time: "15:00" },
          ],
          entries: [
            {
              id: "e-1",
              weekday: 1,
              start_slot_no: 1,
              end_slot_no: 1,
              course_name: "上午",
              weeks: [3],
            },
            {
              id: "e-2",
              weekday: 1,
              start_slot_no: 2,
              end_slot_no: 2,
              course_name: "下午",
              weeks: [3],
            },
          ],
        },
      ],
    };
    const view = buildCompareView(compare(input), input, { weekday: 1 });
    expect(view.columns[0].outside_count).toBe(1);
    expect(view.columns[0].blocks.map((b) => b.course_name)).toEqual(["上午"]);
    expect(view.columns[0].busy_label).toBe("2 节课");
  });
});

describe("默认窗口与学期周", () => {
  it("默认窗口 = 当天有效节次最早开始至最晚结束", () => {
    expect(computeDefaultWindow(three.input.participants, 3, 1)).toEqual({
      start_minute: 480,
      end_minute: 750,
    });
    // 第 4 周陈的英语不在生效周，但其余仍在
    expect(computeDefaultWindowRange(three.input.participants, 4, [1])).toEqual({
      start_minute: 480,
      end_minute: 750,
    });
  });

  it("无有效节次返回 null（壳给可调整兜底）", () => {
    expect(computeDefaultWindow(noData.input.participants, 99, 1)).toBeNull();
  });

  it("currentWeekOfTerm 由学期起始日与注入日期推算", () => {
    expect(currentWeekOfTerm("2026-09-01", "2026-09-01")).toBe(1);
    expect(currentWeekOfTerm("2026-09-01", "2026-09-15")).toBe(3);
    expect(currentWeekOfTerm("2026-09-01", "2026-08-20")).toBe(1);
    expect(currentWeekOfTerm("bad", "2026-09-15")).toBe(1);
  });

  it("时长文案与周几标签", () => {
    expect(formatDuration(0)).toBe("0 分钟");
    expect(formatDuration(45)).toBe("45 分钟");
    expect(formatDuration(60)).toBe("1 小时");
    expect(formatDuration(90)).toBe("1 小时 30 分钟");
    expect(weekdayLabel(1)).toBe("周一");
    expect(weekdayLabel(7)).toBe("周日");
  });
});
