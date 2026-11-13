import { describe, expect, it } from "vitest";
import {
  buildQueryView,
  canViewSchedule,
  compareEntries,
  defaultScheduleFor,
  entriesWithWeeks,
  entryTimeRangeText,
  filterEntries,
  groupByWeekday,
  ownerHasPublished,
  sortEntriesByTime,
  sortEntriesByWeekday,
  uniqueTerms,
  versionsFor,
  visibleSchedules,
  weeksMap,
} from "./query";
import type {
  EntryWithWeeks,
  Schedule,
  ScheduleEntry,
  ScheduleEntryWeek,
  TimeSlot,
} from "./types";

const slots: TimeSlot[] = [
  { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
  { weekday: 1, slot_no: 2, label: "第2节", start_time: "08:55", end_time: "09:40" },
  { weekday: 1, slot_no: 3, label: "第3节", start_time: "10:00", end_time: "10:45" },
  { weekday: 2, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
];

function schedule(id: string, overrides: Partial<Schedule> = {}): Schedule {
  return {
    id,
    owner_id: "u1",
    term_name: "2026 春",
    term_start_date: "2026-03-02",
    term_end_date: "2026-06-21",
    total_weeks: 16,
    time_config_id: "c1",
    status: "published",
    is_current: false,
    version: 1,
    ...overrides,
  };
}

function entry(
  id: string,
  logical: string,
  scheduleId: string,
  overrides: Partial<ScheduleEntry> = {},
): ScheduleEntry {
  return {
    id,
    logical_entry_id: logical,
    schedule_id: scheduleId,
    weekday: 1,
    start_slot_no: 1,
    end_slot_no: 1,
    course_name: "高等数学",
    teacher: "张老师",
    location: "A101",
    ...overrides,
  };
}

function withWeeks(
  e: ScheduleEntry,
  weeks: number[],
): EntryWithWeeks {
  return { ...e, weeks };
}

describe("可见性与版本", () => {
  const schedules = [
    schedule("pub1", { is_current: true, version: 2 }),
    schedule("arch1", { status: "archived", version: 1 }),
    schedule("draft1", { status: "draft", version: 3 }),
    schedule("otherDraft", { owner_id: "u2", status: "draft" }),
    schedule("otherPub", { owner_id: "u2", version: 1 }),
  ];

  it("已发布/归档公开，草稿仅所有者", () => {
    expect(canViewSchedule(schedules[0], "u2")).toBe(true);
    expect(canViewSchedule(schedules[1], "u2")).toBe(true);
    expect(canViewSchedule(schedules[2], "u2")).toBe(false);
    expect(visibleSchedules(schedules, "u3").map((s) => s.id)).toEqual([
      "pub1",
      "arch1",
      "otherPub",
    ]);
  });

  it("versionsFor 版本号倒序，他人不含草稿", () => {
    expect(versionsFor(schedules, "u1", "2026 春", "u1").map((s) => s.id)).toEqual([
      "draft1",
      "pub1",
      "arch1",
    ]);
    expect(versionsFor(schedules, "u1", "2026 春", "u2").map((s) => s.id)).toEqual([
      "pub1",
    ]);
  });

  it("defaultScheduleFor 优先当前发布，其次最新发布，本人再草稿", () => {
    expect(defaultScheduleFor(schedules, "u1", "2026 春", "u1")?.id).toBe("pub1");
    const noCurrent = schedules.map((s) =>
      s.id === "pub1" ? { ...s, is_current: false } : s,
    );
    expect(defaultScheduleFor(noCurrent, "u1", "2026 春", "u1")?.id).toBe("pub1");
    const noPublished = schedules.filter((s) => s.status !== "published");
    expect(defaultScheduleFor(noPublished, "u1", "2026 春", "u1")?.id).toBe("draft1");
    expect(defaultScheduleFor(noPublished, "u1", "2026 春", "u2")).toBeNull();
  });

  it("uniqueTerms / ownerHasPublished", () => {
    expect(uniqueTerms(schedules, "u1", "u1")).toEqual(["2026 春"]);
    expect(ownerHasPublished(schedules, "u1")).toBe(true);
    expect(ownerHasPublished(schedules, "u2", "不存在")).toBe(false);
  });
});

describe("条目与教学周", () => {
  const entries = [
    entry("e2", "l2", "s1", { start_slot_no: 2, end_slot_no: 2, course_name: "大学物理" }),
    entry("e1", "l1", "s1"),
    entry("e3", "l3", "s2"),
  ];
  const weeks: ScheduleEntryWeek[] = [
    { entry_id: "e1", week_no: 2 },
    { entry_id: "e1", week_no: 1 },
    { entry_id: "e2", week_no: 1 },
    { entry_id: "e3", week_no: 1 },
  ];

  it("weeksMap 去重排序；entriesWithWeeks 关联周", () => {
    expect(weeksMap(weeks).get("e1")).toEqual([1, 2]);
    const list = entriesWithWeeks(entries, weeks, "s1");
    expect(list.map((e) => e.logical_entry_id)).toEqual(["l2", "l1"]);
    expect(list.find((e) => e.logical_entry_id === "l1")?.weeks).toEqual([1, 2]);
  });

  it("排序：开始分钟 → 结束分钟 → 课程名", () => {
    const list = entriesWithWeeks(entries, weeks, "s1");
    expect(sortEntriesByTime(list, slots).map((e) => e.course_name)).toEqual([
      "高等数学",
      "大学物理",
    ]);
    const sameStart = [
      withWeeks(entry("a", "la", "s1", { end_slot_no: 2, course_name: "B" }), [1]),
      withWeeks(entry("b", "lb", "s1", { end_slot_no: 1, course_name: "A" }), [1]),
      withWeeks(entry("c", "lc", "s1", { end_slot_no: 1, course_name: "C" }), [1]),
    ];
    expect(sortEntriesByTime(sameStart, slots).map((e) => e.course_name)).toEqual([
      "A",
      "C",
      "B",
    ]);
  });

  it("groupByWeekday 覆盖 1..7", () => {
    const grouped = groupByWeekday(entriesWithWeeks(entries, weeks, "s1"));
    expect([...grouped.keys()]).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(grouped.get(1)).toHaveLength(2);
    expect(grouped.get(2)).toHaveLength(0);
  });

  it("日期范围过滤", () => {
    const list = entriesWithWeeks(entries, weeks, "s1");
    const term = { term_start_date: "2026-03-02", total_weeks: 16 };
    expect(
      filterEntries(list, term, {
        dateRange: { startDate: "2026-03-02", endDate: "2026-03-08" },
      }),
    ).toHaveLength(2);
    expect(
      filterEntries(list, term, {
        dateRange: { startDate: "2026-03-09", endDate: "2026-03-15" },
      }).map((e) => e.logical_entry_id),
    ).toEqual(["l1"]);
  });
});

describe("filterEntries", () => {
  const list: EntryWithWeeks[] = [
    withWeeks(entry("e1", "l1", "s1"), [1, 2, 3]),
    withWeeks(
      entry("e2", "l2", "s1", {
        weekday: 2,
        start_slot_no: 1,
        end_slot_no: 1,
        course_name: "大学英语",
        teacher: "李老师",
        location: "B202",
      }),
      [2, 3],
    ),
  ];

  it("按教学周、星期过滤", () => {
    expect(filterEntries(list, null, { weekNo: 1 }).map((e) => e.logical_entry_id)).toEqual([
      "l1",
    ]);
    expect(filterEntries(list, null, { weekday: 2 })).toHaveLength(1);
    expect(filterEntries(list, null, { weekNo: 0 })).toHaveLength(0);
  });

  it("关键字覆盖课程名/教师/地点/节次名/周文本", () => {
    expect(filterEntries(list, null, { keyword: "物理" })).toHaveLength(0);
    expect(filterEntries(list, null, { keyword: "英语" })).toHaveLength(1);
    expect(filterEntries(list, null, { keyword: "李老师" })).toHaveLength(1);
    expect(filterEntries(list, null, { keyword: "B202" })).toHaveLength(1);
    expect(filterEntries(list, null, { keyword: "第1节" }, slots)).toHaveLength(2);
    expect(filterEntries(list, null, { keyword: "1-3" })).toHaveLength(1);
    expect(filterEntries(list, null, { keyword: "2-3" })).toHaveLength(1);
  });
});

describe("buildQueryView", () => {
  const schedules = [
    schedule("pub1", { is_current: true, version: 2 }),
    schedule("arch1", { status: "archived", version: 1 }),
    schedule("draft1", { status: "draft", version: 3 }),
    schedule("otherPub", { owner_id: "u2", is_current: true }),
    schedule("otherDraft", { owner_id: "u2", status: "draft" }),
  ];
  const entries = [
    entry("e1", "l1", "pub1"),
    entry("e2", "l2", "arch1", { start_slot_no: 2, end_slot_no: 2 }),
    entry("e3", "l3", "draft1", { start_slot_no: 3, end_slot_no: 3 }),
    entry("e4", "l4", "otherPub"),
  ];
  const weeks = [
    { entry_id: "e1", week_no: 1 },
    { entry_id: "e2", week_no: 1 },
    { entry_id: "e3", week_no: 1 },
    { entry_id: "e4", week_no: 1 },
  ];
  const data = { schedules, entries, weeks, slots };

  it("默认当前发布版本，owner 可切历史", () => {
    const view = buildQueryView(data, "u1", {});
    expect(view.selected?.id).toBe("pub1");
    expect(view.versions.map((s) => s.id)).toEqual(["draft1", "pub1", "arch1"]);
    expect(view.hasPublished).toBe(true);
    expect(view.noPublishedData).toBe(false);
    expect(view.availableWeeks).toHaveLength(16);
    const archived = buildQueryView(data, "u1", { scheduleId: "arch1" });
    expect(archived.selected?.id).toBe("arch1");
    expect(archived.allEntries.map((e) => e.logical_entry_id)).toEqual(["l2"]);
  });

  it("显式草稿/历史选择不会误判无数据", () => {
    const draft = buildQueryView(data, "u1", { scheduleId: "draft1" });
    expect(draft.selected?.status).toBe("draft");
    expect(draft.noPublishedData).toBe(false);
  });

  it("他人看不到草稿，且无发布时标记无数据", () => {
    const other = buildQueryView(data, "u2", { ownerId: "u1" });
    expect(other.versions.every((s) => s.status !== "draft")).toBe(true);
    const empty = buildQueryView(
      { schedules: [schedules[2]], entries: [entries[2]], weeks, slots },
      "u1",
      {},
    );
    expect(empty.selected?.id).toBe("draft1");
    expect(empty.noPublishedData).toBe(true);
    expect(empty.hasPublished).toBe(false);
    expect(empty.entries).toHaveLength(1);
  });

  it("filter 后排序仍稳定", () => {
    const view = buildQueryView(data, "u1", { scheduleId: "pub1", weekNo: 1 });
    expect(view.entries.map((e) => e.logical_entry_id)).toEqual(["l1"]);
  });
});

describe("展示辅助", () => {
  it("entryTimeRangeText", () => {
    const e = withWeeks(entry("e1", "l1", "s1"), [1]);
    expect(entryTimeRangeText(e, slots)).toBe("08:00–08:45");
    expect(entryTimeRangeText({ ...e, end_slot_no: 9 }, slots)).toBe("—");
  });

  it("compareEntries 对无法换算条目排末尾", () => {
    const valid = withWeeks(entry("e1", "l1", "s1"), [1]);
    const invalid = withWeeks(entry("e2", "l2", "s1", { start_slot_no: 9 }), [1]);
    expect(compareEntries(valid, invalid, slots)).toBeLessThan(0);
  });
});
