import { describe, expect, it } from "vitest";
import { messagePath, messageRepliesPath, messagesPath, reflectionPath } from "./api";

const instance = {
  scheduleId: "s1",
  logicalEntryId: "e1",
  entryDate: "2026-11-18",
};

describe("写路径构造", () => {
  it("感想路径带 date 查询参数", () => {
    expect(reflectionPath(instance)).toBe("/api/v1/schedules/s1/entries/e1/reflection?date=2026-11-18");
  });

  it("留言列表/根留言路径", () => {
    expect(messagesPath(instance)).toBe("/api/v1/schedules/s1/entries/e1/messages?date=2026-11-18");
  });

  it("回复与删除路径", () => {
    expect(messageRepliesPath("m1")).toBe("/api/v1/messages/m1/replies");
    expect(messagePath("m1")).toBe("/api/v1/messages/m1");
  });

  it("路径段做 URL 编码", () => {
    expect(messagePath("a/b c")).toBe("/api/v1/messages/a%2Fb%20c");
  });
});
