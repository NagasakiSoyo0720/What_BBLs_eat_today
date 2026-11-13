// 权限矩阵 → 界面按钮可见性（§6.5 / §11.8）。
// 服务器权威判定；本模块只把矩阵映射成"显示/隐藏操作"的展示数据，
// 不替代服务器校验，也不据内容自行推断权限。

import type { Role } from "./types";

export interface PermissionInput {
  viewerId: string;
  viewerRole: Role;
  ownerId: string;
  /** 感想存在且未软删除（决定能否新增直接回复） */
  reflectionAlive: boolean;
}

export interface ReflectionActions {
  /** 所有者创建唯一感想（已存在则更新） */
  create: boolean;
  update: boolean;
  remove: boolean;
  retarget: boolean;
  /** 非所有者回复感想（回复只进留言区） */
  reply: boolean;
}

export interface ComposerActions {
  /** 非所有者发布普通根留言 */
  rootMessage: boolean;
  /** 非所有者直接回复感想 */
  directReflectionReply: boolean;
}

export interface PermissionDisplay {
  isOwner: boolean;
  isAdmin: boolean;
  reflectionAlive: boolean;
  /** 查看双方均允许 */
  view: boolean;
  reflection: ReflectionActions;
  composer: ComposerActions;
}

/** 权限矩阵逐格 → 按钮可见性。 */
export function permissionDisplay(input: PermissionInput): PermissionDisplay {
  const isOwner = input.viewerId === input.ownerId;
  const isAdmin = input.viewerRole === "admin";
  const alive = input.reflectionAlive;
  return {
    isOwner,
    isAdmin,
    reflectionAlive: alive,
    view: true,
    reflection: {
      create: isOwner && !alive,
      update: isOwner && alive,
      remove: isOwner && alive,
      retarget: isOwner && alive,
      reply: !isOwner && alive,
    },
    composer: {
      rootMessage: !isOwner,
      directReflectionReply: !isOwner && alive,
    },
  };
}

export interface MessageActions {
  /** 回复他人留言及后续回复：双方允许 */
  reply: boolean;
  /** 删自己的留言（双方）或治理删除他人留言（所有者/管理员） */
  remove: boolean;
}

/**
 * 单条留言的操作可见性。
 * 服务器规则（DeleteOwn OR DeleteOthers）：作者本人 || 课表所有者 ||
 * 管理员（治理授权来源 role == 'admin'，ADR-MAIN-18）。
 */
export function messageActions(
  display: PermissionDisplay,
  viewerId: string,
  targetAuthorId: string,
): MessageActions {
  const isSelf = viewerId === targetAuthorId;
  return {
    reply: true,
    remove: isSelf || display.isOwner || display.isAdmin,
  };
}
