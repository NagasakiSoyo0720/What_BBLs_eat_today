// 前端入口（spec 阶段四任务 1）：导航壳 + 核心路由 + 插件注册表。
// 插件经 registerPlugin 自注册（内置与第三方同权，§6）；壳内无业务规则。
import tokens from "./tokens.css";
import statesCss from "./states.css";
import styles from "./styles.css";
import { host } from "./host";
import { registerRoute, startRouter, navigate, setNotFound, setRouteErrorHandler, currentPath } from "./router";
import { createPluginSurface } from "./shadow";
import * as states from "./ui/states";
import { pluginModules, pluginNav, registerNav, registerAlgorithm, resolveEnabled, matchDisabledPluginRoute, pluginRouteAllowed, activatePluginModule, type NavItem, type PluginContext } from "./registry";
import { loadDynamicPlugins, type DynamicLoadFailure } from "./plugin_dynamic";
import { classifyError } from "./errors";
// 内置插件自注册（§6 同权同流程）；side-effect import
import "../../plugins/builtin/onboarding-admin/src/index";
import "../../plugins/builtin/schedule-view/src/index";
import "../../plugins/builtin/course-import/src/index";
import "../../plugins/builtin/compare/src/index";
import "../../plugins/builtin/discussion/src/index";
import { registerCompareAlgorithms } from "../../plugins/builtin/compare/src/index";

function el(tag: string, cls = "", text = ""): HTMLElement {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}

/** CR-01：已启用但加载失败的第三方插件（首页 role="alert" 暴露）。 */
const dynamicLoadFailures: DynamicLoadFailure[] = [];

function makePluginContext(pluginId: string): PluginContext {
  return {
    host,
    registerRoute: (pattern, handler) => {
      // §8.2/§6：插件只能写自己的命名空间，防止抢占 /home、/login 等核心路由。
      if (!pluginRouteAllowed(pluginId, pattern)) {
        throw new Error(`插件路由必须在 /plugins/${pluginId}/... 下：${pattern}`);
      }
      registerRoute(pattern, handler);
    },
    registerNav,
    createSurface: (h) => createPluginSurface(h, pluginId),
    states,
    navigate,
  };
}

function failureReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function renderLoadFailures(root: HTMLElement): void {
  if (dynamicLoadFailures.length === 0) return;
  const box = el("div", "plugin-load-failures");
  box.setAttribute("role", "alert");
  box.append(el("p", "", "已启用但加载失败："));
  const list = document.createElement("ul");
  for (const failure of dynamicLoadFailures) {
    list.append(el("li", "", `${failure.pluginId}：${failure.reason}`));
  }
  box.append(list);
  root.append(box);
}

function navLink(item: NavItem): HTMLElement {
  const a = document.createElement("a");
  a.href = `#${item.path}`;
  a.textContent = item.label;
  const cur = currentPath();
  if (cur === item.path || (item.path !== "/home" && cur.startsWith(item.path + "/"))) {
    a.setAttribute("aria-current", "page");
  }
  return a;
}

function renderNav(nav: HTMLElement): void {
  nav.replaceChildren();
  nav.appendChild(el("p", "nav-title", "课表比对"));
  nav.appendChild(navLink({ label: "首页", path: "/home" }));
  nav.appendChild(navLink({ label: "设置", path: "/settings" }));
  if (pluginNav.length > 0) {
    nav.appendChild(el("p", "nav-section", "插件"));
    for (const item of pluginNav) nav.appendChild(navLink(item));
  }
}

function registerCoreRoutes(): void {
  registerRoute("/login", (root) => {
    root.replaceChildren();
    root.appendChild(el("h1", "", "登录"));
    const form = document.createElement("form");
    const u = document.createElement("input");
    u.placeholder = "用户名";
    u.required = true;
    const p = document.createElement("input");
    p.type = "password";
    p.placeholder = "固定密码";
    p.required = true;
    const btn = document.createElement("button");
    btn.textContent = "登录";
    form.append(u, p, btn);
    root.appendChild(form);
    const box = el("div");
    root.appendChild(box);
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      states.renderLoading(box, "登录中");
      host
        .sessionLogin(u.value, p.value)
        .then(() => navigate("/home"))
        .catch((e) => {
          // A-3：断网不能报"密码错误"；按阶段给一句人话 + 下一步，机器串折叠。
          const h = classifyError(e);
          states.renderError(box, { what: h.title, why: h.next, action: "重试" });
        });
    });
  });

  registerRoute("/home", async (root) => {
    states.renderLoading(root);
    const user = await host.sessionCurrent();
    root.replaceChildren();
    root.appendChild(el("h1", "", "课表比对"));
    renderLoadFailures(root);
    // 四态组件会清空传入容器：用独立 slot，避免把标题与状态行一并清掉。
    const slot = el("div", "home-slot");
    root.appendChild(slot);
    if (!user) {
      // C-4：断网/未登录但有本机缓存时，不假装"什么都没有"——给出只读入口与数据截止时间。
      const offline = await host.syncStatus().catch(() => null);
      if (offline && offline.lastSyncAt && offline.cursor > 0) {
        const banner = el(
          "p",
          "notice-warn",
          `离线只读：当前未登录，本机缓存的数据截至 ${offline.lastSyncAt}。可查看已同步的课表；发布与编辑需要重新登录。`,
        );
        root.insertBefore(banner, slot);
        const table = document.createElement("table");
        const head = document.createElement("tr");
        for (const h of ["插件", "版本", "作者"]) {
          const th = document.createElement("th");
          th.textContent = h;
          head.appendChild(th);
        }
        table.appendChild(head);
        const plugins = (await host.pluginList().catch(() => [])) as Array<Record<string, unknown>>;
        for (const p of plugins.filter((x) => x["status"] === "enabled")) {
          const tr = document.createElement("tr");
          for (const k of ["pluginId", "version", "author"]) {
            const td = document.createElement("td");
            td.textContent = String(p[k] ?? "");
            tr.appendChild(td);
          }
          table.appendChild(tr);
        }
        slot.append(el("p", "status-line", "本机已安装并启用的插件（只读）："), table);
        const loginBtn = document.createElement("button");
        loginBtn.textContent = "登录以同步最新数据";
        loginBtn.addEventListener("click", () => navigate("/login"));
        slot.appendChild(loginBtn);
        return;
      }
      states.renderEmpty(
        slot,
        "尚未登录",
        "登录后即可设置学期与课表、导入 PDF、并与同学比对共同空闲时间。",
        "去登录",
        () => navigate("/login"),
      );
      return;
    }
    const st = await host.syncStatus();
    // A-2：连接状态以「最近一次成功同步」为口径；只看底层状态位会把
    // "刚启动还没握手"说成异常，也会把"改错了地址但内存里还是旧连接"说成正常。
    root.insertBefore(
      el(
        "p",
        "status-line",
        st.lastSyncAt
          ? `最近同步成功：${st.lastSyncAt}・数据截止游标 ${st.cursor}・当前状态 ${st.status}`
          : `尚未同步成功・当前状态 ${st.status}`,
      ),
      slot,
    );
    const plugins = (await host.pluginList()) as Array<Record<string, unknown>>;
    const enabled = plugins.filter((p) => p["status"] === "enabled");
    if (enabled.length === 0) {
      states.renderEmpty(
        slot,
        "还没有启用中的插件",
        "课表视图、比对、PDF 导入、感想留言都以插件形式提供；可在管理界面安装或启用。",
      );
      return;
    }
    const table = document.createElement("table");
    const thead = document.createElement("tr");
    for (const h of ["插件", "版本", "作者"]) {
      const th = document.createElement("th");
      th.textContent = h;
      thead.appendChild(th);
    }
    table.appendChild(thead);
    for (const p of enabled) {
      const tr = document.createElement("tr");
      for (const k of ["pluginId", "version", "author"]) {
        const td = document.createElement("td");
        td.textContent = String(p[k] ?? "");
        tr.appendChild(td);
      }
      table.appendChild(tr);
    }
    slot.appendChild(table);
  });

  registerRoute("/settings", async (root) => {
    states.renderLoading(root);
    const caps = await host.platformCapabilities();
    root.replaceChildren();
    root.appendChild(el("h1", "", "设置"));
    const table = document.createElement("table");
    const rows: Array<[string, boolean]> = [
      ["开机自启", caps.canAutostart],
      ["服务器模式", caps.canServerMode],
      ["文件选择器", caps.canFilePicker],
      ["自定义数据目录", caps.canCustomDataDir],
    ];
    for (const [name, on] of rows) {
      const tr = document.createElement("tr");
      const td1 = document.createElement("td");
      td1.textContent = name;
      const td2 = document.createElement("td");
      td2.textContent = on ? "可用" : "不可用";
      tr.append(td1, td2);
      table.appendChild(tr);
    }
    root.appendChild(table);
    root.appendChild(
      el("p", "status-line", "服务器地址、证书指纹与数据目录迁移在「引导与管理」插件中设置。"),
    );
    const out = document.createElement("button");
    out.className = "secondary";
    out.textContent = "退出登录";
    out.addEventListener("click", () => {
      void host.sessionLogout().then(() => navigate("/login"));
    });
    root.appendChild(out);

    // A-4：显式重新同步入口（轮询之外的手动兜底），清缓存前二次确认。
    const syncBox = el("div", "settings-sync");
    root.appendChild(el("h2", "", "同步"));
    const resync = document.createElement("button");
    resync.className = "secondary";
    resync.textContent = "重新同步（清空本地镜像）";
    resync.addEventListener("click", () => {
      if (!window.confirm("将清空本机镜像并按游标 0 从服务器全量重拉。未发布的本机草稿会被服务器现状覆盖，确定继续？")) {
        return;
      }
      states.renderLoading(syncBox, "重新同步中");
      host
        .syncResync()
        .then((r) => {
          syncBox.replaceChildren();
          syncBox.appendChild(el("p", "status-line", `同步完成：应用 ${r.applied} 条变更，游标 ${r.cursor}。`));
        })
        .catch((e) => {
          const h = classifyError(e);
          syncBox.replaceChildren();
          syncBox.appendChild(el("p", "status-line", `同步失败：${h.title}。${h.next}`));
        });
    });
    root.appendChild(resync);
    root.appendChild(syncBox);
  });
}

async function boot(): Promise<void> {
  // A-1：外壳（导航/首页/设置/登录）不在 Shadow Root 内，必须自己拿到设计 token；
  // 只注入 styles.css 会让所有 var(--color-*) 失效，退化成白底黑字。
  // Shadow Root 内仍各自注入一份（§8.4：插件不得跨边界继承），此处只补外壳所需。
  const style = document.createElement("style");
  style.textContent = tokens + "\n" + statesCss + "\n" + styles;
  document.head.appendChild(style);
  const app = document.getElementById("app");
  if (!app) throw new Error("missing #app");
  app.replaceChildren();
  const shell = el("div", "shell");
  const nav = el("nav", "nav");
  const main = el("main", "main");
  shell.append(nav, main);
  app.appendChild(shell);

  // 核心路由先注册：match() 先注册先命中，插件（含第三方）不得覆盖 /home、/login。
  registerCoreRoutes();

  // §6/§4.6：内置插件也尊重 plugin_records 的启用状态；停用后重启即不再注册。
  // 查询失败或开发模式（pluginList 为空）时默认全部启用，避免启动后白屏。
  const pluginRecords = (await host.pluginList().catch(() => null)) as
    | Array<Record<string, unknown>>
    | null;

  const disabledBuiltinPlugins: string[] = [];
  for (const m of pluginModules) {
    if (!resolveEnabled(m.pluginId, pluginRecords)) {
      disabledBuiltinPlugins.push(m.pluginId);
      continue;
    }
    // §6.4：内置插件走与第三方 Blob 相同的入口校验/执行点，失败也进同一清单。
    try {
      await activatePluginModule(m.pluginId, m, makePluginContext);
    } catch (error) {
      dynamicLoadFailures.push({ pluginId: m.pluginId, reason: failureReason(error) });
    }
  }

  // compare:v1 前端算法提供器接入 host 分发（ADR-MAIN-37）；compare 停用时不注册。
  if (resolveEnabled("compare", pluginRecords)) {
    for (const [name, fn] of Object.entries(registerCompareAlgorithms()) as [string, import("./registry").AlgorithmFn][]) {
      registerAlgorithm(name, fn);
    }
  }

  // CR-01：内置插件注册后加载已启用的第三方插件；失败只记录，不阻断启动。
  try {
    const response = await host.pluginLoadables();
    dynamicLoadFailures.push(...(await loadDynamicPlugins(response, makePluginContext)));
  } catch (error) {
    dynamicLoadFailures.push({ pluginId: "插件加载接口", reason: failureReason(error) });
  }

  setRouteErrorHandler((root, error, retry) => {
    states.renderError(root, {
      what: "页面加载失败",
      why: failureReason(error),
      action: "重试",
      onAction: retry,
    });
    const back = document.createElement("button");
    back.className = "secondary";
    back.textContent = "返回首页";
    back.addEventListener("click", () => navigate("/home"));
    root.append(back);
  });
  setNotFound((root) => {
    // §6：被停用的内置插件路径给出明确提示，而不是裸 404。
    const disabledId = matchDisabledPluginRoute(currentPath(), disabledBuiltinPlugins);
    if (disabledId) {
      states.renderError(root, {
        what: "插件已禁用",
        why: `${disabledId} 已被停用；可在「插件管理」中重新启用并重启客户端。`,
        action: "返回首页",
        onAction: () => navigate("/home"),
      });
      return;
    }
    states.renderError(root, {
      what: "页面不存在",
      why: "该路由未注册",
      action: "返回首页",
      onAction: () => navigate("/home"),
    });
  });
  renderNav(nav);
  window.addEventListener("hashchange", () => renderNav(nav));
  startRouter(main);
}

void boot();