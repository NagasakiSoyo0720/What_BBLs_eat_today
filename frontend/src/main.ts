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

/** 产品名（用户可见层）：WBET 为主标，长名做副标。内部包名/插件 ID 不改，见交接文档第 4 节。 */
const BRAND_SHORT = "WBET";
const BRAND_LONG = "What_BBLs_eat_today";

/** 导航直达项：其余插件与设置收进「更多」，避免一屏平铺十几个同级入口。 */
const NAV_DIRECT_PATHS = [
  "/plugins/schedule-view",
  "/plugins/course-import",
  "/plugins/onboarding-admin/plugins",
];

/** 首页能力块文案：按 pluginId 给人话，未登记的插件回落到 manifest 名称。 */
const CAPABILITY_COPY: Record<string, string> = {
  "schedule-view": "周表、节次、卡片、列表四种形态；点课程即可看当天的感想留言。",
  "course-import": "教务系统最省事，手工录入兜底，PDF 是备选；原文件不出本机。",
  compare: "选同学、选周次，直接看共同空闲与冲突。",
  discussion: "按课程与日期留言，只对同一门课的人可见。",
  "onboarding-admin": "服务器地址、证书指纹、插件启用与治理都在这里。",
};

function brandBlock(): HTMLElement {
  const a = document.createElement("a");
  a.className = "brand";
  a.href = "#/home";
  a.setAttribute("aria-label", `${BRAND_SHORT} 返回首页`);
  a.append(el("span", "brand-mark", BRAND_SHORT));
  return a;
}

/** 装饰图形：直接引用 Hermes 官网的古典雕塑/像素素材（随包内置，不联网）。
 *  纯装饰，aria-hidden + pointer-events:none，永远不可点、也不冒充按钮。 */
function decoArt(file: string, size: number): HTMLElement {
  const box = el("div", "hero-art");
  box.setAttribute("aria-hidden", "true");
  box.style.setProperty("--art-size", `${size}px`);
  const img = document.createElement("img");
  img.src = `assets/hermes/${file}`;
  img.alt = "";
  img.decoding = "async";
  box.appendChild(img);
  return box;
}

function pluginPath(pluginId: string): string {
  return pluginNav.find((item) => item.path.includes(`/${pluginId}`))?.path ?? `/plugins/${pluginId}`;
}

const CAPABILITY_TITLE: Record<string, string> = {
  "schedule-view": "课表",
  "course-import": "导入",
  compare: "比对",
  discussion: "感想留言",
  "onboarding-admin": "引导与管理",
};

/** 首页首屏（Hermes 结构）：主张式标题 + 一句话定位 + 仅两个动作。
 * 全称与简称只在这一处同时出现；其余页面只显示 WBET。 */
function renderHero(loggedIn: boolean): HTMLElement {
  const hero = el("header", "hero");
  hero.append(
    el("p", "hero-eyebrow", `${BRAND_SHORT} · ${BRAND_LONG}`),
    el("h1", "", "今天吃什么，先看课表。"),
    el(
      "p",
      "hero-sub",
      "课表、导入、比对与感想收在一处：先设置学期，再导入课表，最后和同学约一顿饭。",
    ),
    decoArt("pixel-bust.webp", 168),
  );
  const actions = el("div", "hero-actions");
  const primary = el("button", "", loggedIn ? "进入课表" : "登录 WBET");
  primary.addEventListener("click", () =>
    navigate(loggedIn ? pluginPath("schedule-view") : "/login"),
  );
  const secondary = el("a", "btn secondary", "首次使用引导");
  secondary.setAttribute("href", `#${pluginPath("onboarding-admin")}`);
  actions.append(primary, secondary);
  hero.appendChild(actions);
  return hero;
}

/** 能力块固定顺序：常用能力在前，治理类收尾；未登记的第三方插件排在最后。 */
const CAPABILITY_ORDER = ["schedule-view", "course-import", "compare", "discussion", "onboarding-admin"];

/** 能力块：编号 + 一句话；入口统一由首屏两个动作与左侧导航承担，避免同页重复按钮。 */
function renderCapabilities(enabled: ReadonlyArray<Record<string, unknown>>): HTMLElement {
  const orderIndex = (id: string): number => {
    const i = CAPABILITY_ORDER.indexOf(id);
    return i === -1 ? CAPABILITY_ORDER.length : i;
  };
  const items = enabled
    .slice()
    .sort((a, b) => orderIndex(String(a["pluginId"])) - orderIndex(String(b["pluginId"])));
  const list = el("ol", "capabilities");
  items.forEach((plugin, index) => {
    const id = String(plugin["pluginId"] ?? "");
    const li = el("li", "capability");
    const body = el("div", "capability-body");
    body.append(
      el("h3", "", CAPABILITY_TITLE[id] ?? String(plugin["name"] ?? id)),
      el("p", "", CAPABILITY_COPY[id] ?? `版本 ${String(plugin["version"] ?? "?")}，作者 ${String(plugin["author"] ?? "?")}。`),
    );
    li.append(el("span", "capability-no", `#${index + 1}`), body);
    list.appendChild(li);
  });
  return list;
}

function renderFaq(): HTMLElement {
  const section = el("section", "faq");
  section.appendChild(el("h2", "", "常见问题"));
  const items: Array<[string, string]> = [
    ["数据存在哪里？", "本机先落一份镜像，发布后才同步到自建服务器；换设备前先在「引导与管理」里确认服务器地址与证书指纹。"],
    ["导入会泄露原文件吗？", "PDF、Excel、CSV、HTML 都在本机解析，原文件与教务账号密码都不上传。"],
    ["没网还能用吗？", "能看已同步的课表（离线只读）；发布、编辑与比对需要重新登录。"],
    ["怎么改服务器地址？", "在「引导与管理」里设置服务器地址与证书指纹，改完重新同步。"],
  ];
  for (const [q, a] of items) {
    const item = document.createElement("details");
    item.className = "faq-item";
    const summary = document.createElement("summary");
    summary.textContent = q;
    item.append(summary, el("p", "", a));
    section.appendChild(item);
  }
  return section;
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

/**
 * 当前页对应的导航项：取路径最长的那条。
 * 若按前缀逐个判定，父路径与子路径会同时高亮——例如「插件管理」
 * (`/plugins/onboarding-admin/plugins`) 会连带点亮「引导与管理」
 * (`/plugins/onboarding-admin`)。只让最具体的一条带 aria-current。
 */
function activeNavPath(): string {
  const cur = currentPath();
  const candidates = [...pluginNav.map((item) => item.path), "/settings", "/home"];
  let best = "";
  for (const p of candidates) {
    const hit = p === "/home" ? cur === "/home" : cur === p || cur.startsWith(p + "/");
    if (hit && p.length > best.length) best = p;
  }
  return best;
}

function navLink(item: NavItem, active: string): HTMLElement {
  const a = document.createElement("a");
  a.href = `#${item.path}`;
  a.textContent = item.label;
  if (active === item.path) a.setAttribute("aria-current", "page");
  return a;
}

function renderNav(nav: HTMLElement): void {
  nav.replaceChildren();
  nav.appendChild(brandBlock());

  const active = activeNavPath();
  // 直达项按 NAV_DIRECT_PATHS 的书写顺序排列，不依赖插件加载顺序。
  const direct = NAV_DIRECT_PATHS.map((p) => pluginNav.find((item) => item.path === p)).filter(
    (item): item is NavItem => item !== undefined,
  );
  const rest = pluginNav.filter((item) => !NAV_DIRECT_PATHS.includes(item.path));
  for (const item of direct) nav.appendChild(navLink(item, active));

  // 三层收口：常用直达，「更多」放其余插件与设置；当前页在「更多」里时自动展开。
  const more = document.createElement("details");
  more.className = "nav-more";
  const summary = document.createElement("summary");
  summary.textContent = "更多";
  const box = el("div", "nav-more-list");
  for (const item of rest) box.appendChild(navLink(item, active));
  box.appendChild(navLink({ label: "设置", path: "/settings" }, active));
  more.append(summary, box);
  const cur = currentPath();
  const inside = rest.some((item) => cur === item.path || cur.startsWith(item.path + "/"));
  if (inside || cur === "/settings") more.open = true;
  nav.appendChild(more);
}

/** 第二处装饰：登录页右侧的古典浮雕。同样 aria-hidden + 不可点。 */
function pixelArt(): HTMLElement {
  const box = decoArt("relief.webp", 112);
  box.classList.add("pixel");
  return box;
}

function registerCoreRoutes(): void {
  registerRoute("/login", (root) => {
    root.replaceChildren();
    const head = el("header", "auth-hero");
    head.append(
      el("h1", "", "登录"),
      el("p", "hero-sub", "登录后即可设置学期与课表、导入 PDF，并与同学比对共同空闲时间。"),
      pixelArt(),
    );
    root.appendChild(head);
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
    btn.textContent = "登录";
    form.append(uField, pField, btn);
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
    const status = await host.syncStatus().catch(() => null);
    const plugins = (await host.pluginList().catch(() => [])) as Array<Record<string, unknown>>;
    root.replaceChildren();

    root.appendChild(renderHero(user !== null));
    renderLoadFailures(root);

    if (!user) {
      // C-4：断网/未登录但有本机缓存时，不假装"什么都没有"——给出只读入口与数据截止时间。
      if (status && status.lastSyncAt && status.cursor > 0) {
        root.appendChild(
          el(
            "p",
            "notice-warn",
            `离线只读：当前未登录，本机缓存的数据截至 ${status.lastSyncAt}。可查看已同步的课表；发布与编辑需要重新登录。`,
          ),
        );
      } else {
        root.appendChild(el("p", "status-line", "尚未登录：登录后可设置学期、导入课表并发布。"));
      }
    } else {
      // A-2：连接状态以「最近一次成功同步」为口径；只看底层状态位会把
      // "刚启动还没握手"说成异常，也会把"改错了地址但内存里还是旧连接"说成正常。
      root.appendChild(
        el(
          "p",
          "status-line",
          status?.lastSyncAt
            ? `最近同步成功：${status.lastSyncAt}・数据截止游标 ${status.cursor}・当前状态 ${status.status}`
            : `尚未同步成功・当前状态 ${status?.status ?? "未知"}`,
        ),
      );
    }

    const enabled = plugins.filter((p) => p["status"] === "enabled");
    root.appendChild(el("p", "section-label", "能力"));
    if (enabled.length === 0) {
      const slot = el("div", "home-slot");
      root.appendChild(slot);
      states.renderEmpty(
        slot,
        "还没有启用中的插件",
        "课表视图、比对、PDF 导入、感想留言都以插件形式提供；可在管理界面安装或启用。",
      );
    } else {
      root.appendChild(renderCapabilities(enabled));
    }

    root.appendChild(renderFaq());
  });

  registerRoute("/settings", async (root) => {
    states.renderLoading(root);
    const caps = await host.platformCapabilities();
    root.replaceChildren();
    root.appendChild(el("h1", "", "设置"));
    root.appendChild(el("p", "section-label", "平台能力"));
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
    // 破坏性动作（清空本机镜像）用 danger 档，与普通次级按钮区分。
    resync.className = "secondary danger";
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