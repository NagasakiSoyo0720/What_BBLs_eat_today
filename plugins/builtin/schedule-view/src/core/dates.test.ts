import { describe, expect, it } from "vitest";
import {
  addDays,
  civilFromDays,
  daysFromCivil,
  entryOccursInRange,
  formatIsoDate,
  formatWeekRanges,
  locateInstance,
  minutesToClock,
  normalizeWeeks,
  parseIsoDate,
  parseWeekRanges,
  resolveEntryDate,
  week1Start,
  weekdayOfDate,
} from "./dates";

describe("民用历日期", () => {
  it("严格解析 YYYY-MM-DD", () => {
    expect(parseIsoDate("2026-03-02")).toEqual({ year: 2026, month: 3, day: 2 });
    expect(parseIsoDate("2026-02-29")).toBeNull(); // 2026 非闰年
    expect(parseIsoDate("2024-02-29")).toEqual({ year: 2024, month: 2, day: 29 });
    expect(parseIsoDate("2026-13-01")).toBeNull();
    expect(parseIsoDate("2026-3-2")).toBeNull();
  });

  it("整数日往返一致", () => {
    for (const iso of ["1970-01-01", "2000-02-29", "2026-03-02", "2099-12-31"]) {
      const d = parseIsoDate(iso);
      expect(d).not.toBeNull();
      if (!d) continue;
      expect(formatIsoDate(civilFromDays(daysFromCivil(d)))).toBe(iso);
    }
  });

  it("星期：2026-03-02 为周一，1970-01-01 为周四", () => {
    const monday = parseIsoDate("2026-03-02");
    const epoch = parseIsoDate("1970-01-01");
    expect(monday && weekdayOfDate(monday)).toBe(1);
    expect(epoch && weekdayOfDate(epoch)).toBe(4);
  });

  it("week1Start 取所在周周一", () => {
    expect(formatIsoDate(week1Start("2026-03-04")!)).toBe("2026-03-02");
    expect(formatIsoDate(week1Start("2026-03-02")!)).toBe("2026-03-02");
  });

  it("addDays", () => {
    const d = parseIsoDate("2026-03-02")!;
    expect(formatIsoDate(addDays(d, 6))).toBe("2026-03-08");
    expect(formatIsoDate(addDays(d, -1))).toBe("2026-03-01");
  });
});

describe("教学周换算", () => {
  const termStart = "2026-03-02";

  it("locateInstance", () => {
    expect(locateInstance(termStart, "2026-03-02")).toEqual({ weekday: 1, weekNo: 1 });
    expect(locateInstance(termStart, "2026-03-08")).toEqual({ weekday: 7, weekNo: 1 });
    expect(locateInstance(termStart, "2026-03-09")).toEqual({ weekday: 1, weekNo: 2 });
    expect(locateInstance(termStart, "2026-03-01")).toBeNull();
    expect(locateInstance(termStart, "bad")).toBeNull();
  });

  it("resolveEntryDate", () => {
    expect(resolveEntryDate(termStart, 1, 1)).toBe("2026-03-02");
    expect(resolveEntryDate(termStart, 2, 3)).toBe("2026-03-11");
    expect(resolveEntryDate(termStart, 0, 1)).toBeNull();
    expect(resolveEntryDate(termStart, 1, 8)).toBeNull();
  });

  it("entryOccursInRange 闭区间", () => {
    expect(entryOccursInRange(termStart, 1, [1, 2], "2026-03-02", "2026-03-02")).toBe(true);
    expect(entryOccursInRange(termStart, 1, [1], "2026-03-03", "2026-03-08")).toBe(false);
    expect(entryOccursInRange(termStart, 1, [2], "2026-03-01", "2026-03-09")).toBe(true);
    expect(entryOccursInRange(termStart, 1, [1], "2026-03-09", "2026-03-01")).toBe(false);
  });
});

describe("教学周文本", () => {
  it("normalizeWeeks 去重升序并受 totalWeeks 限制", () => {
    expect(normalizeWeeks([3, 1, 2, 2, 0, -1])).toEqual([1, 2, 3]);
    expect(normalizeWeeks([1, 5, 6], 5)).toEqual([1, 5]);
    expect(normalizeWeeks([1.5, 2])).toEqual([2]);
  });

  it("formatWeekRanges / parseWeekRanges 往返", () => {
    expect(formatWeekRanges([1, 2, 3, 5])).toBe("1-3,5");
    expect(formatWeekRanges([])).toBe("无");
    expect(parseWeekRanges("1-3,5")).toEqual([1, 2, 3, 5]);
    expect(parseWeekRanges("1，2，3")).toEqual([1, 2, 3]);
    expect(parseWeekRanges("1-2 4")).toEqual([1, 2, 4]);
    expect(parseWeekRanges("5-1,0,abc,3")).toEqual([3]);
    expect(parseWeekRanges("1-20", 16)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
  });

  it("minutesToClock", () => {
    expect(minutesToClock(0)).toBe("00:00");
    expect(minutesToClock(100)).toBe("01:40");
  });
});
