// effect shell 的 DOM 小工具（§8.1：壳薄、无业务规则）。
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

export function button(label: string, onClick: () => void, cls = "secondary"): HTMLButtonElement {
  const b = el("button", cls, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

export function link(label: string, href: string, cls = ""): HTMLAnchorElement {
  const a = el("a", cls, label);
  a.href = href;
  return a;
}

export function field(labelText: string, control: HTMLElement): HTMLLabelElement {
  const label = el("label", "sv-field");
  label.appendChild(el("span", "", labelText));
  label.appendChild(control);
  return label;
}

export function tnum(value: string | number): HTMLSpanElement {
  return el("span", "tnum", String(value));
}

export function notice(kind: "notice" | "warn" | "danger" | "success", text: string): HTMLDivElement {
  return el("div", `sv-${kind}`, text);
}

export function warningIcon(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute(
    "d",
    "M8 1.5 15 14H1L8 1.5Zm0 4.2a.9.9 0 0 0-.9.95l.25 4.1a.65.65 0 0 0 1.3 0l.25-4.1A.9.9 0 0 0 8 5.7Zm0 6.3a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Z",
  );
  svg.appendChild(path);
  return svg;
}

export function conflictLabel(): HTMLSpanElement {
  const span = el("span", "sv-conflict");
  span.appendChild(warningIcon());
  span.appendChild(document.createTextNode("时间冲突"));
  span.setAttribute("title", "同一时段存在另一门课程");
  return span;
}

export function section(title: string): HTMLElement {
  const box = el("section", "sv-block");
  const h = el("h2", "", title);
  box.appendChild(h);
  return box;
}

export function table(headers: readonly string[]): HTMLTableElement {
  const t = el("table");
  const thead = el("thead");
  const tr = el("tr");
  for (const h of headers) tr.appendChild(el("th", "", h));
  thead.appendChild(tr);
  t.appendChild(thead);
  t.appendChild(el("tbody"));
  return t;
}

export function tbody(t: HTMLTableElement): HTMLTableSectionElement {
  return t.querySelector("tbody") as HTMLTableSectionElement;
}

export function clearChildren(node: HTMLElement): void {
  node.replaceChildren();
}
