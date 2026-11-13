// 路由约定（§6.6：插件页与课表视图经 URL 解耦，不共享运行时状态）。
// 约定：#/plugins/discussion/s/{scheduleId}/e/{logicalEntryId}/d/{entryDate}
// 兼容短式： #/plugins/discussion/{scheduleId}/{logicalEntryId}/{entryDate}
// 本模块为纯函数：解析/生成 URL，不读写浏览器全局对象。

import type { InstanceKey } from "./types";

export interface DiscussionRoute {
  scheduleId: string | null;
  logicalEntryId: string | null;
  entryDate: string | null;
}

const ROUTE_PREFIX = "/plugins/discussion";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  // 用 UTC 日历回读校验（无时钟依赖：日期由参数给出）
  const probe = new Date(Date.UTC(y, m - 1, d));
  return (
    probe.getUTCFullYear() === y &&
    probe.getUTCMonth() === m - 1 &&
    probe.getUTCDate() === d
  );
}

/** 严格校验 YYYY-MM-DD（零填充、真实日历日）。 */
export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const y = Number(value.slice(0, 4));
  const m = Number(value.slice(5, 7));
  const d = Number(value.slice(8, 10));
  return isRealDate(y, m, d);
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function clean(v: string | undefined): string | null {
  return v && v.length > 0 ? v : null;
}

/**
 * 解析路由 rest 段（不含 "#/plugins/discussion" 前缀）。
 * 参数缺失或日期非法时对应字段为 null，由壳渲染空态（给入口）。
 */
export function parseDiscussionRoute(rest: string | null | undefined): DiscussionRoute {
  const raw = (rest ?? "").replace(/^\/+/, "");
  const segments = raw.split("/").filter((s) => s.length > 0);
  let scheduleId: string | null = null;
  let logicalEntryId: string | null = null;
  let entryDate: string | null = null;

  if (segments.length === 6 && segments[0] === "s" && segments[2] === "e" && segments[4] === "d") {
    scheduleId = clean(decode(segments[1]));
    logicalEntryId = clean(decode(segments[3]));
    entryDate = clean(decode(segments[5]));
  } else if (segments.length === 3) {
    scheduleId = clean(decode(segments[0]));
    logicalEntryId = clean(decode(segments[1]));
    entryDate = clean(decode(segments[2]));
  }

  if (entryDate !== null && !isIsoDate(entryDate)) entryDate = null;
  return { scheduleId, logicalEntryId, entryDate };
}

/** 生成插件页链接（hash 路由，不含 "#"）。 */
export function buildDiscussionRoute(instance: InstanceKey): string {
  const sid = encodeURIComponent(instance.scheduleId);
  const lid = encodeURIComponent(instance.logicalEntryId);
  const date = encodeURIComponent(instance.entryDate);
  return `${ROUTE_PREFIX}/s/${sid}/e/${lid}/d/${date}`;
}

/** 链接是否完整定位到一次发生实例。 */
export function isCompleteRoute(route: DiscussionRoute): boolean {
  return route.scheduleId !== null && route.logicalEntryId !== null && route.entryDate !== null;
}
