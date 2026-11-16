// 全局状态带（3.2）：位于主区底部，仅覆盖主区宽度，不进入插件 Shadow Root。
// 结构由壳层负责：内容滚动区 + 固定状态带；本模块只取数、格式化与订阅。

import type { Host, SyncStatus, Unsubscribe } from "../host";

const STATUS_TEXT: Record<string, string> = {
  Connected: "已连接",
  Disconnected: "未连接",
  SchemaMismatch: "版本不兼容",
};

/** 纯函数：把同步状态拼成一行如实文案；不编造时间，不隐藏游标。 */
export function formatStatus(status: SyncStatus | null): string {
  if (!status) return "同步状态不可用 · 尚无同步记录";
  const when = status.lastSyncAt ? `最近同步成功 ${status.lastSyncAt}` : "尚无同步记录";
  const connection = STATUS_TEXT[status.status] ?? `连接状态未知（${status.status}）`;
  return `${when} · 数据截止游标 ${status.cursor} · ${connection}`;
}

export class StatusBand {
  readonly el: HTMLElement;
  private unsub: Unsubscribe | null = null;
  private disposed = false;

  constructor(private readonly host: Host) {
    const band = document.createElement("div");
    band.className = "status-band";
    band.setAttribute("role", "status");
    band.setAttribute("aria-live", "polite");
    band.textContent = "正在读取同步状态";
    this.el = band;
  }

  /** 首次取数并订阅同步事件；重复调用不会叠加订阅。 */
  async mount(): Promise<void> {
    await this.refresh();
    if (this.unsub || this.disposed) return;
    this.unsub = await this.host.onSync(() => {
      void this.refresh();
    });
  }

  async refresh(): Promise<void> {
    if (this.disposed) return;
    const status = await this.host.syncStatus().catch(() => null);
    if (this.disposed) return;
    this.el.textContent = formatStatus(status);
  }

  dispose(): void {
    this.disposed = true;
    this.unsub?.();
    this.unsub = null;
  }
}
