// effect shell（§8.1/§8.4）：只做取数、调用 pure core、渲染。
// 业务规则（排序/层级/权限/状态/校验/失败分类）全部在 core/* 纯函数中。
// 所有用户内容经 textContent 渲染，绝不拼接 HTML（§6.5 防 XSS）。

import type { PluginContext } from "../../../../../frontend/src/registry";
import { messagesPath, messagePath, messageRepliesPath, reflectionPath } from "../core/api";
import { classifyThrownError, classifyWriteResult, type WriteFailure } from "../core/errors";
import {
  buildDiscussionRoute,
  isCompleteRoute,
  isIsoDate,
  parseDiscussionRoute,
  type DiscussionRoute,
} from "../core/route";
import {
  validateMessageDraft,
  validateReflectionDraft,
} from "../core/reflection";
import { DEFAULT_TIME_ZONE } from "../core/time";
import type {
  EntryRow,
  MessageRow,
  ReflectionRow,
  ScheduleRow,
  SessionRow,
  UserRow,
} from "../core/types";
import {
  actionsForMessage,
  buildDiscussionView,
  viewerFromSession,
  type DiscussionView,
  type ViewerInfo,
} from "../core/viewmodel";
import type { ThreadNode, ThreadQuote } from "../core/thread";

const THREAD_PAGE_SIZE = 20;
const REQUIRED_HOST_API = ["data.query", "data.write", "session.current"];

const STYLES = `
.page { display: flex; flex-direction: column; gap: var(--space-4); }
.page-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--space-3); }
.page-head h1 { margin: 0 0 var(--space-1); }
.meta { margin: 0; color: var(--color-text-muted); font-size: var(--text-1); }
.head-actions { display: flex; gap: var(--space-2); }
.boards { display: grid; grid-template-columns: 1fr; gap: var(--space-4); align-items: start; }
@media (min-width: 960px) { .boards { grid-template-columns: minmax(280px, 360px) minmax(0, 1fr); } }
.panel { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-2); padding: var(--space-4); min-width: 0; }
.panel-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-2); margin-bottom: var(--space-3); }
.panel-head h2 { margin: 0; font-size: var(--text-3); }
.count { color: var(--color-text-muted); font-size: var(--text-1); }
.badge { display: inline-block; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-full); font-size: var(--text-1); line-height: var(--line-height-grid); }
.badge-success { color: var(--color-success); background: var(--color-success-bg); border-color: var(--green-30); }
.badge-warning { color: var(--color-warning); background: var(--color-warning-bg); border-color: var(--yellow-30); }
.badge-danger { color: var(--color-danger); background: var(--color-danger-bg); border-color: var(--color-danger-border); }
.reflection-body, .msg-body { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; margin: var(--space-2) 0; }
.reflection-body { font-size: var(--text-2); }
.msg-body { font-size: var(--text-2); }
.msg-body.muted { color: var(--color-text-muted); }
.quote { border-left: 2px solid var(--color-border); padding-left: var(--space-3); margin-bottom: var(--space-3); }
.quote-label { margin: 0; font-weight: var(--weight-emph); font-size: var(--text-2); }
.quote-text { margin: var(--space-1) 0 0; color: var(--color-text-muted); font-size: var(--text-1); }
.thread-list { display: flex; flex-direction: column; gap: var(--space-3); }
.thread { border: 1px solid var(--color-border-subtle); border-radius: var(--radius-2); padding: var(--space-3); display: flex; flex-direction: column; gap: var(--space-3); }
.node { border-left: 2px solid var(--color-border-subtle); padding-left: var(--space-3); }
.node.v-depth-0 { border-left-color: var(--color-border); }
.node.v-depth-1 { margin-left: var(--space-4); }
.node.v-depth-2 { margin-left: var(--space-5); }
.node.v-depth-3 { margin-left: var(--space-6); }
.node-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-2); color: var(--color-text-muted); font-size: var(--text-1); }
.author { font-weight: var(--weight-emph); color: var(--color-text); font-size: var(--text-2); }
.flat-label { color: var(--color-accent); }
.deleted-note { color: var(--color-warning); }
.node-actions { display: flex; gap: var(--space-2); margin-top: var(--space-2); }
.node-actions button { padding: var(--space-1) var(--space-2); font-size: var(--text-1); }
.composer { display: flex; flex-direction: column; gap: var(--space-2); margin-bottom: var(--space-3); }
.composer h3 { margin: 0; font-size: var(--text-2); }
.composer textarea { width: 100%; min-height: 72px; resize: vertical; }
.reply-form { margin-top: var(--space-2); display: flex; flex-direction: column; gap: var(--space-2); }
.reply-form textarea { width: 100%; min-height: 56px; resize: vertical; }
.form-actions { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2); }
.hint { margin: 0; color: var(--color-text-muted); font-size: var(--text-1); }
.snapshot { margin-top: var(--space-3); border-top: 1px solid var(--color-border-subtle); padding-top: var(--space-3); }
.snapshot h3 { margin: 0 0 var(--space-2); font-size: var(--text-2); }
.snapshot table { font-size: var(--text-1); }
.snapshot td, .snapshot th { padding: var(--space-1) var(--space-2); }
.tnum { font-variant-numeric: tabular-nums; }
.notice { margin-bottom: var(--space-3); }
.notice:empty { display: none; }
`;

interface LoadedData {
  schedule: ScheduleRow;
  entry: EntryRow | null;
  reflections: ReflectionRow[];
  messages: MessageRow[];
  users: UserRow[];
  viewer: ViewerInfo;
}

type FocusTarget = "reflection-editor" | "composer" | "reply";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, onClick: () => void, secondary = false): HTMLButtonElement {
  const btn = el("button", secondary ? "secondary" : "");
  btn.type = "button";
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}

function resolvedTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIME_ZONE;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class DiscussionPage {
  private readonly ctx: PluginContext;
  private readonly root: HTMLElement;
  private readonly route: DiscussionRoute;
  private readonly timeZone = resolvedTimeZone();
  private data: LoadedData | null = null;
  private notice: WriteFailure | null = null;
  private offset = 0;
  private reflectionEditor: { mode: "create" | "edit"; draft: string } | null = null;
  /** retarget（§6.5 重新关联）：目标日期选择器；空表示未打开。 */
  private retarget: { date: string; hint: string } | null = null;
  private rootDraft = "";
  private replyTargetId: string | null = null;
  private replyDraft = "";
  private pendingFocus: FocusTarget | null = null;

  constructor(ctx: PluginContext, root: HTMLElement, route: DiscussionRoute) {
    this.ctx = ctx;
    this.root = root;
    this.route = route;
  }

  async load(silent = false): Promise<void> {
    if (!isCompleteRoute(this.route) || this.route.scheduleId === null || this.route.logicalEntryId === null || this.route.entryDate === null) {
      this.renderNoSelection();
      return;
    }
    if (!silent) this.ctx.states.renderLoading(this.root, "加载感想与留言");

    const missing = await this.missingCapabilities();
    if (missing.length > 0) {
      this.ctx.states.renderError(this.root, {
        what: "当前环境缺少必要的主机能力",
        why: `缺少 ${missing.join("、")}，无法读取或写入感想留言。`,
        action: "升级内核或在支持的环境中打开；本插件不会因能力缺失而崩溃。",
      });
      return;
    }

    try {
      const session = (await this.ctx.host.sessionCurrent()) as SessionRow | null;
      if (!session || !session.id) {
        this.ctx.states.renderEmpty(
          this.root,
          "尚未登录",
          "登录后即可查看与参与这次课程的感想留言。",
          "去登录",
          () => this.ctx.navigate("/login"),
        );
        return;
      }
      const scheduleId = this.route.scheduleId;
      const logicalEntryId = this.route.logicalEntryId;
      const entryDate = this.route.entryDate;

      const schedules = (await this.ctx.host.dataQuery("schedules", { id: scheduleId })) as ScheduleRow[];
      const schedule = schedules[0];
      if (!schedule || !schedule.owner_id) {
        this.ctx.states.renderError(this.root, {
          what: "无法打开该课表",
          why: "本地没有这张课表的数据：可能尚未发布、未同步，或链接已失效。",
          action: "返回课表视图重新选择课程",
          onAction: () => this.ctx.navigate("/plugins/schedule-view"),
        });
        return;
      }

      const entries = (await this.ctx.host.dataQuery("schedule_entries", {
        schedule_id: scheduleId,
        logical_entry_id: logicalEntryId,
      })) as EntryRow[];
      const reflections = (await this.ctx.host.dataQuery("reflections", {
        logical_entry_id: logicalEntryId,
        entry_date: entryDate,
      })) as ReflectionRow[];
      const messages = (await this.ctx.host.dataQuery("schedule_messages", {
        logical_entry_id: logicalEntryId,
        entry_date: entryDate,
      })) as MessageRow[];
      const users = (await this.ctx.host.dataQuery("users", {})) as UserRow[];

      this.data = {
        schedule,
        entry: entries[0] ?? null,
        reflections,
        messages,
        users,
        viewer: viewerFromSession(session),
      };
      this.render();
    } catch (error) {
      this.ctx.states.renderError(this.root, {
        what: "读取感想留言失败",
        why: errorText(error),
        action: "检查登录状态与连接后重试",
        onAction: () => void this.load(),
      });
    }
  }

  private async missingCapabilities(): Promise<string[]> {
    const missing: string[] = [];
    for (const group of REQUIRED_HOST_API) {
      let ok = false;
      try {
        ok = await this.ctx.host.has(group);
      } catch {
        ok = false;
      }
      if (!ok) missing.push(group);
    }
    return missing;
  }

  private renderNoSelection(): void {
    this.ctx.states.renderEmpty(
      this.root,
      "未选择课程",
      "感想与留言按一次课程发生实例组织。请在课表视图中选择课程与日期后打开本页。",
      "去课表视图",
      () => this.ctx.navigate("/plugins/schedule-view"),
    );
  }

  private buildView(): DiscussionView {
    const data = this.data as LoadedData;
    return buildDiscussionView({
      instance: {
        scheduleId: this.route.scheduleId as string,
        logicalEntryId: this.route.logicalEntryId as string,
        entryDate: this.route.entryDate as string,
      },
      schedule: data.schedule,
      entry: data.entry,
      reflections: data.reflections,
      messages: data.messages,
      users: data.users,
      viewer: data.viewer,
      timeZone: this.timeZone,
      threadLimit: THREAD_PAGE_SIZE,
      threadOffset: this.offset,
    });
  }

  private render(): void {
    if (!this.data) return;
    let vm = this.buildView();
    if (vm.threads.total > 0 && vm.threads.items.length === 0 && this.offset > 0) {
      this.offset = 0;
      vm = this.buildView();
    }
    this.root.replaceChildren();
    const page = el("div", "page");
    page.append(this.header(vm));

    if (this.notice) {
      const box = el("div", "notice");
      page.append(box);
      this.ctx.states.renderError(box, {
        what: this.notice.what,
        why: this.notice.why,
        action: this.notice.action,
        onAction: () => this.handleNoticeAction(this.notice as WriteFailure),
      });
    }

    const boards = el("div", "boards");
    boards.append(this.reflectionPanel(vm), this.messagesPanel(vm));
    page.append(boards);
    this.root.append(page);

    if (this.pendingFocus) {
      const target = this.root.querySelector<HTMLElement>(`[data-focus="${this.pendingFocus}"]`);
      this.pendingFocus = null;
      if (target) target.focus();
    }
  }

  private header(vm: DiscussionView): HTMLElement {
    const head = el("div", "page-head");
    const left = el("div");
    left.append(el("h1", "", "感想与留言"));
    const meta = el("p", "meta");
    meta.textContent = `${vm.entryLabel} ・ ${vm.instance.entryDate} ・ 课表所有者：${vm.scheduleOwnerName}`;
    left.append(meta);
    const actions = el("div", "head-actions");
    actions.append(
      button("刷新", () => void this.load(true), true),
      button("返回课表", () => this.ctx.navigate("/plugins/schedule-view"), true),
    );
    head.append(left, actions);
    return head;
  }

  private badge(label: string, tone: "success" | "warning" | "danger"): HTMLElement {
    return el("span", `badge badge-${tone}`, label);
  }

  private reflectionPanel(vm: DiscussionView): HTMLElement {
    const section = el("section", "panel");
    const head = el("div", "panel-head");
    head.append(el("h2", "", "感想"));
    head.append(el("span", "count", vm.reflection ? "所有者唯一感想" : "仅所有者可写"));
    section.append(head);

    if (!vm.reflection) {
      const box = el("div");
      section.append(box);
      const title = vm.reflectionDeleted ? "感想已删除" : "还没有感想";
      const hint = vm.reflectionDeleted
        ? vm.permissions.isOwner
          ? "原感想的回复线程仍保留在留言区。可以重新写一条新的感想。"
          : "原感想的回复线程仍保留在留言区；等所有者重新写下感想后可以再回复。"
        : vm.permissions.isOwner
          ? "写下这次课的想法（1~2000 字，纯文本，可换行）。同一次课程只保留一条感想，重复提交会更新。"
          : "等课程所有者写下感想后，可以在留言区回复感想。";
      if (vm.permissions.isOwner) {
        this.ctx.states.renderEmpty(
          box,
          title,
          hint,
          vm.reflectionDeleted ? "重新写感想" : "写下感想",
          () => this.openReflectionEditor("create", ""),
        );
      } else {
        this.ctx.states.renderEmpty(
          box,
          title,
          hint,
          "去留言区",
          () => {
            this.pendingFocus = "composer";
            this.render();
          },
        );
      }
      if (this.reflectionEditor) section.append(this.reflectionEditorForm(vm));
      return section;
    }

    const meta = el("p", "meta");
    meta.append(el("span", "author", vm.reflection.authorName));
    meta.append(document.createTextNode(` ・ 更新于 ${vm.reflection.updatedAtDisplay} ・ `));
    meta.append(this.badge(vm.reflection.status.label, vm.reflection.status.tone));
    section.append(meta);
    section.append(el("p", "reflection-body", vm.reflection.content));

    if (vm.reflection.status.status !== "active") {
      section.append(this.snapshotBlock(vm));
    }

    const actions = el("div", "form-actions");
    if (vm.permissions.reflection.update) {
      actions.append(button("编辑感想", () => this.openReflectionEditor("edit", vm.reflection ? vm.reflection.content : ""), true));
    }
    if (vm.permissions.reflection.remove) {
      actions.append(button("删除感想", () => void this.deleteReflection(), true));
    }
    if (vm.permissions.reflection.reply) {
      actions.append(
        button("回复感想", () => {
          this.pendingFocus = "composer";
          this.render();
        }),
      );
    }
    if (actions.childElementCount > 0) section.append(actions);

    if (this.reflectionEditor) section.append(this.reflectionEditorForm(vm));
    return section;
  }

  private snapshotBlock(vm: DiscussionView): HTMLElement {
    const box = el("div", "snapshot");
    box.append(el("h3", "", "条目快照对比"));
    const snap = vm.reflection ? vm.reflection.snapshot : null;
    if (!snap || !snap.available) {
      box.append(el("p", "hint", "创建时的条目快照不可用，无法逐字段对比。"));
    } else if (snap.currentMissing) {
      box.append(el("p", "hint", "当前课表修订中找不到该课程条目；感想不会被自动转移。"));
    } else if (snap.changes.length === 0) {
      box.append(el("p", "hint", "条目字段无差异；当前状态由服务器判定。"));
    } else {
      const table = el("table");
      const header = el("tr");
      header.append(el("th", "", "字段"), el("th", "", "创建时"), el("th", "", "当前"));
      table.append(header);
      for (const change of snap.changes) {
        const row = el("tr");
        row.append(el("td", "", change.label), el("td", "", change.before), el("td", "", change.after));
        table.append(row);
      }
      box.append(table);
    }
    if (vm.permissions.reflection.retarget) {
      const retarget = button("重新关联", () => {
        this.retarget = { date: "", hint: "" };
        this.render();
      }, true);
      const hint = el("p", "hint", "来源状态只由服务器判定；客户端不会自动转移感想或留言。");
      box.append(retarget, hint);
      if (this.retarget) box.append(this.retargetForm(vm));
    }
    return box;
  }

  /** 重新关联（§6.5）：选择目标日期后把唯一感想移动到该课程实例。 */
  private retargetForm(vm: DiscussionView): HTMLElement {
    const editor = this.retarget as { date: string; hint: string };
    const form = el("div", "composer");
    form.append(el("h3", "", "重新关联感想"));
    form.append(
      el(
        "p",
        "hint",
        "目标日期必须是该课程成立的发生实例；目标日期已有未删除感想时服务器会拒绝（400），不会自动合并。",
      ),
    );
    const input = el("input");
    input.type = "date";
    input.value = editor.date;
    input.setAttribute("data-focus", "retarget");
    input.setAttribute("aria-label", "目标日期");
    input.addEventListener("input", () => {
      editor.date = input.value;
    });
    const hint = el("p", "hint", editor.hint);
    const actions = el("div", "form-actions");
    const submit = button("移动到该日期", () => {
      const target = input.value.trim();
      if (!isIsoDate(target)) {
        editor.hint = "请选择完整日期（YYYY-MM-DD）";
        hint.textContent = editor.hint;
        return;
      }
      if (target === vm.instance.entryDate) {
        editor.hint = "目标日期与当前日期相同，无需重新关联";
        hint.textContent = editor.hint;
        return;
      }
      editor.date = target;
      editor.hint = "";
      hint.textContent = "";
      submit.disabled = true;
      void this.submitRetarget(vm, target).then((ok) => {
        if (!ok) submit.disabled = false;
      });
    });
    const cancel = button("取消", () => {
      this.retarget = null;
      this.render();
    }, true);
    actions.append(submit, cancel);
    form.append(input, hint, actions);
    return form;
  }

  private async submitRetarget(vm: DiscussionView, targetDate: string): Promise<boolean> {
    const reflectionId = vm.reflection ? vm.reflection.id : null;
    if (!reflectionId) {
      this.notice = {
        kind: "validation",
        status: 0,
        what: "没有可移动的感想",
        why: "当前实例下找不到你的未删除感想，可能已被删除或同步未完成。",
        action: "刷新后重试",
      };
      this.render();
      return false;
    }
    const path = reflectionPath({
      scheduleId: vm.instance.scheduleId,
      logicalEntryId: vm.instance.logicalEntryId,
      entryDate: targetDate,
    });
    try {
      const result = await this.ctx.host.dataWrite("PUT", path, {
        retarget_from_id: reflectionId,
      });
      if (result.status === 400) {
        const body =
          result.body && typeof result.body === "object"
            ? (result.body as Record<string, unknown>)
            : {};
        const message = typeof body["message"] === "string" ? body["message"] : "";
        this.notice = {
          kind: "validation",
          status: 400,
          what: "目标日期已有感想",
          why: message.includes("already has a reflection")
            ? "该课程实例下已经有你的未删除感想；服务器不会自动合并，也没有移动任何内容。"
            : message || "服务器拒绝了这次重新关联，没有移动任何内容。",
          action: "换一个日期后重试",
        };
        if (this.retarget) this.retarget.hint = "换一个日期后再次提交";
        this.render();
        return false;
      }
      const failure = classifyWriteResult(result);
      if (failure) {
        this.notice = failure;
        this.render();
        return false;
      }
      this.notice = null;
      this.retarget = null;
      // 成功后跳到新实例，URL 与数据保持同一目标；旧地址不再展示这条感想。
      this.ctx.navigate(
        buildDiscussionRoute({
          scheduleId: vm.instance.scheduleId,
          logicalEntryId: vm.instance.logicalEntryId,
          entryDate: targetDate,
        }),
      );
      return true;
    } catch (error) {
      this.notice = classifyThrownError(error);
      this.render();
      return false;
    }
  }

  private openReflectionEditor(mode: "create" | "edit", draft: string): void {
    this.reflectionEditor = { mode, draft };
    this.pendingFocus = "reflection-editor";
    this.render();
  }

  private reflectionEditorForm(vm: DiscussionView): HTMLElement {
    const editor = this.reflectionEditor as { mode: "create" | "edit"; draft: string };
    const form = el("div", "composer");
    form.append(el("h3", "", editor.mode === "edit" ? "编辑感想" : "写下感想"));
    const label = el("p", "hint", "正文为纯文本，保留换行，不解析 HTML。");
    const area = el("textarea");
    area.value = editor.draft;
    area.rows = 6;
    area.maxLength = 2000;
    area.placeholder = "写下这次课的想法（1~2000 字）";
    area.setAttribute("data-focus", "reflection-editor");
    area.setAttribute("aria-label", "感想正文");
    const counter = el("p", "hint", `${Array.from(editor.draft).length}/2000`);
    const hint = el("p", "hint");
    area.addEventListener("input", () => {
      editor.draft = area.value;
      counter.textContent = `${Array.from(area.value).length}/2000`;
    });
    const actions = el("div", "form-actions");
    const save = button("保存感想", () => {
      const check = validateReflectionDraft(editor.draft);
      if (!check.ok) {
        hint.textContent = check.message ?? "内容不符合要求";
        return;
      }
      save.disabled = true;
      void this.write("PUT", reflectionPath({
        scheduleId: vm.instance.scheduleId,
        logicalEntryId: vm.instance.logicalEntryId,
        entryDate: vm.instance.entryDate,
      }), { content: editor.draft }).then((ok) => {
        if (!ok) save.disabled = false;
      });
    });
    const cancel = button("取消", () => {
      this.reflectionEditor = null;
      this.render();
    }, true);
    actions.append(save, cancel);
    form.append(label, area, counter, hint, actions);
    return form;
  }

  private messagesPanel(vm: DiscussionView): HTMLElement {
    const section = el("section", "panel");
    const head = el("div", "panel-head");
    head.append(el("h2", "", "留言"));
    head.append(el("span", "count", `${vm.threads.total} 个线程`));
    section.append(head);

    section.append(this.composer(vm));

    if (vm.threads.total === 0) {
      const box = el("div");
      section.append(box);
      if (vm.permissions.composer.rootMessage) {
        this.ctx.states.renderEmpty(
          box,
          "还没有留言",
          "写下第一个问题或想法；留言按根线程展示，最新活动在前。",
          "写下第一条留言",
          () => {
            this.pendingFocus = "composer";
            this.render();
          },
        );
      } else {
        this.ctx.states.renderEmpty(
          box,
          "还没有留言",
          "留言由其他同学发起；你可以回复留言，并在治理范围内删除他人留言。",
        );
      }
      return section;
    }

    const list = el("div", "thread-list");
    section.append(list);
    for (const thread of vm.threads.items) {
      const card = el("article", "thread");
      if (thread.quote) card.append(this.quoteBlock(thread.quote));
      for (const node of thread.nodes) card.append(this.nodeView(vm, node, thread.quote !== null));
      list.append(card);
    }

    if (vm.threads.hasMore) {
      const more = button(
        `加载更多线程（还有 ${vm.threads.total - (vm.threads.offset + vm.threads.items.length)} 个）`,
        () => {
          this.offset += THREAD_PAGE_SIZE;
          this.render();
        },
        true,
      );
      section.append(more);
    }
    return section;
  }

  private composer(vm: DiscussionView): HTMLElement {
    if (!vm.permissions.composer.rootMessage) {
      return el("p", "hint", "留言由其他同学发起；你可以回复任意留言。所有者可在治理范围内删除他人留言。");
    }
    const form = el("div", "composer");
    const area = el("textarea");
    area.value = this.rootDraft;
    area.rows = 3;
    area.maxLength = 500;
    area.placeholder = "写下留言（1~500 字，纯文本）";
    area.setAttribute("data-focus", "composer");
    area.setAttribute("aria-label", "留言正文");
    const counter = el("p", "hint", `${Array.from(this.rootDraft).length}/500`);
    const hint = el("p", "hint");
    area.addEventListener("input", () => {
      this.rootDraft = area.value;
      counter.textContent = `${Array.from(area.value).length}/500`;
    });
    const actions = el("div", "form-actions");
    const submit = (targetType: "entry" | "reflection", label: string, primary: boolean): HTMLButtonElement => {
      const btn = button(label, () => {
        const check = validateMessageDraft(this.rootDraft);
        if (!check.ok) {
          hint.textContent = check.message ?? "内容不符合要求";
          return;
        }
        btn.disabled = true;
        void this.write("POST", messagesPath({
          scheduleId: vm.instance.scheduleId,
          logicalEntryId: vm.instance.logicalEntryId,
          entryDate: vm.instance.entryDate,
        }), { target_type: targetType, content: this.rootDraft }).then((ok) => {
          if (ok) {
            this.rootDraft = "";
            this.render();
          } else {
            btn.disabled = false;
          }
        });
      }, !primary);
      return btn;
    };
    actions.append(submit("entry", "发布留言", true));
    if (vm.permissions.composer.directReflectionReply) {
      actions.append(submit("reflection", "回复感想（进入留言区）", false));
    }
    form.append(area, counter, hint, actions);
    return form;
  }

  private quoteBlock(quote: ThreadQuote): HTMLElement {
    const box = el("div", "quote");
    const label = el("p", "quote-label", quote.label);
    if (quote.deleted) {
      label.append(document.createTextNode(" ・ "));
      label.append(this.badge("原感想已删除", "warning"));
    }
    box.append(label);
    if (quote.excerpt.length > 0) box.append(el("p", "quote-text", `“${quote.excerpt}”`));
    return box;
  }

  private nodeView(vm: DiscussionView, node: ThreadNode, quoteShown: boolean): HTMLElement {
    const wrap = el("div", `node v-depth-${node.visualDepth}`);
    const head = el("div", "node-head");
    head.append(el("span", "author", node.authorName));
    head.append(el("span", "tnum", node.createdAtDisplay));
    if (node.replyLabel) head.append(el("span", "flat-label", node.replyLabel));
    if (node.reflectionDeletedNote && !quoteShown) {
      head.append(el("span", "deleted-note", node.reflectionDeletedNote));
    }
    wrap.append(head);
    wrap.append(el("p", node.isDeleted ? "msg-body muted" : "msg-body", node.content));

    const actions = actionsForMessage(vm, node.authorId);
    const row = el("div", "node-actions");
    if (actions.reply) {
      row.append(button("回复", () => {
        this.replyTargetId = node.messageId;
        this.replyDraft = "";
        this.pendingFocus = "reply";
        this.render();
      }, true));
    }
    if (actions.remove) {
      row.append(button("删除", () => void this.deleteMessage(node.messageId), true));
    }
    if (row.childElementCount > 0) wrap.append(row);

    if (this.replyTargetId === node.messageId) wrap.append(this.replyForm(node.messageId));
    return wrap;
  }

  private replyForm(messageId: string): HTMLElement {
    const form = el("div", "reply-form");
    const area = el("textarea");
    area.value = this.replyDraft;
    area.rows = 2;
    area.maxLength = 500;
    area.placeholder = "回复这条留言（1~500 字，纯文本）";
    area.setAttribute("data-focus", "reply");
    area.setAttribute("aria-label", "回复正文");
    const counter = el("p", "hint", `${Array.from(this.replyDraft).length}/500`);
    const hint = el("p", "hint");
    area.addEventListener("input", () => {
      this.replyDraft = area.value;
      counter.textContent = `${Array.from(area.value).length}/500`;
    });
    const send = button("提交回复", () => {
      const check = validateMessageDraft(this.replyDraft);
      if (!check.ok) {
        hint.textContent = check.message ?? "内容不符合要求";
        return;
      }
      send.disabled = true;
      void this.write("POST", messageRepliesPath(messageId), { content: this.replyDraft }).then((ok) => {
        if (ok) {
          this.replyTargetId = null;
          this.replyDraft = "";
          this.render();
        } else {
          send.disabled = false;
        }
      });
    });
    const cancel = button("取消", () => {
      this.replyTargetId = null;
      this.replyDraft = "";
      this.render();
    }, true);
    const actions = el("div", "form-actions");
    actions.append(send, cancel);
    form.append(area, counter, hint, actions);
    return form;
  }

  private async deleteReflection(): Promise<void> {
    const vm = this.buildView();
    if (!window.confirm("删除后正文会隐藏，回复线程仍保留，可重新写一条新的感想。确定删除？")) return;
    await this.write("DELETE", reflectionPath({
      scheduleId: vm.instance.scheduleId,
      logicalEntryId: vm.instance.logicalEntryId,
      entryDate: vm.instance.entryDate,
    }), null);
  }

  private async deleteMessage(messageId: string): Promise<void> {
    if (!window.confirm("删除后正文显示为“该留言已删除”，子回复仍可查看与回复。确定删除？")) return;
    await this.write("DELETE", messagePath(messageId), null);
  }

  private async write(method: string, path: string, body: unknown): Promise<boolean> {
    try {
      const result = await this.ctx.host.dataWrite(method, path, body);
      const failure = classifyWriteResult(result);
      if (failure) {
        this.notice = failure;
        this.render();
        return false;
      }
      this.notice = null;
      this.reflectionEditor = null;
      await this.load(true);
      return true;
    } catch (error) {
      this.notice = classifyThrownError(error);
      this.render();
      return false;
    }
  }

  private handleNoticeAction(failure: WriteFailure): void {
    if (failure.kind === "auth") {
      this.ctx.navigate("/login");
      return;
    }
    this.notice = null;
    void this.load(true);
  }
}

/** 路由入口：创建 Shadow Root 表面、注入插件样式、挂载页面。 */
export async function renderDiscussionRoute(
  ctx: PluginContext,
  hostEl: HTMLElement,
  rest: string | null | undefined,
): Promise<void> {
  const surface = ctx.createSurface(hostEl);
  const style = document.createElement("style");
  style.textContent = STYLES;
  surface.shadow.appendChild(style);
  const page = new DiscussionPage(ctx, surface.root, parseDiscussionRoute(rest));
  await page.load();
}
