// B6（§6.3 第 8 步 / §9）：PDF 与网页原件只在本机。
//
// 断言的不是"草稿里没有原件"，而是真正发出去的请求体：host.algorithmsInvoke 收到的
// 影响分析与发布输入。请求体字段是封闭集合，新增字段会让键集合断言先失败。
import { describe, expect, it } from "vitest";

import type { Host } from "../../../../../frontend/src/host";
import { rowsFromGrid } from "../core/grid";
import {
  evidence,
  importDraftFromRows,
  importDraftFromWeb,
  type ImportDraft,
} from "../core/importDraft";
import { buildPublishInput } from "../core/publish";
import type { ScheduleBinding } from "../core/types";
import {
  IMPACT_ALGORITHM,
  PUBLISH_ALGORITHM,
  invokeImpact,
  invokePublish,
} from "./publisher";

const BINDING: ScheduleBinding = {
  scheduleId: null,
  ownerId: "u-2201",
  termName: "2026-2027 学年第一学期",
  termStartDate: "2026-09-07",
  termEndDate: "2027-01-15",
  totalWeeks: 16,
  timeConfigId: null,
};

const PDF_HEADER = "%PDF-1.7 4 0 obj /Filter /FlateDecode";
const PDF_BASE64 = "JVBERi0xLjcg4p2k77yM5Y6f5Lu2";
const PDF_PAGE_TEXT = "第 3 页 课程名称 教师 上课时间 地点 备注";
const WEB_HTML =
  "<table><tr><th>节次</th><th>星期一</th></tr>" +
  "<tr><td>1</td><td>编译原理 孙立群 教三-201 1-16周</td></tr></table>";
const WEB_PAGE_TEXT = "2026-2027学年第1学期 课表 学号 2201 女";
const WEB_PAGE_URL = "https://jw.example.edu/kb?x=2201";

const ORIGINAL_MARKERS = [
  PDF_HEADER,
  PDF_BASE64,
  PDF_PAGE_TEXT,
  WEB_HTML,
  WEB_PAGE_TEXT,
  WEB_PAGE_URL,
];

const PAYLOAD_KEYS = ["base_version", "entries", "schedule", "schedule_id", "source"];
const SCHEDULE_KEYS = [
  "owner_id",
  "term_end_date",
  "term_name",
  "term_start_date",
  "time_config_id",
  "total_weeks",
];
const ENTRY_KEYS = [
  "confidence",
  "course_name",
  "end_slot_no",
  "extras",
  "location",
  "review_conflict",
  "start_slot_no",
  "teacher",
  "weekday",
  "weeks",
];

function pdfDraft(): ImportDraft {
  const rows = rowsFromGrid(
    [
      ["节次", "星期一"],
      ["1", "编译原理 孙立群 教三-201 1-16周"],
    ],
    16,
  ).rows;
  return importDraftFromRows(rows, {
    evidence: [evidence("page", "pdf:p3", PDF_PAGE_TEXT)],
  });
}

function webDraft(): ImportDraft {
  return importDraftFromWeb({
    content: WEB_HTML,
    pageText: WEB_PAGE_TEXT,
    heads: ["我的课表"],
    pageUrl: WEB_PAGE_URL,
  });
}

/** 只记录请求体、不判断业务的宿主；返回值取发布成功的最小形状。 */
function recordingHost(): { host: Host; calls: Array<{ name: string; input: unknown }> } {
  const calls: Array<{ name: string; input: unknown }> = [];
  const host = {
    algorithmsInvoke: async (name: string, input: unknown) => {
      calls.push({ name, input });
      return { status: 200, body: { status: "published", version: 2 } };
    },
  } as unknown as Host;
  return { host, calls };
}

function expectNoOriginals(input: unknown): void {
  const json = JSON.stringify(input);
  expect(json).not.toContain("sourceEvidence");
  expect(json).not.toContain("localOnly");
  for (const marker of ORIGINAL_MARKERS) {
    expect(json).not.toContain(marker);
  }
  const payload = input as Record<string, unknown>;
  expect(Object.keys(payload).sort()).toEqual(PAYLOAD_KEYS);
  expect(Object.keys(payload.schedule as Record<string, unknown>).sort()).toEqual(SCHEDULE_KEYS);
  const entries = payload.entries as Array<Record<string, unknown>>;
  expect(entries.length).toBeGreaterThan(0);
  for (const entry of entries) {
    expect(Object.keys(entry).sort()).toEqual(ENTRY_KEYS);
  }
}

describe("发布与影响分析的请求体不含原件（B6）", () => {
  it("PDF 来源：原件字节与页文本留在本机，请求体只有课表字段", async () => {
    const draft = pdfDraft();
    // 原件证据仍在本机草稿里，可复核。
    expect(draft.sourceEvidence.some((item) => item.excerpt.includes("第 3 页"))).toBe(true);

    const { host, calls } = recordingHost();
    const input = buildPublishInput(BINDING, draft.courses, null);
    await invokePublish(host, input);
    await invokeImpact(host, input);

    expect(calls.map((c) => c.name)).toEqual([PUBLISH_ALGORITHM, IMPACT_ALGORITHM]);
    expectNoOriginals(input);
    expectNoOriginals(calls[0].input);
    expectNoOriginals(calls[1].input);
  });

  it("网页来源：HTML、可见文本与页面地址留在本机，请求体只有课表字段", async () => {
    const draft = webDraft();
    expect(draft.courses.map((c) => c.courseName)).toContain("编译原理");
    expect(draft.sourceEvidence.every((item) => item.localOnly === true)).toBe(true);

    const { host, calls } = recordingHost();
    const input = buildPublishInput(BINDING, draft.courses, null);
    await invokeImpact(host, input);
    await invokePublish(host, input);

    expect(calls.map((c) => c.name)).toEqual([IMPACT_ALGORITHM, PUBLISH_ALGORITHM]);
    for (const call of calls) expectNoOriginals(call.input);
  });
});
