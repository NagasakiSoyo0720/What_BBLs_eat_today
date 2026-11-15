// 课表页 effect shell（ADR-17 17.1/17.7 / U3.6+U5）：
// Host raw → Decoder → DomainData → ViewModel → RenderModel → 组件字符串渲染。
// 壳只做取数、订阅、dispatch、生命周期与焦点/滚动恢复，不含业务规则。

import type { PluginContext } from "../../../../../frontend/src/registry";
import type { Schedule } from "../core/types";
import { resolveEntryDate } from "../core/dates";
import { discussionDeepLink, planAction } from "./actions";
import { renderSurface, renderInstancePicker } from "./components";
import {
  decodeRows,
  decodeUser,
  type DecodeFailure,
  type DiscussionRow,
  type DomainData,
  type ScheduleEntryRow,
  type TimeSlotRow,
  type UserRow,
  type WeekRow,
} from "./decoder";
import { focusSelectorFor, reduceUiAction, restoreViewState, shouldWriteDom } from "./page-state";
import { toRenderModel } from "./render-model";
import { mountPage } from "./shell";
import {
  buildSchedulePageViewModel,
  deriveCurrentWeek,
  formatLocalIso,
  type ScheduleActionId,
  type ScheduleViewState,
  type UiAction,
} from "./viewmodel";

const PLUGIN_ID = "schedule-view";
const VIEW_STATE_KEY = "view-state:v1";

/** 页面代次：每次进入页面递增；异步续段写 DOM 前必须核对（17.7）。 */
let revisionCounter = 0;
/** 上一次页面的 dispose；路由离开时路由器不会回调，靠下一次进入时收尾。 */
let activeDispose: (() => void) | null = null;

/** 供 index.ts 在其他课表子页面前调用：确保旧页面资源被释放。 */
export function disposeSchedulePage(): void {
  activeDispose?.();
  activeDispose = null;
}

interface PageRuntime {
  revision: number;
  controller: AbortController;
  unsubscribe: (() => void) | null;
  dispose: () => void;
  disposed: boolean;
}

async function loadDomain(ctx: PluginContext): Promise<DomainData> {
  const [usersRaw, schedulesRaw, entriesRaw, weeksRaw, configsRaw, slotsRaw, reflectionsRaw, messagesRaw, currentRaw] =
    await Promise.all([
      ctx.host.dataQuery("users"),
      ctx.host.dataQuery("schedules"),
      ctx.host.dataQuery("schedule_entries"),
      ctx.host.dataQuery("schedule_entry_weeks"),
      ctx.host.dataQuery("time_configs"),
      ctx.host.dataQuery("time_slots"),
      ctx.host.dataQuery("reflections"),
      ctx.host.dataQuery("schedule_messages"),
      ctx.host.sessionCurrent(),
    ]);

  const users = decodeRows<UserRow>("users", usersRaw);
  const schedules = decodeRows<Schedule>("schedules", schedulesRaw);
  const entries = decodeRows<ScheduleEntryRow>("entries", entriesRaw);
  const weeks = decodeRows<WeekRow>("weeks", weeksRaw);
  const configs = decodeRows<DomainData["configs"][number]>("time_configs", configsRaw);
  const slots = decodeRows<TimeSlotRow>("time_slots", slotsRaw);
  const reflections = decodeRows<DiscussionRow>("reflections", reflectionsRaw);
  const messages = decodeRows<DiscussionRow>("schedule_messages", messagesRaw);
  const current = currentRaw ? decodeUser(currentRaw) : null;

  const failures: DecodeFailure[] = [
    ...users.failures,
    ...schedules.failures,
    ...entries.failures,
    ...weeks.failures,
    ...configs.failures,
    ...slots.failures,
    ...reflections.failures,
    ...messages.failures,
  ];

  return {
    currentUser: current?.ok ? current.data : null,
    users: users.items,
    schedules: schedules.items,
    entries: entries.items,
    weeks: weeks.items,
    configs: configs.items,
    slots: slots.items,
    discussions: [...reflections.items, ...messages.items],
    decodeFailures: failures,
  };
}

function pickSchedule(domain: DomainData, ownerId: string, termName: string): Schedule | undefined {
  const mine = domain.schedules.filter(
    (s) => s.owner_id === ownerId && (termName === "" || s.term_name === termName),
  );
  return (
    mine.find((s) => s.status === "published" && s.is_current) ??
    mine.find((s) => s.status === "published") ??
    mine[0]
  );
}

function todayWeekday(): number {
  const day = new Date().getDay();
  return day === 0 ? 7 : day;
}

/** 本机时区的 ISO 时间：本周/今天按用户当地时间判定，用 UTC 会在地日界处错一周。 */
function nowIso(): string {
  return formatLocalIso(new Date());
}

export async function renderSchedulePage(ctx: PluginContext, root: HTMLElement): Promise<void> {
  disposeSchedulePage();

  const revision = ++revisionCounter;
  const controller = new AbortController();
  let disposed = false;
  const runtime: PageRuntime = {
    revision,
    controller,
    unsubscribe: null,
    disposed: false,
    dispose: () => {
      if (runtime.disposed) return;
      runtime.disposed = true;
      controller.abort();
      try {
        runtime.unsubscribe?.();
      } catch {
        // 退订失败不应阻塞离开页面。
      }
      runtime.unsubscribe = null;
      if (activeDispose === runtime.dispose) activeDispose = null;
    },
  };
  activeDispose = runtime.dispose;

  const { content } = mountPage(ctx, root, "view");
  const slots = {
    status: document.createElement("div"),
    notice: document.createElement("div"),
    body: document.createElement("div"),
    picker: document.createElement("div"),
  };
  slots.status.dataset.svSlot = "status";
  slots.notice.dataset.svSlot = "notice";
  slots.body.dataset.svSlot = "body";
  content.append(slots.status, slots.notice, slots.body, slots.picker);
  slots.status.innerHTML = '<p role="status" class="sv-meta">正在加载课表…</p>';

  let domain: DomainData;
  try {
    domain = await loadDomain(ctx);
  } catch (error) {
    if (!shouldWriteDom(runtime.revision, revisionCounter, controller.signal.aborted)) return;
    slots.status.replaceChildren();
    ctx.states.renderError(slots.status, {
      what: "课表数据加载失败",
      why: error instanceof Error ? error.message : String(error),
      action: "重试",
      onAction: () => void renderSchedulePage(ctx, root),
    });
    return;
  }
  if (!shouldWriteDom(runtime.revision, revisionCounter, controller.signal.aborted)) return;

  // 未登录：有本机缓存则离线只读，否则给登录入口。
  if (!domain.currentUser && domain.schedules.length === 0) {
    slots.status.replaceChildren();
    ctx.states.renderEmpty(
      slots.status,
      "尚未登录",
      "登录后即可查看课表、编辑节次时间并发布版本。",
      "去登录",
      () => ctx.navigate("/login"),
    );
    return;
  }

  const ownerId = domain.currentUser?.id ?? domain.schedules[0]?.owner_id ?? "";
  let schedule = pickSchedule(domain, ownerId, "");
  const saved = await ctx.host.dataStoreGet(PLUGIN_ID, VIEW_STATE_KEY).catch(() => null);
  const now = nowIso();
  const innerWidth = window.innerWidth;
  const totalWeeks = Math.max(1, schedule?.total_weeks ?? 1);
  const currentWeek = schedule ? (deriveCurrentWeek(now, schedule.term_start_date ?? "") ?? 1) : 1;
  let dataAsOfLabel = "";
  try {
    const status = await ctx.host.syncStatus();
    dataAsOfLabel = status.lastSyncAt ? status.lastSyncAt.replace("T", " ").replace(/\.\d+Z$/, "") : "";
  } catch {
    dataAsOfLabel = "";
  }

  const base: ScheduleViewState = {
    ownerId,
    termName: schedule?.term_name ?? "",
    scheduleVersion: schedule?.version ?? null,
    weekNo: currentWeek,
    weekday: todayWeekday(),
    keyword: "",
    zoom: 1,
    preferredForm: "auto",
    logicalWidthPx: innerWidth,
    dataAsOfLabel: dataAsOfLabel || null,
    mobileDay: null,
    revision,
  };
  let view = restoreViewState(saved, base);
  if (view.ownerId === "") view = { ...view, ownerId };
  if (view.termName === "" && schedule) view = { ...view, termName: schedule.term_name };

  const persist = (next: ScheduleViewState): void => {
    void ctx.host
      .dataStoreSet(PLUGIN_ID, VIEW_STATE_KEY, {
        ownerId: next.ownerId,
        termName: next.termName,
        weekNo: next.weekNo,
        weekday: next.weekday,
        keyword: next.keyword,
        zoom: next.zoom,
        preferredForm: next.preferredForm,
        mobileDay: next.mobileDay,
      })
      .catch(() => {
        // 偏好写不进去只影响下次恢复，不影响当前页面。
      });
  };

  const draw = (): void => {
    if (!shouldWriteDom(runtime.revision, revisionCounter, controller.signal.aborted)) return;
    schedule = pickSchedule(domain, view.ownerId, view.termName) ?? schedule;
    const nextView: ScheduleViewState = {
      ...view,
      logicalWidthPx: window.innerWidth,
      dataAsOfLabel: view.dataAsOfLabel,
      revision: runtime.revision,
    };
    const focused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement.getAttribute("data-sv-focus-key")
        : null;
    const previousWrap = slots.body.querySelector<HTMLElement>(".sv-week-wrap");
    const scrollTop = previousWrap ? previousWrap.scrollTop : 0;

    const vm = buildSchedulePageViewModel(domain, now, nextView, null);
    const rm = toRenderModel(vm);
    const html = renderSurface(rm);
    slots.status.innerHTML = html.status;
    slots.notice.innerHTML = html.notice;
    slots.body.innerHTML = html.body;
    slots.picker.innerHTML = html.picker;
    persist(nextView);

    if (focused) {
      const selector = focusSelectorFor(focused);
      const target = selector ? slots.body.querySelector<HTMLElement>(selector) : null;
      if (target) {
        target.focus();
      } else {
        const fallback = slots.body.querySelector<HTMLElement>("[data-sv-component='schedule-meta-bar']");
        fallback?.setAttribute("tabindex", "-1");
        fallback?.focus();
      }
    }
    const nextWrap = slots.body.querySelector<HTMLElement>(".sv-week-wrap");
    if (nextWrap) nextWrap.scrollTop = scrollTop;
  };

  const readAction = (target: HTMLElement): UiAction | null => {
    const actionId = target.getAttribute("data-sv-action");
    if (!actionId) return null;
    const payload: Record<string, string | number | null> = {};
    const form = target.getAttribute("data-sv-form");
    if (form) payload.form = form;
    const weekday = target.getAttribute("data-sv-weekday");
    if (weekday) payload.weekday = Number(weekday);
    const entry = target.getAttribute("data-sv-entry");
    if (entry) payload.logicalEntryId = entry;
    const week = target.getAttribute("data-sv-week");
    if (week) payload.weekNo = Number(week);
    return { actionId: actionId as ScheduleActionId, payload };
  };

  const refreshData = async (): Promise<void> => {
    try {
      const next = await loadDomain(ctx);
      if (!shouldWriteDom(runtime.revision, revisionCounter, controller.signal.aborted)) return;
      domain = next;
      draw();
    } catch {
      // 刷新失败保留当前画面；连接状态由壳层状态栏展示。
    }
  };

  const handle = (action: UiAction): void => {
    if (action.actionId !== "schedule.pick.instance") slots.picker.innerHTML = "";
    if (action.actionId === "refresh") {
      void refreshData();
      return;
    }
    if (action.actionId === "schedule.pick.instance") {
      const logicalEntryId = String(action.payload.logicalEntryId ?? "");
      const weekNo = Number(action.payload.weekNo ?? 0);
      const entry = domain.entries.find((e) => e.logical_entry_id === logicalEntryId);
      if (!schedule || !entry || weekNo < 1) return;
      const date = resolveEntryDate(schedule.term_start_date ?? "", weekNo, entry.weekday);
      if (!date) return;
      slots.picker.innerHTML = "";
      ctx.navigate(discussionDeepLink({ scheduleId: schedule.id, logicalEntryId, entryDate: date }));
      return;
    }
    if (action.actionId === "open-discussion") {
      const logicalEntryId = String(action.payload.logicalEntryId ?? "");
      const entry = domain.entries.find((e) => e.logical_entry_id === logicalEntryId);
      if (!schedule || !entry) return;
      const weeks = domain.weeks
        .filter((w) => w.entry_id === entry.id)
        .map((w) => w.week_no)
        .sort((a, b) => a - b);
      // C7：「全部周」下多教学周课程必须先选发生实例，禁止静默取 weeks[0]。
      if (view.weekNo === 0 && weeks.length > 1) {
        slots.picker.innerHTML = renderInstancePicker({
          title: `${entry.course_name}：选择上课周次`,
          options: weeks.map((weekNo) => {
            const date = resolveEntryDate(schedule!.term_start_date ?? "", weekNo, entry.weekday);
            return {
              logicalEntryId,
              weekNo,
              label: `第 ${weekNo} 周`,
              dateLabel: date ? date.slice(5) : "",
            };
          }),
        });
        return;
      }
      const weekNo = view.weekNo === 0 ? (weeks[0] ?? 1) : view.weekNo;
      const date = resolveEntryDate(schedule.term_start_date ?? "", weekNo, entry.weekday);
      if (!date) {
        slots.notice.innerHTML = `<div class="sv-notice sv-notice-warning" role="status">这门课没有可定位的日期（缺少学期起始日或周次），无法打开讨论页。</div>`;
        return;
      }
      ctx.navigate(
        discussionDeepLink({
          scheduleId: schedule.id,
          logicalEntryId,
          entryDate: date,
        }),
      );
      return;
    }

    const plan = planAction(action, { scheduleId: schedule?.id });
    if (plan.kind === "route") {
      ctx.navigate(plan.path);
      return;
    }
    view = reduceUiAction(view, action, {
      currentWeek: schedule ? (deriveCurrentWeek(now, schedule.term_start_date ?? "") ?? 0) : 0,
      totalWeeks,
    });
    draw();
  };

  const onClick = (event: Event): void => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-sv-action]");
    if (!target) return;
    const action = readAction(target);
    if (action) handle(action);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-sv-action]");
    if (!target) return;
    event.preventDefault();
    const action = readAction(target);
    if (action) handle(action);
  };
  content.addEventListener("click", onClick);
  content.addEventListener("keydown", onKeyDown);
  const originalDispose = runtime.dispose;
  runtime.dispose = () => {
    content.removeEventListener("click", onClick);
    content.removeEventListener("keydown", onKeyDown);
    originalDispose();
  };
  activeDispose = runtime.dispose;

  // sync：只重取数据与重建 VM，不重置筛选/周次/缩放（U5.2）。
  try {
    runtime.unsubscribe = await ctx.host.onSync(() => void refreshData());
  } catch {
    runtime.unsubscribe = null;
  }

  draw();
}
