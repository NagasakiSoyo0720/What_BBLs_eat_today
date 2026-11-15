import { describe, expect, it } from "vitest";
import impactFixture from "../../fixtures/impact-v1.json";
import publishFixture from "../../fixtures/publish-v1.json";
import {
  ALGORITHM_IMPACT,
  ALGORITHM_PUBLISH,
  ALGORITHM_TIME_CONFIG_SAVE,
} from "../core/algorithms";
import type { ImpactReason } from "../core/impact";
import type { PublishContractResponse } from "../core/publish";
import {
  registerScheduleAlgorithms,
  runImpactAlgorithm,
  runPublishAlgorithm,
  type AlgorithmHost,
} from "./algorithm-provider";

interface WriteCall {
  method: string;
  path: string;
  body: unknown;
}

interface HostOptions {
  publish?: { status: number; body: unknown };
  created?: { status: number; body: unknown };
  onEntryWrite?: (method: string) => { status: number; body: unknown } | undefined;
}

function makeHost(
  data: {
    schedules?: readonly unknown[];
    entries?: readonly unknown[];
    weeks?: readonly unknown[];
    reflections?: readonly unknown[];
    messages?: readonly unknown[];
    slots?: readonly unknown[];
  },
  options: HostOptions = {},
): { host: AlgorithmHost; writes: WriteCall[]; queries: string[] } {
  const writes: WriteCall[] = [];
  const queries: string[] = [];
  const host: AlgorithmHost = {
    async dataQuery(entity: string): Promise<unknown[]> {
      queries.push(entity);
      const table: Record<string, readonly unknown[] | undefined> = {
        schedules: data.schedules,
        schedule_entries: data.entries,
        schedule_entry_weeks: data.weeks,
        reflections: data.reflections,
        schedule_messages: data.messages,
        time_slots: data.slots,
      };
      return [...(table[entity] ?? [])];
    },
    async dataWrite(method: string, path: string, body: unknown) {
      writes.push({ method, path, body });
      if (path.endsWith("/publish")) {
        return options.publish ?? { status: 200, body: { schedule: { version: 4 } } };
      }
      if (method === "POST" && path === "/api/v1/schedules") {
        return options.created ?? { status: 200, body: { schedule: { id: "new-1", version: 4 } } };
      }
      const custom = options.onEntryWrite?.(method);
      return custom ?? { status: 200, body: {} };
    },
  };
  return { host, writes, queries };
}

function reportCounts(report: {
  unchanged: unknown[];
  sourceChanged: unknown[];
  detached: unknown[];
  ambiguousMappings: unknown[];
}): Record<string, number> {
  return {
    unchanged: report.unchanged.length,
    sourceChanged: report.sourceChanged.length,
    detached: report.detached.length,
    ambiguousMappings: report.ambiguousMappings.length,
  };
}

function reasonKinds(items: ReadonlyArray<{ reason: ImpactReason }>): string[] {
  return items.map((item) => item.reason.kind);
}

function fixtureHost(): AlgorithmHost {
  const base = impactFixture.base;
  return makeHost({
    schedules: base.schedules,
    entries: base.entries,
    weeks: base.weeks,
    reflections: base.reflections,
    messages: base.messages,
    slots: base.slots,
  }).host;
}

describe("schedule-view:impact:v1（与 course-import 发布输入兼容）", () => {
  it("夹具：四项明细与矩阵行判定一致", async () => {
    const report = await runImpactAlgorithm(impactFixture.input, fixtureHost());
    expect(reportCounts(report)).toEqual(impactFixture.expected.counts);
    expect(reasonKinds(report.unchanged)).toEqual(impactFixture.expected.kinds.unchanged);
    expect(reasonKinds(report.sourceChanged)).toEqual(impactFixture.expected.kinds.sourceChanged);
    expect(reasonKinds(report.detached)).toEqual(impactFixture.expected.kinds.detached);
  });

  it("只返回四个约定字段", async () => {
    const report = await runImpactAlgorithm(impactFixture.input, fixtureHost());
    expect(Object.keys(report).sort()).toEqual([
      "ambiguousMappings",
      "detached",
      "sourceChanged",
      "unchanged",
    ]);
  });

  it("仅配置钟点变化 → SOURCE_CHANGED", async () => {
    const base = impactFixture.base;
    const shiftedSlots = base.slots
      .filter((slot) => slot.config_id === "tc1")
      .map((slot) => ({
        ...slot,
        id: `${slot.id}-tc2`,
        config_id: "tc2",
        start_time:
          slot.weekday === 1 && slot.slot_no === 1 ? "08:05" : slot.start_time,
        end_time: slot.weekday === 1 && slot.slot_no === 1 ? "08:50" : slot.end_time,
      }));
    const input = {
      ...impactFixture.input,
      schedule: { ...impactFixture.input.schedule, time_config_id: "tc2" },
      entries: [impactFixture.input.entries[0]],
    };
    const { host } = makeHost({
      schedules: base.schedules,
      entries: base.entries,
      weeks: base.weeks,
      reflections: [
        {
          id: "r1",
          author_id: "u2",
          logical_entry_id: "L1",
          entry_date: "2026-03-02",
          schedule_id_at_creation: "pub-1",
          source_entry_revision_id: "o1",
          current_entry_revision_id: "o1",
          entry_snapshot: { course_name: "高等数学" },
          link_status: "active",
          content: "今天讲了极限的定义",
        },
      ],
      messages: [],
      slots: [...base.slots, ...shiftedSlots],
    });
    const report = await runImpactAlgorithm(input, host);
    expect(report.unchanged).toHaveLength(0);
    expect(reasonKinds(report.sourceChanged)).toEqual(["clock_times_changed"]);
  });

  it("移动到他日 → DETACHED（不跟随）", async () => {
    const report = await runImpactAlgorithm(impactFixture.input, fixtureHost());
    expect(report.detached[0]?.reason).toEqual({ kind: "moved_to_other_date" });
    expect(report.detached[0]?.oldLogicalEntryId).toBe("L3");
  });

  it("歧义映射：重复课程无法判定延续 → 阻断", async () => {
    const base = impactFixture.base;
    const duplicate = {
      ...impactFixture.input,
      entries: [impactFixture.input.entries[0], impactFixture.input.entries[0]],
    };
    const { host } = makeHost({
      schedules: base.schedules,
      entries: [base.entries[0]],
      weeks: base.weeks.filter((week) => week.entry_id === "o1"),
      reflections: [base.reflections[0]],
      messages: [],
      slots: base.slots,
    });
    const report = await runImpactAlgorithm(duplicate, host);
    expect(report.ambiguousMappings).toHaveLength(1);
    expect(reasonKinds(report.ambiguousMappings)).toEqual(["ambiguous_mapping"]);
  });

  it("新增无关课程不影响既有讨论 → UNCHANGED", async () => {
    const base = impactFixture.base;
    const unchangedChem = {
      weekday: 2,
      start_slot_no: 1,
      end_slot_no: 2,
      course_name: "化学",
      teacher: "王老师",
      location: "C303",
      confidence: 0.9,
      weeks: [1, 2],
      conflict: false,
    };
    const input = {
      ...impactFixture.input,
      entries: [unchangedChem, impactFixture.input.entries[3]],
    };
    const { host } = makeHost({
      schedules: base.schedules,
      entries: [base.entries[2]],
      weeks: base.weeks.filter((week) => week.entry_id === "o3"),
      reflections: [base.reflections[2]],
      messages: [],
      slots: base.slots,
    });
    const report = await runImpactAlgorithm(input, host);
    expect(report.unchanged).toHaveLength(1);
    expect(reasonKinds(report.unchanged)).toEqual(["no_change"]);
    expect(report.detached).toHaveLength(0);
  });
});

describe("schedule-view:publish:v1", () => {
  it("夹具：草稿条目按逻辑身份落地后发布，返回显式成功信号", async () => {
    const draft = publishFixture.draft;
    const { host, writes } = makeHost(
      {
        schedules: draft.schedules,
        entries: draft.entries,
        weeks: draft.weeks,
        reflections: draft.reflections,
        messages: draft.messages,
        slots: impactFixture.base.slots,
      },
      { publish: publishFixture.hostPublishResponse },
    );
    const response = await runPublishAlgorithm(publishFixture.input, host);
    expect(writes).toEqual(publishFixture.expected.writes);
    expect(response).toEqual(publishFixture.expected.response);
  });

  it("草稿绑的是旧作息：先 PATCH 换绑到新配置，再同步条目并发布", async () => {
    const draft = publishFixture.draft;
    const input = {
      ...publishFixture.input,
      schedule: { ...publishFixture.input.schedule, time_config_id: "tc2" },
    };
    const { host, writes } = makeHost(
      {
        schedules: draft.schedules,
        entries: draft.entries,
        weeks: draft.weeks,
        reflections: [],
        messages: [],
        slots: impactFixture.base.slots,
      },
      { publish: publishFixture.hostPublishResponse },
    );
    const response = await runPublishAlgorithm(input, host);
    expect(response.ok).toBe(true);
    const rebind = writes.find(
      (w) => w.method === "PATCH" && w.path === "/api/v1/schedules/draft-1",
    );
    expect(rebind?.body).toEqual({ time_config_id: "tc2" });
    // 换绑必须发生在条目写入之前，否则条目仍按旧作息校验。
    expect(writes.indexOf(rebind!)).toBeLessThan(
      writes.findIndex((w) => w.path.endsWith("/entries")),
    );
    expect(writes[writes.length - 1]?.path).toBe("/api/v1/schedules/draft-1/publish");
  });

  it("409 乐观锁冲突：如实返回失败，不伪造成功", async () => {
    const draft = publishFixture.draft;
    const { host, writes } = makeHost(
      {
        schedules: draft.schedules,
        entries: draft.entries,
        weeks: draft.weeks,
        reflections: [],
        messages: [],
        slots: impactFixture.base.slots,
      },
      { publish: { status: 409, body: { code: "SCHEDULE_VERSION_CONFLICT", message: "版本冲突" } } },
    );
    const response = await runPublishAlgorithm(publishFixture.input, host);
    expect(response.ok).toBe(false);
    expect(response.status).toBe(409);
    expect(response.error).toContain("409");
    expect(response.error).toContain("版本冲突");
    const last = writes[writes.length - 1];
    expect(last?.path).toBe("/api/v1/schedules/draft-1/publish");
  });

  it("该学期尚未发布：先写入草稿条目再发布，不能发出空课表", async () => {
    const draft = publishFixture.draft;
    const draftOnly = draft.schedules.filter((s: { status?: string }) => s.status === "draft");
    const input = {
      ...publishFixture.input,
      base_version: 0,
      entries: [publishFixture.input.entries[0]],
    };
    const { host, writes } = makeHost({
      schedules: draftOnly,
      entries: [],
      weeks: [],
      reflections: [],
      messages: [],
      slots: impactFixture.base.slots,
    });
    const response = await runPublishAlgorithm(input, host);
    expect(response.ok).toBe(true);
    const entryWrite = writes.find((w) => w.path === "/api/v1/schedules/draft-1/entries");
    expect(entryWrite?.method).toBe("POST");
    const publishWrite = writes[writes.length - 1];
    expect(publishWrite?.path).toBe("/api/v1/schedules/draft-1/publish");
    expect(publishWrite?.body).toEqual({ expectedBaseVersion: 0 });
  });

  it("歧义映射阻断：不发送任何写请求", async () => {
    const base = impactFixture.base;
    const duplicate = {
      ...impactFixture.input,
      entries: [impactFixture.input.entries[0], impactFixture.input.entries[0]],
    };
    const { host, writes } = makeHost({
      schedules: base.schedules,
      entries: [base.entries[0]],
      weeks: base.weeks.filter((week) => week.entry_id === "o1"),
      reflections: [base.reflections[0]],
      messages: [],
      slots: base.slots,
    });
    const response: PublishContractResponse = await runPublishAlgorithm(duplicate, host);
    expect(response.ok).toBe(false);
    expect(response.blocked).toBe(true);
    expect(response.blockers?.[0]).toContain("歧义映射");
    expect(response.impact?.ambiguousMappings).toHaveLength(1);
    expect(writes).toHaveLength(0);
  });

  it("无既有草稿：先创建含条目的草稿，再携带基线版本发布", async () => {
    const base = impactFixture.base;
    const input = { ...impactFixture.input, schedule_id: null, base_version: null };
    const { host, writes } = makeHost(
      {
        schedules: base.schedules,
        entries: [],
        weeks: [],
        reflections: [],
        messages: [],
        slots: base.slots,
      },
      { created: { status: 200, body: { schedule: { id: "new-1", version: 4 } } } },
    );
    const response = await runPublishAlgorithm(input, host);
    expect(response.ok).toBe(true);
    expect(writes.map((w) => w.path)).toEqual([
      "/api/v1/schedules",
      "/api/v1/schedules/new-1/publish",
    ]);
    const createBody = writes[0]?.body as Record<string, unknown>;
    expect(createBody["term_name"]).toBe("2026 春");
    expect(Array.isArray(createBody["entries"])).toBe(true);
    expect((createBody["entries"] as unknown[]).length).toBe(impactFixture.input.entries.length);
    expect(writes[1]?.body).toEqual({ expectedBaseVersion: 3 });
  });

  it("注册三个算法名，runner 可被宿主分发调用", async () => {
    const registered = new Map<string, (input: unknown) => Promise<unknown> | unknown>();
    const host = fixtureHost();
    registerScheduleAlgorithms((name, runner) => registered.set(name, runner), host);
    expect([...registered.keys()]).toEqual([
      ALGORITHM_IMPACT,
      ALGORITHM_PUBLISH,
      ALGORITHM_TIME_CONFIG_SAVE,
    ]);
    const impactRunner = registered.get(ALGORITHM_IMPACT);
    const report = (await impactRunner?.(impactFixture.input)) as Record<string, unknown>;
    expect(Object.keys(report).sort()).toEqual([
      "ambiguousMappings",
      "detached",
      "sourceChanged",
      "unchanged",
    ]);
  });

  it("影响分析直接输入不触达宿主（降级安全）", async () => {
    const throwingHost: AlgorithmHost = {
      async dataQuery(): Promise<never> {
        throw new Error("HOST_UNAVAILABLE");
      },
      async dataWrite(): Promise<never> {
        throw new Error("HOST_UNAVAILABLE");
      },
    };
    const report = await runImpactAlgorithm(
      {
        termStartDate: "2026-03-02",
        discussions: [],
        oldEntries: [],
        newEntries: [],
        mappings: [],
      },
      throwingHost,
    );
    expect(report.unchanged).toHaveLength(0);
  });
});
