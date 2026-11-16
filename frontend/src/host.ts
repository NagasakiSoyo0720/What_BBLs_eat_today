// 主机 API 桥（§4.6/§8.3/ADR-13）：前端一切服务器通信经 Tauri command 进入 Rust，
// webview 不直接 fetch 服务器。插件只能经本桥访问数据。
// 浏览器开发模式（无 Tauri）提供内存回退，仅用于骨架调试，不触网。

import { algorithms } from "./registry";

export interface SyncStatus {
  status: string;
  lastSyncAt: string | null;
  cursor: number;
}

export interface Capabilities {
  canAutostart: boolean;
  canServerMode: boolean;
  canFilePicker: boolean;
  canCustomDataDir: boolean;
  hostApi: string[];
}

export interface WriteResult {
  status: number;
  body: unknown;
}

/** CR-01：Rust 侧校验通过的第三方插件入口。 */
export interface LoadablePlugin {
  pluginId: string;
  version: string;
  entry: string;
  code: string;
}

export interface RejectedPlugin {
  pluginId: string;
  version: string;
  error: string;
}

export interface PluginLoadables {
  loadable: LoadablePlugin[];
  rejected: RejectedPlugin[];
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

interface TauriGlobal {
  core: { invoke: Invoke };
  event: {
    listen: (name: string, cb: (e: { payload: unknown }) => void) => Promise<() => void>;
  };
}

declare global {
  interface Window {
    __TAURI__?: TauriGlobal;
  }
}

function tauri(): TauriGlobal | null {
  return window.__TAURI__ ?? null;
}

export function inTauri(): boolean {
  return tauri() !== null;
}

async function invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  const t = tauri();
  if (!t) throw new Error("HOST_UNAVAILABLE: not running inside Tauri");
  return t.core.invoke(cmd, args);
}

// 浏览器开发回退：内存数据，仅骨架调试
const devStore = new Map<string, unknown>();
let devUser: unknown = null;

export const host = {
  async dataQuery(entity: string, filter: Record<string, unknown> = {}): Promise<unknown[]> {
    if (!inTauri()) return [];
    return (await invoke("data_query", { entity, filter })) as unknown[];
  },

  async dataWrite(method: string, path: string, body: unknown): Promise<WriteResult> {
    if (!inTauri()) return { status: 200, body: null };
    return (await invoke("data_write", { method, path, body })) as WriteResult;
  },

  async dataStoreSet(pluginId: string, key: string, value: unknown): Promise<void> {
    if (!inTauri()) {
      devStore.set(`${pluginId}:${key}`, value);
      return;
    }
    await invoke("data_store_set", { pluginId, key, value });
  },

  async dataStoreGet(pluginId: string, key: string): Promise<unknown | null> {
    if (!inTauri()) return devStore.get(`${pluginId}:${key}`) ?? null;
    return (await invoke("data_store_get", { pluginId, key })) as unknown | null;
  },

  /** 用系统默认浏览器打开外部地址（仅 http/https；用于打开教务系统）。 */
  async openExternal(url: string): Promise<void> {
    if (!inTauri()) {
      window.open(url, "_blank", "noopener");
      return;
    }
    await invoke("open_external_url", { url });
  },

  /** 下载目录里最近的课表候选文件（按修改时间倒序）。 */
  async recentImportFiles(limit = 20): Promise<RecentImportFile[]> {
    if (!inTauri()) return [];
    return (await invoke("recent_import_files", { limit })) as RecentImportFile[];
  },

  /** 读回下载目录内一个课表文件的字节（内核侧校验根目录与白名单）。 */
  async readImportFile(path: string): Promise<{ name: string; bytes: number[] }> {
    if (!inTauri()) throw new Error("仅桌面端支持从下载目录读回文件");
    return (await invoke("read_import_file", { path })) as { name: string; bytes: number[] };
  },

  /** 启动带调试端口的独立浏览器（Edge/Chrome）打开教务入口。 */
  async eduBrowserOpen(
    url: string,
  ): Promise<{
    port: number;
    browser: string;
    reused?: boolean;
    elapsedMs?: number;
    probeMs?: number;
    launchMs?: number;
  }> {
    if (!inTauri()) throw new Error("仅桌面端支持内置浏览器");
    return (await invoke("edu_browser_open", { url })) as {
      port: number;
      browser: string;
      reused?: boolean;
      elapsedMs?: number;
      probeMs?: number;
      launchMs?: number;
    };
  },

  /**
   * 抓取内置浏览器当前页面的整页快照。
   *
   * `content` 仍是最像课表的表格 HTML（没有表格时退化为整页文本）；
   * `pageText`/`heads` 是扩面后新增的：学期、学号、班级常在这些位置，只靠表格会丢。
   */
  async eduBrowserCapture(): Promise<{
    kind: string;
    content: string;
    pageText?: string;
    heads?: string[];
    form?: Array<{ name?: string; id?: string; text?: string }>;
    pageUrl?: string;
    pageTitle?: string;
    elapsedMs?: number;
  }> {
    if (!inTauri()) throw new Error("仅桌面端支持内置浏览器");
    return (await invoke("edu_browser_capture")) as {
      kind: string;
      content: string;
      pageText?: string;
      heads?: string[];
      form?: Array<{ name?: string; id?: string; text?: string }>;
      pageUrl?: string;
      pageTitle?: string;
      elapsedMs?: number;
    };
  },

  /** 内置浏览器当前指向的页面。 */
  async eduBrowserStatus(): Promise<EduBrowserStatus> {
    if (!inTauri()) return { running: false };
    return (await invoke("edu_browser_status")) as EduBrowserStatus;
  },

  async syncStatus(): Promise<SyncStatus> {
    if (!inTauri()) return { status: "Disconnected", lastSyncAt: null, cursor: 0 };
    return (await invoke("sync_status")) as SyncStatus;
  },

  /**
   * §4.6/§8.3（V3.2）：返回 `Promise<Unsubscribe>`，实现桥接 Tauri listen 的异步退订函数；
   * 浏览器开发模式返回 noop。调用方必须在 dispose 时调用，禁止 void 丢弃。
   */
  async onSync(cb: (entities: string[]) => void): Promise<Unsubscribe> {
    const t = tauri();
    if (!t) return () => {};
    const unsub = await t.event.listen("sync://changes", (e) => cb(e.payload as string[]));
    return typeof unsub === "function" ? unsub : () => {};
  },

  async sessionLogin(username: string, password: string): Promise<unknown> {
    if (!inTauri()) {
      // 浏览器开发模式：给一个带 id 的假会话，页面按正常登录态渲染。
      devUser = { id: `dev-${username}`, username, display_name: username, role: "admin" };
      return devUser;
    }
    return invoke("session_login", { username, password });
  },

  async sessionLogout(): Promise<void> {
    if (!inTauri()) {
      devUser = null;
      return;
    }
    await invoke("session_logout");
  },

  async sessionCurrent(): Promise<unknown | null> {
    if (!inTauri()) return devUser;
    return (await invoke("session_current")) as unknown | null;
  },

  async platformCapabilities(): Promise<Capabilities> {
    if (!inTauri()) {
      return {
        canAutostart: false,
        canServerMode: false,
        canFilePicker: false,
        canCustomDataDir: false,
        hostApi: [],
      };
    }
    return (await invoke("platform_capabilities")) as Capabilities;
  },

  async algorithmsInvoke(name: string, input: unknown): Promise<unknown> {
    const local = algorithms.get(name);
    if (local) return local(input);
    if (!inTauri()) throw new Error(`ALGORITHM_UNAVAILABLE: ${name}`);
    return invoke("algorithms_invoke", { name, input });
  },

  async dataGet(path: string): Promise<WriteResult> {
    if (!inTauri()) return { status: 200, body: null };
    return (await invoke("data_get", { path })) as WriteResult;
  },

  async pluginList(): Promise<unknown[]> {
    if (!inTauri()) return [];
    return (await invoke("plugin_list")) as unknown[];
  },

  /** CR-01：取启用中的第三方插件代码与被拒清单（浏览器开发模式无插件）。 */
  async pluginLoadables(): Promise<PluginLoadables> {
    if (!inTauri()) return { loadable: [], rejected: [] };
    return (await invoke("plugin_loadables")) as PluginLoadables;
  },

  /** §4.6/§6.1：插件生命周期管理，作用仅限本机。 */
  async pluginEnable(pluginId: string, version: string): Promise<void> {
    if (!inTauri()) return;
    await invoke("plugin_enable", { pluginId, version });
  },

  async pluginDisable(pluginId: string, version: string): Promise<void> {
    if (!inTauri()) return;
    await invoke("plugin_disable", { pluginId, version });
  },

  async pluginDeleteVersion(pluginId: string, version: string): Promise<void> {
    if (!inTauri()) return;
    await invoke("plugin_delete_version", { pluginId, version });
  },

  async pluginUninstall(pluginId: string): Promise<void> {
    if (!inTauri()) return;
    await invoke("plugin_uninstall", { pluginId });
  },

  async configGet(): Promise<{ serverUrl: string; certFingerprint: string; dataDir: string }> {
    if (!inTauri()) return { serverUrl: "", certFingerprint: "", dataDir: "" };
    return (await invoke("config_get")) as {
      serverUrl: string;
      certFingerprint: string;
      dataDir: string;
    };
  },

  async configSet(
    serverUrl: string,
    certFingerprint: string,
    fingerprintConfirmed: boolean,
  ): Promise<import("./errors").ConfigProbe> {
    if (!inTauri()) return { ok: true, stage: "unknown", message: "dev mode" };
    return (await invoke("config_set", {
      serverUrl,
      certFingerprint,
      fingerprintConfirmed,
    })) as import("./errors").ConfigProbe;
  },

  /** A-2：只探测不保存（保存前先握手）。 */
  async configProbe(serverUrl: string, certFingerprint: string): Promise<import("./errors").ConfigProbe> {
    if (!inTauri()) return { ok: true, stage: "unknown", message: "dev mode" };
    return (await invoke("config_probe", { serverUrl, certFingerprint })) as import("./errors").ConfigProbe;
  },

  /** A-4：显式重新同步（清空本地镜像后全量重拉）。 */
  async syncResync(): Promise<{ applied: number; cursor: number; entities: string[] }> {
    if (!inTauri()) return { applied: 0, cursor: 0, entities: [] };
    return (await invoke("sync_resync")) as { applied: number; cursor: number; entities: string[] };
  },

  async dataDirMigrate(newDir: string): Promise<void> {
    if (!inTauri()) return;
    await invoke("data_dir_migrate", { newDir });
  },

  async pluginInstall(filename: string, bytes: Uint8Array): Promise<unknown> {
    if (!inTauri()) throw new Error("HOST_UNAVAILABLE: not running inside Tauri");
    return invoke("plugin_install_package", { filename, bytes: Array.from(bytes) });
  },

  async appRestart(): Promise<void> {
    if (!inTauri()) return;
    await invoke("app_restart");
  },

  // §8.3：非硬依赖能力调用前必须探测，缺失优雅降级
  async has(group: string): Promise<boolean> {
    const caps = await this.platformCapabilities();
    return caps.hostApi.includes(group);
  },
};

export type Host = typeof host;

/** §4.6：退订函数；dispose 时必须调用。 */
export type Unsubscribe = () => void;

/** 下载目录里的课表候选文件（内核扫描结果）。 */
export interface RecentImportFile {
  name: string;
  path: string;
  modifiedMs: number;
  size: number;
}

/** 内置浏览器的运行状态。 */
export interface EduBrowserStatus {
  running: boolean;
  port?: number;
  pageUrl?: string | null;
  pageTitle?: string | null;
}
