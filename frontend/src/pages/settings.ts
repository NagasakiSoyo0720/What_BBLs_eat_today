// 登录、设置和账号管理（6.7）：一个目录项下的同一页面，按登录态与权限显示不同区段。
// 账号规则与登录记录解析复用 onboarding-admin 的纯 core，不在这里重写权限矩阵。
import { host } from "../host";
import { navigate } from "../router";
import * as states from "../ui/states";
import { classifyError } from "../errors";
import {
  accountRows,
  formatTimestamp as formatAdminTimestamp,
  guardAdminChange,
  isAdmin,
  REVOKED_BLOCKED_REASON,
  sessionName,
  toLoginEvents,
  toUserRows,
  validateCreateUser,
  visibleUserRows,
  type UserRow,
} from "../../../plugins/builtin/onboarding-admin/src/core/admin";
import { parseWriteResult, reasonText } from "../../../plugins/builtin/onboarding-admin/src/core/api";
import { badge, button, el, field, input, meta, note, pageHead, routeLink, section, table } from "../ui/kit";
import { renderLoginForm } from "./login";

interface Flash {
  text: string;
  tone: "ok" | "bad";
}

interface SessionInfo {
  id: string;
  username?: string;
  display_name?: string;
  role?: string;
}

function formatFingerprint(raw: string): string {
  if (!raw) return "未配置";
  const clean = raw.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  return clean.replace(/(.{2})(?=.)/g, "$1 ");
}

function when(iso: string | null): string {
  if (!iso) return "尚无同步记录";
  return iso.replace("T", " ").replace(/\.\d+Z$/, "").replace(/Z$/, "");
}

async function safeWrite(method: string, path: string, body: unknown): Promise<ReturnType<typeof parseWriteResult>> {
  try {
    return parseWriteResult(await host.dataWrite(method, path, body));
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const offline = /transport|tls|dns|timed out|connect/i.test(raw);
    return parseWriteResult({
      status: 0,
      body: { code: offline ? "OFFLINE" : "HOST_UNAVAILABLE", message: raw },
    });
  }
}

function flashBlock(flash: Flash | null): HTMLElement {
  if (!flash) return el("div");
  return note(flash.text, { title: flash.tone === "ok" ? "已完成" : "没有完成", kind: flash.tone === "ok" ? "ink" : "muted" });
}

function connectionSection(cfg: { serverUrl: string; certFingerprint: string; dataDir: string }, sync: { status: string; lastSyncAt: string | null; cursor: number }, rerender: (flash?: Flash) => void): HTMLElement {
  const body = el("div", "settings-stack");
  body.appendChild(
    table(
      ["项目", "当前值"],
      [
        ["服务器地址", cfg.serverUrl || "未配置"],
        ["证书指纹", formatFingerprint(cfg.certFingerprint)],
        ["数据目录", cfg.dataDir || "未记录"],
        ["最近同步", `${when(sync.lastSyncAt)} · 游标 ${sync.cursor} · ${sync.status === "Connected" ? "已连接" : sync.status === "SchemaMismatch" ? "版本不兼容" : "未连接"}`],
      ],
    ),
  );

  const details = document.createElement("details");
  details.className = "settings-details";
  const summary = document.createElement("summary");
  summary.textContent = "修改连接设置";
  details.appendChild(summary);
  details.appendChild(el("p", "k-field-hint", "先探测握手成功再保存；指纹不符会停在这一步，不会写入"));

  const url = input("https://…", cfg.serverUrl);
  const fp = input("证书指纹（SHA-256）", cfg.certFingerprint);
  details.append(field("服务器地址", url), field("证书指纹", fp));
  const result = el("div", "k-state-slot");
  const save = button("探测并保存", {
    kind: "primary",
    onClick: () => {
      states.renderLoading(result, "正在探测");
      host
        .configProbe(url.value.trim(), fp.value.trim())
        .then(async (probe) => {
          if (!probe.ok) {
            result.replaceChildren();
            const h = classifyError(probe.message);
            states.renderError(result, { what: h.title, why: h.next, action: "修正后重试" });
            return;
          }
          const saved = await host.configSet(url.value.trim(), fp.value.trim(), true);
          result.replaceChildren();
          if (!saved.ok) {
            const h = classifyError(saved.message);
            states.renderError(result, { what: h.title, why: h.next, action: "修正后重试" });
            return;
          }
          rerender({ text: "连接设置已保存，握手成功", tone: "ok" });
        })
        .catch((error) => {
          const h = classifyError(error);
          result.replaceChildren();
          states.renderError(result, { what: h.title, why: h.next, action: "重试" });
        });
    },
  });
  details.append(save, result);
  body.appendChild(details);

  const resync = button("清空镜像并重新同步", {
    kind: "danger",
    onClick: () => {
      const agreed = window.confirm(
        "将清空本机镜像并按游标 0 从服务器全量重拉，未上传的本地校对结果会被服务器现状覆盖，确定继续？",
      );
      if (!agreed) return;
      const box = el("div", "k-state-slot");
      body.appendChild(box);
      states.renderLoading(box, "重新同步中");
      host
        .syncResync()
        .then((r) => {
          rerender({ text: `重新同步完成：应用 ${r.applied} 条变更，游标 ${r.cursor}`, tone: "ok" });
        })
        .catch((error) => {
          const h = classifyError(error);
          box.replaceChildren();
          states.renderError(box, { what: h.title, why: h.next, action: "重试" });
        });
    },
  });
  const actions = el("div", "settings-actions");
  actions.appendChild(resync);
  body.appendChild(actions);
  return section("服务器、证书与同步", body);
}

async function adminSection(session: SessionInfo, rerender: (flash?: Flash) => void): Promise<HTMLElement> {
  const body = el("div", "settings-stack");
  let allUsers: UserRow[] = [];
  try {
    allUsers = toUserRows(await host.dataQuery("users"));
  } catch (error) {
    body.appendChild(note(`账号列表读取失败：${error instanceof Error ? error.message : String(error)}`, { kind: "muted" }));
    return section("管理员账号管理", body);
  }
  // 已注销账号不在列表里出现（用户名仍被永久占用）；重名预检仍按全集，免得反复试一个不可能建成功的名字。
  const users = visibleUserRows(allUsers);
  const hiddenCount = allUsers.length - users.length;
  const rowsView = accountRows(users, session.id);

  const username = input("新账号用户名");
  const display = input("昵称（可空）");
  const createBox = el("div", "settings-create");
  const createResult = el("div", "k-state-slot");
  createBox.append(
    field("用户名", username),
    field("昵称", display),
    button("建号", {
      onClick: () => {
        const v = validateCreateUser(username.value, display.value, allUsers.map((u) => u.username));
        if (!v.ok) {
          createResult.replaceChildren();
          states.renderError(createResult, {
            what: "这个用户名不能建号",
            why: v.duplicateWarning ?? v.issues[0]?.message ?? "未通过校验",
            action: "换一个用户名后重试",
          });
          return;
        }
        void safeWrite("POST", "/api/v1/admin/users", {
          username: v.normalizedUsername,
          display_name: display.value.trim() || v.normalizedUsername,
        }).then((out) => {
          rerender(
            out.ok
              ? { text: `已创建账号「${v.normalizedUsername}」，初始密码是服务器统一固定密码`, tone: "ok" }
              : { text: `建号失败：${reasonText(out)}`, tone: "bad" },
          );
        });
      },
    }),
    createResult,
  );
  body.appendChild(el("p", "k-field-hint", "新同学登录即自动占坑；这里建号只作辅助，账号列表以服务器同步结果为准"));
  body.appendChild(createBox);

  const rows: Array<Array<Node | string>> = rowsView.map((u) => {
    const actions = el("div", "settings-row-actions");
    const nextStatus = u.status === "active" ? "disabled" : "active";
    // 已注销账号冻结：服务端也会拒绝，界面先拦住以免点了才报错。
    const statusGuard = u.revoked
      ? { blocked: true, message: REVOKED_BLOCKED_REASON }
      : guardAdminChange(users, u.id, { status: nextStatus }, session.id);
    actions.appendChild(
      button(u.status === "active" ? "停用" : "启用", {
        disabled: statusGuard.blocked,
        title: statusGuard.message,
        onClick: () => {
          void safeWrite("PATCH", `/api/v1/admin/users/${encodeURIComponent(u.id)}`, { status: nextStatus }).then(
            (out) =>
              rerender(
                out.ok
                  ? { text: `${u.username} 已${nextStatus === "disabled" ? "停用" : "启用"}`, tone: "ok" }
                  : { text: `操作失败：${reasonText(out)}`, tone: "bad" },
              ),
          );
        },
      }),
    );
    const roleSelect = document.createElement("select");
    roleSelect.className = "k-input";
    for (const [value, label] of [
      ["user", "普通用户"],
      ["admin", "管理员"],
    ] as const) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      option.selected = u.role === value;
      roleSelect.appendChild(option);
    }
    roleSelect.setAttribute("aria-label", `${u.username} 的角色`);
    roleSelect.disabled = u.revoked;
    if (u.revoked) roleSelect.title = REVOKED_BLOCKED_REASON;
    roleSelect.addEventListener("change", () => {
      const target = roleSelect.value as "user" | "admin";
      const guard = guardAdminChange(users, u.id, { role: target }, session.id);
      if (guard.blocked) {
        roleSelect.value = u.role;
        rerender({ text: guard.message, tone: "bad" });
        return;
      }
      void safeWrite("PATCH", `/api/v1/admin/users/${encodeURIComponent(u.id)}`, { role: target }).then((out) =>
        rerender(
          out.ok
            ? { text: `${u.username} 的角色已调整为${target === "admin" ? "管理员" : "普通用户"}`, tone: "ok" }
            : { text: `操作失败：${reasonText(out)}`, tone: "bad" },
        ),
      );
    });
    actions.appendChild(roleSelect);
    actions.appendChild(
      button("重置密码", {
        disabled: u.revoked,
        title: u.revoked ? REVOKED_BLOCKED_REASON : "",
        onClick: () => {
          void safeWrite("POST", `/api/v1/admin/users/${encodeURIComponent(u.id)}/reset-password`, {}).then((out) =>
            rerender(
              out.ok
                ? { text: `${u.username} 的密码已重置为服务器统一固定密码`, tone: "ok" }
                : { text: `重置失败：${reasonText(out)}`, tone: "bad" },
            ),
          );
        },
      }),
    );
    // 注销：账号行保留（治理外键与用户名），但不可登录、不占名额、内容对其他用户不可见。
    // 复用与停用相同的管理员守卫（不能注销自己、不能注销最后一名有效管理员）。
    const revokeGuard = u.revoked
      ? { blocked: true, message: "该账号已注销" }
      : guardAdminChange(users, u.id, { status: "disabled" }, session.id);
    actions.appendChild(
      button("注销", {
        disabled: revokeGuard.blocked,
        title: revokeGuard.blocked ? revokeGuard.message : "注销后不可恢复；用户名永久保留，账号不再占名额",
        onClick: () => {
          const confirmed = window.confirm(
            `确认注销账号「${u.username}」？\n\n` +
              "该账号将不能登录、不再占用 6 人名额；其课表、感想与留言对其他用户隐藏。\n" +
              "账号行与用户名永久保留，操作不可撤销。",
          );
          if (!confirmed) return;
          void safeWrite("POST", `/api/v1/admin/users/${encodeURIComponent(u.id)}/revoke`, {}).then((out) =>
            rerender(
              out.ok
                ? { text: `${u.username} 已注销`, tone: "ok" }
                : { text: `注销失败：${reasonText(out)}`, tone: "bad" },
            ),
          );
        },
      }),
    );
    const flags: string[] = [];
    if (u.isSelf) flags.push("本人");
    if (u.lastActiveAdmin) flags.push("最后一名管理员");
    if (u.disableBlockedReason) flags.push(u.disableBlockedReason);
    const name = el("div");
    name.append(el("span", "", u.username), u.isSelf ? meta("（本人）") : document.createTextNode(""));
    return [name, u.displayName, u.roleLabel, badge(u.statusLabel), formatAdminTimestamp(u.createdAt), actions, flags.join("；")];
  });
  if (rowsView.length === 0) {
    body.appendChild(el("p", "k-field-hint", "还没有账号数据；等待首次同步后这里会显示服务器上的账号"));
  } else {
    body.appendChild(table(["用户名", "昵称", "角色", "状态", "创建时间", "操作", "备注"], rows));
    if (hiddenCount > 0) {
      body.appendChild(
        note(`另有 ${hiddenCount} 个已注销账号不在列表中显示：用户名仍被永久占用，不可重新注册，也不占名额。`, {
          kind: "muted",
        }),
      );
    }
  }

  const sessionId = input("会话 ID");
  const revokeBox = el("div", "settings-create");
  revokeBox.append(
    el("p", "k-field-hint", "吊销按会话 ID 执行；规格端点未提供会话列表接口，需要已知 ID"),
    field("会话 ID", sessionId),
    button("吊销会话", {
      onClick: () => {
        const id = sessionId.value.trim();
        if (!id) {
          rerender({ text: "请填写会话 ID", tone: "bad" });
          return;
        }
        void safeWrite("POST", `/api/v1/admin/sessions/${encodeURIComponent(id)}/revoke`, {}).then((out) =>
          rerender(out.ok ? { text: "会话已吊销", tone: "ok" } : { text: `吊销失败：${reasonText(out)}`, tone: "bad" }),
        );
      },
    }),
  );
  body.appendChild(revokeBox);
  return section("管理员账号管理", body);
}

async function loginRecordsSection(): Promise<HTMLElement> {
  const body = el("div");
  try {
    const result = await host.dataGet("/api/v1/users/me/logins");
    const out = parseWriteResult(result);
    if (!out.ok) {
      body.appendChild(note(`读取最近登录记录失败：${reasonText(out)}`, { kind: "muted" }));
      return section("我的最近登录记录", body);
    }
    const events = toLoginEvents(Array.isArray(result.body) ? result.body : []);
    if (events.length === 0) {
      body.appendChild(el("p", "k-field-hint", "还没有登录记录；下次登录后这里会显示时间与来源 IP"));
      return section("我的最近登录记录", body);
    }
    body.appendChild(
      table(
        ["登录时间", "来源 IP"],
        events.map((e) => [formatAdminTimestamp(e.createdAt), e.sourceIp || "未记录"]),
      ),
    );
  } catch (error) {
    body.appendChild(note(`当前内核不接受只读 GET：${error instanceof Error ? error.message : String(error)}`, { kind: "muted" }));
  }
  return section("我的最近登录记录", body);
}

export async function renderSettingsPage(root: HTMLElement, flash: Flash | null = null): Promise<void> {
  states.renderLoading(root, "加载设置");

  let session: SessionInfo | null = null;
  try {
    session = (await host.sessionCurrent()) as SessionInfo | null;
  } catch {
    session = null;
  }
  const cfg = await host.configGet().catch(() => ({ serverUrl: "", certFingerprint: "", dataDir: "" }));
  const sync = await host.syncStatus().catch(() => ({ status: "Disconnected", lastSyncAt: null, cursor: 0 }));

  const rerender = (next?: Flash): void => {
    void renderSettingsPage(root, next ?? null);
  };

  root.replaceChildren();
  const page = el("div", "settings-page");

  if (!session || !session.id) {
    page.appendChild(
      renderLoginForm({
        onSuccess: () => {
          void renderSettingsPage(root, { text: "已登录", tone: "ok" });
        },
      }),
    );
    const needsConnection = cfg.serverUrl.trim() === "" || sync.status !== "Connected";
    if (needsConnection) {
      page.appendChild(
        note(
          sync.status === "Connected"
            ? "第一次连接前需要填写服务器地址与证书指纹"
            : "当前未连接服务器：可以直接填写地址与证书指纹，探测成功后保存",
          { title: "连接配置", kind: "muted" },
        ),
      );
      page.appendChild(
        connectionSection(cfg, sync, (next) => {
          void renderSettingsPage(root, next ?? null);
        }),
      );
    }
    root.appendChild(page);
    return;
  }

  page.appendChild(pageHead("登录、设置和账号管理", meta(`当前账号：${sessionName(session)}（${session.username ?? "未记录用户名"}）`)));
  page.appendChild(flashBlock(flash));

  // ① 当前账号与退出登录
  const account = el("div", "settings-account");
  account.appendChild(
    meta(
      [
        `角色：${isAdmin(session) ? "管理员" : "普通用户"}`,
        `账号：${session.username ?? "未记录"}`,
        `服务器：${cfg.serverUrl || "未配置"}`,
      ].join(" · "),
    ),
  );
  const logout = button("退出登录", {
    onClick: () => {
      void host.sessionLogout().then(() => navigate("/login"));
    },
  });
  account.appendChild(logout);
  page.appendChild(section("当前账号", account));

  // ② 我的作息
  const timeBox = el("div");
  timeBox.appendChild(el("p", "k-field-hint", "作息是分钟刻度的依据；被已发布课表引用的作息修改时仍按业务规则复制与保护"));
  timeBox.appendChild(routeLink("编辑我的作息", "/plugins/schedule-view/time-config"));
  page.appendChild(section("我的作息", timeBox));

  // ③ 服务器、证书与同步
  page.appendChild(connectionSection(cfg, sync, rerender));

  // ④ 最近登录
  page.appendChild(await loginRecordsSection());

  // ⑤ 管理员账号管理
  if (isAdmin(session)) {
    page.appendChild(await adminSection(session, rerender));
  }

  root.appendChild(page);
}
