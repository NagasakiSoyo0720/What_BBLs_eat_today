// §6.3 第 3-4 条：作息保存纯算法与绑定/解绑写请求构造（U2.5）。
// 断言点：只做校验与请求构造，零 IO；端点仍是既有 /api/v1/time-configs 与 /api/v1/schedules。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  ALGORITHM_TIME_CONFIG_SAVE,
  SCHEDULE_ALGORITHM_NAMES,
  buildBindTimeConfigRequest,
  buildUnbindTimeConfigRequest,
  runTimeConfigSaveAlgorithm,
} from "./algorithms";

const validDraft = {
  name: "2026 秋作息",
  slots: [
    { weekday: 1, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
    { weekday: 1, slot_no: 2, label: "第2节", start_time: "08:55", end_time: "09:40" },
    { weekday: 3, slot_no: 1, label: "第1节", start_time: "08:00", end_time: "08:45" },
  ],
};

describe("schedule-view:time-config:save:v1（纯构造）", () => {
  it("合法草稿 → 构造 POST /api/v1/time-configs 写请求", () => {
    const result = runTimeConfigSaveAlgorithm(validDraft);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.request).toMatchObject({
      method: "POST",
      path: "/api/v1/time-configs",
    });
    expect(result.request?.body.name).toBe("2026 秋作息");
    expect((result.request?.body.slots as unknown[]).length).toBe(3);
  });

  it("校验失败时不产出任何写请求（不落库、不伪造成功）", () => {
    const bad = runTimeConfigSaveAlgorithm({
      name: "坏作息",
      slots: [
        { weekday: 1, slot_no: 1, label: "第1节", start_time: "09:00", end_time: "08:00" },
      ],
    });
    expect(bad.ok).toBe(false);
    expect(bad.request).toBeNull();
    expect(bad.errors.length).toBeGreaterThan(0);

    const empty = runTimeConfigSaveAlgorithm({ name: "空作息", slots: [] });
    expect(empty.ok).toBe(false);
    expect(empty.request).toBeNull();

    const noName = runTimeConfigSaveAlgorithm({ name: "  ", slots: validDraft.slots });
    expect(noName.ok).toBe(false);
    expect(noName.errors.some((e) => e.field === "name")).toBe(true);
  });

  it("绑定/解绑是独立写请求构造，null 表示显式不提供作息", () => {
    expect(buildBindTimeConfigRequest("sched-1", "cfg-9")).toEqual({
      method: "PATCH",
      path: "/api/v1/schedules/sched-1",
      body: { time_config_id: "cfg-9" },
    });
    expect(buildUnbindTimeConfigRequest("sched-1")).toEqual({
      method: "PATCH",
      path: "/api/v1/schedules/sched-1",
      body: { time_config_id: null },
    });
  });

  it("算法清单包含作息保存；模块源码零 IO", () => {
    expect(SCHEDULE_ALGORITHM_NAMES).toContain(ALGORITHM_TIME_CONFIG_SAVE);
    const source = readFileSync(new URL("./algorithms.ts", import.meta.url), "utf8");
    for (const forbidden of [
      /\binvoke\s*\(/,
      /\bfetch\s*\(/,
      /\bdataWrite\s*\(/,
      /\blocalStorage\b/,
      /\bDate\.now\s*\(/,
      /\bMath\.random\s*\(/,
    ]) {
      expect(forbidden.test(source), `algorithms.ts matches ${forbidden}`).toBe(false);
    }
  });
});
