import { describe, expect, it } from "vitest";
import {
  STEP_LABELS,
  STEP_ORDER,
  buildDaySlots,
  buildSchedulePatch,
  buildSchedulePayload,
  buildTimeConfigPayload,
  canGoBack,
  copyPeriodDay,
  dayEndTime,
  decodeWizardState,
  defaultPeriodInput,
  defaultPeriodRows,
  parseGroups,
  parseSectionBreaks,
  fingerprintHint,
  fingerprintVerdict,
  formatFingerprint,
  initialWizardState,
  isFingerprint,
  isIsoDate,
  isPlaceholderFingerprint,
  nextStep,
  normalizeFingerprint,
  prevStep,
  validatePeriods,
  validateSemester,
  validateServerStep,
  validateSlotDrafts,
  type PeriodInput,
} from "./core/wizard";

const HEX_A = "ab".repeat(32);
const HEX_B = "cd".repeat(32);
const PLACEHOLDER = "00".repeat(32);

describe("wizard step order (§6.1)", () => {
  it("keeps the fixed five-step order", () => {
    expect(STEP_ORDER).toEqual(["server", "semester", "source", "periods", "done"]);
    expect(STEP_LABELS.server.startsWith("1 ")).toBe(true);
    expect(STEP_LABELS.done.startsWith("5 ")).toBe(true);
  });

  it("advances and goes back one step at a time", () => {
    expect(nextStep("server")).toBe("semester");
    expect(nextStep("semester")).toBe("source");
    expect(nextStep("source")).toBe("periods");
    expect(nextStep("periods")).toBe("done");
    expect(nextStep("done")).toBe("done");
    expect(prevStep("done")).toBe("periods");
    expect(prevStep("source")).toBe("semester");
    expect(prevStep("server")).toBe("server");
    expect(canGoBack("server")).toBe(false);
    expect(canGoBack("periods")).toBe(true);
  });
});

describe("period template", () => {
  it("offers a default template for Monday–Friday only", () => {
    const rows = defaultPeriodRows();
    expect(rows).toHaveLength(7);
    expect(rows.filter((r) => r.count > 0).map((r) => r.weekday)).toEqual([1, 2, 3, 4, 5]);
    expect(rows[0]).toMatchObject({
      weekday: 1,
      count: 8,
      startTime: "08:00",
      lessonMinutes: 45,
      breakMinutes: 10,
      groups: "2,2,2,2",
      sectionBreaks: "20,140,20",
    });
  });

  it("computes sequential slot times without overlap", () => {
    const slots = buildDaySlots(defaultPeriodRows()[0]);
    expect(slots).not.toBeNull();
    expect(slots!).toHaveLength(8);
    expect(slots![0]).toMatchObject({ weekday: 1, slot_no: 1, start_time: "08:00", end_time: "08:45" });
    expect(slots![1]).toMatchObject({ slot_no: 2, start_time: "08:55", end_time: "09:40" });
    // E-1：默认模板对齐教务原文——第 3 节 10:00 起（大节间 20 分钟），
    // 第 5 节 14:00 起（第 2、3 大节之间是午休），全天 08:00–17:40。
    expect(slots![2]).toMatchObject({ slot_no: 3, start_time: "10:00", end_time: "10:45" });
    expect(slots![4]).toMatchObject({ slot_no: 5, start_time: "14:00", end_time: "14:45" });
    expect(dayEndTime(defaultPeriodRows()[0])).toBe("17:40");
  });

  it("supports copy to Monday–Friday and to the whole week", () => {
    let rows = defaultPeriodRows();
    rows = rows.map((r) => (r.weekday === 1 ? { ...r, count: 4, startTime: "09:00" } : r));
    const monFri = copyPeriodDay(rows, 1, "mon-fri");
    expect(monFri.filter((r) => r.weekday <= 5).every((r) => r.count === 4 && r.startTime === "09:00")).toBe(true);
    expect(monFri[5].count).toBe(0);
    const all = copyPeriodDay(rows, 1, "all-week");
    expect(all.every((r) => r.count === 4 && r.startTime === "09:00")).toBe(true);
  });

  it("requires explicit confirmation of the default template", () => {
    const input: PeriodInput = { ...defaultPeriodInput("2026 秋"), provided: true };
    expect(input.name).toBe("2026 秋作息");
    expect(input.templateUsed).toBe(true);
    const before = validatePeriods(input);
    expect(before.map((i) => i.field)).toContain("templateConfirmed");

    const after = validatePeriods({ ...input, templateConfirmed: true });
    expect(after).toEqual([]);
  });

  it("skips every check when the user provides no time config", () => {
    const input = defaultPeriodInput("2026 秋");
    expect(input.provided).toBe(false);
    expect(validatePeriods(input)).toEqual([]);
  });

  it("rejects an empty timetable and malformed times", () => {
    const empty: PeriodInput = {
      provided: true,
      name: "空",
      rows: defaultPeriodRows().map((r) => ({ ...r, count: 0 })),
      templateUsed: false,
      templateConfirmed: true,
    };
    expect(validatePeriods(empty).map((i) => i.message)).toContain("至少为一天配置节次");

    const badTime = { ...defaultPeriodInput("x"), provided: true };
    badTime.rows[0] = { ...badTime.rows[0], startTime: "8:00" };
    const issues = validatePeriods({ ...badTime, templateConfirmed: true });
    expect(issues.some((i) => i.field === "startTime")).toBe(true);

    const overflow = { ...defaultPeriodInput("x"), provided: true };
    overflow.rows[0] = { ...overflow.rows[0], count: 20, lessonMinutes: 120 };
    expect(validatePeriods({ ...overflow, templateConfirmed: true }).some((i) => i.field === "range")).toBe(true);
  });

  it("self-checks generated slots against core slot rules", () => {
    const slots = buildDaySlots(defaultPeriodRows()[0])!;
    expect(validateSlotDrafts(slots)).toEqual([]);
    const broken = [...slots, { ...slots[0], slot_no: 3, start_time: "08:10", end_time: "08:20", label: "第1节" }];
    const issues = validateSlotDrafts(broken);
    expect(issues.some((i) => i.field === "slot_no")).toBe(true);
    expect(issues.some((i) => i.field === "label")).toBe(true);
    expect(issues.some((i) => i.field === "overlap")).toBe(true);
  });
});

describe("certificate fingerprint (TOFU)", () => {
  it("normalizes separators and case", () => {
    expect(normalizeFingerprint("AB:cd-12 34")).toBe("abcd1234");
    expect(isFingerprint(formatFingerprint(HEX_A))).toBe(true);
    expect(formatFingerprint(HEX_A).split(":")).toHaveLength(32);
    expect(isFingerprint("abc")).toBe(false);
    expect(isPlaceholderFingerprint(PLACEHOLDER)).toBe(true);
  });

  it("classifies absent, placeholder, match and mismatch", () => {
    expect(fingerprintVerdict(HEX_A, "")).toBe("absent");
    expect(fingerprintVerdict(PLACEHOLDER, "")).toBe("placeholder");
    expect(fingerprintVerdict(HEX_A, formatFingerprint(HEX_A))).toBe("match");
    expect(fingerprintVerdict(HEX_A, HEX_B)).toBe("mismatch");
    expect(fingerprintVerdict(HEX_A, "zz")).toBe("invalid");
    expect(fingerprintHint("placeholder")).toContain("占位");
  });

  it("blocks a mismatched fingerprint until the user confirms", () => {
    const base = {
      serverUrl: "https://10.0.0.5:8443",
      username: "alice",
      password: "fixed-pass",
      fingerprint: HEX_B,
      fingerprintConfirmed: false,
    };
    const blocked = validateServerStep(base, HEX_A);
    expect(blocked.ok).toBe(false);
    expect(blocked.verdict).toBe("mismatch");
    expect(blocked.issues.map((i) => i.field)).toContain("fingerprintConfirmed");
    expect(blocked.nextFingerprint).toBe(HEX_B);

    const confirmed = validateServerStep({ ...base, fingerprintConfirmed: true }, HEX_A);
    expect(confirmed.ok).toBe(true);
    expect(confirmed.nextFingerprint).toBe(HEX_B);
  });

  it("keeps the current fingerprint when none is entered", () => {
    const v = validateServerStep(
      { serverUrl: "http://localhost:8080", username: "a", password: "b", fingerprint: "", fingerprintConfirmed: false },
      PLACEHOLDER,
    );
    expect(v.ok).toBe(true);
    expect(v.verdict).toBe("placeholder");
    expect(v.nextFingerprint).toBe(PLACEHOLDER);
  });

  it("requires server url, username and password", () => {
    const v = validateServerStep(
      { serverUrl: "", username: "", password: "", fingerprint: "", fingerprintConfirmed: false },
      HEX_A,
    );
    expect(v.issues.map((i) => i.field)).toEqual(["serverUrl", "username", "password"]);
    const bad = validateServerStep(
      { serverUrl: "ftp://x", username: "u", password: "p", fingerprint: "", fingerprintConfirmed: false },
      HEX_A,
    );
    expect(bad.ok).toBe(false);
  });
});

describe("semester step", () => {
  it("accepts a complete semester", () => {
    expect(validateSemester({ name: "2026 秋", startDate: "2026-09-01", endDate: "2026-12-20", totalWeeks: 16 })).toEqual([]);
  });

  it("rejects impossible dates and inverted ranges", () => {
    expect(isIsoDate("2026-02-29")).toBe(false);
    expect(isIsoDate("2024-02-29")).toBe(true);
    expect(validateSemester({ name: "x", startDate: "2026-13-01", endDate: "2026-12-20", totalWeeks: 1 }).map((i) => i.field)).toContain(
      "startDate",
    );
    expect(validateSemester({ name: "x", startDate: "2026-12-01", endDate: "2026-01-01", totalWeeks: 1 }).map((i) => i.field)).toContain(
      "endDate",
    );
    const issues = validateSemester({ name: "", startDate: "2026-13-01", endDate: "2026-01-01", totalWeeks: 0 });
    const fields = issues.map((i) => i.field);
    expect(fields).toContain("name");
    expect(fields).toContain("startDate");
    expect(fields).toContain("totalWeeks");
  });
});

describe("commit payloads", () => {
  it("builds a time config with every weekday slot", () => {
    const periods = { ...defaultPeriodInput("2026 秋"), templateConfirmed: true };
    const payload = buildTimeConfigPayload(periods, "回退名称");
    expect(payload.name).toBe("2026 秋作息");
    expect(payload.slots).toHaveLength(40);
    expect(payload.slots[0]).toEqual({ weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" });
    expect(payload.slots[39].weekday).toBe(5);
  });

  it("builds the schedule payload", () => {
    const payload = buildSchedulePayload(
      { name: "2026 秋", startDate: "2026-09-01", endDate: "2026-12-20", totalWeeks: 16 },
      "cfg-1",
    );
    expect(payload).toEqual({
      term_name: "2026 秋",
      term_start_date: "2026-09-01",
      term_end_date: "2026-12-20",
      total_weeks: 16,
      time_config_id: "cfg-1",
    });
  });

  it("sends null when no time config is provided", () => {
    const semester = { name: "2026 秋", startDate: "2026-09-01", endDate: "2026-12-20", totalWeeks: 16 };
    expect(buildSchedulePayload(semester, null).time_config_id).toBeNull();
    expect(buildSchedulePatch(semester, null).time_config_id).toBeNull();
    expect(buildSchedulePatch(semester, "cfg-1").time_config_id).toBe("cfg-1");
  });
});

describe("persisted wizard state", () => {
  it("falls back to defaults for garbage input", () => {
    expect(decodeWizardState(null)).toEqual(initialWizardState());
    expect(decodeWizardState("nope").step).toBe("server");
  });

  it("restores progress without restoring the password", () => {
    const state = initialWizardState();
    state.step = "periods";
    state.semester = { name: "2026 秋", startDate: "2026-09-01", endDate: "2026-12-20", totalWeeks: 16 };
    state.periods = { ...defaultPeriodInput("2026 秋"), templateConfirmed: true };
    state.source = "schedule-view";
    state.commit = { timeConfigId: "c", scheduleId: "s", scheduleTermName: "2026 秋" };
    const restored = decodeWizardState(JSON.parse(JSON.stringify(state)));
    expect(restored.step).toBe("periods");
    expect(restored.semester.name).toBe("2026 秋");
    expect(restored.periods.templateConfirmed).toBe(true);
    expect(restored.source).toBe("schedule-view");
    expect(restored.commit).toEqual({ timeConfigId: "c", scheduleId: "s", scheduleTermName: "2026 秋" });
    expect(restored.server.password).toBe("");
  });
});

// ---------------------------------------------------------------------------
// E-1：大节连排 + 午休（作息模型表达真实作息）
// ---------------------------------------------------------------------------

describe("E-1 大节分组与段间休息", () => {
  it("分组解析：合计必须等于节数", () => {
    expect(parseGroups("2,2,2,2", 8)).toEqual([2, 2, 2, 2]);
    expect(parseGroups("4,4", 8)).toEqual([4, 4]);
    expect(parseGroups("2,2", 8)).toBeNull();
    expect(parseGroups("", 3)).toEqual([1, 1, 1]);
    expect(parseGroups(undefined, 2)).toEqual([1, 1]);
    expect(parseGroups("a,b", 2)).toBeNull();
  });

  it("段间休息按序取，缺项回落到兜底值", () => {
    expect(parseSectionBreaks("20,140,20", 10, 4)).toEqual([20, 140, 20]);
    expect(parseSectionBreaks("", 25, 3)).toEqual([25, 25]);
    expect(parseSectionBreaks(undefined, undefined, 2)).toEqual([10]);
  });

  it("4 大节 + 午休 的作息与教务一致", () => {
    const row = { weekday: 1, count: 8, startTime: "08:00", lessonMinutes: 45, breakMinutes: 10, groups: "2,2,2,2", sectionBreaks: "20,140,20" };
    const slots = buildDaySlots(row)!;
    expect(slots.map((s) => `${s.start_time}-${s.end_time}`)).toEqual([
      "08:00-08:45",
      "08:55-09:40",
      "10:00-10:45",
      "10:55-11:40",
      "14:00-14:45",
      "14:55-15:40",
      "16:00-16:45",
      "16:55-17:40",
    ]);
  });

  it("不分组时行为与旧模型一致（逐节连排）", () => {
    const grouped = buildDaySlots({ weekday: 1, count: 4, startTime: "08:00", lessonMinutes: 45, breakMinutes: 10, groups: "1,1,1,1", sectionBreaks: "10,10,10" })!;
    const legacy = buildDaySlots({ weekday: 1, count: 4, startTime: "08:00", lessonMinutes: 45, breakMinutes: 10 })!;
    expect(grouped.map((s) => s.start_time)).toEqual(legacy.map((s) => s.start_time));
    // 未分组 + 有 sectionBreakMinutes 时也必须按课间走，不能悄悄变成 20 分钟。
    const ungrouped = buildDaySlots({
      weekday: 1,
      count: 4,
      startTime: "08:00",
      lessonMinutes: 45,
      breakMinutes: 10,
      sectionBreakMinutes: 20,
    })!;
    expect(ungrouped.map((s) => s.start_time)).toEqual(legacy.map((s) => s.start_time));
  });

  it("超出当日 23:59 返回 null（不跨日）", () => {
    expect(buildDaySlots({ weekday: 1, count: 8, startTime: "22:00", lessonMinutes: 45, breakMinutes: 10 })).toBeNull();
  });
});
