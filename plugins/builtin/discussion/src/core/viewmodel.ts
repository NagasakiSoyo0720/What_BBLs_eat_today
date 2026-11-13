// 讨论视图模型（§6.5 双板块）：感想区与留言区分离，绝不混成时间流。
// 纯函数：输入为已按发生实例过滤的原始行与会话信息，输出渲染所需数据。
// 权限展示只消费 session 与课表 owner；来源状态只消费服务器 link_status。

import { messageActions, permissionDisplay, type MessageActions, type PermissionDisplay } from "./permission";
import {
  compareSnapshots,
  formatEntryLabel,
  isReflectionAlive,
  pickLatestOwnerReflection,
  pickOwnerReflection,
  reflectionStatusBadge,
  type SnapshotComparison,
  type StatusBadge,
} from "./reflection";
import { buildThreads, paginateThreads, type ThreadPage, type ThreadView } from "./thread";
import { formatTimestamp } from "./time";
import type {
  EntryRow,
  InstanceKey,
  MessageRow,
  ReflectionRow,
  Role,
  ScheduleRow,
  UserRow,
} from "./types";

export interface ViewerInfo {
  id: string;
  displayName: string;
  role: Role;
}

export interface ReflectionSection {
  id: string;
  authorName: string;
  content: string;
  updatedAt: string;
  updatedAtDisplay: string;
  status: StatusBadge;
  snapshot: SnapshotComparison;
}

export interface DiscussionViewInput {
  instance: InstanceKey;
  schedule: ScheduleRow | null;
  entry: EntryRow | null;
  reflections: ReflectionRow[];
  messages: MessageRow[];
  users: UserRow[];
  viewer: ViewerInfo;
  timeZone: string;
  threadLimit: number;
  threadOffset: number;
}

export interface DiscussionView {
  instance: InstanceKey;
  found: boolean;
  scheduleOwnerName: string;
  viewer: ViewerInfo & { isOwner: boolean; isAdmin: boolean };
  entryLabel: string;
  reflection: ReflectionSection | null;
  /** 所有者最近一条感想已删除（用于"原感想已删除"与"重新写"入口） */
  reflectionDeleted: boolean;
  permissions: PermissionDisplay;
  threads: ThreadPage;
  /** 当前实例留言总数（含已删除，按根线程分页） */
  messageCount: number;
}

/** 会话行 → 视图用查看者信息。 */
export function viewerFromSession(session: {
  id: string;
  username?: string;
  display_name?: string;
  role?: string;
}): ViewerInfo {
  const displayName =
    session.display_name && session.display_name.length > 0
      ? session.display_name
      : session.username && session.username.length > 0
        ? session.username
        : session.id;
  return {
    id: session.id,
    displayName,
    role: session.role === "admin" ? "admin" : "user",
  };
}

/** 用户行 → id 显示名映射（缺失回退 id）。 */
export function displayNames(users: UserRow[], viewer: ViewerInfo): Record<string, string> {
  const names: Record<string, string> = {};
  for (const u of users) {
    const name = u.display_name && u.display_name.length > 0 ? u.display_name : u.username;
    if (name && name.length > 0) names[u.id] = name;
  }
  names[viewer.id] = viewer.displayName;
  return names;
}

export function buildDiscussionView(input: DiscussionViewInput): DiscussionView {
  const schedule = input.schedule;
  const ownerId = schedule?.owner_id ?? "";
  const names = displayNames(input.users, input.viewer);
  const ownerName = ownerId ? (names[ownerId] ?? ownerId) : "未知所有者";

  const live = pickOwnerReflection(input.reflections, ownerId);
  const latest = pickLatestOwnerReflection(input.reflections, ownerId);
  const reflectionAlive = isReflectionAlive(live);

  const permissions = permissionDisplay({
    viewerId: input.viewer.id,
    viewerRole: input.viewer.role,
    ownerId,
    reflectionAlive,
  });

  const reflection: ReflectionSection | null = live
    ? {
        id: live.id,
        authorName: names[live.author_id] ?? ownerName,
        content: live.content,
        updatedAt: live.updated_at,
        updatedAtDisplay: formatTimestamp(live.updated_at, input.timeZone),
        status: reflectionStatusBadge(live.link_status),
        snapshot: compareSnapshots(live.entry_snapshot, input.entry),
      }
    : null;

  const threads: ThreadView[] = buildThreads(input.messages, {
    names,
    reflectionAlive,
    reflection: live ? { authorId: live.author_id, content: live.content } : null,
    timeZone: input.timeZone,
  });

  return {
    instance: input.instance,
    found: !!schedule,
    scheduleOwnerName: ownerName,
    viewer: {
      ...input.viewer,
      isOwner: permissions.isOwner,
      isAdmin: permissions.isAdmin,
    },
    entryLabel: formatEntryLabel(input.entry),
    reflection,
    reflectionDeleted: !live && latest !== null,
    permissions,
    threads: paginateThreads(threads, input.threadLimit, input.threadOffset),
    messageCount: input.messages.length,
  };
}

/** 单条留言的按钮可见性（壳渲染用）；权限规则仍在 permission 模块。 */
export function actionsForMessage(
  view: DiscussionView,
  targetAuthorId: string,
): MessageActions {
  return messageActions(view.permissions, view.viewer.id, targetAuthorId);
}
