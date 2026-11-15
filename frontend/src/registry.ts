// 插件注册表（§6：内置与第三方同权，同一加载流程）：插件模块经 registerPlugin 自注册。
// 独立成模块避免 main ↔ plugin 循环导入。
import type { Host } from "./host";
import type { PluginSurface } from "./shadow";
import type * as States from "./ui/states";

export interface NavItem {
  label: string;
  path: string;
}

export interface PluginContext {
  host: Host;
  registerRoute(pattern: string, handler: (root: HTMLElement, params: Record<string, string>) => void | Promise<void>): void;
  registerNav(item: NavItem): void;
  createSurface(hostEl: HTMLElement): PluginSurface;
  states: typeof States;
  navigate(path: string): void;
}

export interface PluginModule {
  pluginId: string;
  register(ctx: PluginContext): void | Promise<void>;
}

/** 插件入口导出的注册函数（上下文由加载方构造）。 */
export type PluginEntryFunction = (ctx: PluginContext) => void | Promise<void>;

/** 入口缺导出时的统一说法：两条加载路径报同一句话。 */
export const MISSING_ENTRY_MESSAGE = "入口未导出 register(ctx) 或 default";

/**
 * §6：入口导出解析——register、default 函数或 default.register。
 * 内置模块（bundle）与第三方模块（Blob）共用这一套规则。
 */
export function resolvePluginEntry(mod: unknown): PluginEntryFunction | null {
  if (mod === null || (typeof mod !== "object" && typeof mod !== "function")) return null;
  const m = mod as {
    register?: unknown;
    default?: unknown;
  };
  if (typeof m.register === "function") return m.register as PluginEntryFunction;
  if (typeof m.default === "function") return m.default as PluginEntryFunction;
  if (m.default && typeof m.default === "object") {
    const nested = (m.default as { register?: unknown }).register;
    if (typeof nested === "function") return nested as PluginEntryFunction;
  }
  return null;
}

/**
 * §6/§6.4：两条加载路径（bundle / Blob）唯一的入口校验与执行点。
 * 校验失败与 register 抛错都从这里冒泡，由调用方决定收集为失败项还是中断启动。
 */
export async function activatePluginModule(
  pluginId: string,
  mod: unknown,
  makeContext: (pluginId: string) => PluginContext,
): Promise<void> {
  const register = resolvePluginEntry(mod);
  if (!register) throw new Error(MISSING_ENTRY_MESSAGE);
  await register(makeContext(pluginId));
}

export const pluginModules: PluginModule[] = [];
export const pluginNav: NavItem[] = [];

export function registerPlugin(m: PluginModule): void {
  pluginModules.push(m);
}

export function registerNav(item: NavItem): void {
  pluginNav.push(item);
}

// 前端算法提供器注册表（§8.2/§8.3）：host.algorithmsInvoke 先查本地表再落 Rust 侧。
export type AlgorithmFn = (input: unknown) => Promise<unknown> | unknown;
export const algorithms = new Map<string, AlgorithmFn>();

export function registerAlgorithm(name: string, fn: AlgorithmFn): void {
  algorithms.set(name, fn);
}

/**
 * §6/§4.6：内置插件注册前的启用判定。
 * records 为 pluginList() 结果（含各版本记录）；null 表示查询失败。
 * 规则：查询失败 → 默认启用；该 pluginId 无记录（开发模式/未 seed）→ 默认启用；
 * 有记录 → 存在 status === "enabled" 才启用。
 */
export function resolveEnabled(
  pluginId: string,
  records: ReadonlyArray<Record<string, unknown>> | null,
): boolean {
  if (records === null) return true;
  const mine = records.filter((r) => r["pluginId"] === pluginId);
  if (mine.length === 0) return true;
  return mine.some((r) => r["status"] === "enabled");
}

/**
 * §6：已禁用（本次启动未注册）的内置插件路径 → 返回 pluginId。
 * 约定插件路由为 `/plugins/{pluginId}[/...]`（§6.6 命名空间），用于 notFound 时
 * 给出"插件已禁用"而不是裸 404。
 */
export function matchDisabledPluginRoute(
  path: string,
  disabledIds: ReadonlyArray<string>,
): string | null {
  const m = /^\/plugins\/([^/]+)/.exec(path);
  const id = m?.[1];
  return id && disabledIds.includes(id) ? id : null;
}

/**
 * §8.2/§6：插件只能注册自己命名空间 `/plugins/{pluginId}[/...]` 下的路由。
 * 否则第三方插件可先于核心路由注册 `/home`、`/login`，把核心页面顶掉。
 */
export function pluginRouteAllowed(pluginId: string, pattern: string): boolean {
  const base = `/plugins/${pluginId}`;
  return pattern === base || pattern.startsWith(`${base}/`);
}
