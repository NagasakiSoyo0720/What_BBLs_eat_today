import { describe, expect, it } from "vitest";
import type { DraftEntry, ScheduleBinding } from "./types";
import {
  buildPublishInput,
  impactSummary,
  interpretImpact,
  interpretPublish,
  publishedBaseVersion,
  toPublishEntries,
  validateBinding,
  type PublishedScheduleLike,
} from "./publish";

function binding(overrides: Partial<ScheduleBinding> = {}): ScheduleBinding {
  return {
    scheduleId: "sched-1",
    ownerId: "user-1",
    termName: "2026-2027 第一学期",
    termStartDate: "2026-09-01",
    termEndDate: "2027-01-15",
    totalWeeks: 16,
    timeConfigId: "cfg-1",
    ...overrides,
  };
}

function entry(overrides: Partial<DraftEntry> = {}): DraftEntry {
  return {
    id: "e1",
    weekday: 1,
    startSlotNo: 1,
    endSlotNo: 2,
    courseName: "高等数学",
    teacher: "张三",
    location: "教A101",
    weeks: [3, 1, 2],
    confidence: 0.9,
    lowConfidenceFields: [],
    rawText: "周一 第1-2节 高等数学",
    source: "parsed",
    conflict: false,
    ...overrides,
  };
}

describe("validateBinding", () => {
  it("完整绑定通过", () => {
    expect(validateBinding(binding())).toEqual([]);
  });

  it("缺学期名 / 日期格式 / 周数 / 时间配置 / 所有者分别报错", () => {
    const issues = validateBinding(
      binding({
        termName: " ",
        termStartDate: "2026/09/01",
        termEndDate: "2027-01-15",
        totalWeeks: 0,
        timeConfigId: null,
        ownerId: null,
      }),
    );
    const codes = issues.map((i) => i.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "TERM_NAME_REQUIRED",
        "TERM_START_INVALID",
        "TOTAL_WEEKS_INVALID",
        "OWNER_REQUIRED",
      ]),
    );
    expect(issues.every((i) => i.severity === "error")).toBe(true);
  });

  it("结束日早于起始日", () => {
    const issues = validateBinding(binding({ termStartDate: "2027-02-01" }));
    expect(issues.map((i) => i.code)).toContain("TERM_RANGE_INVALID");
  });
});

describe("buildPublishInput", () => {
  it("输出 snake_case 契约、排序去重周次，不携带原文件", () => {
    const input = buildPublishInput(binding(), [entry()], 3);
    expect(input.source).toBe("course-import");
    expect(input.schedule_id).toBe("sched-1");
    expect(input.base_version).toBe(3);
    expect(input.schedule.term_name).toBe("2026-2027 第一学期");
    expect(input.entries[0]).toMatchObject({
      weekday: 1,
      start_slot_no: 1,
      end_slot_no: 2,
      course_name: "高等数学",
      weeks: [1, 2, 3],
      review_conflict: false,
    });
    expect(JSON.stringify(input)).not.toContain("rawText");
  });

  it("toPublishEntries 用 review_ 前缀标记复核态冲突（不持久化）", () => {
    expect(toPublishEntries([entry({ conflict: true })])[0].review_conflict).toBe(true);
  });
});

describe("interpretImpact", () => {
  it("无阻断时通过", () => {
    expect(interpretImpact({ ok: true, warnings: ["提示"] })).toMatchObject({
      ok: true,
      warnings: ["提示"],
    });
  });

  it("歧义映射阻断发布", () => {
    const outcome = interpretImpact({
      impact: { ambiguousMappings: [{ id: "r1" }, { id: "r2" }] },
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.blockers[0]).toContain("2 条");
  });

  it("数字型歧义映射同样阻断", () => {
    expect(interpretImpact({ ambiguous_mappings: 1 }).ok).toBe(false);
  });

  it("null 响应如实失败", () => {
    const outcome = interpretImpact(null);
    expect(outcome.ok).toBe(false);
    expect(outcome.blockers[0]).toContain("未返回");
  });
});

describe("interpretPublish", () => {
  it("status=published 视为成功并读取版本与影响", () => {
    const outcome = interpretPublish({
      status: "published",
      version: 4,
      impact: { unchanged: 2, detached: 1 },
      archivedScheduleId: "old-1",
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.version).toBe(4);
    expect(outcome.archivedScheduleId).toBe("old-1");
  });

  it("ok=true 视为成功", () => {
    expect(interpretPublish({ ok: true }).ok).toBe(true);
  });

  it("status=draft 不冒充发布成功", () => {
    const outcome = interpretPublish({ status: "draft" });
    expect(outcome.ok).toBe(false);
    expect(outcome.blockers[0]).toContain("draft");
  });

  it("无任何成功信号不冒充成功", () => {
    const outcome = interpretPublish({ version: 2 });
    expect(outcome.ok).toBe(false);
    expect(outcome.blockers[0]).toContain("未返回明确的发布成功状态");
  });

  it("null 响应失败", () => {
    expect(interpretPublish(undefined).ok).toBe(false);
  });

  it("HTTP 错误状态失败", () => {
    const outcome = interpretPublish({ status: 409, body: { message: "版本冲突" } });
    expect(outcome.ok).toBe(false);
    expect(outcome.blockers[0]).toContain("409");
  });

  it("HTTP 400 时把服务器逐字段明细带进 blocker", () => {
    const outcome = interpretPublish({
      ok: false,
      status: 400,
      body: {
        code: "VALIDATION_ERROR",
        message: "validation failed",
        fields: [
          {
            field: "$record",
            code: "CONSTRAINT_VIOLATION",
            message: "entry 'C程序设计' references weekday 1 slots 9..11 not fully defined in the time config",
          },
          { field: "weeks", code: "OUT_OF_RANGE", message: "week_no 20 out of range 1..=18" },
        ],
      },
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.blockers[0]).toContain("HTTP 400");
    expect(outcome.blockers[0]).toContain("C程序设计");
    expect(outcome.blockers[0]).toContain("week_no 20");
  });

  it("嵌套 body.status=published 成功", () => {
    const outcome = interpretPublish({ status: 200, body: { status: "published", version: 5 } });
    expect(outcome.ok).toBe(true);
    expect(outcome.version).toBe(5);
  });
});

describe("impactSummary", () => {
  it("把影响字段转成可读行", () => {
    const rows = impactSummary({
      impact: { unchanged: 3, sourceChanged: 1, detached: 0, ambiguousMappings: [] },
    });
    expect(rows).toEqual([
      { label: "未变化的感想", value: "3" },
      { label: "来源变化的感想", value: "1" },
      { label: "已脱离的感想", value: "0" },
      { label: "需重新关联的感想", value: "0" },
    ]);
  });

  it("无影响字段返回空", () => {
    expect(impactSummary(null)).toEqual([]);
  });
});

describe("publishedBaseVersion", () => {
  const scope = { ownerId: "u1", termName: "2026-2027 第1学期" };
  const published = (version: number, extra: Partial<PublishedScheduleLike> = {}) => ({
    owner_id: "u1",
    term_name: scope.termName,
    status: "published",
    version,
    is_current: false,
    ...extra,
  });

  it("从未发布过（只有草稿）基线为 0，不能拿草稿版本当基线", () => {
    expect(
      publishedBaseVersion([published(1, { status: "draft", is_current: false })], scope),
    ).toBe(0);
  });

  it("取当前已发布版本", () => {
    expect(
      publishedBaseVersion(
        [published(1), published(2, { is_current: true })],
        scope,
      ),
    ).toBe(2);
  });

  it("没有 is_current 标记时取同学期最大版本", () => {
    expect(publishedBaseVersion([published(1), published(3)], scope)).toBe(3);
  });

  it("忽略其他人的课表与其他学期", () => {
    expect(
      publishedBaseVersion(
        [
          published(5, { owner_id: "u2", is_current: true }),
          published(4, { term_name: "2025-2026 第2学期", is_current: true }),
        ],
        scope,
      ),
    ).toBe(0);
  });
});
