import { describe, expect, it } from "vitest";
import type { EntryRow, MessageRow, ReflectionRow, ScheduleRow, UserRow } from "./types";
import { buildDiscussionView, viewerFromSession, actionsForMessage } from "./viewmodel";

const schedule: ScheduleRow = {
  id: "s1",
  owner_id: "owner",
  term_name: "2026 秋",
  term_start_date: "2026-09-07",
  status: "published",
};

const entry: EntryRow = {
  id: "rev2",
  logical_entry_id: "e1",
  schedule_id: "s1",
  weekday: 3,
  start_slot_no: 1,
  end_slot_no: 2,
  course_name: "高等数学",
  teacher: "李老师",
  location: "A101",
};

const users: UserRow[] = [
  { id: "owner", display_name: "小主", role: "user" },
  { id: "other", display_name: "同学", role: "user" },
  { id: "admin", display_name: "管理员", role: "admin" },
];

function reflection(partial: Partial<ReflectionRow> = {}): ReflectionRow {
  return {
    id: "r1",
    author_id: "owner",
    logical_entry_id: "e1",
    entry_date: "2026-11-18",
    link_status: "active",
    content: "今天讲了极限。",
    entry_snapshot: JSON.stringify(entry),
    created_at: "2026-11-18T01:00:00Z",
    updated_at: "2026-11-18T02:00:00Z",
    ...partial,
  };
}

function message(partial: Partial<MessageRow> & { id: string; author_id: string }): MessageRow {
  return {
    schedule_id: "s1",
    logical_entry_id: "e1",
    entry_date: "2026-11-18",
    target_type: "message",
    content: `留言-${partial.id}`,
    created_at: "2026-11-18T03:00:00Z",
    ...partial,
  };
}

const instance = { scheduleId: "s1", logicalEntryId: "e1", entryDate: "2026-11-18" };

function view(overrides: Partial<Parameters<typeof buildDiscussionView>[0]> = {}) {
  return buildDiscussionView({
    instance,
    schedule,
    entry,
    reflections: [reflection()],
    messages: [],
    users,
    viewer: { id: "other", displayName: "同学", role: "user" },
    timeZone: "Asia/Shanghai",
    threadLimit: 20,
    threadOffset: 0,
    ...overrides,
  });
}

describe("双板块分离", () => {
  it("感想只在感想区；留言区只有线程，不混成时间流", () => {
    const vm = view({
      messages: [message({ id: "m1", author_id: "other" })],
    });
    expect(vm.reflection?.content).toBe("今天讲了极限。");
    expect(vm.threads.items).toHaveLength(1);
    const nodeContents = vm.threads.items.flatMap((t) => t.nodes.map((n) => n.content));
    expect(nodeContents).not.toContain("今天讲了极限。");
    expect(nodeContents).toEqual(["留言-m1"]);
  });

  it("无留言时留言区为空、感想区仍在", () => {
    const vm = view();
    expect(vm.threads.total).toBe(0);
    expect(vm.reflection).not.toBeNull();
  });
});

describe("感想区状态与快照", () => {
  it("来源状态直接消费服务器 link_status，不在客户端推断", () => {
    const active = view();
    expect(active.reflection?.status.status).toBe("active");
    // 快照字段无差异，但服务器判为 source_changed，界面仍显示来源已变更
    const changed = view({ reflections: [reflection({ link_status: "source_changed" })] });
    expect(changed.reflection?.status.status).toBe("source_changed");
    expect(changed.reflection?.status.label).toBe("来源已变更");
    expect(changed.reflection?.snapshot.changes).toHaveLength(0);
    const detached = view({ reflections: [reflection({ link_status: "detached" })], entry: null });
    expect(detached.reflection?.status.label).toBe("已脱离");
    expect(detached.reflection?.snapshot.currentMissing).toBe(true);
  });

  it("来源变更时给出逐字段快照对比", () => {
    const vm = view({
      reflections: [
        reflection({
          link_status: "source_changed",
          entry_snapshot: JSON.stringify({ ...entry, teacher: "王老师" }),
        }),
      ],
    });
    expect(vm.reflection?.snapshot.changes).toEqual([
      { field: "teacher", label: "教师", before: "王老师", after: "李老师" },
    ]);
  });

  it("软删除的感想不进入感想区，标记 reflectionDeleted", () => {
    const vm = view({
      reflections: [reflection({ deleted_at: "2026-11-18T05:00:00Z" })],
    });
    expect(vm.reflection).toBeNull();
    expect(vm.reflectionDeleted).toBe(true);
  });

  it("非所有者也能看到所有者的感想", () => {
    const vm = view({ viewer: { id: "admin", displayName: "管理员", role: "admin" } });
    expect(vm.reflection?.authorName).toBe("小主");
    expect(vm.permissions.isOwner).toBe(false);
  });
});

describe("权限整合", () => {
  it("所有者无感想：可创建；不可发根留言", () => {
    const vm = view({
      reflections: [],
      viewer: { id: "owner", displayName: "小主", role: "user" },
    });
    expect(vm.permissions.reflection.create).toBe(true);
    expect(vm.permissions.composer.rootMessage).toBe(false);
  });

  it("非所有者且感想存在：可回复感想、可发根留言", () => {
    const vm = view();
    expect(vm.permissions.reflection.reply).toBe(true);
    expect(vm.permissions.composer.rootMessage).toBe(true);
    expect(vm.permissions.reflection.update).toBe(false);
  });

  it("留言按钮按矩阵逐条计算", () => {
    const vm = view({ messages: [message({ id: "m1", author_id: "other" })] });
    expect(actionsForMessage(vm, "other")).toEqual({ reply: true, remove: true });
    expect(actionsForMessage(vm, "owner")).toEqual({ reply: true, remove: false });
    const ownerVm = view({
      reflections: [],
      viewer: { id: "owner", displayName: "小主", role: "user" },
    });
    expect(actionsForMessage(ownerVm, "other").remove).toBe(true);
  });
});

describe("分页以根线程为单位", () => {
  it("每页按根线程切分，节点随根线程整体出现", () => {
    const messages: MessageRow[] = [];
    for (let i = 0; i < 5; i++) {
      messages.push(
        message({
          id: `root-${i}`,
          author_id: "other",
          created_at: `2026-11-18T0${i}:00:00Z`,
          content: `根${i}`,
        }),
      );
      messages.push(
        message({
          id: `child-${i}`,
          author_id: "other",
          created_at: `2026-11-18T1${i}:00:00Z`,
          parent_message_id: `root-${i}`,
        }),
      );
    }
    const vm = view({ messages, threadLimit: 2, threadOffset: 2 });
    expect(vm.threads.total).toBe(5);
    expect(vm.threads.items).toHaveLength(2);
    expect(vm.threads.items.map((t) => t.nodes.length)).toEqual([2, 2]);
    expect(vm.threads.hasMore).toBe(true);
  });
});

describe("viewerFromSession", () => {
  it("显示名回退与角色归一", () => {
    expect(viewerFromSession({ id: "u1", display_name: "小明" })).toMatchObject({
      id: "u1",
      displayName: "小明",
      role: "user",
    });
    expect(viewerFromSession({ id: "u2", username: "bob" }).displayName).toBe("bob");
    expect(viewerFromSession({ id: "u3", role: "admin" }).role).toBe("admin");
    expect(viewerFromSession({ id: "u4" }).displayName).toBe("u4");
  });
});
