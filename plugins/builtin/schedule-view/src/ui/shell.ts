// 插件页面壳（§8.1：只做挂载、四态与页面标题；无业务规则）。
// redesign：取消“节次时间 / 版本与发布”子页签；作息编辑器归设置，发布归导入页。
import type { PluginContext } from "../../../../../frontend/src/registry";
import { PLUGIN_CSS } from "./styles";

export type Tab = "view" | "config" | "publish";

const TITLES: Record<Tab, string> = {
  view: "课表视图",
  config: "我的作息",
  publish: "导入课表",
};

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

  const header = document.createElement("header");
  header.className = "sv-header";
  const title = document.createElement("h1");
  title.textContent = TITLES[active];
  header.appendChild(title);
  surface.root.appendChild(header);

  const content = document.createElement("div");
  content.className = "sv-content";
  surface.root.appendChild(content);
  return { surface: surface.shadow, content };
}

/** 壳只关心「是否登录」与「本地是否有课表」，不依赖完整归一化结果。 */
export interface LoginProbe {
  currentUser: { id: string } | null;
  schedules: readonly unknown[];
}

/**
 * C-4：未登录时的处理。
 * 有本机缓存就降级为「离线只读」——断网时用户仍然要能看自己的课表，
 * 一律退回“尚未登录”会把已同步的数据凭空藏起来。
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
    const note = document.createElement("p");
    note.className = "sv-notice";
    note.textContent = `离线只读：尚未登录，以下内容来自本机缓存（${cutoff}）`;
    content.appendChild(note);
    return true;
  }
  ctx.states.renderEmpty(content, "尚未登录", "登录后可以编辑自己的作息", "去登录", () =>
    ctx.navigate("/login"),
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
