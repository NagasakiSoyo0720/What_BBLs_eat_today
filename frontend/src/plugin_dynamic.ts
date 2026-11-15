// CR-01 第三方插件动态加载：Rust 侧只返回已校验的入口代码文本，
// 本模块用 blob URL + 原生 import() 执行；入口约定导出 register(ctx) 或 default。
// 入口校验与执行统一走 registry.activatePluginModule——与内置插件同一调用点（§6.4）。
// 加载失败一律收集为 {pluginId, reason}，由首页以 role="alert" 暴露。
import type { LoadablePlugin, PluginLoadables } from "./host";
import { activatePluginModule, type PluginContext } from "./registry";

export interface DynamicLoadFailure {
  pluginId: string;
  reason: string;
}

type ModuleImporter = (code: string) => Promise<unknown>;

/** 默认执行器：blob URL + 动态 import；csp=null 时 WebView 允许 blob 模块。 */
export async function importModuleFromCode(code: string): Promise<unknown> {
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    return await import(/* @vite-ignore */ url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * 加载 `plugin_loadables` 的结果。`rejected` 来自 Rust 侧校验（哈希/入口越界等），
 * 直接转为失败项，不再尝试执行。
 */
export async function loadDynamicPlugins(
  response: PluginLoadables,
  makeContext: (pluginId: string) => PluginContext,
  importer: ModuleImporter = importModuleFromCode,
): Promise<DynamicLoadFailure[]> {
  const failures: DynamicLoadFailure[] = [];
  for (const rejected of response.rejected ?? []) {
    failures.push({
      pluginId: rejected.pluginId,
      reason: rejected.error || "安装内容未通过校验",
    });
  }
  for (const plugin of (response.loadable ?? []) as LoadablePlugin[]) {
    try {
      const mod = await importer(plugin.code);
      await activatePluginModule(plugin.pluginId, mod, makeContext);
    } catch (error) {
      failures.push({
        pluginId: plugin.pluginId,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return failures;
}
