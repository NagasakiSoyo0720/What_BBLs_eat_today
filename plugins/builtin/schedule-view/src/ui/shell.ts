// 插件页面壳（§8.1：只做挂载、四态与导航；无业务规则）。
import type { PluginContext } from "../../../../../frontend/src/registry";
import { el } from "./dom";
import { PLUGIN_CSS } from "./styles";
import type { LoadedData } from "./data";

export type Tab = "view" | "config" | "publish";

const TABS: Array<{ id: Tab; label: string; path: string }> = [
  { id: "view", label: "课表", path: "/plugins/schedule-view" },
  { id: "config", label: "节次时间配置", path: "/plugins/schedule-view/time-config" },
  { id: "publish", label: "版本与发布", path: "/plugins/schedule-view/publish" },
];

export interface PageFrame {
  surface: ShadowRoot;
  content: HTMLElement;
}

export function mountPage(ctx: PluginContext, root: HTMLElement, active: Tab): PageFrame {
  root.replaceChildren();
  const surface = ctx.createSurface(root);
  const style = document.createElement("style");
  style.textContent = PLUGIN_CSS;
  surface.shadow.appendChild(style);

  const header = el("header", "sv-header");
  header.appendChild(el("h1", "", "课表"));
  const tabs = el("nav", "sv-tabs");
  tabs.setAttribute("aria-label", "课表插件页面");
  for (const tab of TABS) {
    const a = el("a", "sv-tab", tab.label);
    a.href = `#${tab.path}`;
    if (tab.id === active) a.setAttribute("aria-current", "page");
    tabs.appendChild(a);
  }
  header.appendChild(tabs);
  surface.root.appendChild(header);

  const content = el("div", "sv-content");
  surface.root.appendChild(content);
  return { surface: surface.shadow, content };
}

export function requireLogin(
  ctx: PluginContext,
  data: LoadedData,
  content: HTMLElement,
): boolean {
  if (data.currentUser) return true;
  ctx.states.renderEmpty(
    content,
    "尚未登录",
    "登录后即可查看课表、编辑节次时间并发布版本。",
    "去登录",
    () => ctx.navigate("/login"),
  );
  return false;
}

export function renderLoadFailure(
  ctx: PluginContext,
  content: HTMLElement,
  why: string,
  retry: () => void,
): void {
  ctx.states.renderError(content, {
    what: "课表数据加载失败",
    why,
    action: "重试",
    onAction: retry,
  });
}
