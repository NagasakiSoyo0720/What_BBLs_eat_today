// 算法提供器（§8.2/§8.3，ADR-MAIN-37）：模块级算法表。
// 主 Agent 的任务 7 把本表接入 host.algorithms.invoke 分发；插件之间只经
// algorithms.invoke("compare:v1", input) 调用，禁止直接 import 本插件代码。
//
// 契约：输入 = fixtures/compare/*.json 的 input 字段；输出 = expected 字段同构。
// 输入非法时抛错（协议错误信号），调用方按 §8.3 降级，不得崩溃。

import { compare } from "./core/compare";
import type { CompareInput, CompareResult } from "./core/types";

export type AlgorithmInput = unknown;
export type AlgorithmOutput = unknown;
export type AlgorithmFn = (input: AlgorithmInput) => AlgorithmOutput;

export const COMPARE_ALGORITHM_NAME = "compare:v1";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 最小结构校验：缺字段/类型错直接抛错，防止把坏数据算成「空闲」。 */
export function assertCompareInput(input: unknown): CompareInput {
  if (!isRecord(input)) throw new Error("compare:v1 input must be an object");
  if (!Array.isArray(input.participants)) {
    throw new Error("compare:v1 input.participants must be an array");
  }
  if (!isRecord(input.window)) throw new Error("compare:v1 input.window must be an object");
  if (typeof input.window.start_minute !== "number" || typeof input.window.end_minute !== "number") {
    throw new Error("compare:v1 input.window needs numeric start_minute/end_minute");
  }
  if (typeof input.week_no !== "number") throw new Error("compare:v1 input.week_no must be a number");
  if (typeof input.min_free_minutes !== "number") {
    throw new Error("compare:v1 input.min_free_minutes must be a number");
  }
  return input as unknown as CompareInput;
}

export function runCompareV1(input: unknown): CompareResult {
  return compare(assertCompareInput(input));
}

/** 模块级算法表：名称 → 纯函数。 */
export const compareAlgorithmTable: Readonly<Record<string, AlgorithmFn>> = Object.freeze({
  [COMPARE_ALGORITHM_NAME]: runCompareV1,
});

/** 供宿主注册入口调用：返回算法表副本（宿主按名分发）。 */
export function registerCompareAlgorithms(): Record<string, AlgorithmFn> {
  return { ...compareAlgorithmTable };
}
