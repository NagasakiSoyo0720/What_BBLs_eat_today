import { describe, expect, it } from "vitest";
import { messageActions, permissionDisplay } from "./permission";

const OWNER = "owner-1";
const OTHER = "user-2";
const ADMIN = "admin-3";

function flags(viewerId: string, viewerRole: "user" | "admin", reflectionAlive: boolean) {
  return permissionDisplay({ viewerId, viewerRole, ownerId: OWNER, reflectionAlive });
}

describe("权限矩阵：查看", () => {
  it("所有者、非所有者、管理员均可查看", () => {
    expect(flags(OWNER, "user", true).view).toBe(true);
    expect(flags(OTHER, "user", true).view).toBe(true);
    expect(flags(ADMIN, "admin", true).view).toBe(true);
  });
});

describe("权限矩阵：感想写/改/删/重新关联仅所有者", () => {
  it("所有者 + 已存在感想：更新/删除/重新关联可见，创建不可见", () => {
    const p = flags(OWNER, "user", true);
    expect(p.isOwner).toBe(true);
    expect(p.reflection.update).toBe(true);
    expect(p.reflection.remove).toBe(true);
    expect(p.reflection.retarget).toBe(true);
    expect(p.reflection.create).toBe(false);
  });

  it("所有者 + 感想不存在（或已删除）：创建可见，其余不可见", () => {
    const p = flags(OWNER, "user", false);
    expect(p.reflection.create).toBe(true);
    expect(p.reflection.update).toBe(false);
    expect(p.reflection.remove).toBe(false);
    expect(p.reflection.retarget).toBe(false);
  });

  it("非所有者（含管理员）：感想写/改/删/重新关联全部不可见", () => {
    for (const [id, role] of [
      [OTHER, "user"],
      [ADMIN, "admin"],
    ] as const) {
      for (const alive of [true, false]) {
        const p = flags(id, role, alive);
        expect(p.reflection.create).toBe(false);
        expect(p.reflection.update).toBe(false);
        expect(p.reflection.remove).toBe(false);
        expect(p.reflection.retarget).toBe(false);
      }
    }
  });
});

describe("权限矩阵：根留言/直接回复感想仅非所有者", () => {
  it("非所有者可发根留言与直接回复感想（感想存在时）", () => {
    const p = flags(OTHER, "user", true);
    expect(p.composer.rootMessage).toBe(true);
    expect(p.composer.directReflectionReply).toBe(true);
    expect(p.reflection.reply).toBe(true);
  });

  it("感想已删除：禁止新的直接回复，仍可发普通根留言", () => {
    const p = flags(OTHER, "user", false);
    expect(p.composer.rootMessage).toBe(true);
    expect(p.composer.directReflectionReply).toBe(false);
    expect(p.reflection.reply).toBe(false);
  });

  it("所有者不可发根留言或直接回复感想（可回复已有留言）", () => {
    for (const alive of [true, false]) {
      const p = flags(OWNER, "user", alive);
      expect(p.composer.rootMessage).toBe(false);
      expect(p.composer.directReflectionReply).toBe(false);
      expect(p.reflection.reply).toBe(false);
      expect(messageActions(p, OWNER, OTHER).reply).toBe(true);
    }
  });
});

describe("权限矩阵：删除留言", () => {
  it("删自己：双方都允许", () => {
    expect(messageActions(flags(OTHER, "user", true), OTHER, OTHER).remove).toBe(true);
    expect(messageActions(flags(OWNER, "user", true), OWNER, OWNER).remove).toBe(true);
    expect(messageActions(flags(ADMIN, "admin", true), ADMIN, ADMIN).remove).toBe(true);
  });

  it("删他人：课表所有者允许（治理）", () => {
    expect(messageActions(flags(OWNER, "user", true), OWNER, OTHER).remove).toBe(true);
  });

  it("删他人：管理员按治理授权允许", () => {
    expect(messageActions(flags(ADMIN, "admin", true), ADMIN, OTHER).remove).toBe(true);
  });

  it("删他人：普通非所有者不允许", () => {
    expect(messageActions(flags(OTHER, "user", true), OTHER, "user-9").remove).toBe(false);
  });

  it("回复任意留言：双方都允许", () => {
    for (const [id, role] of [
      [OWNER, "user"],
      [OTHER, "user"],
      [ADMIN, "admin"],
    ] as const) {
      expect(messageActions(flags(id, role, true), id, OTHER).reply).toBe(true);
    }
  });
});
