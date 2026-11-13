// 组装层单测：镜像行 → 参与者（纯函数），重点验证
// 「无已发布课表 = 无数据」与「按周展开/按日裁剪」。

import { describe, expect, it } from "vitest";
import {
  assembleParticipants,
  pickSchedule,
  publishedTerms,
  scopeToWeekday,
  termTotalWeeks,
  type HostEntryRow,
  type HostScheduleRow,
  type HostSlotRow,
  type HostUserRow,
  type HostWeekRow,
} from "./assemble";

const users: HostUserRow[] = [
  { id: "u-1", username: "alice", display_name: "爱丽丝" },
  { id: "u-2", username: "bob" },
  { id: "u-3", username: "carol" },
];

const schedules: HostScheduleRow[] = [
  {
    id: "s-1",
    owner_id: "u-1",
    term_name: "2026 秋",
    time_config_id: "c-1",
    status: "published",
    is_current: true,
    version: 2,
    total_weeks: 16,
    term_start_date: "2026-09-01",
  },
  {
    id: "s-old",
    owner_id: "u-1",
    term_name: "2026 秋",
    time_config_id: "c-old",
    status: "published",
    is_current: false,
    version: 1,
    total_weeks: 16,
  },
  {
    id: "s-2",
    owner_id: "u-2",
    term_name: "2026 秋",
    time_config_id: "c-2",
    status: "draft",
    total_weeks: 16,
  },
  {
    id: "s-3",
    owner_id: "u-3",
    term_name: "2027 春",
    time_config_id: "c-3",
    status: "published",
    total_weeks: 20,
  },
];

const slotsByConfig = new Map<string, HostSlotRow[]>([
  [
    "c-1",
    [
      { config_id: "c-1", weekday: 1, slot_no: 1, start_time: "08:00", end_time: "08:45" },
      { config_id: "c-1", weekday: 2, slot_no: 1, start_time: "09:00", end_time: "09:45" },
    ],
  ],
]);

const entriesBySchedule = new Map<string, HostEntryRow[]>([
  [
    "s-1",
    [
      {
        id: "e-1",
        schedule_id: "s-1",
        weekday: 1,
        start_slot_no: 1,
        end_slot_no: 1,
        course_name: "编译原理",
        teacher: "孙立群",
      },
      {
        id: "e-2",
        schedule_id: "s-1",
        weekday: 2,
        start_slot_no: 1,
        end_slot_no: 1,
        course_name: "软件工程",
      },
    ],
  ],
]);

const weekRows: HostWeekRow[] = [
  { entry_id: "e-1", week_no: 3 },
  { entry_id: "e-2", week_no: 3 },
];

describe("学期与课表选择", () => {
  it("只认已发布课表的学期", () => {
    expect(publishedTerms(schedules)).toEqual(["2026 秋", "2027 春"]);
    expect(termTotalWeeks(schedules, "2026 秋")).toBe(16);
    expect(termTotalWeeks(schedules, "2027 春")).toBe(20);
  });

  it("优先 is_current，其次 version 最大", () => {
    expect(pickSchedule(schedules, "u-1", "2026 秋")?.id).toBe("s-1");
    // 草稿不算已发布
    expect(pickSchedule(schedules, "u-2", "2026 秋")).toBeNull();
    // 学期不匹配
    expect(pickSchedule(schedules, "u-3", "2026 秋")).toBeNull();
  });
});

describe("参与者组装", () => {
  const args = {
    user_ids: ["u-1", "u-2", "u-3"],
    users,
    schedules,
    term: "2026 秋",
    slots_by_config: slotsByConfig,
    entries_by_schedule: entriesBySchedule,
    week_rows: weekRows,
  };

  it("有课表者带入自身配置与按周展开的条目；无课表者为无数据", () => {
    const participants = assembleParticipants(args);
    expect(participants.map((p) => p.has_published_schedule)).toEqual([true, false, false]);
    expect(participants[0].display_name).toBe("爱丽丝");
    expect(participants[1].display_name).toBe("bob");
    expect(participants[0].slots).toHaveLength(2);
    expect(participants[0].entries.map((e) => [e.id, e.weeks])).toEqual([
      ["e-1", [3]],
      ["e-2", [3]],
    ]);
    expect(participants[1].entries).toEqual([]);
  });

  it("未出现在 week_rows 的条目 weeks 为空（后续按周过滤跳过）", () => {
    const participants = assembleParticipants({ ...args, week_rows: [{ entry_id: "e-1", week_no: 3 }] });
    expect(participants[0].entries.map((e) => [e.id, e.weeks])).toEqual([
      ["e-1", [3]],
      ["e-2", []],
    ]);
  });

  it("scopeToWeekday 只保留当天条目（跨天隔离）", () => {
    const participants = assembleParticipants(args);
    const monday = scopeToWeekday(participants, 1);
    expect(monday[0].entries.map((e) => e.id)).toEqual(["e-1"]);
    expect(monday[0].slots).toHaveLength(2); // 节次表保留，换算仍按 weekday 匹配
    expect(monday[1].has_published_schedule).toBe(false);
  });
});
