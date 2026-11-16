// 前端入口（redesign 壳层）：目录分发 + 核心路由 + 插件注册表 + 常驻状态带。
// 壳层只组装：目录、页面、状态带；首页删除营销结构，业务仍在各插件内。
import tokensCss from "./tokens.css";
import statesCss from "./states.css";
import stylesCss from "./styles.css";
import kitCss from "./ui/kit.css";
import { host } from "./host";
import { registerRoute, startRouter, navigate, setNotFound, setRouteErrorHandler, currentPath } from "./router";
import { createPluginSurface } from "./shadow";
import * as states from "./ui/states";
import { pluginModules, pluginNav, registerNav, registerAlgorithm, resolveEnabled, matchDisabledPluginRoute, pluginRouteAllowed, activatePluginModule, type PluginContext } from "./registry";
import { loadDynamicPlugins, type DynamicLoadFailure } from "./plugin_dynamic";
import { classifyError } from "./errors";
import { DIRECTORY, activeItem, pageTitleFor, visibleDirectory, type DirectoryItem } from "./content/navigation";
import { StatusBand } from "./ui/status-band";
import { el } from "./ui/kit";
// 内置插件自注册（§6 同权同流程）；side-effect import
import "../../plugins/builtin/onboarding-admin/src/index";
import "../../plugins/builtin/schedule-view/src/index";
import "../../plugins/builtin/course-import/src/index";
import "../../plugins/builtin/compare/src/index";
import "../../plugins/builtin/discussion/src/index";
import { registerCompareAlgorithms } from "../../plugins/builtin/compare/src/index";

/** 产品名（用户可见层）：首页只用全称；其余页面只用 WBET。 */
const BRAND_SHORT = "WBET";
const BRAND_LONG = "What BBLs eat today";

/** 已激活的内置插件，用于与目录 descriptor 对齐；停用项对应目录项不显示。 */
const enabledPlugins = new Set<string>();
const builtinPluginIds = new Set(pluginModules.map((m) => m.pluginId));

/** 已启用但加载失败的第三方插件（role="alert" 暴露）。 */
const dynamicLoadFailures: DynamicLoadFailure[] = [];

let statusBand: StatusBand | null = null;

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

function navItemNode(item: DirectoryItem, activeId: string | null): HTMLElement {
  const a = document.createElement("a");
  a.className = "nav-item";
  a.href = `#${item.path}`;
  a.dataset.navId = item.id;
  if (activeId === item.id) a.setAttribute("aria-current", "page");
  const head = el("span", "nav-item-head");
  head.append(el("span", "nav-index", String(item.order)), el("span", "nav-label", item.label));
  a.appendChild(head);
  if (item.description) a.appendChild(el("span", "nav-desc", item.description));
  return a;
}

/** 第三方插件目录项：九项之后，形态与内置项一致，说明由壳层如实标注。 */
function extraItemNode(path: string, label: string, order: number, activeId: string | null): HTMLElement {
  const a = document.createElement("a");
  a.className = "nav-item";
  a.href = `#${path}`;
  a.dataset.navId = `extra-${path}`;
  if (activeId === `extra-${path}`) a.setAttribute("aria-current", "page");
  const head = el("span", "nav-item-head");
  head.append(el("span", "nav-index", String(order)), el("span", "nav-label", label));
  a.appendChild(head);
  a.appendChild(el("span", "nav-desc", "第三方插件页面"));
  return a;
}

/** 目录：九项固定顺序；内置插件停用则隐藏对应项；第三方插件排在其后。 */
function renderNav(nav: HTMLElement): void {
  const path = currentPath();
  const items = visibleDirectory(enabledPlugins);
  const active = activeItem(path, items);
  const activeId = active ? active.id : null;

  nav.replaceChildren();
  nav.appendChild(el("div", "brand", BRAND_SHORT));

  const list = el("div", "nav-list");
  for (const item of items) list.appendChild(navItemNode(item, activeId));

  const directoryPaths = new Set(DIRECTORY.map((item) => item.path));
  const extras = pluginNav.filter((item) => {
    if (directoryPaths.has(item.path)) return false;
    const m = /^\/plugins\/([a-z0-9-]+)/.exec(item.path);
    return !(m && builtinPluginIds.has(m[1]));
  });
  extras.forEach((item, index) => {
    list.appendChild(extraItemNode(item.path, item.label, items.length + index + 1, activeId));
  });
  nav.appendChild(list);

  if (dynamicLoadFailures.length > 0) {
    const box = el("div", "nav-load-failure");
    box.setAttribute("role", "alert");
    box.appendChild(el("p", "", "已启用但加载失败"));
    const ul = document.createElement("ul");
    for (const failure of dynamicLoadFailures) {
      ul.append(el("li", "", `${failure.pluginId}：${failure.reason}`));
    }
    box.appendChild(ul);
    nav.appendChild(box);
  }
}

/** 首页：Stage 2 之前的旧结构；壳层已换新，文案与结构在 Stage 2 替换。 */
function renderLegacyHome(root: HTMLElement, loggedIn: boolean): void {
  const hero = el("header", "prose");
  hero.append(
    el("p", "", `${BRAND_SHORT} · ${BRAND_LONG}`),
    el("h1", "", "今天吃什么，先看课表。"),
    el("p", "", "课表、导入、比对与感想收在一处：先设置学期，再导入课表，最后和同学约一顿饭。"),
  );
  const primary = el("button", "", loggedIn ? "进入课表" : "登录 WBET");
  primary.addEventListener("click", () => navigate(loggedIn ? "/plugins/schedule-view" : "/login"));
  hero.appendChild(primary);
  root.appendChild(hero);
}

function registerCoreRoutes(): void {
  registerRoute("/login", (root) => {
    root.replaceChildren();
    root.appendChild(el("h1", "", "登录、设置和账号管理"));
    const form = document.createElement("form");
    form.className = "form-card";
    const uField = el("div", "field");
    const uLabel = document.createElement("label");
    uLabel.textContent = "用户名";
    const u = document.createElement("input");
    u.placeholder = "用户名";
    u.required = true;
    uField.append(uLabel, u);
    const pField = el("div", "field");
    const pLabel = document.createElement("label");
    pLabel.textContent = "固定密码";
    const p = document.createElement("input");
    p.type = "password";
    p.placeholder = "固定密码";
    p.required = true;
    pField.append(pLabel, p);
    const btn = document.createElement("button");
    btn.className = "k-btn k-btn--primary";
    btn.textContent = "登录";
    form.append(uField, pField, btn);
    root.appendChild(form);
    const box = el("div", "k-state-slot");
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
    const field = el("div", "home-field");
    root.appendChild(field);
    renderLegacyHome(field, user !== null);
  });

  registerRoute("/settings", async (root) => {
    states.renderLoading(root);
    const caps = await host.platformCapabilities();
    root.replaceChildren();
    root.appendChild(el("h1", "", "登录、设置和账号管理"));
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
    const out = document.createElement("button");
    out.className = "k-btn";
    out.textContent = "退出登录";
    out.addEventListener("click", () => {
      void host.sessionLogout().then(() => navigate("/login"));
    });
    root.appendChild(out);
  });
}

/** 首页使用纸灰导航 + 蓝主区；其余页面用蓝导航 + 纸灰主区。 */
function fieldOf(path: string): "home" | "function" {
  return path === "/home" ? "home" : "function";
}

async function boot(): Promise<void> {
  // A-1：外壳不在 Shadow Root 内，必须自己拿到设计 token 与通用组件样式。
  const style = document.createElement("style");
  style.textContent = [tokensCss, statesCss, kitCss, stylesCss].join("\n");
  document.head.appendChild(style);

  const app = document.getElementById("app");
  if (!app) throw new Error("missing #app");
  app.replaceChildren();

  const shell = el("div", "shell");
  shell.dataset.field = fieldOf(currentPath());
  const nav = el("nav", "nav") as HTMLElement;
  nav.setAttribute("aria-label", "目录");
  const workspace = el("div", "workspace");
  const main = el("main", "main") as HTMLElement;
  const band = new StatusBand(host);
  statusBand = band;
  workspace.append(main, band.el);
  shell.append(nav, workspace);
  app.appendChild(shell);

  // 核心路由先注册：match() 先注册先命中，插件（含第三方）不得覆盖 /home、/login。
  registerCoreRoutes();

  // §6/§4.6：内置插件也尊重 plugin_records 的启用状态；停用后重启即不再注册。
  const pluginRecords = (await host.pluginList().catch(() => null)) as
    | Array<Record<string, unknown>>
    | null;

  const disabledBuiltinPlugins: string[] = [];
  for (const m of pluginModules) {
    if (!resolveEnabled(m.pluginId, pluginRecords)) {
      disabledBuiltinPlugins.push(m.pluginId);
      continue;
    }
    enabledPlugins.add(m.pluginId);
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
    back.className = "k-btn";
    back.textContent = "回到首页";
    back.addEventListener("click", () => navigate("/home"));
    root.append(back);
  });
  setNotFound((root) => {
    const disabledId = matchDisabledPluginRoute(currentPath(), disabledBuiltinPlugins);
    if (disabledId) {
      states.renderError(root, {
        what: "插件已禁用",
        why: `${disabledId} 已被停用；可在「插件管理」中重新启用并重启客户端`,
        action: "回到首页",
        onAction: () => navigate("/home"),
      });
      return;
    }
    states.renderError(root, {
      what: "页面不存在",
      why: "该路由未注册",
      action: "回到首页",
      onAction: () => navigate("/home"),
    });
  });

  const onRoute = () => {
    const path = currentPath();
    shell.dataset.field = fieldOf(path);
    renderNav(nav);
    document.title = path === "/home" ? BRAND_SHORT : `${pageTitleFor(path)} · ${BRAND_SHORT}`;
    void statusBand?.refresh();
  };
  window.addEventListener("hashchange", onRoute);
  renderNav(nav);
  document.title = currentPath() === "/home" ? BRAND_SHORT : `${pageTitleFor(currentPath())} · ${BRAND_SHORT}`;
  startRouter(main);
  void band.mount();
}

void boot();
