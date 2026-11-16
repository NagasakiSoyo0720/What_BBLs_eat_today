// U6.4：内置与第三方插件共享同一契约口径（manifest 字段、版本区间、Host API 声明）。
// 运行时两条路径（bundle / Blob）都经 resolveEnabled + activatePluginModule + 同一 PluginContext；
// 本检查在内置侧做与动态侧安装校验等价的机械核对，并锁住唯一入口调用点（E7）。
import { join } from "node:path";
import { makeReport, read, rel, ROOT } from "./lib.mjs";

const PLUGIN_IDS = ["compare", "course-import", "discussion", "onboarding-admin", "schedule-view"];

function kernelVersions() {
  const text = read(join(ROOT, "core/src/version.rs"));
  const pick = (name) => {
    const m = new RegExp(`${name}:\\s*&str\\s*=\\s*"([^"]+)"`).exec(text);
    return m ? m[1] : null;
  };
  return { kernel: pick("KERNEL_VERSION"), devGuide: pick("DEV_GUIDE_VERSION"), pluginGuide: pick("PLUGIN_GUIDE_VERSION") };
}

function accepts(version, range) {
  if (!range) return false;
  const [maj] = version.split(".");
  if (range.endsWith(".x")) return version.startsWith(range.slice(0, -1));
  return range === version || range === `${maj}.x`;
}

export function run() {
  const issues = [];
  const { kernel, devGuide, pluginGuide } = kernelVersions();
  if (!kernel) issues.push("无法从 core/src/version.rs 读取 KERNEL_VERSION");

  for (const id of PLUGIN_IDS) {
    const path = join(ROOT, "plugins/builtin", id, "manifest.json");
    const m = JSON.parse(read(path));
    const label = rel(path);
    if (m.kind !== "plugin") issues.push(`${label}: kind 必须为 plugin`);
    if (m.pluginId !== id) issues.push(`${label}: pluginId 必须等于目录名 ${id}`);
    if (m.devGuideVersion !== devGuide) issues.push(`${label}: devGuideVersion 必须为 ${devGuide}`);
    if (m.pluginGuideVersion !== pluginGuide) issues.push(`${label}: pluginGuideVersion 必须为 ${pluginGuide}`);
    if (!accepts(kernel, m.minKernelVersion) || !accepts(kernel, m.maxKernelVersion)) {
      issues.push(`${label}: 内核 ${kernel} 不在 [${m.minKernelVersion}, ${m.maxKernelVersion}]`);
    }
    // requiresHostApi 必须是数组。允许为空：redesign 后 compare 只剩算法导出与旧路由重定向，
    // 不调用任何 Host API；动态安装侧（client/src/plugin_loader.rs）同样容忍空/缺省，
    // 「空数组」不会造成内置与第三方两条路径的口径差异。
    if (!Array.isArray(m.requiresHostApi)) {
      issues.push(`${label}: requiresHostApi 必须是数组`);
    }
    if (m.author !== "system") issues.push(`${label}: 内置插件 author 必须为 system`);
  }

  const main = read(join(ROOT, "frontend/src/main.ts"));
  if (!main.includes("resolveEnabled(")) issues.push("main.ts: 内置插件未经过 resolveEnabled 启停门");
  if (!main.includes("loadDynamicPlugins(")) issues.push("main.ts: 第三方插件未经 loadDynamicPlugins 加载");
  if (!main.includes("makePluginContext")) issues.push("main.ts: 两条加载路径必须共享 makePluginContext");

  // E7：两条路径必须落到同一入口校验/执行函数，且不得各自直连 register。
  if (!main.includes("activatePluginModule(")) {
    issues.push("main.ts: 内置插件未经 activatePluginModule 入口校验");
  }
  if (main.includes(".register(makePluginContext")) {
    issues.push("main.ts: 内置插件绕过了 activatePluginModule（直接调用 register）");
  }

  const dynamic = read(join(ROOT, "frontend/src/plugin_dynamic.ts"));
  if (!dynamic.includes("activatePluginModule(")) {
    issues.push("plugin_dynamic.ts: Blob 路径未经 activatePluginModule 入口校验");
  }
  if (dynamic.includes("pickRegister(")) {
    issues.push("plugin_dynamic.ts: 入口解析仍在本地实现，须使用 registry.resolvePluginEntry");
  }

  const registry = read(join(ROOT, "frontend/src/registry.ts"));
  for (const symbol of ["resolvePluginEntry", "activatePluginModule"]) {
    if (!registry.includes(`export function ${symbol}`) && !registry.includes(`export async function ${symbol}`)) {
      issues.push(`registry.ts: 缺少唯一的入口函数 ${symbol}`);
    }
  }

  return makeReport("plugin-parity", issues);
}
