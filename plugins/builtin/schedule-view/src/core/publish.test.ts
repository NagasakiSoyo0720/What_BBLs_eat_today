import { describe, expect, it } from "vitest";
import type { ImpactAnalysisReport, ImpactItem } from "./impact";
import {
  FIELD_LABELS,
  ROLLBACK_NOTE,
  buildConflictNotice,
  buildDraftFromPublishedRequest,
  buildEntryCreateRequest,
  buildEntryDeleteRequest,
  buildEntryUpdateRequest,
  buildContractCreateRequest,
  buildPublishPlan,
  buildPublishRequest,
  buildRollbackCreateRequest,
  buildScheduleCreateRequest,
  buildTimeConfigCreateRequest,
  buildTimeConfigUpdateRequest,
  classifyWriteResult,
  createdScheduleId,
  diffEntrySets,
  entryBody,
  entryInputFrom,
  extractErrorInfo,
  impactBlockers,
  normalizePublishContractInput,
  pickBaseSchedule,
  planDraftEntrySync,
  shapePublishBlocked,
  shapePublishResult,
  writeFailureReason,
} from "./publish";
import type { EntryWithWeeks, Schedule, TimeSlot } from "./types";

const impactItem: ImpactItem = {
  discussionId: "d1",
  oldLogicalEntryId: "L1",
  newLogicalEntryId: "L2",
  entryDate: "2026-03-02",
  resultingLinkStatus: "detached",
  resultingCurrentRevisionId: null,
  reason: { kind: "ambiguous_mapping" },
};

const emptyReport: ImpactAnalysisReport = {
  unchanged: [],
  sourceChanged: [],
  detached: [],
  ambiguousMappings: [],
};

function entry(id: string, logical: string, overrides: Partial<EntryWithWeeks> = {}): EntryWithWeeks {
  return {
    id,
    logical_entry_id: logical,
    schedule_id: "s1",
    weekday: 1,
    start_slot_no: 1,
    end_slot_no: 2,
    course_name: "高等数学",
    teacher: "张老师",
    location: "A101",
    weeks: [1, 2],
    ...overrides,
  };
}

describe("发布请求", () => {
  it("POST /schedules/{id}/publish 携带 expectedBaseVersion", () => {
    expect(buildPublishRequest("draft1", 3)).toEqual({
      method: "POST",
      path: "/api/v1/schedules/draft1/publish",
      body: { expectedBaseVersion: 3 },
    });
  });

  it("歧义映射阻断自动发布", () => {
    const plan = buildPublishPlan({
      draftId: "draft1",
      expectedBaseVersion: 2,
      impact: { ...emptyReport, ambiguousMappings: [impactItem] },
    });
    expect(plan.blocked).toBe(true);
    expect(plan.reason).toContain("歧义");
    expect(plan.request.body).toEqual({ expectedBaseVersion: 2 });
  });

  it("无歧义可发布", () => {
    const plan = buildPublishPlan({
      draftId: "draft1",
      expectedBaseVersion: 0,
      impact: emptyReport,
    });
    expect(plan.blocked).toBe(false);
    expect(plan.reason).toBeNull();
  });

  it("编辑已发布 → PATCH 空对象触发建草稿", () => {
    expect(buildDraftFromPublishedRequest("pub1")).toEqual({
      method: "PATCH",
      path: "/api/v1/schedules/pub1",
      body: {},
    });
  });
});

describe("条目写请求", () => {
  it("新建条目 POST 并归一化教学周", () => {
    expect(
      buildEntryCreateRequest("draft1", {
        weekday: 1,
        start_slot_no: 1,
        end_slot_no: 2,
        course_name: "高等数学",
        teacher: "张老师",
        weeks: [3, 1, 1, 0],
      }),
    ).toEqual({
      method: "POST",
      path: "/api/v1/schedules/draft1/entries",
      body: {
        weekday: 1,
        start_slot_no: 1,
        end_slot_no: 2,
        course_name: "高等数学",
        teacher: "张老师",
        location: null,
        weeks: [1, 3],
      },
    });
  });

  it("修改使用 logical_entry_id 路径，仅发送 patch 字段", () => {
    expect(
      buildEntryUpdateRequest("draft1", "logical-9", {
        course_name: "线性代数",
        weeks: [2, 2, 3],
      }),
    ).toEqual({
      method: "PATCH",
      path: "/api/v1/schedules/draft1/entries/logical-9",
      body: { course_name: "线性代数", weeks: [2, 3] },
    });
  });

  it("删除保留 logical_entry_id 路径", () => {
    expect(buildEntryDeleteRequest("draft1", "logical-9")).toEqual({
      method: "DELETE",
      path: "/api/v1/schedules/draft1/entries/logical-9",
    });
  });

  it("entryBody / entryInputFrom", () => {
    expect(entryBody({ ...entryInputFrom(entry("e1", "L1")), weeks: [2, 1] })).toMatchObject({
      weeks: [1, 2],
      teacher: "张老师",
      location: "A101",
    });
  });

  it("新建课表 POST 携带 entries", () => {
    const req = buildScheduleCreateRequest(
      {
        term_name: "2026 春",
        term_start_date: "2026-03-02",
        term_end_date: "2026-06-21",
        total_weeks: 16,
        time_config_id: "cfg1",
      },
      [entryInputFrom(entry("e1", "L1"))],
    );
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/api/v1/schedules");
    expect((req.body as { entries: unknown[] }).entries).toHaveLength(1);
  });
});

describe("时间配置请求", () => {
  const slots: TimeSlot[] = [
    {
      id: "ignored",
      config_id: "ignored",
      weekday: 1,
      slot_no: 1,
      label: "第1节",
      start_time: "08:00",
      end_time: "08:45",
    },
  ];

  it("新建 POST 只发送业务字段", () => {
    const req = buildTimeConfigCreateRequest("我的作息", slots);
    expect(req).toEqual({
      method: "POST",
      path: "/api/v1/time-configs",
      body: {
        name: "我的作息",
        slots: [
          { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
        ],
      },
    });
  });

  it("修改 PUT 触发服务器克隆", () => {
    const req = buildTimeConfigUpdateRequest("cfg1", "我的作息", slots);
    expect(req.method).toBe("PUT");
    expect(req.path).toBe("/api/v1/time-configs/cfg1");
  });
});

describe("409 与差异", () => {
  it("classifyWriteResult 区分 ok/conflict/error", () => {
    expect(classifyWriteResult({ status: 201, body: { a: 1 } }).kind).toBe("ok");
    expect(classifyWriteResult({ status: 409, body: {} }).kind).toBe("conflict");
    expect(classifyWriteResult({ status: 500, body: {} }).kind).toBe("error");
  });

  it("extractErrorInfo 解析 code/message/fields", () => {
    expect(
      extractErrorInfo({
        code: "SCHEDULE_VERSION_CONFLICT",
        message: "版本冲突",
        fields: [{ field: "expectedBaseVersion", code: "CONSTRAINT_VIOLATION", message: "过期" }],
      }),
    ).toEqual({
      code: "SCHEDULE_VERSION_CONFLICT",
      message: "版本冲突",
      fields: [
        { field: "expectedBaseVersion", code: "CONSTRAINT_VIOLATION", message: "过期" },
      ],
    });
    expect(extractErrorInfo(null)).toEqual({ code: null, message: null, fields: [] });
  });

  it("diffEntrySets 按 logical_entry_id 识别增删改", () => {
    const base = [
      entry("b1", "L1"),
      entry("b2", "L2", { course_name: "大学物理" }),
    ];
    const draft = [
      entry("d1", "L1", { course_name: "线性代数", weeks: [1] }),
      entry("d3", "L3", { course_name: "大学英语" }),
    ];
    const diff = diffEntrySets(base, draft);
    expect(diff.added.map((e) => e.logical_entry_id)).toEqual(["L3"]);
    expect(diff.removed.map((e) => e.logical_entry_id)).toEqual(["L2"]);
    expect(diff.changed).toEqual([
      {
        base: base[0],
        draft: draft[0],
        fields: ["course_name", "weeks"],
      },
    ]);
    expect(diff.hasChanges).toBe(true);
    expect(FIELD_LABELS["weeks"]).toBe("教学周");
  });

  it("buildConflictNotice 给出差异摘要与重放指引", () => {
    const diff = diffEntrySets(
      [entry("b1", "L1")],
      [entry("d1", "L1", { teacher: "李老师" })],
    );
    const text = buildConflictNotice(diff);
    expect(text).toContain("409");
    expect(text).toContain("教师");
    expect(text).toContain("不会自动重放");
  });

  it("无差异时说明仅基线变化", () => {
    const diff = diffEntrySets([entry("b1", "L1")], [entry("d1", "L1")]);
    expect(diff.hasChanges).toBe(false);
    expect(buildConflictNotice(diff)).toContain("条目内容无差异");
  });

  it("writeFailureReason 带 HTTP 与字段信息", () => {
    expect(
      writeFailureReason({
        kind: "error",
        status: 400,
        info: {
          code: "VALIDATION_ERROR",
          message: "校验失败",
          fields: [
            { field: "weeks", code: "OUT_OF_RANGE", message: "周越界" },
          ],
        },
      }),
    ).toContain("周越界");
    expect(
      writeFailureReason({
        kind: "conflict",
        status: 409,
        info: { code: null, message: null, fields: [] },
      }),
    ).toContain("版本冲突");
  });
});

describe("回滚请求", () => {
  const archived: Schedule = {
    id: "arch1",
    owner_id: "u1",
    term_name: "2026 春",
    term_start_date: "2026-03-02",
    term_end_date: "2026-06-21",
    total_weeks: 16,
    time_config_id: "cfg1",
    status: "archived",
    is_current: false,
    version: 2,
  };

  it("以历史内容创建新草稿（POST /schedules）", () => {
    const req = buildRollbackCreateRequest(archived, [entry("e1", "L1")]);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/api/v1/schedules");
    const body = req.body as Record<string, unknown>;
    expect(body["term_name"]).toBe("2026 春");
    expect(body["time_config_id"]).toBe("cfg1");
    expect(body["entries"]).toHaveLength(1);
    expect((body["entries"] as Array<Record<string, unknown>>)[0]["weeks"]).toEqual([1, 2]);
  });

  it("回滚说明强调历史保留", () => {
    expect(ROLLBACK_NOTE).toContain("历史版本保留");
  });
});

describe("跨插件发布契约（course-import 输入）", () => {
  const incoming = {
    weekday: 1,
    start_slot_no: 1,
    end_slot_no: 2,
    course_name: "高等数学",
    teacher: "张老师",
    location: "A101",
    weeks: [1, 2],
  };

  const published: Schedule = {
    id: "pub",
    owner_id: "u1",
    term_name: "2026 春",
    term_start_date: "2026-03-02",
    term_end_date: "2026-06-28",
    total_weeks: 16,
    time_config_id: "cfg1",
    status: "published",
    is_current: true,
    version: 3,
  };
  const draft: Schedule = {
    ...published,
    id: "draft",
    status: "draft",
    is_current: false,
    version: 4,
  };

  it("归一化 snake_case 与 camelCase 输入", () => {
    const snake = normalizePublishContractInput({
      source: "course-import",
      schedule_id: "draft",
      base_version: 3,
      schedule: {
        owner_id: "u1",
        term_name: "2026 春",
        term_start_date: "2026-03-02",
        term_end_date: "2026-06-28",
        total_weeks: 16,
        time_config_id: "cfg1",
      },
      entries: [incoming],
    });
    expect(snake.scheduleId).toBe("draft");
    expect(snake.baseVersion).toBe(3);
    expect(snake.entries[0]?.weeks).toEqual([1, 2]);

    const camel = normalizePublishContractInput({
      source: "course-import",
      scheduleId: "draft",
      baseVersion: 3,
      schedule: {
        ownerId: "u1",
        termName: "2026 春",
        termStartDate: "2026-03-02",
        termEndDate: "2026-06-28",
        totalWeeks: 16,
        timeConfigId: "cfg1",
      },
      entries: [{ ...incoming, startSlotNo: 1, endSlotNo: 2, courseName: "高等数学" }],
    });
    expect(camel.scheduleId).toBe("draft");
    expect(camel.schedule.time_config_id).toBe("cfg1");
    expect(camel.entries[0]?.course_name).toBe("高等数学");
  });

  it("基线选择：草稿取版本号更小的当前已发布版本，首次发布返回 null", () => {
    expect(pickBaseSchedule([published, draft], { ownerId: "u1", termName: "2026 春" }, "draft")).toBe(
      published,
    );
    expect(pickBaseSchedule([draft], { ownerId: "u1", termName: "2026 春" }, "draft")).toBeNull();
    expect(
      pickBaseSchedule([published], { ownerId: "u2", termName: "2026 春" }, null),
    ).toBeNull();
  });

  it("草稿同步：已映射课程 PATCH（沿用逻辑身份）、新增 POST、消失 DELETE、未变跳过", () => {
    const plan = planDraftEntrySync(
      "draft",
      [
        entry("e1", "L1"),
        entry("e2", "L2", { start_slot_no: 3, end_slot_no: 4, course_name: "大学物理" }),
        entry("e3", "L3", { weekday: 4, start_slot_no: 5, end_slot_no: 6, course_name: "体育" }),
      ],
      [incoming, { ...incoming, start_slot_no: 3, end_slot_no: 4 }],
    );
    expect(plan.unchanged).toBe(1);
    expect(plan.updated).toBe(1);
    expect(plan.created).toBe(0);
    expect(plan.deleted).toBe(1);
    expect(plan.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "PATCH /api/v1/schedules/draft/entries/L2",
      "DELETE /api/v1/schedules/draft/entries/L3",
    ]);
  });

  it("创建请求平铺学期字段（服务器 create_schedule 形状）", () => {
    const request = buildContractCreateRequest(
      normalizePublishContractInput({
        schedule_id: null,
        base_version: null,
        schedule: {
          owner_id: "u1",
          term_name: "2026 春",
          term_start_date: "2026-03-02",
          term_end_date: "2026-06-28",
          total_weeks: 16,
          time_config_id: "cfg1",
        },
        entries: [incoming],
      }),
    );
    const body = request.body as Record<string, unknown>;
    expect(request.path).toBe("/api/v1/schedules");
    expect(body["term_name"]).toBe("2026 春");
    expect(body["schedule"]).toBeUndefined();
    expect((body["entries"] as unknown[])[0]).toMatchObject({ weeks: [1, 2] });
  });

  it("发布响应整形：2xx 成功、非 2xx 带错误三要素、歧义阻断", () => {
    expect(shapePublishResult({ status: 200, body: { schedule: { version: 4 } } })).toEqual({
      ok: true,
      status: 200,
      body: { schedule: { version: 4 } },
    });
    const failed = shapePublishResult({
      status: 409,
      body: { code: "SCHEDULE_VERSION_CONFLICT", message: "版本冲突" },
    });
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain("409");
    expect(failed.error).toContain("版本冲突");

    const blocked = shapePublishBlocked({
      unchanged: [],
      sourceChanged: [],
      detached: [],
      ambiguousMappings: [impactItem],
    });
    expect(blocked).toMatchObject({ ok: false, blocked: true });
    expect(blocked.blockers?.[0]).toContain("歧义映射");
    expect(impactBlockers({ unchanged: [], sourceChanged: [], detached: [], ambiguousMappings: [] })).toEqual([]);
  });

  it("createdScheduleId 兼容顶层与嵌套 schedule", () => {
    expect(createdScheduleId({ schedule: { id: "a" } })).toBe("a");
    expect(createdScheduleId({ id: "b" })).toBe("b");
    expect(createdScheduleId({})).toBeNull();
  });
});
