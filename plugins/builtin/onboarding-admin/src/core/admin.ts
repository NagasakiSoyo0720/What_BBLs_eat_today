// 账号管理 pure core（§6.1 管理界面 / §11.2）：用户名规范化与唯一性预检、
// 最后管理员保护、账号与登录记录 ViewModel。规则与 core/identity.rs 对齐。

export interface UserRow {
  id: string;
  username: string;
  displayName: string;
  role: string;
  status: string;
  createdAt: string;
  /** 管理员已注销（服务端 users.revoked=1）：账号行保留、用户名永久占用、不可登录。 */
  revoked: boolean;
}

export interface LoginEvent {
  id: string;
  createdAt: string;
  sourceIp: string;
}

export interface Issue {
  field: string;
  message: string;
}

function rec(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

function s(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** 镜像行 → 账号行（未知字段忽略；缺字段给空串）。 */
export function toUserRows(rows: unknown[]): UserRow[] {
  return rows.map((r) => {
    const o = rec(r);
    return {
      id: s(o.id),
      username: s(o.username),
      displayName: s(o.display_name) || s(o.username),
      role: s(o.role),
      status: s(o.status),
      createdAt: s(o.created_at),
      // 服务端以 INTEGER 0/1 下发；老服务器没有该列时按未注销处理。
      revoked: o.revoked === 1 || o.revoked === true,
    };
  });
}

/** 与 core normalize_username 一致：过滤控制字符后 NFC。 */
export function normalizeUsername(raw: string): string {
  return raw.replace(/\p{Cc}/gu, "").normalize("NFC");
}

/** 与 core validate_username 一致：规范化后 1–64 个 Unicode 字符。 */
export function validateUsername(raw: string): Issue[] {
  const normalized = normalizeUsername(raw);
  const len = [...normalized].length;
  if (len < 1 || len > 64) {
    return [{ field: "username", message: "用户名规范化后需为 1–64 个字符" }];
  }
  return [];
}

export interface CreateUserValidation {
  ok: boolean;
  issues: Issue[];
  normalizedUsername: string;
  /** 本地镜像预检发现的重名（服务器仍是唯一权威）。 */
  duplicateWarning: string | null;
}

/** 建号校验：用户名规则 + 本地重名预检 + 昵称（可空，空则用用户名）。 */
export function validateCreateUser(rawUsername: string, displayName: string, existingUsernames: string[]): CreateUserValidation {
  const issues = validateUsername(rawUsername);
  const normalized = normalizeUsername(rawUsername);
  if ([...displayName].length > 64) {
    issues.push({ field: "displayName", message: "昵称不能超过 64 个字符" });
  }
  const duplicate = existingUsernames.some((u) => normalizeUsername(u) === normalized);
  const duplicateWarning = duplicate
    ? `本地数据中已存在用户「${normalized}」；服务器仍会按 NFC 规范化后全局唯一校验。`
    : null;
  return { ok: issues.length === 0 && !duplicate, issues, normalizedUsername: normalized, duplicateWarning };
}

export interface AdminChange {
  status?: "active" | "disabled";
  role?: "user" | "admin";
}

export interface GuardResult {
  blocked: boolean;
  message: string;
}

function activeAdminCount(users: UserRow[], excludeId?: string): number {
  return users.filter((u) => u.role === "admin" && u.status === "active" && u.id !== excludeId).length;
}

/**
 * 最后管理员保护（§11.2），镜像服务器规则：
 * - 不能停用自己（ADR-10）；
 * - 停用或降级唯一一名 active 管理员会被拒绝。
 */
export function guardAdminChange(users: UserRow[], targetId: string, change: AdminChange, currentUserId: string): GuardResult {
  if (targetId === currentUserId && change.status === "disabled") {
    return { blocked: true, message: "不能停用自己的账号" };
  }
  const target = users.find((u) => u.id === targetId);
  if (!target) return { blocked: true, message: "目标账号不在当前列表中，请重新同步" };
  const removes = target.role === "admin" && target.status === "active" && (change.status === "disabled" || change.role === "user");
  if (removes && activeAdminCount(users, targetId) === 0) {
    return { blocked: true, message: "最后一名有效管理员不可停用或降级" };
  }
  return { blocked: false, message: "" };
}

export function roleLabel(role: string): string {
  return role === "admin" ? "管理员" : "普通用户";
}

export function statusLabel(status: string, revoked = false): string {
  // 已注销优先于停用：两者都不可登录，但注销不可逆、用户名永久占用，必须能看出来。
  if (revoked) return "已注销";
  return status === "active" ? "启用" : status === "disabled" ? "停用" : status;
}

export interface AccountRowView {
  id: string;
  username: string;
  displayName: string;
  role: string;
  roleLabel: string;
  status: string;
  statusLabel: string;
  createdAt: string;
  isSelf: boolean;
  /** 已注销：账号行保留但不可再做任何变更（服务端同样拒绝）。 */
  revoked: boolean;
  /** 当前列表里唯一 active 管理员（界面据此提示保护）。 */
  lastActiveAdmin: boolean;
  disableBlockedReason: string;
  demoteBlockedReason: string;
}

/** 已注销账号上任何写操作的统一拒绝理由。 */
export const REVOKED_BLOCKED_REASON =
  "该账号已注销：用户名永久保留，不可再启用、改角色或重置密码";

/**
 * 已注销账号不出现在界面列表里（用户名仍被服务端永久占用，不可重新注册）。
 *
 * 账号行留在库里是为了维持治理外键与用户名占位；界面没有理由继续展示一个
 * 永远不可用的空壳，所以列表、选人面板都用这份过滤后的视图。
 */
export function visibleUserRows(users: UserRow[]): UserRow[] {
  return users.filter((u) => !u.revoked);
}

export function accountRows(users: UserRow[], currentUserId: string): AccountRowView[] {
  const sorted = [...users].sort((a, b) => a.username.localeCompare(b.username, "zh"));
  return sorted.map((u) => {
    const disable = guardAdminChange(users, u.id, { status: "disabled" }, currentUserId);
    const demote = guardAdminChange(users, u.id, { role: "user" }, currentUserId);
    // 注销优先级最高：先于「不能停用自己」「最后一名管理员」这类常规守卫。
    const blockReason = (fallback: string) => (u.revoked ? REVOKED_BLOCKED_REASON : fallback);
    return {
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.role,
      roleLabel: roleLabel(u.role),
      status: u.status,
      statusLabel: statusLabel(u.status, u.revoked),
      createdAt: u.createdAt,
      isSelf: u.id === currentUserId,
      revoked: u.revoked,
      lastActiveAdmin: u.role === "admin" && u.status === "active" && activeAdminCount(users, u.id) === 0,
      disableBlockedReason: blockReason(disable.blocked ? disable.message : ""),
      demoteBlockedReason: blockReason(demote.blocked ? demote.message : ""),
    };
  });
}

/** UTC ISO 8601 → 展示文本；非 ISO 原样返回（不猜测时区）。 */
export function formatTimestamp(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  if (!m) return iso;
  return `${m[1]} ${m[2]} UTC`;
}

export function toLoginEvents(rows: unknown[]): LoginEvent[] {
  return rows
    .map((r) => {
      const o = rec(r);
      return { id: s(o.id), createdAt: s(o.created_at), sourceIp: s(o.source_ip) };
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

export function isAdmin(user: unknown): boolean {
  return rec(user).role === "admin";
}

export function sessionName(user: unknown): string {
  const o = rec(user);
  return s(o.display_name) || s(o.username);
}

// ---------------------------------------------------------------------------
// E-2：建号交付卡
// ---------------------------------------------------------------------------

export interface Handoff {
  username: string;
  displayName: string;
}

/**
 * 交给同学的登录说明（可一键复制）。
 * 初始密码是服务器统一固定密码，客户端不可能读到明文（ADR-10），
 * 因此文案必须指向"部署服务器时设置的 FIXED_PASSWORD"，不能编一个密码出来。
 */
export function buildHandoffText(handoff: Handoff): string {
  return [
    "WBET（What_BBLs_eat_today）登录信息",
    "",
    `用户名：${handoff.username}`,
    `昵称：${handoff.displayName}`,
    "初始密码：服务器统一固定密码（部署服务器时在 .env 里设置的 FIXED_PASSWORD）",
    "",
    "用法：打开客户端 → 登录 → 底部导航「引导与管理」→ 首次使用向导填写服务器地址。",
    "如果提示密码错误：请让管理员在「账号管理」里点「重置密码」，再核对 FIXED_PASSWORD。",
  ].join("\n");
}
