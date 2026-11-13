import { describe, expect, it } from "vitest";
import { buildThreads, paginateThreads, MAX_VISUAL_DEPTH, type ThreadBuildOptions } from "./thread";
import type { MessageRow } from "./types";

const TZ = "Asia/Shanghai";

function msg(partial: Partial<MessageRow> & { id: string; author_id: string; created_at: string }): MessageRow {
  return {
    schedule_id: "s1",
    logical_entry_id: "e1",
    entry_date: "2026-11-18",
    target_type: "message",
    content: `内容-${partial.id}`,
    ...partial,
  };
}

function opts(overrides: Partial<ThreadBuildOptions> = {}): ThreadBuildOptions {
  return {
    names: {
      u1: "甲",
      u2: "乙",
      u3: "丙",
      u4: "丁",
      u5: "戊",
      owner: "所有者",
    },
    reflectionAlive: true,
    reflection: { authorId: "owner", content: "这次课的感想正文" },
    timeZone: TZ,
    ...overrides,
  };
}

describe("buildThreads 层级与视觉封顶", () => {
  it("逻辑层级无限：第 5 层（depth=4）扁平显示，视觉缩进封顶 3", () => {
    const messages: MessageRow[] = [
      msg({ id: "m0", author_id: "u1", created_at: "2026-11-18T01:00:00Z" }),
      msg({ id: "m1", author_id: "u2", created_at: "2026-11-18T01:01:00Z", parent_message_id: "m0" }),
      msg({ id: "m2", author_id: "u3", created_at: "2026-11-18T01:02:00Z", parent_message_id: "m1" }),
      msg({ id: "m3", author_id: "u4", created_at: "2026-11-18T01:03:00Z", parent_message_id: "m2" }),
      msg({ id: "m4", author_id: "u5", created_at: "2026-11-18T01:04:00Z", parent_message_id: "m3" }),
    ];
    const threads = buildThreads(messages, opts());
    expect(threads).toHaveLength(1);
    const nodes = threads[0].nodes;
    expect(nodes.map((n) => n.depth)).toEqual([0, 1, 2, 3, 4]);
    expect(nodes.map((n) => n.visualDepth)).toEqual([0, 1, 2, 3, 3]);
    expect(nodes.map((n) => n.flattened)).toEqual([false, false, false, false, true]);
    expect(nodes[4].replyToName).toBe("丁");
    expect(nodes[4].replyLabel).toBe("回复 @丁");
    // depth=3 不扁平，不显示"回复 @"
    expect(nodes[3].replyLabel).toBeNull();
    expect(MAX_VISUAL_DEPTH).toBe(3);
  });

  it("十层链全部可展示：每层节点都在，超过 3 层均扁平且带标签", () => {
    const messages: MessageRow[] = [];
    for (let i = 0; i < 10; i++) {
      messages.push(
        msg({
          id: `n${i}`,
          author_id: `u${(i % 5) + 1}`,
          created_at: `2026-11-18T01:${String(i).padStart(2, "0")}:00Z`,
          parent_message_id: i === 0 ? null : `n${i - 1}`,
        }),
      );
    }
    const nodes = buildThreads(messages, opts())[0].nodes;
    expect(nodes).toHaveLength(10);
    for (const node of nodes) {
      expect(node.visualDepth).toBe(Math.min(node.depth, 3));
      expect(node.flattened).toBe(node.depth > 3);
      if (node.depth > 3) {
        expect(node.replyLabel).toMatch(/^回复 @/);
      }
    }
  });
});

describe("buildThreads 排序", () => {
  it("根线程按最新活动倒序；同活动时间按根 id 升序", () => {
    const messages: MessageRow[] = [
      msg({ id: "a", author_id: "u1", created_at: "2026-11-18T01:00:00Z" }),
      msg({ id: "a1", author_id: "u2", created_at: "2026-11-18T03:00:00Z", parent_message_id: "a" }),
      msg({ id: "b", author_id: "u3", created_at: "2026-11-18T02:00:00Z" }),
      msg({ id: "b1", author_id: "u4", created_at: "2026-11-18T04:00:00Z", parent_message_id: "b" }),
      msg({ id: "c", author_id: "u5", created_at: "2026-11-18T02:30:00Z" }),
      msg({ id: "c1", author_id: "u1", created_at: "2026-11-18T04:00:00Z", parent_message_id: "c" }),
    ];
    const threads = buildThreads(messages, opts());
    expect(threads.map((t) => t.rootMessageId)).toEqual(["b", "c", "a"]);
  });

  it("线程内按 (created_at, id) 正序，与输入顺序无关", () => {
    const messages: MessageRow[] = [
      msg({ id: "root", author_id: "u1", created_at: "2026-11-18T01:00:00Z" }),
      msg({ id: "z", author_id: "u2", created_at: "2026-11-18T01:05:00Z", parent_message_id: "root" }),
      msg({ id: "b", author_id: "u2", created_at: "2026-11-18T01:03:00Z", parent_message_id: "root" }),
      msg({ id: "a", author_id: "u2", created_at: "2026-11-18T01:03:00Z", parent_message_id: "root" }),
    ];
    const nodes = buildThreads(messages, opts())[0].nodes;
    expect(nodes.map((n) => n.messageId)).toEqual(["root", "a", "b", "z"]);
  });
});

describe("buildThreads 删除与结构", () => {
  it("软删除正文替换为占位，子回复仍在树中", () => {
    const messages: MessageRow[] = [
      msg({ id: "root", author_id: "u1", created_at: "2026-11-18T01:00:00Z", deleted_at: "2026-11-18T05:00:00Z" }),
      msg({ id: "child", author_id: "u2", created_at: "2026-11-18T02:00:00Z", parent_message_id: "root" }),
    ];
    const nodes = buildThreads(messages, opts())[0].nodes;
    expect(nodes[0].isDeleted).toBe(true);
    expect(nodes[0].content).toBe("该留言已删除");
    expect(nodes[1].content).toBe("内容-child");
    expect(nodes[1].isDeleted).toBe(false);
  });

  it("父消息缺失或跨课程/跨日期时不挂边（不错误转移）", () => {
    const messages: MessageRow[] = [
      msg({ id: "root", author_id: "u1", created_at: "2026-11-18T01:00:00Z" }),
      msg({ id: "orphan", author_id: "u2", created_at: "2026-11-18T02:00:00Z", parent_message_id: "missing" }),
      msg({ id: "cross", author_id: "u3", created_at: "2026-11-18T03:00:00Z", parent_message_id: "other-root" }),
      msg({
        id: "other-root",
        author_id: "u4",
        created_at: "2026-11-17T03:00:00Z",
        logical_entry_id: "e2",
        entry_date: "2026-11-17",
      }),
    ];
    const threads = buildThreads(messages, opts());
    const allIds = threads.flatMap((t) => t.nodes.map((n) => n.messageId));
    expect(allIds).toContain("root");
    expect(allIds).not.toContain("orphan");
    expect(allIds).not.toContain("cross");
    // 跨课程父节点保留为独立根线程（不会被挂到其他课程的线程下）
    expect(threads.map((t) => t.rootMessageId).sort()).toEqual(["other-root", "root"]);
  });
});

describe("buildThreads 感想引用摘要", () => {
  const reflectionSnapshot = JSON.stringify({
    id: "r1",
    author_id: "owner",
    content: "今天讲了极限的定义，作业是习题 1-3。",
  });

  it("感想回复根卡片给出“回复 X 的感想”与快照摘要", () => {
    const messages: MessageRow[] = [
      msg({
        id: "rroot",
        author_id: "u1",
        created_at: "2026-11-18T01:00:00Z",
        target_type: "reflection",
        target_snapshot: reflectionSnapshot,
      }),
    ];
    const quote = buildThreads(messages, opts())[0].quote;
    expect(quote).not.toBeNull();
    expect(quote?.label).toBe("回复 所有者 的感想");
    expect(quote?.excerpt).toContain("极限的定义");
    expect(quote?.deleted).toBe(false);
  });

  it("感想已删除：引用保留快照并标注“原感想已删除”，节点带提示", () => {
    const messages: MessageRow[] = [
      msg({
        id: "rroot",
        author_id: "u1",
        created_at: "2026-11-18T01:00:00Z",
        target_type: "reflection",
        target_snapshot: reflectionSnapshot,
      }),
    ];
    const threads = buildThreads(messages, opts({ reflectionAlive: false, reflection: null }));
    expect(threads[0].quote?.deleted).toBe(true);
    expect(threads[0].quote?.excerpt).toContain("极限的定义");
    expect(threads[0].nodes[0].reflectionDeletedNote).toBe("原感想已删除");
  });

  it("普通根留言没有引用摘要", () => {
    const messages: MessageRow[] = [msg({ id: "m", author_id: "u1", created_at: "2026-11-18T01:00:00Z" })];
    expect(buildThreads(messages, opts())[0].quote).toBeNull();
  });
});

describe("paginateThreads", () => {
  function threads(n: number) {
    return Array.from({ length: n }, (_, i) => ({
      rootMessageId: `t${i}`,
      lastActivityAt: "2026-11-18T01:00:00Z",
      lastActivityDisplay: "2026-11-18 09:00",
      nodes: [],
      quote: null,
    }));
  }

  it("以根线程为单位分页", () => {
    const page = paginateThreads(threads(5), 2, 1);
    expect(page.items.map((t) => t.rootMessageId)).toEqual(["t1", "t2"]);
    expect(page.total).toBe(5);
    expect(page.hasMore).toBe(true);
  });

  it("越界 offset 返回空页且 hasMore=false", () => {
    const page = paginateThreads(threads(3), 2, 10);
    expect(page.items).toHaveLength(0);
    expect(page.hasMore).toBe(false);
  });

  it("非法 limit/offset 收敛", () => {
    const page = paginateThreads(threads(3), 0, -5);
    expect(page.limit).toBe(20);
    expect(page.offset).toBe(0);
    expect(page.items).toHaveLength(3);
  });
});
