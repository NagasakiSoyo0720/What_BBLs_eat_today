// 全局索引（§6.4）：感想与留言分组、状态、四项坐标与旧内容可达性。
import { describe, expect, it } from "vitest";

import { buildDiscussionIndex } from "./index-view";
import type { EntryRow, MessageRow, ReflectionRow, ScheduleRow, UserRow } from "./types";

const TERM = "2026-2027 第一学期";

const users: UserRow[] = [
  { id: "u1", username: "anran", display_name: "安然" },
  { id: "u2", username: "bailu", display_name: "白露" },
];

const schedules: ScheduleRow[] = [
  { id: "s1", owner_id: "u1", term_name: TERM, term_start_date: "2026-09-07", status: "published" },
];

const entries: EntryRow[] = [
  {
    id: "rev1",
    logical_entry_id: "le1",
    schedule_id: "s1",
    weekday: 3,
    start_slot_no: 3,
    end_slot_no: 4,
    course_name: "编译原理",
  },
];

function reflection(patch: Partial<ReflectionRow> = {}): ReflectionRow {
  return {
    id: "r1",
    author_id: "u1",
    logical_entry_id: "le1",
    entry_date: "2026-09-16",
    schedule_id_at_creation: "s1",
    link_status: "active",
    content: "这一节课讲了词法分析的开头",
    created_at: "2026-09-16T02:00:00Z",
    updated_at: "2026-09-16T03:00:00Z",
    ...patch,
  };
}

function message(patch: Partial<MessageRow> = {}): MessageRow {
  return {
    id: "m1",
    schedule_id: "s1",
    logical_entry_id: "le1",
    entry_date: "2026-09-16",
    author_id: "u2",
    target_type: "reflection",
    link_status: "active",
    content: "同问，作业是哪几道",
    created_at: "2026-09-16T05:00:00Z",
    ...patch,
  };
}

describe("感想留言全局索引", () => {
  it("感想与留言分成两组，不混成一条时间流", () => {
    const index = buildDiscussionIndex({
      schedules,
      entries,
      users,
      reflections: [reflection()],
      messages: [message()],
    });
    expect(index.reflections).toHaveLength(1);
    expect(index.messages).toHaveLength(1);
    expect(index.reflections[0].reflectionExcerpt).toContain("词法分析");
    expect(index.messages[0].messageCount).toBe(1);
  });

  it("坐标是四项：学期 · 周 · 星期 · 节次", () => {
    const index = buildDiscussionIndex({
      schedules,
      entries,
      users,
      reflections: [reflection()],
      messages: [],
    });
    expect(index.reflections[0].coordinates).toBe(`${TERM} · 第 2 周 · 周三 · 第 3–4 节`);
  });

  it("课程已删除时保留索引项，用快照补齐坐标", () => {
    const index = buildDiscussionIndex({
      schedules,
      entries: [],
      users,
      reflections: [
        reflection({
          link_status: "detached",
          entry_snapshot: JSON.stringify({
            course_name: "编译原理",
            weekday: 3,
            start_slot_no: 3,
            end_slot_no: 4,
          }),
        }),
      ],
      messages: [],
    });
    const item = index.reflections[0];
    expect(item.status).toBe("DETACHED");
    expect(item.courseName).toBe("编译原理");
    expect(item.coordinates).toBe(`${TERM} · 第 2 周 · 周三 · 第 3–4 节`);
  });

  it("没有快照时不编造课程名，坐标缺项如实写未知", () => {
    const index = buildDiscussionIndex({
      schedules: [],
      entries: [],
      users,
      reflections: [reflection({ link_status: "detached", schedule_id_at_creation: "gone" })],
      messages: [],
    });
    const item = index.reflections[0];
    expect(item.courseName).toBe("原课程已删除或转移");
    expect(item.coordinates).toContain("学期未知");
    expect(item.coordinates).toContain("周次未知");
    expect(item.ownerName).toBe("课表不可用");
  });

  it("留言按发生实例聚合，数量与最近活动取真实值", () => {
    const index = buildDiscussionIndex({
      schedules,
      entries,
      users,
      reflections: [],
      messages: [
        message({ id: "m1", created_at: "2026-09-16T05:00:00Z" }),
        message({ id: "m2", created_at: "2026-09-16T07:30:00Z", content: "作业在群里" }),
      ],
    });
    expect(index.messages).toHaveLength(1);
    expect(index.messages[0].messageCount).toBe(2);
    expect(index.messages[0].latestActivityAt).toBe("2026-09-16T07:30:00Z");
    expect(index.messages[0].reflectionExcerpt).toBe("作业在群里");
  });

  it("软删除的行不进入索引", () => {
    const index = buildDiscussionIndex({
      schedules,
      entries,
      users,
      reflections: [reflection({ deleted_at: "2026-09-17T00:00:00Z" })],
      messages: [message({ deleted_at: "2026-09-17T00:00:00Z" })],
    });
    expect(index.reflections).toHaveLength(0);
    expect(index.messages).toHaveLength(0);
  });

  it("状态取组内最坏值，索引项指向现有详情路由", () => {
    const index = buildDiscussionIndex({
      schedules,
      entries,
      users,
      reflections: [],
      messages: [
        message({ id: "m1", link_status: "active" }),
        message({ id: "m2", link_status: "detached", created_at: "2026-09-16T06:00:00Z" }),
      ],
    });
    expect(index.messages[0].status).toBe("DETACHED");
    expect(index.messages[0].href).toBe(
      "/plugins/discussion/s/s1/e/le1/d/2026-09-16",
    );
  });

  it("长摘要截断且压平换行", () => {
    const long = `第一行\n${"很长的感想".repeat(20)}`;
    const index = buildDiscussionIndex({
      schedules,
      entries,
      users,
      reflections: [reflection({ content: long })],
      messages: [],
    });
    expect(index.reflections[0].reflectionExcerpt).not.toContain("\n");
    expect((index.reflections[0].reflectionExcerpt ?? "").length).toBeLessThanOrEqual(61);
  });

  it("按最近活动倒序", () => {
    const index = buildDiscussionIndex({
      schedules,
      entries,
      users,
      reflections: [
        reflection({ id: "r-old", updated_at: "2026-09-10T00:00:00Z", created_at: "2026-09-10T00:00:00Z" }),
        reflection({ id: "r-new", updated_at: "2026-09-20T00:00:00Z", created_at: "2026-09-20T00:00:00Z" }),
      ],
      messages: [],
    });
    expect(index.reflections.map((r) => r.instance.entryDate)).toEqual(["2026-09-16", "2026-09-16"]);
    expect(index.reflections[0].latestActivityAt > index.reflections[1].latestActivityAt).toBe(true);
  });
});
