// 插件页面壳（§8.1：只做挂载、四态与导航；无业务规则）。
import type { PluginContext } from "../../../../../frontend/src/registry";
import { el, notice } from "./dom";
import { PLUGIN_CSS } from "./styles";

/** 壳只关心「是否登录」与「本地是否有课表」，不依赖 data.ts 的完整归一化结果。 */
export interface LoginProbe {
  currentUser: { id: string } | null;
  schedules: readonly unknown[];
}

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

/**
 * C-4：未登录时的处理。
 * 有本机缓存就降级为「离线只读」——断网时用户仍然要能看自己的课表，
 * 一律退回"尚未登录"会把已同步的数据凭空藏起来。
 */
export async function requireLogin(
  ctx: PluginContext,
  data: LoginProbe,
  content: HTMLElement,
  options: { readOnly?: boolean } = {},
): Promise<boolean> {
  if (data.currentUser) return true;
  if (options.readOnly && data.schedules.length > 0) {
    let cutoff = "";
    try {
      const status = await ctx.host.syncStatus();
      cutoff = status.lastSyncAt ? `数据截至 ${status.lastSyncAt}` : "数据截至上次同步";
    } catch {
      cutoff = "数据截至上次同步";
    }
    content.appendChild(
      notice(
        "warn",
        `离线只读：尚未登录，以下内容来自本机缓存（${cutoff}）。需要发布或编辑请先登录。`,
      ),
    );
    return true;
  }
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
