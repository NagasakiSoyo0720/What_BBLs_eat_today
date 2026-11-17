import { describe, expect, it } from "vitest";
import {
  accountRows,
  formatTimestamp,
  guardAdminChange,
  isAdmin,
  normalizeUsername,
  roleLabel,
  sessionName,
  REVOKED_BLOCKED_REASON,
  statusLabel,
  toLoginEvents,
  visibleUserRows,
  toUserRows,
  validateCreateUser,
  validateUsername,
  type UserRow,
} from "./core/admin";

const USERS: UserRow[] = [
  { id: "u1", username: "alice", displayName: "Alice", role: "admin", status: "active", createdAt: "2026-01-01T00:00:00Z", revoked: false },
  { id: "u2", username: "bob", displayName: "Bob", role: "user", status: "active", createdAt: "2026-01-02T00:00:00Z", revoked: false },
  { id: "u3", username: "carol", displayName: "Carol", role: "admin", status: "active", createdAt: "2026-01-03T00:00:00Z", revoked: false },
];

const SOLO_ADMIN: UserRow[] = [
  USERS[0],
  { ...USERS[1] },
  { ...USERS[2], role: "user" },
];

describe("username rules (§11.2)", () => {
  it("normalizes to NFC and strips control characters", () => {
    const decomposed = "cafe\u0301";
    expect(normalizeUsername(decomposed)).toBe("caf\u00e9");
    expect(normalizeUsername("a\u0000b\tc")).toBe("abc");
  });

  it("accepts any format with 1–64 Unicode characters", () => {
    expect(validateUsername("王小明")).toEqual([]);
    expect(validateUsername("a b!@#")).toEqual([]);
    expect(validateUsername("a".repeat(64))).toEqual([]);
    expect(validateUsername("a".repeat(65))).toHaveLength(1);
    expect(validateUsername("\u0000")[0].field).toBe("username");
  });

  it("pre-checks NFC-equivalent duplicates in the local mirror", () => {
    const dup = validateCreateUser("cafe\u0301", "", ["caf\u00e9"]);
    expect(dup.ok).toBe(false);
    expect(dup.duplicateWarning).toContain("caf\u00e9");
    const fresh = validateCreateUser(" 王小明 ", "小明", ["alice"]);
    expect(fresh.ok).toBe(true);
    expect(fresh.normalizedUsername).toBe(" 王小明 ");
  });
});

describe("last admin protection (§11.2)", () => {
  it("blocks disabling the only active admin", () => {
    const guard = guardAdminChange(SOLO_ADMIN, "u1", { status: "disabled" }, "u2");
    expect(guard.blocked).toBe(true);
    expect(guard.message).toContain("最后一名");
  });

  it("blocks demoting the only active admin", () => {
    expect(guardAdminChange(SOLO_ADMIN, "u1", { role: "user" }, "u2").blocked).toBe(true);
  });

  it("allows changes when another active admin remains", () => {
    expect(guardAdminChange(USERS, "u1", { status: "disabled" }, "u3").blocked).toBe(false);
    expect(guardAdminChange(USERS, "u3", { role: "user" }, "u1").blocked).toBe(false);
  });

  it("blocks self-disable and self-demote is allowed if another admin remains", () => {
    expect(guardAdminChange(USERS, "u1", { status: "disabled" }, "u1").blocked).toBe(true);
    expect(guardAdminChange(USERS, "u1", { role: "user" }, "u1").blocked).toBe(false);
    expect(guardAdminChange(SOLO_ADMIN, "u1", { role: "user" }, "u1").blocked).toBe(true);
  });

  it("ignores targets outside the local snapshot", () => {
    expect(guardAdminChange(USERS, "missing", { status: "disabled" }, "u1").blocked).toBe(true);
  });
});

describe("account view models", () => {
  it("maps users with labels, self flag and last-admin marker", () => {
    const rows = accountRows(SOLO_ADMIN, "u1");
    expect(rows.map((r) => r.username)).toEqual(["alice", "bob", "carol"]);
    const alice = rows.find((r) => r.username === "alice")!;
    expect(alice.isSelf).toBe(true);
    expect(alice.lastActiveAdmin).toBe(true);
    expect(alice.disableBlockedReason).toContain("不能停用自己");
    expect(alice.demoteBlockedReason).toContain("最后一名");
    expect(alice.roleLabel).toBe("管理员");
    expect(rows.find((r) => r.username === "bob")!.statusLabel).toBe("启用");
  });

  it("tolerates missing fields from the mirror", () => {
    const rows = toUserRows([{ id: "x", username: "x" }, null]);
    expect(rows[0].displayName).toBe("x");
    expect(rows[1].username).toBe("");
    expect(roleLabel("user")).toBe("普通用户");
    expect(statusLabel("disabled")).toBe("停用");
  });

  it("marks revoked accounts: label 已注销 and freezes every action", () => {
    const revokedRows = toUserRows([
      { id: "u9", username: "gone", display_name: "Gone", role: "user", status: "disabled", created_at: "2026-01-04T00:00:00Z", revoked: true },
    ]);
    expect(revokedRows[0].revoked).toBe(true);

    const rows = accountRows(revokedRows, "u1");
    expect(rows[0].statusLabel).toBe("已注销");
    // 冻结理由优先于「不能停用自己」这类常规守卫。
    expect(rows[0].disableBlockedReason).toBe(REVOKED_BLOCKED_REASON);
    expect(rows[0].demoteBlockedReason).toBe(REVOKED_BLOCKED_REASON);
  });

  it("hides revoked accounts from interface lists", () => {
    const rows = toUserRows([
      { id: "u1", username: "alive", role: "user", status: "active", revoked: false },
      { id: "u2", username: "gone", role: "user", status: "disabled", revoked: true },
    ]);
    expect(visibleUserRows(rows).map((u) => u.username)).toEqual(["alive"]);
  });

  it("treats an absent revoked column as not revoked (old server)", () => {
    const rows = toUserRows([{ id: "u1", username: "a", role: "user", status: "disabled" }]);
    expect(rows[0].revoked).toBe(false);
    expect(statusLabel(rows[0].status, rows[0].revoked)).toBe("停用");
  });

  it("formats timestamps as UTC and keeps unknown formats", () => {
    expect(formatTimestamp("2026-11-01T09:32:10Z")).toBe("2026-11-01 09:32 UTC");
    expect(formatTimestamp("not-a-time")).toBe("not-a-time");
  });

  it("sorts login events newest first", () => {
    const events = toLoginEvents([
      { id: "a", created_at: "2026-11-01T08:00:00Z", source_ip: "10.0.0.2" },
      { id: "b", created_at: "2026-11-02T08:00:00Z", source_ip: null },
    ]);
    expect(events.map((e) => e.id)).toEqual(["b", "a"]);
    expect(events[0].sourceIp).toBe("");
  });

  it("reads the session user", () => {
    expect(isAdmin({ role: "admin" })).toBe(true);
    expect(isAdmin(null)).toBe(false);
    expect(sessionName({ display_name: "小明", username: "x" })).toBe("小明");
  });
});
