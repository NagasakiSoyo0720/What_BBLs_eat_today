// 固定图标集（4.3）：24×24 视框、stroke 1.5、currentColor、无填充。
// 不使用 emoji、不引入外部图标库；纯装饰不得长成按钮，按钮必须同时有文字或 aria-label。

export type IconName =
  | "arrow-up-right"
  | "chevron-down"
  | "chevron-left"
  | "chevron-right"
  | "plus"
  | "minus"
  | "close"
  | "check"
  | "alert"
  | "info"
  | "user"
  | "users"
  | "clock"
  | "file"
  | "upload"
  | "refresh"
  | "lock";

const PATHS: Record<IconName, string> = {
  "arrow-up-right": '<path d="M7 17 17 7M9 7h8v8"/>',
  "chevron-down": '<path d="m6 9 6 6 6-6"/>',
  "chevron-left": '<path d="m14 6-6 6 6 6"/>',
  "chevron-right": '<path d="m10 6 6 6-6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  alert: '<path d="M12 4v10M12 19v.5"/>',
  info: '<path d="M12 11v8M12 5v.5"/>',
  user: '<path d="M6 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/><circle cx="12" cy="7" r="3"/>',
  users: '<path d="M3 20v-2a4 4 0 0 1 4-4h3a4 4 0 0 1 4 4v2"/><circle cx="8.5" cy="7" r="3"/><path d="M16 11a3 3 0 1 0 0-6M21 20v-2a4 4 0 0 0-3-3.9"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  upload: '<path d="M12 16V4M8 8l4-4 4 4"/><path d="M4 16v4h16v-4"/>',
  refresh: '<path d="M4 12a8 8 0 0 1 13.7-5.6L20 8"/><path d="M20 4v4h-4"/><path d="M20 12a8 8 0 0 1-13.7 5.6L4 16"/><path d="M4 20v-4h4"/>',
  lock: '<rect x="5" y="11" width="14" height="9"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
};

/** 生成一段内联 SVG（供字符串模板使用）；尺寸单位 px，默认 16。 */
export function icon(name: IconName, size = 16): string {
  return `<svg class="k-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true" focusable="false">${PATHS[name]}</svg>`;
}

/** DOM 版本：与 `icon()` 同一份图形定义。 */
export function iconEl(name: IconName, size = 16): SVGSVGElement {
  const wrap = document.createElement("template");
  wrap.innerHTML = icon(name, size);
  return wrap.content.firstElementChild as SVGSVGElement;
}
