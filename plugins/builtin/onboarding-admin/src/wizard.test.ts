import { describe, expect, it } from "vitest";
import {
  STEP_LABELS,
  STEP_ORDER,
  buildDaySlots,
  buildSchedulePayload,
  buildTimeConfigPayload,
  canGoBack,
  copyPeriodDay,
  dayEndTime,
  decodeWizardState,
  defaultPeriodInput,
  defaultPeriodRows,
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
    expect(STEP_ORDER).toEqual(["server", "semester", "periods", "source", "done"]);
    expect(STEP_LABELS.server.startsWith("1 ")).toBe(true);
    expect(STEP_LABELS.done.startsWith("5 ")).toBe(true);
  });

  it("advances and goes back one step at a time", () => {
    expect(nextStep("server")).toBe("semester");
    expect(nextStep("source")).toBe("done");
    expect(nextStep("done")).toBe("done");
    expect(prevStep("done")).toBe("source");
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
    expect(rows[0]).toEqual({ weekday: 1, count: 8, startTime: "08:00", lessonMinutes: 45, breakMinutes: 10 });
  });

  it("computes sequential slot times without overlap", () => {
    const slots = buildDaySlots(defaultPeriodRows()[0]);
    expect(slots).not.toBeNull();
    expect(slots!).toHaveLength(8);
    expect(slots![0]).toMatchObject({ weekday: 1, slot_no: 1, start_time: "08:00", end_time: "08:45" });
    expect(slots![1]).toMatchObject({ slot_no: 2, start_time: "08:55", end_time: "09:40" });
    expect(dayEndTime(defaultPeriodRows()[0])).toBe("15:10");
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
    const input: PeriodInput = defaultPeriodInput("2026 秋");
    expect(input.name).toBe("2026 秋作息");
    expect(input.templateUsed).toBe(true);
    const before = validatePeriods(input);
    expect(before.map((i) => i.field)).toContain("templateConfirmed");

    const after = validatePeriods({ ...input, templateConfirmed: true });
    expect(after).toEqual([]);
  });

  it("rejects an empty timetable and malformed times", () => {
    const empty: PeriodInput = {
      name: "空",
      rows: defaultPeriodRows().map((r) => ({ ...r, count: 0 })),
      templateUsed: false,
      templateConfirmed: true,
    };
    expect(validatePeriods(empty).map((i) => i.message)).toContain("至少为一天配置节次");

    const badTime = defaultPeriodInput("x");
    badTime.rows[0] = { ...badTime.rows[0], startTime: "8:00" };
    const issues = validatePeriods({ ...badTime, templateConfirmed: true });
    expect(issues.some((i) => i.field === "startTime")).toBe(true);

    const overflow = defaultPeriodInput("x");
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
