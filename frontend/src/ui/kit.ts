// 通用组件构造器（5.1）：与 kit.css 一一对应；壳层页面与插件页面共用同一形态。
// 只做结构组装，不读业务数据，不发起请求。

import { icon, type IconName } from "./icons";

export function el(tag: string, cls = "", text = ""): HTMLElement {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

export type ButtonKind = "primary" | "secondary" | "danger" | "quiet";

export interface ButtonOptions {
  kind?: ButtonKind;
  icon?: IconName;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
}

/** 动作按钮：primary=墨底、secondary=细线、danger=明确后果、quiet=蓝字指向。 */
export function button(label: string, options: ButtonOptions = {}): HTMLButtonElement {
  const kind = options.kind ?? "secondary";
  const btn = el("button", kind === "quiet" ? "k-link" : "k-btn") as HTMLButtonElement;
  if (kind === "primary") btn.classList.add("k-btn--primary");
  if (kind === "danger") btn.classList.add("k-btn--danger");
  btn.type = "button";
  if (options.icon) btn.insertAdjacentHTML("beforeend", icon(options.icon));
  btn.append(document.createTextNode(label));
  if (options.title) btn.title = options.title;
  if (options.disabled) btn.disabled = true;
  if (options.onClick) btn.addEventListener("click", options.onClick);
  return btn;
}

/** 页面内指向：hash 路由链接，默认不做下划线。 */
export function routeLink(label: string, path: string, withArrow = true): HTMLAnchorElement {
  const a = document.createElement("a");
  a.className = "k-link";
  a.href = `#${path}`;
  a.textContent = label;
  if (withArrow) a.insertAdjacentHTML("beforeend", icon("arrow-up-right", 14));
  return a;
}

export function section(title: string | null, ...children: Array<Node | string>): HTMLElement {
  const box = el("section", "k-section");
  if (title !== null) box.appendChild(el("h2", "k-section-title", title));
  box.append(...children);
  return box;
}

export function field(label: string, control: HTMLElement, hint?: string): HTMLElement {
  const wrap = el("div", "k-field");
  const lab = el("label", "k-field-label", label) as HTMLLabelElement;
  if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement) {
    const id = control.id || `f-${Math.random().toString(36).slice(2, 8)}`;
    control.id = id;
    lab.htmlFor = id;
  }
  wrap.append(lab, control);
  if (hint) wrap.appendChild(el("p", "k-field-hint", hint));
  return wrap;
}

export function input(placeholder = "", value = ""): HTMLInputElement {
  const node = el("input", "k-input") as HTMLInputElement;
  node.placeholder = placeholder;
  node.value = value;
  return node;
}

export function textarea(placeholder = "", rows = 6): HTMLTextAreaElement {
  const node = el("textarea", "k-input") as HTMLTextAreaElement;
  node.placeholder = placeholder;
  node.rows = rows;
  return node;
}

export function table(headers: string[], rows: Array<Array<Node | string>>): HTMLTableElement {
  const t = el("table", "k-table") as HTMLTableElement;
  const thead = document.createElement("thead");
  const htr = document.createElement("tr");
  for (const h of headers) htr.appendChild(el("th", "", h));
  thead.appendChild(htr);
  const tbody = document.createElement("tbody");
  for (const row of rows) {
    const tr = document.createElement("tr");
    for (const cell of row) {
      const td = document.createElement("td");
      if (typeof cell === "string") td.textContent = cell;
      else td.appendChild(cell);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  t.append(thead, tbody);
  return t;
}

export interface NoteOptions {
  kind?: "ink" | "muted";
  title?: string;
}

/** 现场提示：现象 + 原因 + 指向；语义由文字承担，颜色不承担唯一语义。 */
export function note(body: string, options: NoteOptions = {}): HTMLElement {
  const box = el("div", options.kind === "muted" ? "k-note k-note--muted" : "k-note");
  if (options.title) box.appendChild(el("p", "k-note-title", options.title));
  box.appendChild(el("p", "k-note-body", body));
  return box;
}

export function badge(text: string, ink = false): HTMLElement {
  return el("span", ink ? "k-badge k-badge--ink" : "k-badge", text);
}

export function meta(text: string): HTMLElement {
  return el("span", "k-meta", text);
}

export function iconNode(name: IconName, size = 16): SVGSVGElement {
  const wrap = document.createElement("template");
  wrap.innerHTML = icon(name, size);
  return wrap.content.firstElementChild as SVGSVGElement;
}

/** 页面标题区：显示当前对象，不重复目录里的功能定义。 */
export function pageHead(title: string, ...meta: Array<Node | string>): HTMLElement {
  const head = el("header", "page-head");
  head.appendChild(el("h1", "", title));
  if (meta.length) {
    const line = el("div", "page-head-meta");
    line.append(...meta);
    head.appendChild(line);
  }
  return head;
}
