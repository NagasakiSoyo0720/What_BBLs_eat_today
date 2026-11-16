// 感想留言索引页（6.4）：默认打开即显示可访问的感想与留言，不再是「未选择课程」空壳。
// 只负责取数与渲染；分组、状态与坐标全部由 core/index-view.ts 计算。

import type { PluginContext } from "../../../../../frontend/src/registry";
import { buildDiscussionIndex, type DiscussionIndex, type DiscussionIndexItem, type IndexStatus } from "../core/index-view";
import { DEFAULT_TIME_ZONE, formatTimestamp } from "../core/time";
import type { EntryRow, MessageRow, ReflectionRow, ScheduleRow, SessionRow, UserRow } from "../core/types";

const STYLES = `
.di-page { display: flex; flex-direction: column; gap: var(--space-4); }
.di-intro { margin: 0; color: var(--ink-muted); max-width: var(--measure); }
.di-section { border-top: 1px solid var(--line); padding-top: var(--space-4); }
.di-section-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-2); }
.di-section-head h2 { margin: 0; font-size: var(--text-3); font-weight: var(--weight-title); }
.di-count { font-size: var(--text-1); color: var(--ink-muted); font-variant-numeric: tabular-nums; }
.di-list { list-style: none; margin: var(--space-3) 0 0; padding: 0; display: flex; flex-direction: column; }
.di-item { display: block; padding: var(--space-3) 0; border-bottom: 1px solid var(--line-weak); color: var(--ink); text-decoration: none; }
.di-item:hover { background: var(--paper); }
.di-item:focus-visible { outline: var(--focus-ring); outline-offset: 2px; }
.di-item-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-2); }
.di-course { font-weight: var(--weight-emph); }
.di-status { font-size: var(--text-1); border: 1px solid var(--line); padding: 0 var(--space-1); color: var(--ink-muted); }
.di-status[data-status="DETACHED"] { border-color: var(--ink); color: var(--ink); }
.di-coordinates { margin: var(--space-1) 0 0; font-size: var(--text-1); color: var(--ink-muted); }
.di-excerpt { margin: var(--space-2) 0 0; max-width: var(--measure); }
.di-meta { margin: var(--space-1) 0 0; font-size: var(--text-1); color: var(--ink-muted); display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-3); font-variant-numeric: tabular-nums; }
.di-empty { border: 1px solid var(--line); padding: var(--space-5); }
.di-empty h2 { margin: 0 0 var(--space-2); font-size: var(--text-2); }
.di-empty p { margin: 0 0 var(--space-3); color: var(--ink-muted); }
`;

const STATUS_TEXT: Record<IndexStatus, string> = {
  ACTIVE: "当前有效",
  SOURCE_CHANGED: "来源已变更",
  DETACHED: "原课程已删除或转移",
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIME_ZONE;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

function itemNode(item: DiscussionIndexItem, zone: string): HTMLElement {
  const li = el("li");
  const link = el("a", "di-item");
  link.href = `#${item.href}`;

  const head = el("div", "di-item-head");
  head.appendChild(el("span", "di-course", item.courseName));
  const status = el("span", "di-status", STATUS_TEXT[item.status]);
  status.dataset.status = item.status;
  head.appendChild(status);
  link.appendChild(head);

  link.appendChild(el("p", "di-coordinates", item.coordinates));
  if (item.reflectionExcerpt) link.appendChild(el("p", "di-excerpt", item.reflectionExcerpt));

  const meta = el("div", "di-meta");
  meta.appendChild(el("span", "", `课表所有者：${item.ownerName}`));
  if (item.messageCount > 0) meta.appendChild(el("span", "", `留言 ${item.messageCount} 条`));
  meta.appendChild(el("span", "", `最近活动 ${formatTimestamp(item.latestActivityAt, zone)}`));
  link.appendChild(meta);

  li.appendChild(link);
  return li;
}

function section(title: string, items: DiscussionIndexItem[], zone: string): HTMLElement {
  const box = el("section", "di-section");
  const head = el("div", "di-section-head");
  head.appendChild(el("h2", "", title));
  head.appendChild(el("span", "di-count", `${items.length} 条`));
  box.appendChild(head);
  if (items.length === 0) {
    box.appendChild(el("p", "di-count", "这一组还没有内容"));
    return box;
  }
  const list = el("ul", "di-list");
  for (const item of items) list.appendChild(itemNode(item, zone));
  box.appendChild(list);
  return box;
}

function renderIndex(root: HTMLElement, index: DiscussionIndex, zone: string): void {
  root.replaceChildren();
  const page = el("div", "di-page");
  page.appendChild(el("h1", "", "感想留言"));
  page.appendChild(
    el(
      "p",
      "di-intro",
      "按一次课程发生实例组织：感想是课程所有者写的，留言是围绕它发生的回复；原课程已删除或转移的内容也保留在这里",
    ),
  );

  if (index.reflections.length === 0 && index.messages.length === 0) {
    const empty = el("div", "di-empty");
    empty.appendChild(el("h2", "", "还没有感想或留言"));
    empty.appendChild(el("p", "", "在课表视图里只选一个人时，点课程块可以写这次课程的感想；他人回复会出现在留言组"));
    const link = el("a", "k-link", "去课表视图");
    link.href = "#/plugins/schedule-view";
    empty.appendChild(link);
    page.appendChild(empty);
    root.appendChild(page);
    return;
  }

  page.appendChild(section("感想", index.reflections, zone));
  page.appendChild(section("留言", index.messages, zone));
  root.appendChild(page);
}

export async function renderDiscussionIndexPage(ctx: PluginContext, hostEl: HTMLElement): Promise<void> {
  const surface = ctx.createSurface(hostEl);
  const style = document.createElement("style");
  style.textContent = STYLES;
  surface.shadow.appendChild(style);

  ctx.states.renderLoading(surface.root, "加载感想留言");
  const zone = timeZone();

  let session: SessionRow | null = null;
  try {
    session = (await ctx.host.sessionCurrent()) as SessionRow | null;
  } catch {
    session = null;
  }
  if (!session || !session.id) {
    ctx.states.renderEmpty(
      surface.root,
      "尚未登录",
      "登录后可以看到自己参与过的感想与留言",
      "去登录",
      () => ctx.navigate("/login"),
    );
    return;
  }

  try {
    const [schedules, entries, reflections, messages, users] = await Promise.all([
      ctx.host.dataQuery("schedules") as Promise<ScheduleRow[]>,
      ctx.host.dataQuery("schedule_entries") as Promise<EntryRow[]>,
      ctx.host.dataQuery("reflections") as Promise<ReflectionRow[]>,
      ctx.host.dataQuery("schedule_messages") as Promise<MessageRow[]>,
      ctx.host.dataQuery("users") as Promise<UserRow[]>,
    ]);
    const index = buildDiscussionIndex({ schedules, entries, reflections, messages, users });
    renderIndex(surface.root, index, zone);
  } catch (error) {
    ctx.states.renderError(surface.root, {
      what: "读取感想留言失败",
      why: error instanceof Error ? error.message : String(error),
      action: "检查登录状态与连接后重试",
      onAction: () => void renderDiscussionIndexPage(ctx, hostEl),
    });
  }
}
