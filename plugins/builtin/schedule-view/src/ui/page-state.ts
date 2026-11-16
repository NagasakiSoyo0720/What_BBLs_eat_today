// 页面状态纯函数（UI redesign 后只保留作息编辑器的脏检查）。
// 不碰 DOM / Host / 时钟；effect shell 只负责读取与写回。

/**
 * 配置页脏检查（U5.8）：切换配置前必须确认，禁止静默丢弃未保存草稿。
 * 节次按稳定序列化排序后比较，避免行序变化造成假脏。
 */
export function isConfigDraftDirty(
  draft: { name: string; slots: readonly Record<string, unknown>[] },
  saved: { name: string; slots: readonly Record<string, unknown>[] },
): boolean {
  const norm = (slots: readonly Record<string, unknown>[]): string =>
    slots.map((s) => JSON.stringify(s)).sort().join("|");
  return draft.name !== saved.name || norm(draft.slots) !== norm(saved.slots);
}
