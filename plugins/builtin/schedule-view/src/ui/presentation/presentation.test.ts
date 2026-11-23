// 课表呈现规则（redesign v4）：轴选择、7 天 × N 带、密度、重排、交互边界。
// 这些测试替代旧的四形态 / 缩放 / 版本用例，规则来自 UI_Redesign_Spec §3.3–3.4 与两态定义。

import { describe, expect, it } from "vitest";

import type { DomainData, ScheduleEntryRow, TimeSlotRow, UserRow } from "../decoder";
import type { Schedule } from "../../core/types";
import { bandWidthPx, buildAxis, densityFor, layoutDay, layoutWeek, BAND_TEXT_MIN_PX } from "./geometry";
import { buildColumns, currentTermOf, participantOptions, termOptions, blocksOf } from "./select";
import {
  MAX_PARTICIPANTS,
  clampWeek,
  decodePreference,
  deriveCurrentWeek,
  emptyPreference,
  encodePreference,
  formatLocalIso,
  toggleParticipant,
} from "./state";
import { renderScheduleView, dateLabelOf, escapeHtml, type ScheduleViewModel } from "./view";

const TERM = "2026-2027 第一学期";
const OLD_TERM = "2025-2026 第二学期";

function user(id: string, name: string): UserRow {
  return { id, username: id, display_name: name, role: "user", status: "active", avatar_text: null };
}

function schedule(patch: Partial<Schedule> & { id: string; owner_id: string }): Schedule {
  return {
    term_name: TERM,
    term_start_date: "2026-09-07",
    term_end_date: "2027-01-10",
    total_weeks: 16,
    time_config_id: "cfg-a",
    status: "published",
    is_current: true,
    version: 1,
    ...patch,
  };
}

function entry(patch: Partial<ScheduleEntryRow> & { id: string; schedule_id: string }): ScheduleEntryRow {
  return {
    logical_entry_id: patch.id,
    weekday: 1,
    start_slot_no: 1,
    end_slot_no: 2,
    course_name: "编译原理",
    teacher: "邓镇国",
    location: "6B-302",
    confidence: 1,
    extras: null,
    ...patch,
  };
}

function slot(configId: string, slotNo: number, start: string, end: string): TimeSlotRow {
  return {
    id: `${configId}-${slotNo}`,
    config_id: configId,
    weekday: 1,
    slot_no: slotNo,
    label: `第 ${slotNo} 节`,
    start_time: start,
    end_time: end,
  };
}

const USERS = [user("u-a", "安然"), user("u-b", "白露"), user("u-c", "岑寂"), user("u-d", "杜鹃")];

const SCHEDULES: Schedule[] = [
  schedule({ id: "s-a", owner_id: "u-a" }),
  schedule({ id: "s-b", owner_id: "u-b", time_config_id: "cfg-b" }),
  schedule({ id: "s-c", owner_id: "u-c", time_config_id: null }),
  schedule({ id: "s-a-old", owner_id: "u-a", term_name: OLD_TERM, is_current: false }),
  schedule({ id: "s-d-draft", owner_id: "u-d", status: "draft", is_current: false }),
];

const ENTRIES: ScheduleEntryRow[] = [
  entry({ id: "e-a1", schedule_id: "s-a", weekday: 1, start_slot_no: 1, end_slot_no: 2, course_name: "编译原理" }),
  entry({ id: "e-a2", schedule_id: "s-a", weekday: 1, start_slot_no: 2, end_slot_no: 3, course_name: "操作系统" }),
  entry({ id: "e-a3", schedule_id: "s-a", weekday: 3, start_slot_no: 3, end_slot_no: 4, course_name: "数据库系统" }),
  entry({ id: "e-b1", schedule_id: "s-b", weekday: 1, start_slot_no: 1, end_slot_no: 2, course_name: "计算机网络" }),
  entry({ id: "e-c1", schedule_id: "s-c", weekday: 2, start_slot_no: 4, end_slot_no: 5, course_name: "软件工程" }),
  entry({ id: "e-old", schedule_id: "s-a-old", weekday: 2, start_slot_no: 1, end_slot_no: 2, course_name: "离散数学" }),
];

const WEEKS = ENTRIES.flatMap((e) => [1, 2, 3].map((week_no) => ({ entry_id: e.id, week_no })));

function domain(overrides: Partial<DomainData> = {}): DomainData {
  return {
    currentUser: USERS[0],
    users: USERS,
    schedules: SCHEDULES,
    entries: ENTRIES,
    weeks: WEEKS,
    configs: [
      { id: "cfg-a", user_id: "u-a", name: "默认作息", version: 1 },
      { id: "cfg-b", user_id: "u-b", name: "默认作息", version: 1 },
    ],
    slots: [
      slot("cfg-a", 1, "08:00", "08:45"),
      slot("cfg-a", 2, "08:55", "09:40"),
      slot("cfg-a", 3, "10:00", "10:45"),
      slot("cfg-a", 4, "10:55", "11:40"),
      slot("cfg-b", 1, "08:10", "08:55"),
      slot("cfg-b", 2, "09:05", "09:50"),
      slot("cfg-b", 3, "10:10", "10:55"),
      slot("cfg-b", 4, "11:05", "11:50"),
    ],
    discussions: [],
    decodeFailures: [],
    ...overrides,
  };
}

function columnsOf(d: DomainData, ids: string[]) {
  return buildColumns(d, TERM, ids, currentTermOf(d, "u-a"));
}

function viewModel(d: DomainData, ids: string[], patch: Partial<ScheduleViewModel> = {}): ScheduleViewModel {
  const columns = columnsOf(d, ids);
  const axis = buildAxis(d, columns);
  return {
    phase: "ready",
    termName: TERM,
    termOptions: termOptions(d, "u-a"),
    totalWeeks: 16,
    weekNo: 1,
    currentWeek: 1,
    todayWeekday: 1,
    termStartDate: "2026-09-07",
    columns,
    options: participantOptions(d, TERM),
    panelOpen: false,
    axis,
    density: "full",
    days: layoutWeek(d, columns, 1, axis),
    notices: [],
    decodeFailureCount: 0,
    historyMode: false,
    multiMode: false,
    termLabel: null,
    canRefresh: true,
    ...patch,
  };
}

describe("偏好与周次", () => {
  it("首次进入只选自己", () => {
    expect(emptyPreference("u-a")).toEqual({ termName: "", weekNo: 1, participantIds: ["u-a"] });
  });

  it("取消中间的人后序号前移（有序列表不是集合）", () => {
    expect(toggleParticipant(["u-a", "u-b", "u-c"], "u-b")).toEqual(["u-a", "u-c"]);
    expect(toggleParticipant(["u-a", "u-b"], "u-c")).toEqual(["u-a", "u-b", "u-c"]);
  });

  it("最多 6 人，第 7 人不进入", () => {
    const six = ["1", "2", "3", "4", "5", "6"];
    expect(MAX_PARTICIPANTS).toBe(6);
    expect(toggleParticipant(six, "7")).toEqual(six);
  });

  it("周次夹取到 1..totalWeeks", () => {
    expect(clampWeek(0, 16)).toBe(1);
    expect(clampWeek(99, 16)).toBe(16);
    expect(clampWeek(5, 0)).toBe(1);
  });

  it("只恢复结构完整的偏好", () => {
    expect(decodePreference(null)).toBeNull();
    expect(decodePreference({ termName: "x" })).toBeNull();
    expect(decodePreference({ termName: TERM, weekNo: 2, participantIds: ["u-a"] })).toEqual({
      termName: TERM,
      weekNo: 2,
      participantIds: ["u-a"],
    });
    expect(encodePreference({ termName: TERM, weekNo: 2, participantIds: ["u-a"] })).toEqual({
      termName: TERM,
      weekNo: 2,
      participantIds: ["u-a"],
    });
  });

  it("由本地时间推出教学周", () => {
    expect(deriveCurrentWeek("2026-09-07T09:00:00+08:00", "2026-09-07")).toBe(1);
    expect(deriveCurrentWeek("2026-09-14T09:00:00+08:00", "2026-09-07")).toBe(2);
    expect(deriveCurrentWeek("2026-09-01T09:00:00+08:00", "2026-09-07")).toBe(0);
    expect(formatLocalIso(new Date(2026, 8, 7, 9, 0, 0))).toContain("2026-09-07T09:00:00");
  });
});

describe("学期与参与者选择", () => {
  it("学期选项来自本人已发布课表，本学期置顶", () => {
    const terms = termOptions(domain(), "u-a");
    expect(terms.map((t) => t.termName)).toEqual([TERM, OLD_TERM]);
    expect(terms[0].isCurrent).toBe(true);
    expect(terms[0].courseCount).toBe(3);
    expect(terms[1].courseCount).toBe(1);
  });

  it("未发布者仍列出但不可选，并给出原因", () => {
    const options = participantOptions(domain(), TERM);
    const d = options.find((o) => o.userId === "u-d");
    expect(d?.available).toBe(false);
    expect(d?.reason).toBe("该学期没有已发布课表");
    expect(options.find((o) => o.userId === "u-c")?.available).toBe(true);
  });

  it("未发布者不进入列；已选后不可用仍保留列头", () => {
    const d = domain();
    expect(columnsOf(d, ["u-d"]).map((c) => c.available)).toEqual([false]);
    const columns = buildColumns(d, TERM, ["u-a", "u-b"], currentTermOf(d, "u-a"));
    expect(columns.map((c) => c.displayName)).toEqual(["安然", "白露"]);
    const withMissing = buildColumns(d, TERM, ["u-a", "u-c"], currentTermOf(d, "u-a"));
    expect(withMissing[1].available).toBe(true);
  });

  it("历史学期只保留第一位参与者", () => {
    const columns = buildColumns(domain(), OLD_TERM, ["u-a", "u-b", "u-c"], TERM);
    expect(columns).toHaveLength(1);
    expect(columns[0].userId).toBe("u-a");
  });
});

describe("刻度", () => {
  it("所有人有作息 → 分钟轴，范围是节次起止的并集", () => {
    const axis = buildAxis(domain(), columnsOf(domain(), ["u-a", "u-b"]));
    expect(axis.axis).toBe("minutes");
    expect(axis.startMinute).toBe(8 * 60);
    expect(axis.endMinute).toBe(11 * 60 + 50);
  });

  it("任一人缺作息 → 整页节次轴", () => {
    const axis = buildAxis(domain(), columnsOf(domain(), ["u-a", "u-c"]));
    expect(axis.axis).toBe("slots");
    expect(axis.maxSlot).toBe(5);
  });

  it("没有任何作息时不编造钟点", () => {
    const axis = buildAxis(domain(), columnsOf(domain(), ["u-c"]));
    expect(axis.axis).toBe("slots");
    expect(axis.startMinute).toBe(0);
    expect(axis.endMinute).toBe(0);
  });

  it("轴与宽度无关，同一份数据在小窗仍用分钟轴", () => {
    expect(buildAxis(domain(), columnsOf(domain(), ["u-a"])).axis).toBe("minutes");
  });
});

describe("几何", () => {
  it("7 天 × N 带，人带顺序与选择顺序一致", () => {
    const d = domain();
    const columns = columnsOf(d, ["u-b", "u-a"]);
    const axis = buildAxis(d, columns);
    const days = layoutWeek(d, columns, 1, axis);
    expect(days).toHaveLength(7);
    for (const day of days) {
      expect(day.bands).toHaveLength(2);
      expect(day.bands[0].column.userId).toBe("u-b");
      expect(day.bands[1].column.userId).toBe("u-a");
    }
  });

  it("1 人与 6 人都是 7 × N 条带", () => {
    const d = domain();
    for (const count of [1, 2, 3, 4, 5, 6]) {
      const ids = Array.from({ length: count }, (_, i) => (i === 0 ? "u-a" : "u-a"));
      const columns = buildColumns(d, TERM, ids, TERM);
      const days = layoutWeek(d, columns, 1, buildAxis(d, columns));
      expect(days).toHaveLength(7);
      expect(days[0].bands).toHaveLength(count);
    }
  });

  it("同人重叠课程水平错开，不静默合并", () => {
    const d = domain();
    const blocks = blocksOf(d, SCHEDULES[0]).filter((b) => b.weekday === 1);
    const placed = layoutDay(blocks, buildAxis(d, columnsOf(d, ["u-a"])));
    expect(placed).toHaveLength(2);
    expect(placed.every((p) => p.laneCount === 2)).toBe(true);
    expect(placed.map((p) => Math.round(p.rect.width))).toEqual([50, 50]);
  });

  it("不重叠课程占满整条带宽", () => {
    const d = domain();
    const blocks = blocksOf(d, SCHEDULES[0]).filter((b) => b.weekday === 3);
    const placed = layoutDay(blocks, buildAxis(d, columnsOf(d, ["u-a"])));
    expect(placed[0].laneCount).toBe(1);
    expect(placed[0].rect.width).toBe(100);
  });

  it("课程块高度由时长或节次推导，不受文字影响", () => {
    const d = domain();
    const axis = buildAxis(d, columnsOf(d, ["u-a"]));
    const days = layoutWeek(d, columnsOf(d, ["u-a"]), 1, axis);
    const monday = days[0].bands[0].blocks;
    // 08:00–09:40 在 08:00–11:40 的轴上约 45.5%
    expect(monday[0].rect.top).toBeCloseTo(0, 3);
    expect(monday[0].rect.height).toBeGreaterThan(44);
    expect(monday[0].rect.height).toBeLessThan(47);
  });

  it("48px 密度阈值", () => {
    expect(BAND_TEXT_MIN_PX).toBe(48);
    expect(densityFor(48)).toBe("full");
    expect(densityFor(47.9)).toBe("compact");
    expect(bandWidthPx(7 * 48 * 3, 3)).toBeCloseTo(48, 3);
    expect(bandWidthPx(1000, 6)).toBeLessThan(48);
  });
});

describe("呈现：单人与多人", () => {
  it("单人课程块可进入感想留言", () => {
    const html = renderScheduleView(viewModel(domain(), ["u-a"]));
    expect(html.body).toContain('data-sv-action="open-discussion"');
    expect(html.body).toContain('data-sv-entry="e-a1"');
  });

  it("多人课程块不可点、无手型，只保留浮层", () => {
    const html = renderScheduleView(viewModel(domain(), ["u-a", "u-b"]));
    expect(html.body).not.toContain('data-sv-action="open-discussion"');
    expect(html.body).not.toContain("sv-entry-clickable");
    expect(html.body).toContain('data-sv-component="course-tooltip"');
  });

  it("7 个天列与 N 条人带，刻度写进 data-sv-axis", () => {
    const html = renderScheduleView(viewModel(domain(), ["u-a", "u-b", "u-c"]));
    expect((html.body.match(/data-sv-component="day-column"/g) ?? []).length).toBe(7);
    expect((html.body.match(/data-sv-component="participant-band"/g) ?? []).length).toBe(21);
    expect(html.body).toContain('data-sv-axis="slots"');
  });

  it("刻度尺只覆盖课程区：表头独立成行，节次边界不再整体错位", () => {
    const html = renderScheduleView(viewModel(domain(), ["u-a"]));
    const body = html.body;
    const headsAt = body.indexOf('<div class="sv-day-heads">');
    const rulerAt = body.indexOf('<div class="sv-ruler" aria-hidden');
    const daysAt = body.indexOf('<div class="sv-days">');
    expect(headsAt).toBeGreaterThan(-1);
    expect(rulerAt).toBeGreaterThan(headsAt);
    expect(daysAt).toBeGreaterThan(rulerAt);
    expect((body.match(/<header class="sv-day-head/g) ?? []).length).toBe(7);
    const columns = body
      .split('data-sv-component="day-column"')
      .slice(1)
      .map((chunk) => chunk.split("</section>")[0]);
    expect(columns.length).toBe(7);
    for (const column of columns) expect(column).not.toContain("sv-day-head");
  });

  it("缺少课表的列保留列头并写课表已不可用", () => {
    const d = domain({ schedules: SCHEDULES.filter((s) => s.id !== "s-b") });
    const html = renderScheduleView(viewModel(d, ["u-a", "u-b"]));
    expect(html.body).toContain("白露");
    expect(html.body).toContain("课表已不可用");
  });

  it("不输出共同空闲，也不出现版本与发布控件", () => {
    const html = renderScheduleView(viewModel(domain(), ["u-a", "u-b"]));
    const all = html.status + html.notice + html.body + html.panel;
    expect(all).not.toContain("共同空闲");
    expect(all).not.toContain("空闲");
    expect(all).not.toContain("发布");
    expect(all).not.toContain("版本");
    expect(all).not.toContain("修改课表");
    expect(all).not.toContain("zoom");
    expect(all).not.toContain("mobile");
  });

  it("选人面板：可选项与原因并存，未发布者禁用", () => {
    const html = renderScheduleView(viewModel(domain(), ["u-a"], { panelOpen: true }));
    expect(html.panel).toContain('data-sv-component="participant-panel"');
    expect(html.panel).toContain('aria-modal="false"');
    expect(html.panel).toContain("该学期没有已发布课表");
    expect(html.panel).toMatch(/data-sv-user="u-d"[^>]*disabled/);
    expect(html.panel).toContain('aria-pressed="true"');
  });

  it("空态与登录态各自给唯一入口", () => {
    const empty = renderScheduleView(viewModel(domain(), ["u-a"], { phase: "empty" }));
    expect(empty.status).toContain("这个学期还没有课程");
    expect(empty.status).toContain("去导入课表");
    const login = renderScheduleView(viewModel(domain(), [], { phase: "not-logged-in", columns: [] }));
    expect(login.status).toContain("尚未登录");
    expect(login.status).toContain("去登录");
  });

  it("转义用户可控文本", () => {
    expect(escapeHtml('<script>"x"</script>')).toBe("&lt;script&gt;&quot;x&quot;&lt;/script&gt;");
    const d = domain();
    d.entries[0].course_name = "<img src=x onerror=alert(1)>";
    const html = renderScheduleView(viewModel(d, ["u-a"]));
    expect(html.body).not.toContain("<img src=x");
  });

  it("日期标签由学期起始日与周次推出", () => {
    expect(dateLabelOf("2026-09-07", 1, 1)).toBe("09-07");
    expect(dateLabelOf("2026-09-07", 2, 3)).toBe("09-16");
    expect(dateLabelOf("", 1, 1)).toBe("");
  });
});
