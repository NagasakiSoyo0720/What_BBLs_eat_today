import { describe, expect, it } from "vitest";
import { DEFAULT_TIME_ZONE, formatTimestamp } from "./time";

describe("formatTimestamp 时区格式化", () => {
  const iso = "2026-11-18T06:30:00Z";

  it("缺省按 Asia/Shanghai 展示", () => {
    expect(formatTimestamp(iso)).toBe("2026-11-18 14:30");
    expect(DEFAULT_TIME_ZONE).toBe("Asia/Shanghai");
  });

  it("按注入时区展示（UTC / 纽约冬令时）", () => {
    expect(formatTimestamp(iso, "UTC")).toBe("2026-11-18 06:30");
    expect(formatTimestamp(iso, "America/New_York")).toBe("2026-11-18 01:30");
  });

  it("跨日边界按目标时区计算", () => {
    expect(formatTimestamp("2026-11-18T17:00:00Z", "Asia/Shanghai")).toBe("2026-11-19 01:00");
    expect(formatTimestamp("2026-11-18T17:00:00Z", "America/New_York")).toBe("2026-11-18 12:00");
  });

  it("夏令时切换后按当地规则", () => {
    expect(formatTimestamp("2026-07-15T06:30:00Z", "America/New_York")).toBe("2026-07-15 02:30");
  });

  it("非法时区回退到缺省时区", () => {
    expect(formatTimestamp(iso, "Not/AZone")).toBe("2026-11-18 14:30");
  });

  it("空值/非法时间返回占位", () => {
    expect(formatTimestamp(null)).toBe("—");
    expect(formatTimestamp("")).toBe("—");
    expect(formatTimestamp("not-a-time")).toBe("—");
  });
});
