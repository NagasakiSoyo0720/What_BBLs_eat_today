// U2.3：PDF 文本层 / 区域人工转录 → 同一 TimeConfigDraft（B5）。
import { describe, expect, it } from "vitest";

import { parseTimeConfigLines, regionEvidence } from "./regionTranscript";
import { withTimeConfig, withTimeConfigFailure, emptyImportDraft, summarizeImportDraft } from "./importDraft";

describe("PDF 作息转录（§6.3）", () => {
  it("识别「第 N 节 + 起止钟点」并汇入同一 TimeConfigDraft", () => {
    const result = parseTimeConfigLines(
      "2026 秋作息",
      ["第1节 08:00 08:45", "第2节 08:55 09:40", "", "第3节 09:50 10:35"],
      3,
    );
    expect(result.draft?.name).toBe("2026 秋作息");
    expect(result.draft?.slots).toHaveLength(3);
    expect(result.draft?.slots[0]).toEqual({
      weekday: 3,
      slot_no: 1,
      label: "第1节",
      start_time: "08:00",
      end_time: "08:45",
    });
    expect(result.issues).toEqual([]);
  });

  it("识别不出时保持空草稿并提示手填，不编造钟点", () => {
    const result = parseTimeConfigLines("看不懂的作息", ["上午 第一大节 第二大节"], 1);
    expect(result.draft).toBeNull();
    expect(result.issues[0].code).toBe("TIME_CONFIG_UNREADABLE");
    expect(result.issues[0].kind).toBe("timeConfig");
  });

  it("部分行未识别：保留已识别节次，并给出部分问题", () => {
    const result = parseTimeConfigLines("混合作息", ["第1节 08:00 08:45", "午休 12:00"], 2);
    expect(result.draft?.slots).toHaveLength(1);
    expect(result.issues.map((i) => i.code)).toContain("TIME_CONFIG_PARTIAL");
  });

  it("转录结果进 ImportDraft：课程与作息互不阻断", () => {
    const parsed = parseTimeConfigLines("2026 秋作息", ["第1节 08:00 08:45"], 1);
    const attached = withTimeConfig(emptyImportDraft(), parsed.draft!);
    expect(summarizeImportDraft(attached).hasTimeConfig).toBe(true);

    const failed = withTimeConfigFailure(emptyImportDraft(), "TIME_CONFIG_UNREADABLE", "选区内无可识别行");
    expect(failed.timeConfig).toBeNull();
  });

  it("区域证据只记录本机坐标，截图不外传", () => {
    const ev = regionEvidence({ pageNo: 2, x: 40.2, y: 120.9, width: 300, height: 180 });
    expect(ev.kind).toBe("region");
    expect(ev.ref).toContain("page 2");
    expect(ev.localOnly).toBe(true);
  });
});
