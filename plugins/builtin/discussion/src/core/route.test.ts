import { describe, expect, it } from "vitest";
import { buildDiscussionRoute, isCompleteRoute, isIsoDate, parseDiscussionRoute } from "./route";

describe("讨论页 URL 约定（§6.6 解耦）", () => {
  it("解析完整式", () => {
    expect(parseDiscussionRoute("/s/sch-1/e/entry-1/d/2026-11-18")).toEqual({
      scheduleId: "sch-1",
      logicalEntryId: "entry-1",
      entryDate: "2026-11-18",
    });
  });

  it("解析短式与解码", () => {
    expect(parseDiscussionRoute("/sch-1/entry%2F1/2026-11-18")).toEqual({
      scheduleId: "sch-1",
      logicalEntryId: "entry/1",
      entryDate: "2026-11-18",
    });
  });

  it("缺参数返回 null，交给空态入口", () => {
    const route = parseDiscussionRoute("/");
    expect(route).toEqual({ scheduleId: null, logicalEntryId: null, entryDate: null });
    expect(isCompleteRoute(route)).toBe(false);
    expect(parseDiscussionRoute(undefined).scheduleId).toBeNull();
  });

  it("非法日期不作为有效参数", () => {
    expect(parseDiscussionRoute("/s/s/e/e/d/2026-02-30").entryDate).toBeNull();
    expect(parseDiscussionRoute("/s/s/e/e/d/2026-2-3").entryDate).toBeNull();
  });

  it("生成链接可被解析回同一实例", () => {
    const link = buildDiscussionRoute({
      scheduleId: "sch-1",
      logicalEntryId: "entry-1",
      entryDate: "2026-11-18",
    });
    expect(link).toBe("/plugins/discussion/s/sch-1/e/entry-1/d/2026-11-18");
    const rest = link.replace("/plugins/discussion", "");
    expect(parseDiscussionRoute(rest)).toEqual({
      scheduleId: "sch-1",
      logicalEntryId: "entry-1",
      entryDate: "2026-11-18",
    });
    expect(isCompleteRoute(parseDiscussionRoute(rest))).toBe(true);
  });

  it("日期严格校验", () => {
    expect(isIsoDate("2026-11-18")).toBe(true);
    expect(isIsoDate("2024-02-29")).toBe(true);
    expect(isIsoDate("2026-02-29")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("2026-00-10")).toBe(false);
  });
});
