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