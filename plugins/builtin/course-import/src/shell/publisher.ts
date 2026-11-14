// 第七步的副作用壳：只做 host.algorithmsInvoke 调用与能力探测。
// 解释逻辑全部在 core/publish.ts；此处不判断业务规则。
import type { Host } from "../../../../../frontend/src/host";
import type { AlgorithmOutcome, PublishInput } from "../core/types";
import { interpretImpact, interpretPublish } from "../core/publish";

export const IMPACT_ALGORITHM = "schedule-view:impact:v1";
export const PUBLISH_ALGORITHM = "schedule-view:publish:v1";

export function isUnavailable(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /unavailable|not available|ALGORITHM_UNAVAILABLE|algorithm not/i.test(text);
}

function failure(error: unknown): AlgorithmOutcome {
  const message = error instanceof Error ? error.message : String(error);
  return {
    ok: false,
    blockers: [message],
    warnings: [],
    raw: null,
    unavailable: isUnavailable(error),
  };
}

/** 非硬依赖探测：失败视为不可用，不抛出。 */
export async function probeAlgorithms(host: Host): Promise<boolean> {
  try {
    return await host.has("algorithms.invoke");
  } catch {
    return false;
  }
}

export async function probeDataQuery(host: Host): Promise<boolean> {
  try {
    return await host.has("data.query");
  } catch {
    return false;
  }
}

export async function invokeImpact(host: Host, input: PublishInput): Promise<AlgorithmOutcome> {
  try {
    const raw = await host.algorithmsInvoke(IMPACT_ALGORITHM, input);
    return interpretImpact(raw);
  } catch (error) {
    return failure(error);
  }
}

export async function invokePublish(host: Host, input: PublishInput): Promise<AlgorithmOutcome> {
  try {
    const raw = await host.algorithmsInvoke(PUBLISH_ALGORITHM, input);
    return interpretPublish(raw);
  } catch (error) {
    return failure(error);
  }
}
