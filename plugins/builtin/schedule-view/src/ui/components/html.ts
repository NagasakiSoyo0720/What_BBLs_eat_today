// 组件层公共工具：纯字符串渲染（Node 可测），不碰 DOM / Host。
// 所有显示文本必须来自 RenderModel；这里只负责转义与拼接。

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function svAttrs(attrs: Record<string, string | number | undefined>): string {
  return Object.entries(attrs)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `data-sv-${k}="${esc(v)}"`)
    .join(" ");
}
