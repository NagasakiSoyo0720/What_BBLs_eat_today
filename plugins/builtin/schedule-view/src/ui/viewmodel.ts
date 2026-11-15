// ADR-17 17.3 PageViewModel（U0 契约骨架；实现由 U3.2 完成）。
// 纯函数：当前时间、筛选状态、路由恢复状态、逻辑宽度、形态偏好全部显式输入。
// 禁止 IO、Date.now、window/document（U3/U6 机械检查）。
import type { DomainData } from "./decoder";
import { parseHhmm } from "../core/time";
import {
  DEFAULT_MIN_HIT_HEIGHT_PX,
  DEFAULT_PX_PER_MINUTE,
  heightByMinutes,
  positionByMinute,
  PX_PER_MINUTE_MAX,
  PX_PER_MINUTE_MIN,
} from "../core/layout";
import { BP_MOBILE_PX } from "./styles";

export type UiForm = "week" | "slot" | "mobile" | "list";
export type PreferredForm = "auto" | UiForm;
export type SchedulePhase = "loading" | "ready" | "empty" | "load-error" | "permission-error";

/** 与 fixtures/ui-contract/actions.json 的 actionId 全集逐值一致（唯一规范枚举见 D7）。 */
export type ScheduleActionId =
  | "refresh"
  | "filter.owner"
  | "filter.term"
  | "filter.version"
  | "filter.week"
  | "filter.weekday"
  | "filter.dateRange"
  | "filter.keyword"
  | "filter.clear"
  | "zoom.in"
  | "zoom.out"
  | "zoom.reset"
  | "schedule.week.prev"
  | "schedule.week.next"
  | "schedule.week.today"
  | "schedule.view.form"
  | "schedule.pick.instance"
  | "mobile.day"
  | "open-discussion"
  | "nav.time-config"
  | "nav.publish"
  | "nav.login";

export interface UiAction {
  actionId: ScheduleActionId;
  payload: Record<string, string | number | null>;
}

export interface RenderPolicy {
  /** shell 读取逻辑宽度一次后显式注入；core/VM/RM 不接触 window。 */
  logicalWidthPx: number;
  preferredForm: PreferredForm;
  /** 本次实际构建并渲染的形态。 */
  form: UiForm;
  pxPerMinute: number;
}

export interface ToolbarModel {
  weekNo: number;
  minWeek: number;
  maxWeek: number;
  canPrev: boolean;
  canNext: boolean;
  canToday: boolean;
  zoomInEnabled: boolean;
  zoomOutEnabled: boolean;
  form: UiForm;
  preferredForm: PreferredForm;
  filtersActive: boolean;
  ownerId: string;
  termName: string;
  weekFilter: number | null;
  keyword: string;
}

export interface MetaModel {
  termName: string;
  weekNo: number;
  dateRangeLabel: string;
  dataAsOfLabel: string | null;
  timeConfigLabel: string;
}

export type NoticeLevel = "info" | "warning" | "error";

export interface NoticeModel {
  id: string;
  level: NoticeLevel;
  title: string;
  detail: string | null;
  actionId: ScheduleActionId | null;
}

export type SegmentKind = "slot" | "time" | "duration" | "conflict";

export interface SegmentRM {
  kind: SegmentKind;
  text: string;
}

export interface EntryGeometry {
  top: number;
  height: number;
  left: number;
  width: number;
}

export type EntryVariant = "default" | "conflict" | "current" | "draft" | "selected" | "disabled";

export interface EntryCardRM {
  logicalEntryId: string;
  instanceWeekNo: number;
  actionId: ScheduleActionId;
  variant: EntryVariant;
  focusKey: string;
  displayText: string;
  segments: SegmentRM[];
  ariaLabel: string;
  conflictCount: number;
  geometry: EntryGeometry;
}

export interface WeekDayRM {
  weekday: number;
  label: string;
  dateLabel: string;
  entries: EntryCardRM[];
}

export interface RulerTickRM {
  minute: number;
  label: string;
}

export interface WeekGeometryRM {
  pxPerMinute: number;
  viewportStartMinute: number;
  viewportEndMinute: number;
  minHitHeightPx: number;
}

export interface WeekGridRM {
  form: "week";
  geometry: WeekGeometryRM;
  ruler: RulerTickRM[];
  days: WeekDayRM[];
}

export interface SlotBlockRM {
  logicalEntryId: string;
  instanceWeekNo: number;
  actionId: ScheduleActionId;
  variant: EntryVariant;
  focusKey: string;
  displayText: string;
  ariaLabel: string;
  startSlotNo: number;
  endSlotNo: number;
  rowspan: number;
}

export interface SlotDayRM {
  weekday: number;
  label: string;
  blocks: SlotBlockRM[];
}

export interface SlotGridRM {
  form: "slot";
  maxSlotNo: number;
  days: SlotDayRM[];
}

export interface RatioBarRM {
  percent: number;
  label: string;
}

export interface MobileCardRM {
  logicalEntryId: string;
  instanceWeekNo: number;
  actionId: ScheduleActionId;
  variant: EntryVariant;
  focusKey: string;
  displayText: string;
  segments: SegmentRM[];
  ariaLabel: string;
  ratioBar: RatioBarRM | null;
}

export interface MobileCardListRM {
  form: "mobile";
  day: number;
  days: Array<{ weekday: number; label: string }>;
  cards: MobileCardRM[];
}

export interface EquivalenceItemRM {
  logicalEntryId: string;
  instanceWeekNo: number;
  actionId: ScheduleActionId;
  variant: EntryVariant;
  focusKey: string;
  displayText: string;
  ariaLabel: string;
}

export interface EquivalenceListRM {
  form: "list";
  items: EquivalenceItemRM[];
}

export type ScheduleBodyRM = WeekGridRM | SlotGridRM | MobileCardListRM | EquivalenceListRM;

export interface InstanceOptionRM {
  logicalEntryId: string;
  weekNo: number;
  label: string;
  dateLabel: string;
}

export interface InstancePickerRM {
  title: string;
  options: InstanceOptionRM[];
}

/** 页面 ViewState（§6.2）：唯一筛选/导航权威，持久副本在插件私有 dataStore。 */
export interface ScheduleViewState {
  ownerId: string;
  termName: string;
  scheduleVersion: number | null;
  weekNo: number;
  weekday: number;
  keyword: string;
  zoom: number;
  preferredForm: PreferredForm;
  /** shell 注入一次的逻辑宽度。 */
  logicalWidthPx: number;
  /** shell 从 sync.status 注入的显示文案，VM 不做时间格式化。 */
  dataAsOfLabel: string | null;
  mobileDay: number | null;
  /** 页面运行时代次（17.7）：进入页面/每次刷新递增，VM 原样携带。 */
  revision: number;
}

/** 路由返回恢复信息（进入页面时的快照）。 */
export interface RouteRestoreState {
  weekNo?: number;
  weekday?: number;
  focusKey?: string;
  scrollTop?: number;
}

/** ISO 8601 字符串；纯函数只读参数，不取当前时钟。 */
export type Now = string;

export interface SchedulePageViewModel {
  phase: SchedulePhase;
  toolbar: ToolbarModel;
  meta: MetaModel;
  notices: NoticeModel[];
  body: ScheduleBodyRM | null;
  render: RenderPolicy;
  revision: number;
}

/** 缩放安全区与热区下限由 core/layout.ts 提供，VM 不重复定义（17.6 / D13）。 */
const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const DAY_MS = 86_400_000;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * RenderPolicy 形态选择（17.3 单一来源）：
 * preferredForm !== "auto" → 该形态；auto → 宽度 <768 = mobile，
 * 否则有作息 = week、无作息 = slot；auto 永不产出 list。
 */
export function selectRenderForm(
  preferredForm: PreferredForm,
  logicalWidthPx: number,
  hasTimeConfig: boolean,
): UiForm {
  if (preferredForm !== "auto") return preferredForm;
  if (logicalWidthPx < BP_MOBILE_PX) return "mobile";
  return hasTimeConfig ? "week" : "slot";
}

// ---------------------------------------------------------------------------
// 日期（纯计算，不读时钟）
// ---------------------------------------------------------------------------

interface Ymd {
  y: number;
  m: number;
  d: number;
}

function parseYmd(value: string): Ymd | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

function dayNumber(ymd: Ymd): number {
  return Math.floor(Date.UTC(ymd.y, ymd.m - 1, ymd.d) / DAY_MS);
}

function fromDayNumber(n: number): Ymd {
  const dt = new Date(n * DAY_MS);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatYmd(ymd: Ymd): string {
  return `${ymd.y}-${pad2(ymd.m)}-${pad2(ymd.d)}`;
}

function formatMd(ymd: Ymd): string {
  return `${pad2(ymd.m)}-${pad2(ymd.d)}`;
}

/** 周一为一周开始：取该日期所在周的周一。 */
function mondayOf(ymd: Ymd): number {
  const day = dayNumber(ymd);
  const dow = new Date(day * DAY_MS).getUTCDay(); // 0=周日
  const offset = (dow + 6) % 7;
  return day - offset;
}

/**
 * 本机时区的 ISO 时间（带偏移、不带 Z）。
 * 本周/今天必须按用户当地时间判定：直接 `toISOString()` 在东八区凌晨会落到前一天，错一周。
 */
export function formatLocalIso(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

export function deriveCurrentWeek(now: string, termStart: string): number | null {
  const nowYmd = parseYmd(now);
  const startYmd = parseYmd(termStart);
  if (!nowYmd || !startYmd) return null;
  const diff = dayNumber(nowYmd) - mondayOf(startYmd);
  if (diff < 0) return 0;
  return Math.floor(diff / 7) + 1;
}

// ---------------------------------------------------------------------------
// 显示文本（RenderModel 之前在这里收敛，组件不再拼字符串）
// ---------------------------------------------------------------------------

function slotRangeText(startSlotNo: number, endSlotNo: number): string {
  return startSlotNo === endSlotNo
    ? `第 ${startSlotNo} 节`
    : `第 ${startSlotNo}–${endSlotNo} 节`;
}

function hhmm(minutes: number): string {
  return `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
}

function durationText(elapsedMinutes: number, teachingMinutes: number): string {
  return elapsedMinutes === teachingMinutes
    ? `时长 ${elapsedMinutes} 分钟`
    : `跨度 ${elapsedMinutes} 分钟，授课 ${teachingMinutes} 分钟`;
}

function focusKeyFor(component: string, logicalEntryId: string, weekNo: number): string {
  return `${component}:${logicalEntryId}:${weekNo}`;
}

function emptyToolbar(form: UiForm, preferredForm: PreferredForm, vs: ScheduleViewState, pxPerMinute: number): ToolbarModel {
  return {
    weekNo: vs.weekNo,
    minWeek: 1,
    maxWeek: 1,
    canPrev: false,
    canNext: false,
    canToday: false,
    zoomInEnabled: pxPerMinute < PX_PER_MINUTE_MAX,
    zoomOutEnabled: pxPerMinute > PX_PER_MINUTE_MIN,
    form,
    preferredForm,
    filtersActive: false,
    ownerId: vs.ownerId,
    termName: vs.termName,
    weekFilter: null,
    keyword: vs.keyword,
  };
}

export function buildSchedulePageViewModel(
  domain: DomainData,
  now: Now,
  viewState: ScheduleViewState,
  routeRestore: RouteRestoreState | null,
): SchedulePageViewModel {
  const vs = viewState;
  const pxPerMinute = clamp(
    Number.isFinite(vs.zoom) ? vs.zoom : DEFAULT_PX_PER_MINUTE,
    PX_PER_MINUTE_MIN,
    PX_PER_MINUTE_MAX,
  );

  const ownerSchedules = domain.schedules.filter(
    (s) => s.owner_id === vs.ownerId && s.term_name === vs.termName,
  );
  const schedule =
    ownerSchedules.find((s) => s.status === "published" && s.is_current) ??
    ownerSchedules.find((s) => s.status === "published") ??
    ownerSchedules[0];

  const requestedWeek = routeRestore?.weekNo ?? vs.weekNo;

  if (!schedule) {
    const form = selectRenderForm(vs.preferredForm, vs.logicalWidthPx, false);
    const scheduleFailure = domain.decodeFailures.some((f) => f.path.startsWith("schedules"));
    return {
      phase: "load-error",
      toolbar: emptyToolbar(form, vs.preferredForm, { ...vs, weekNo: requestedWeek }, pxPerMinute),
      meta: {
        termName: vs.termName,
        weekNo: requestedWeek,
        dateRangeLabel: "",
        dataAsOfLabel: vs.dataAsOfLabel,
        timeConfigLabel: "未提供作息（按节次显示）",
      },
      notices: [
        {
          id: "decode-error",
          level: "error",
          title: "课表数据无法读取",
          detail: scheduleFailure
            ? "学期记录缺少必填字段，已停止渲染以免显示错误信息。可刷新重试，或联系课表所有者修正数据。"
            : "没有找到该学期的课表数据。可刷新重试，或先导入 / 创建课表。",
          actionId: "refresh",
        },
      ],
      body: null,
      render: {
        logicalWidthPx: vs.logicalWidthPx,
        preferredForm: vs.preferredForm,
        form,
        pxPerMinute,
      },
      revision: vs.revision,
    };
  }

  const totalWeeks = Math.max(1, schedule.total_weeks);
  // weekNo === 0 表示「全部周」（U5.4/C7）：点击多周课程必须让用户选择发生实例。
  const allWeeks = requestedWeek === 0;
  const weekNo = allWeeks ? 0 : clamp(requestedWeek, 1, totalWeeks);
  const currentWeek = deriveCurrentWeek(now, schedule.term_start_date ?? "") ?? 0;
  const config = schedule.time_config_id
    ? domain.configs.find((c) => c.id === schedule.time_config_id)
    : undefined;
  const slots = schedule.time_config_id
    ? domain.slots.filter((s) => s.config_id === schedule.time_config_id)
    : [];
  const hasTimeConfig = schedule.time_config_id !== null && slots.length > 0;
  const form = selectRenderForm(vs.preferredForm, vs.logicalWidthPx, hasTimeConfig);

  const weekByEntry = new Map<string, number[]>();
  for (const row of domain.weeks) {
    const list = weekByEntry.get(row.entry_id) ?? [];
    list.push(row.week_no);
    weekByEntry.set(row.entry_id, list);
  }
  const inWeek = allWeeks
    ? domain.entries.filter((e) => e.schedule_id === schedule.id && (weekByEntry.get(e.id) ?? []).length > 0)
    : domain.entries.filter(
        (e) => e.schedule_id === schedule.id && (weekByEntry.get(e.id) ?? []).includes(weekNo),
      );
  const keyword = vs.keyword.trim();
  const filtered = keyword
    ? inWeek.filter((e) =>
        [e.course_name, e.teacher ?? "", e.location ?? ""].some((v) => v.includes(keyword)),
      )
    : inWeek;

  const termStartYmd = parseYmd(schedule.term_start_date ?? "") ?? parseYmd(now) ?? { y: 1970, m: 1, d: 1 };
  // 「全部周」用第 1 周的日期做列头（聚合视图不宣称具体某一周）。
  const mondayDay = mondayOf(termStartYmd) + ((allWeeks ? 1 : weekNo) - 1) * 7;
  const weekMonday = fromDayNumber(mondayDay);
  const weekSunday = fromDayNumber(mondayDay + 6);

  const notices: NoticeModel[] = [];
  if (domain.decodeFailures.length > 0) {
    notices.push({
      id: "decode-warning",
      level: "warning",
      title: `有 ${domain.decodeFailures.length} 条数据未能载入`,
      detail: "这些条目已跳过，不会出现在课表中；可刷新重试或联系课表所有者修正数据。",
      actionId: "refresh",
    });
  }

  const phase: SchedulePhase = filtered.length === 0 ? "empty" : "ready";
  const body =
    phase === "empty"
      ? null
      : form === "week"
        ? buildWeekBody(filtered, slots, weekNo, mondayDay, pxPerMinute)
        : form === "slot"
          ? buildSlotBody(filtered, weekNo)
          : form === "mobile"
            ? buildMobileBody(filtered, slots, weekNo, vs.mobileDay ?? vs.weekday, pxPerMinute)
            : buildListBody(filtered, slots, weekNo);

  return {
    phase,
    toolbar: {
      weekNo,
      minWeek: 1,
      maxWeek: totalWeeks,
      canPrev: !allWeeks && weekNo > 1,
      canNext: !allWeeks && weekNo < totalWeeks,
      canToday: allWeeks || (currentWeek >= 1 && weekNo !== currentWeek),
      zoomInEnabled: pxPerMinute < PX_PER_MINUTE_MAX,
      zoomOutEnabled: pxPerMinute > PX_PER_MINUTE_MIN,
      form,
      preferredForm: vs.preferredForm,
      filtersActive: keyword !== "",
      ownerId: vs.ownerId,
      termName: vs.termName,
      weekFilter: allWeeks ? 0 : null,
      keyword: vs.keyword,
    },
    meta: {
      termName: schedule.term_name,
      weekNo,
      dateRangeLabel: allWeeks ? "" : `${formatYmd(weekMonday)} 至 ${formatYmd(weekSunday)}`,
      dataAsOfLabel: vs.dataAsOfLabel,
      timeConfigLabel: config
        ? `作息：${config.name} v${config.version}`
        : "未提供作息（按节次显示）",
    },
    notices,
    body,
    render: {
      logicalWidthPx: vs.logicalWidthPx,
      preferredForm: vs.preferredForm,
      form,
      pxPerMinute,
    },
    revision: vs.revision,
  };
}

interface IntervalSlice {
  startMinute: number;
  endMinute: number;
}

function intervalOf(
  entry: DomainData["entries"][number],
  slots: DomainData["slots"],
): IntervalSlice | null {
  const start = slots.find((s) => s.weekday === entry.weekday && s.slot_no === entry.start_slot_no);
  const end = slots.find((s) => s.weekday === entry.weekday && s.slot_no === entry.end_slot_no);
  if (!start || !end) return null;
  const startMinute = parseHhmm(start.start_time);
  const endMinute = parseHhmm(end.end_time);
  if (startMinute === null || endMinute === null) return null;
  return { startMinute, endMinute };
}

function durationsOf(
  entry: DomainData["entries"][number],
  slots: DomainData["slots"],
): { elapsedMinutes: number; teachingMinutes: number } | null {
  let teaching = 0;
  for (let no = entry.start_slot_no; no <= entry.end_slot_no; no += 1) {
    const slot = slots.find((s) => s.weekday === entry.weekday && s.slot_no === no);
    if (!slot) return null;
    const a = parseHhmm(slot.start_time);
    const b = parseHhmm(slot.end_time);
    if (a === null || b === null) return null;
    teaching += b - a;
  }
  const interval = intervalOf(entry, slots);
  if (!interval) return null;
  return {
    elapsedMinutes: interval.endMinute - interval.startMinute,
    teachingMinutes: teaching,
  };
}

function conflictCountOf(
  entry: DomainData["entries"][number],
  entries: readonly DomainData["entries"][number][],
  slots: DomainData["slots"],
): number {
  const mine = intervalOf(entry, slots);
  if (!mine) return 0;
  let count = 0;
  for (const other of entries) {
    if (other.id === entry.id || other.weekday !== entry.weekday) continue;
    const theirs = intervalOf(other, slots);
    if (!theirs) continue;
    if (Math.max(mine.startMinute, theirs.startMinute) < Math.min(mine.endMinute, theirs.endMinute)) {
      count += 1;
    }
  }
  return count;
}

function buildWeekBody(
  entries: readonly DomainData["entries"][number][],
  slots: DomainData["slots"],
  weekNo: number,
  mondayDay: number,
  pxPerMinute: number,
): WeekGridRM {
  const starts = slots.map((s) => parseHhmm(s.start_time)).filter((n): n is number => n !== null);
  const ends = slots.map((s) => parseHhmm(s.end_time)).filter((n): n is number => n !== null);
  const viewportStartMinute = starts.length ? Math.min(...starts) : 0;
  const viewportEndMinute = ends.length ? Math.max(...ends) : 0;

  const ruler: RulerTickRM[] = [];
  for (let minute = Math.ceil(viewportStartMinute / 60) * 60; minute <= viewportEndMinute; minute += 60) {
    ruler.push({ minute, label: hhmm(minute) });
  }

  const days: WeekDayRM[] = [];
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    const dayEntries = entries
      .filter((e) => e.weekday === weekday)
      .slice()
      .sort((a, b) => a.start_slot_no - b.start_slot_no || a.course_name.localeCompare(b.course_name, "zh"));
    const cards: EntryCardRM[] = [];
    for (const entry of dayEntries) {
      const interval = intervalOf(entry, slots);
      const durations = durationsOf(entry, slots);
      if (!interval || !durations) continue;
      const conflicts = conflictCountOf(entry, entries, slots);
      cards.push({
        logicalEntryId: entry.logical_entry_id,
        instanceWeekNo: weekNo,
        actionId: "open-discussion",
        variant: conflicts > 0 ? "conflict" : "default",
        focusKey: focusKeyFor("entry-card", entry.logical_entry_id, weekNo),
        displayText: entry.course_name,
        segments: [
          { kind: "slot", text: slotRangeText(entry.start_slot_no, entry.end_slot_no) },
          { kind: "time", text: `${hhmm(interval.startMinute)}–${hhmm(interval.endMinute)}` },
          { kind: "duration", text: durationText(durations.elapsedMinutes, durations.teachingMinutes) },
        ],
        ariaLabel: `${entry.course_name}，${WEEKDAY_LABELS[weekday - 1]} ${slotRangeText(entry.start_slot_no, entry.end_slot_no)}，${hhmm(interval.startMinute)} 至 ${hhmm(interval.endMinute)}`,
        conflictCount: conflicts,
        geometry: {
          top: positionByMinute(interval.startMinute, viewportStartMinute, pxPerMinute),
          height: heightByMinutes(interval.endMinute - interval.startMinute, pxPerMinute),
          left: 0,
          width: 100,
        },
      });
    }
    days.push({
      weekday,
      label: WEEKDAY_LABELS[weekday - 1],
      dateLabel: formatMd(fromDayNumber(mondayDay + weekday - 1)),
      entries: cards,
    });
  }

  return {
    form: "week",
    geometry: {
      pxPerMinute,
      viewportStartMinute,
      viewportEndMinute,
      minHitHeightPx: DEFAULT_MIN_HIT_HEIGHT_PX,
    },
    ruler,
    days,
  };
}

function buildSlotBody(
  entries: readonly DomainData["entries"][number][],
  weekNo: number,
): SlotGridRM {
  const maxSlotNo = entries.reduce((max, e) => Math.max(max, e.end_slot_no), 0);
  const days: SlotDayRM[] = [];
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    const blocks: SlotBlockRM[] = entries
      .filter((e) => e.weekday === weekday)
      .slice()
      .sort((a, b) => a.start_slot_no - b.start_slot_no || a.course_name.localeCompare(b.course_name, "zh"))
      .map((e) => ({
        logicalEntryId: e.logical_entry_id,
        instanceWeekNo: weekNo,
        actionId: "open-discussion",
        variant: "default",
        focusKey: focusKeyFor("slot-grid", e.logical_entry_id, weekNo),
        displayText: e.course_name,
        ariaLabel: `${e.course_name}，${WEEKDAY_LABELS[weekday - 1]} ${slotRangeText(e.start_slot_no, e.end_slot_no)}`,
        startSlotNo: e.start_slot_no,
        endSlotNo: e.end_slot_no,
        rowspan: e.end_slot_no - e.start_slot_no + 1,
      }));
    days.push({ weekday, label: WEEKDAY_LABELS[weekday - 1], blocks });
  }
  return { form: "slot", maxSlotNo, days };
}

function buildMobileBody(
  entries: readonly DomainData["entries"][number][],
  slots: DomainData["slots"],
  weekNo: number,
  day: number,
  pxPerMinute: number,
): MobileCardListRM {
  const starts = slots.map((s) => parseHhmm(s.start_time)).filter((n): n is number => n !== null);
  const ends = slots.map((s) => parseHhmm(s.end_time)).filter((n): n is number => n !== null);
  const viewportStart = starts.length ? Math.min(...starts) : 0;
  const viewportEnd = ends.length ? Math.max(...ends) : 0;
  const cards: MobileCardRM[] = entries
    .filter((e) => e.weekday === day)
    .slice()
    .sort((a, b) => a.start_slot_no - b.start_slot_no || a.course_name.localeCompare(b.course_name, "zh"))
    .map((e) => {
      const interval = intervalOf(e, slots);
      const durations = durationsOf(e, slots);
      const segments: SegmentRM[] = [
        { kind: "slot", text: slotRangeText(e.start_slot_no, e.end_slot_no) },
      ];
      if (interval) segments.push({ kind: "time", text: `${hhmm(interval.startMinute)}–${hhmm(interval.endMinute)}` });
      if (durations) segments.push({ kind: "duration", text: durationText(durations.elapsedMinutes, durations.teachingMinutes) });
      const total = viewportEnd - viewportStart;
      return {
        logicalEntryId: e.logical_entry_id,
        instanceWeekNo: weekNo,
        actionId: "open-discussion",
        variant: "default",
        focusKey: focusKeyFor("mobile-card", e.logical_entry_id, weekNo),
        displayText: e.course_name,
        segments,
        ariaLabel: `${e.course_name}，${WEEKDAY_LABELS[day - 1]} ${slotRangeText(e.start_slot_no, e.end_slot_no)}`,
        ratioBar:
          interval && total > 0
            ? {
                percent: clamp(
                  ((interval.endMinute - interval.startMinute) / total) * 100 * pxPerMinute,
                  0,
                  100,
                ),
                label: `${interval.endMinute - interval.startMinute} 分钟`,
              }
            : null,
      } satisfies MobileCardRM;
    });
  return {
    form: "mobile",
    day,
    days: WEEKDAY_LABELS.map((label, i) => ({ weekday: i + 1, label })),
    cards,
  };
}

function buildListBody(
  entries: readonly DomainData["entries"][number][],
  slots: DomainData["slots"],
  weekNo: number,
): EquivalenceListRM {
  const items: EquivalenceItemRM[] = entries
    .slice()
    .sort((a, b) => a.weekday - b.weekday || a.start_slot_no - b.start_slot_no || a.course_name.localeCompare(b.course_name, "zh"))
    .map((e) => {
      const interval = intervalOf(e, slots);
      const timeClause = interval ? `，${hhmm(interval.startMinute)} 至 ${hhmm(interval.endMinute)}` : "";
      return {
        logicalEntryId: e.logical_entry_id,
        instanceWeekNo: weekNo,
        actionId: "open-discussion",
        variant: "default",
        focusKey: focusKeyFor("equivalence-item", e.logical_entry_id, weekNo),
        displayText: e.course_name,
        ariaLabel: `${e.course_name}，${WEEKDAY_LABELS[e.weekday - 1]} ${slotRangeText(e.start_slot_no, e.end_slot_no)}${timeClause}`,
      } satisfies EquivalenceItemRM;
    });
  return { form: "list", items };
}
