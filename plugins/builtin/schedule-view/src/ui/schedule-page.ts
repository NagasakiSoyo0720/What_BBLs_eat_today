// 课表页 effect shell（redesign）：取数、状态恢复、dispatch、生命周期。
// 呈现全部由 ui/presentation 的纯函数产出；壳不计算几何、不改业务数据。

import type { PluginContext } from "../../../../../frontend/src/registry";
import type { Schedule } from "../core/types";
import { resolveEntryDate } from "../core/dates";
import { discussionDeepLink } from "./actions";
import { decodeRows, decodeUser, type DecodeFailure, type DiscussionRow, type DomainData, type ScheduleEntryRow, type TimeSlotRow, type UserRow, type WeekRow } from "./decoder";
import { withoutRevokedUsers } from "./data";
import { mountPage } from "./shell";
import {
  buildAxis,
  bandWidthPx,
  densityFor,
  layoutWeek,
} from "./presentation/geometry";
import {
  buildColumns,
  currentTermOf,
  participantOptions,
  scheduleOf,
  termOptions,
} from "./presentation/select";
import {
  VIEW_STATE_KEY,
  clampWeek,
  decodePreference,
  deriveCurrentWeek,
  emptyPreference,
  encodePreference,
  formatLocalIso,
  singleParticipant,
  toggleParticipant,
  type SchedulePreference,
} from "./presentation/state";
import { renderScheduleView, type ScheduleActionId, type ScheduleViewModel } from "./presentation/view";

const PLUGIN_ID = "schedule-view";

let activeDispose: (() => void) | null = null;

export function disposeSchedulePage(): void {
  activeDispose?.();
  activeDispose = null;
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

  const users = decodeRows<UserRow>("users", withoutRevokedUsers(usersRaw));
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

function todayWeekday(): number {
  const day = new Date().getDay();
  return day === 0 ? 7 : day;
}

/** 路由：/t/{encodeURIComponent(term)} → 学期名；只恢复学期，不触碰其他偏好。 */
export function termFromRest(rest: string): string | null {
  const m = /^\/t\/([^/]+)\/?$/.exec(rest);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

export async function renderSchedulePage(ctx: PluginContext, root: HTMLElement, rest = "/"): Promise<void> {
  disposeSchedulePage();

  let disposed = false;
  let unsubscribe: (() => void) | null = null;
  const cleanups: Array<() => void> = [];
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    unsubscribe?.();
    unsubscribe = null;
    for (const fn of cleanups.splice(0)) fn();
    if (activeDispose === dispose) activeDispose = null;
  };
  activeDispose = dispose;

  const { content } = mountPage(ctx, root, "view");
  const statusSlot = document.createElement("div");
  statusSlot.dataset.svSlot = "status";
  const noticeSlot = document.createElement("div");
  noticeSlot.dataset.svSlot = "notice";
  const bodySlot = document.createElement("div");
  bodySlot.dataset.svSlot = "body";
  const panelSlot = document.createElement("div");
  panelSlot.dataset.svRegion = "panel";
  content.append(statusSlot, noticeSlot, bodySlot, panelSlot);
  statusSlot.innerHTML = '<p class="sv-meta" role="status">正在加载课表…</p>';

  let domain: DomainData;
  try {
    domain = await loadDomain(ctx);
  } catch (error) {
    if (disposed) return;
    statusSlot.replaceChildren();
    ctx.states.renderError(statusSlot, {
      what: "课表数据加载失败",
      why: error instanceof Error ? error.message : String(error),
      action: "重试",
      onAction: () => void renderSchedulePage(ctx, root, rest),
    });
    return;
  }
  if (disposed) return;

  const current = domain.currentUser;
  const currentUserId = current?.id ?? "";
  // 未登录但本机有已同步课表时，按缓存的主人只读呈现，不把已有数据凭空藏起来。
  const ownerId = currentUserId || domain.schedules.find((s) => s.status === "published")?.owner_id || "";
  const currentTerm = ownerId ? currentTermOf(domain, ownerId) : "";
  const terms = ownerId ? termOptions(domain, ownerId) : [];
  const routeTerm = termFromRest(rest);

  let pref: SchedulePreference = emptyPreference(ownerId);
  const saved = await ctx.host.dataStoreGet(PLUGIN_ID, VIEW_STATE_KEY).catch(() => null);
  const restored = decodePreference(saved);
  if (restored) pref = restored;

  let termName = routeTerm && terms.some((t) => t.termName === routeTerm) ? routeTerm : pref.termName;
  if (!terms.some((t) => t.termName === termName)) termName = currentTerm;

  let participantIds = pref.participantIds.filter((id) => domain.users.some((u) => u.id === id));
  if (participantIds.length === 0 && ownerId) participantIds = [ownerId];

  const now = formatLocalIso(new Date());
  let panelOpen = false;

  const scheduleFor = (): Schedule | null =>
    ownerId && termName ? scheduleOf(domain, ownerId, termName) : null;

  const baselineWeek = (): number => {
    const schedule = scheduleFor();
    if (!schedule) return 1;
    const derived = deriveCurrentWeek(now, schedule.term_start_date ?? "");
    return derived && derived > 0 ? derived : 1;
  };

  let weekNo = clampWeek(pref.weekNo || baselineWeek(), scheduleFor()?.total_weeks ?? 1);

  const persist = (): void => {
    void ctx.host
      .dataStoreSet(
        PLUGIN_ID,
        VIEW_STATE_KEY,
        encodePreference({ termName, weekNo, participantIds }),
      )
      .catch(() => {
        // 偏好写不进去只影响下次恢复，不影响当前画面。
      });
  };

  const buildModel = (): ScheduleViewModel => {
    const schedule = scheduleFor();
    const historyMode = termName !== "" && termName !== currentTerm;
    const columns = ownerId ? buildColumns(domain, termName, participantIds, currentTerm) : [];
    const axis = buildAxis(domain, columns);
    const totalWeeks = Math.max(1, schedule?.total_weeks ?? 1);
    const availableWidth = content.clientWidth || Math.max(640, window.innerWidth - 280);
    const dayArea = Math.max(320, availableWidth - 56);
    const density = densityFor(bandWidthPx(dayArea, Math.max(1, columns.length)));
    const days = schedule
      ? layoutWeek(domain, columns, weekNo, axis)
      : [];
    const notices: string[] = [];
    if (!currentUserId && domain.schedules.length > 0) {
      notices.push("离线只读：尚未登录，以下内容来自本机缓存");
    }
    if (domain.decodeFailures.length > 0) {
      notices.push(`有 ${domain.decodeFailures.length} 条数据未能载入，已跳过`);
    }
    const hasAny = Boolean(schedule) && columns.some((c) => c.available);
    const phase: ScheduleViewModel["phase"] = !ownerId
      ? "not-logged-in"
      : terms.length === 0
        ? "no-term"
        : !schedule
          ? "no-term"
          : hasAny
            ? "ready"
            : "empty";
    return {
      phase,
      termName,
      termOptions: terms,
      totalWeeks,
      weekNo,
      currentWeek: baselineWeek(),
      todayWeekday: todayWeekday(),
      termStartDate: schedule?.term_start_date ?? "",
      columns,
      options: ownerId ? participantOptions(domain, termName) : [],
      panelOpen,
      axis,
      density,
      days: phase === "ready" ? days : [],
      notices,
      decodeFailureCount: domain.decodeFailures.length,
      historyMode,
      canRefresh: true,
    };
  };

  const focusKeyOf = (el: Element | null): string | null => {
    if (!(el instanceof HTMLElement)) return null;
    const action = el.getAttribute("data-sv-action");
    if (action) return `action:${action}:${el.getAttribute("data-sv-user") ?? ""}`;
    const entry = el.getAttribute("data-sv-entry");
    return entry ? `entry:${entry}` : null;
  };

  const restoreFocus = (key: string | null): void => {
    if (!key) return;
    const selector = `[data-sv-action="${key.split(":")[1]}"]`;
    const target =
      key.startsWith("entry:")
        ? bodySlot.querySelector<HTMLElement>(`[data-sv-entry="${CSS.escape(key.slice(6))}"]`)
        : bodySlot.querySelector<HTMLElement>(selector) ?? panelSlot.querySelector<HTMLElement>(selector);
    target?.focus();
  };

  /**
   * 面板内的焦点落点：优先指定用户，其次第一个「可选」的参与者，最后退回关闭按钮。
   * 未发布课表的参与者按钮带 disabled，对禁用元素调 focus() 是静默失败；真机
   * WebView2 上表现为「面板开了、焦点还留在『选择参与者』上」，所以必须跳过 disabled。
   */
  const focusPanelEntry = (userId?: string): void => {
    const firstEnabled = (selector: string): HTMLElement | null =>
      Array.from(panelSlot.querySelectorAll<HTMLElement>(selector)).find((el) => !el.hasAttribute("disabled")) ?? null;
    const preferred = userId ? firstEnabled(`[data-sv-user="${CSS.escape(userId)}"]`) : null;
    const target =
      preferred ??
      firstEnabled("[data-sv-action='participants.toggle']") ??
      panelSlot.querySelector<HTMLElement>("[data-sv-action='participants.close']");
    target?.focus();
  };

  const draw = (): void => {
    if (disposed) return;
    const schedule = scheduleFor();
    if (schedule) weekNo = clampWeek(weekNo, schedule.total_weeks);
    if (termName !== currentTerm) participantIds = singleParticipant(participantIds, ownerId);
    const focusKey = focusKeyOf(content.querySelector(":focus"));
    const scrollTop = bodySlot.querySelector<HTMLElement>(".sv-grid-scroll")?.scrollTop ?? 0;
    const vm = buildModel();
    const surfaces = renderScheduleView(vm);
    statusSlot.innerHTML = surfaces.status;
    noticeSlot.innerHTML = surfaces.notice;
    bodySlot.innerHTML = surfaces.body;
    panelSlot.innerHTML = surfaces.panel;

    const scroller = bodySlot.querySelector<HTMLElement>(".sv-grid-scroll");
    if (scroller) scroller.scrollTop = scrollTop;
    persist();
    restoreFocus(focusKey);
  };

  const navigateRoute = (path: string): void => {
    ctx.navigate(path);
    dispose();
  };

  const openDiscussion = (logicalEntryId: string): void => {
    const schedule = scheduleFor();
    const entry = domain.entries.find((e) => e.logical_entry_id === logicalEntryId);
    if (!schedule || !entry) return;
    const weeks = domain.weeks
      .filter((w) => w.entry_id === entry.id)
      .map((w) => w.week_no)
      .sort((a, b) => a - b);
    const instanceWeek = weeks.includes(weekNo) ? weekNo : (weeks[0] ?? weekNo);
    const date = resolveEntryDate(schedule.term_start_date ?? "", instanceWeek, entry.weekday);
    if (!date) {
      noticeSlot.insertAdjacentHTML(
        "afterbegin",
        '<p class="sv-notice" role="status">这门课没有可定位的日期，无法打开感想留言</p>',
      );
      return;
    }
    navigateRoute(discussionDeepLink({ scheduleId: schedule.id, logicalEntryId, entryDate: date }));
  };

  const dispatch = (actionId: ScheduleActionId, target: HTMLElement, value?: string): void => {
    switch (actionId) {
      case "refresh": {
        void loadDomain(ctx)
          .then((next) => {
            if (disposed) return;
            domain = next;
            draw();
          })
          .catch(() => {
            // 刷新失败保留当前画面；连接状态由壳层状态带展示。
          });
        return;
      }
      case "schedule.term.change": {
        const next = value ?? "";
        if (!next || next === termName) return;
        termName = next;
        weekNo = baselineWeek();
        const schedule = scheduleFor();
        if (schedule) weekNo = clampWeek(weekNo, schedule.total_weeks);
        if (termName !== currentTerm) participantIds = singleParticipant(participantIds, ownerId);        draw();
        return;
      }
      case "schedule.week.prev":
        weekNo = clampWeek(weekNo - 1, scheduleFor()?.total_weeks ?? 1);
        draw();
        return;
      case "schedule.week.next":
        weekNo = clampWeek(weekNo + 1, scheduleFor()?.total_weeks ?? 1);
        draw();
        return;
      case "schedule.week.today":
        weekNo = clampWeek(baselineWeek(), scheduleFor()?.total_weeks ?? 1);
        draw();
        return;
      case "participants.open":
        panelOpen = true;
        draw();
        focusPanelEntry();
        return;
      case "participants.close":
        panelOpen = false;
        draw();
        bodySlot.querySelector<HTMLElement>("[data-sv-action='participants.open']")?.focus();
        return;
      case "participants.toggle": {
        const userId = target.getAttribute("data-sv-user") ?? "";
        if (!userId) return;
        const option = participantOptions(domain, termName).find((o) => o.userId === userId);
        const selected = participantIds.includes(userId);
        if (!option?.available && !selected) return;
        participantIds = toggleParticipant(participantIds, userId);
        if (participantIds.length === 0 && ownerId) participantIds = [ownerId];
        draw();
        // 取消勾选后该行可能变成「未发布、不可选」的禁用按钮，focus() 会静默失败；
        // 退回面板里第一个可聚焦项，别把焦点丢给 body（真机 WebView2 上实测到过）。
        focusPanelEntry(userId);
        return;
      }
      case "open-discussion":
        openDiscussion(target.getAttribute("data-sv-entry") ?? "");
        return;
      case "nav.time-config":
        navigateRoute("/plugins/schedule-view/time-config");
        return;
      case "nav.import":
        navigateRoute("/plugins/course-import");
        return;
      case "nav.login":
        navigateRoute("/login");
        return;
      default:
        return;
    }
  };

  const onClick = (event: Event): void => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-sv-action]");
    if (!target) return;
    const actionId = target.getAttribute("data-sv-action") as ScheduleActionId | null;
    if (!actionId || actionId === "schedule.term.change") return;
    dispatch(actionId, target);
  };

  const onChange = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    if (!target || target.getAttribute("data-sv-action") !== "schedule.term.change") return;
    dispatch("schedule.term.change", target, (target as HTMLSelectElement).value);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && panelOpen) {
      event.preventDefault();
      dispatch("participants.close", content);
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-sv-action]");
    if (!target) return;
    if (target.tagName === "SELECT" || target.tagName === "OPTION") return;
    event.preventDefault();
    const actionId = target.getAttribute("data-sv-action") as ScheduleActionId | null;
    if (actionId) dispatch(actionId, target);
  };

  let resizeTimer = 0;
  const onResize = (): void => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => draw(), 120);
  };

  content.addEventListener("click", onClick);
  content.addEventListener("change", onChange);
  content.addEventListener("keydown", onKeyDown);
  window.addEventListener("resize", onResize);
  cleanups.push(() => {
    content.removeEventListener("click", onClick);
    content.removeEventListener("change", onChange);
    content.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("resize", onResize);
    window.clearTimeout(resizeTimer);
  });

  try {
    unsubscribe = await ctx.host.onSync(() => {
      void loadDomain(ctx)
        .then((next) => {
          if (disposed) return;
          domain = next;
          draw();
        })
        .catch(() => {});
    });
  } catch {
    unsubscribe = null;
  }

  draw();
}
