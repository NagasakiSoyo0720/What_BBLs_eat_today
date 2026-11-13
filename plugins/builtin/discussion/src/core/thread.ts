// 留言线程构建（§6.5）：逻辑层级无限、视觉最多缩进 3 层；
// 更深层按 (created_at, id) 时间顺序扁平显示"回复 @某用户"。
// 根线程按最新活动倒序；线程内按 (created_at, id) 正序。
// 纯函数：不读 DOM/宿主，时间戳与时区由参数注入。

import { DELETED_MESSAGE_TEXT, DELETED_REFLECTION_NOTE_TEXT } from "./reflection";
import { formatTimestamp } from "./time";
import type { MessageRow, TargetType } from "./types";

/** 视觉缩进封顶层数（§6.5）。 */
export const MAX_VISUAL_DEPTH = 3;
/** 引用摘要的最大字符数（按码点）。 */
const QUOTE_EXCERPT_MAX = 80;

export interface ThreadNode {
  messageId: string;
  authorId: string;
  authorName: string;
  /** 软删除已替换为占位文本 */
  content: string;
  isDeleted: boolean;
  createdAt: string;
  createdAtDisplay: string;
  /** 逻辑深度（不限层级） */
  depth: number;
  /** 视觉缩进层：min(depth, 3) */
  visualDepth: number;
  /** depth > 3 的扁平标记 */
  flattened: boolean;
  replyToName: string | null;
  /** 扁平节点的"回复 @某用户"标签 */
  replyLabel: string | null;
  targetType: TargetType;
  /** 直接回复感想且感想已删除时的提示 */
  reflectionDeletedNote: string | null;
}

export interface ThreadQuote {
  /** "回复 X 的感想" */
  label: string;
  /** 回复时感想快照的摘要 */
  excerpt: string;
  /** 原感想已删除 */
  deleted: boolean;
}

export interface ThreadView {
  rootMessageId: string;
  lastActivityAt: string;
  lastActivityDisplay: string;
  /** 含根与全部可见回复，按 (created_at, id) 正序扁平排列 */
  nodes: ThreadNode[];
  /** 感想回复根卡片的引用摘要（仅 target_type=reflection 的根） */
  quote: ThreadQuote | null;
}

export interface ThreadBuildOptions {
  /** user id -> 显示名 */
  names: Record<string, string>;
  /** 当前所有者感想是否存在且未删除 */
  reflectionAlive: boolean;
  /** 当前所有者感想（无则 null），用于引用摘要回退 */
  reflection: { authorId: string; content: string } | null;
  timeZone: string;
}

function compareMessages(a: MessageRow, b: MessageRow): number {
  if (a.created_at < b.created_at) return -1;
  if (a.created_at > b.created_at) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function sameInstance(a: MessageRow, b: MessageRow): boolean {
  return a.logical_entry_id === b.logical_entry_id && a.entry_date === b.entry_date;
}

function nameOf(names: Record<string, string>, id: string | null | undefined): string {
  if (!id) return "未知用户";
  return names[id] ?? id;
}

function parseSnapshot(text: string | null | undefined): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  if (chars.length <= QUOTE_EXCERPT_MAX) return flat;
  return `${chars.slice(0, QUOTE_EXCERPT_MAX).join("")}…`;
}

function quoteOf(
  root: MessageRow,
  opts: ThreadBuildOptions,
): ThreadQuote | null {
  if (root.target_type !== "reflection") return null;
  const snapshot = parseSnapshot(root.target_snapshot);
  const snapshotAuthor = typeof snapshot?.["author_id"] === "string" ? snapshot["author_id"] : null;
  const snapshotContent = typeof snapshot?.["content"] === "string" ? snapshot["content"] : null;
  const authorId = snapshotAuthor ?? opts.reflection?.authorId ?? null;
  const authorName = authorId ? nameOf(opts.names, authorId) : "课程所有者";
  const content = snapshotContent ?? opts.reflection?.content ?? "";
  return {
    label: `回复 ${authorName} 的感想`,
    excerpt: excerpt(content),
    deleted: !opts.reflectionAlive,
  };
}

interface PendingNode {
  message: MessageRow;
  depth: number;
  parentAuthorId: string | null;
}

interface BuiltThread {
  rootId: string;
  lastActivityAt: string;
  nodes: ThreadNode[];
}

/**
 * 构建留言区线程（双板块中的留言区；感想区不在此混合）。
 * - 根 = parent_message_id 为空；父不存在或跨 (logical_entry_id, entry_date)
 *   的节点不挂边（丢弃，不报错、不跨课程转移）。
 * - 深度由树结构计算；视觉层封顶 3，深层扁平并附"回复 @某用户"。
 * - 软删除节点保留在树中，正文投影为"该留言已删除"。
 */
export function buildThreads(
  messages: MessageRow[],
  opts: ThreadBuildOptions,
): ThreadView[] {
  const byId = new Map<string, MessageRow>();
  for (const m of messages) {
    if (!byId.has(m.id)) byId.set(m.id, m);
  }

  const children = new Map<string, MessageRow[]>();
  const roots: MessageRow[] = [];
  for (const m of messages) {
    const parentId = m.parent_message_id ?? null;
    if (!parentId) {
      roots.push(m);
      continue;
    }
    const parent = byId.get(parentId);
    if (!parent || parent.id === m.id || !sameInstance(m, parent)) continue;
    const list = children.get(parentId);
    if (list) list.push(m);
    else children.set(parentId, [m]);
  }
  for (const list of children.values()) list.sort(compareMessages);
  roots.sort(compareMessages);

  const visited = new Set<string>();
  const built: BuiltThread[] = [];

  for (const root of roots) {
    if (visited.has(root.id)) continue;
    const collected: PendingNode[] = [];
    const stack: PendingNode[] = [{ message: root, depth: 0, parentAuthorId: null }];
    let lastActivityAt = root.created_at;
    while (stack.length > 0) {
      const current = stack.pop() as PendingNode;
      const m = current.message;
      if (visited.has(m.id)) continue;
      visited.add(m.id);
      collected.push(current);
      if (m.created_at > lastActivityAt) lastActivityAt = m.created_at;
      const kids = children.get(m.id) ?? [];
      // 反序入栈，出栈后仍为 (created_at,id) 正序；最终整体再排序一次
      for (let i = kids.length - 1; i >= 0; i--) {
        const kid = kids[i];
        if (visited.has(kid.id)) continue;
        stack.push({ message: kid, depth: current.depth + 1, parentAuthorId: m.author_id });
      }
    }

    collected.sort((a, b) => compareMessages(a.message, b.message));
    const nodes: ThreadNode[] = collected.map((entry) => {
      const m = entry.message;
      const isDeleted = !!m.deleted_at;
      const flattened = entry.depth > MAX_VISUAL_DEPTH;
      const replyToName = flattened && entry.parentAuthorId
        ? nameOf(opts.names, entry.parentAuthorId)
        : null;
      return {
        messageId: m.id,
        authorId: m.author_id,
        authorName: nameOf(opts.names, m.author_id),
        content: isDeleted ? DELETED_MESSAGE_TEXT : m.content,
        isDeleted,
        createdAt: m.created_at,
        createdAtDisplay: formatTimestamp(m.created_at, opts.timeZone),
        depth: entry.depth,
        visualDepth: Math.min(entry.depth, MAX_VISUAL_DEPTH),
        flattened,
        replyToName,
        replyLabel: replyToName === null ? null : `回复 @${replyToName}`,
        targetType: m.target_type,
        reflectionDeletedNote:
          m.target_type === "reflection" && !opts.reflectionAlive
            ? DELETED_REFLECTION_NOTE_TEXT
            : null,
      };
    });

    built.push({
      rootId: root.id,
      lastActivityAt,
      nodes,
    });
  }

  built.sort((a, b) => {
    if (a.lastActivityAt < b.lastActivityAt) return 1;
    if (a.lastActivityAt > b.lastActivityAt) return -1;
    if (a.rootId < b.rootId) return -1;
    if (a.rootId > b.rootId) return 1;
    return 0;
  });

  const rootById = new Map<string, MessageRow>();
  for (const r of roots) if (!rootById.has(r.id)) rootById.set(r.id, r);

  return built.map((t) => {
    const root = rootById.get(t.rootId);
    return {
      rootMessageId: t.rootId,
      lastActivityAt: t.lastActivityAt,
      lastActivityDisplay: formatTimestamp(t.lastActivityAt, opts.timeZone),
      nodes: t.nodes,
      quote: root ? quoteOf(root, opts) : null,
    };
  });
}

export interface ThreadPage {
  items: ThreadView[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

/** 分页以根线程为单位（§6.5）。limit/offset 非法时收敛到安全值。 */
export function paginateThreads(
  threads: ThreadView[],
  limit: number,
  offset: number,
): ThreadPage {
  const pageSize = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 20;
  const start = Number.isFinite(offset) && offset >= 0 ? Math.floor(offset) : 0;
  const items = threads.slice(start, start + pageSize);
  return {
    items,
    total: threads.length,
    limit: pageSize,
    offset: start,
    hasMore: start + pageSize < threads.length,
  };
}
