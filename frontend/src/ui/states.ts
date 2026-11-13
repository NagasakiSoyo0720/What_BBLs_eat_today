// 四态组件（§8.4 ui.*）：插件必须使用，不得自绘。
// 空态告诉用户此刻能做什么并给入口；错误三要素（§6.7）。

export interface ErrorInfo {
  what: string;
  why: string;
  action: string;
  onAction?: () => void;
}

export function renderLoading(root: HTMLElement, label = "加载中"): void {
  root.replaceChildren();
  const el = document.createElement("div");
  el.className = "state state-loading";
  el.setAttribute("role", "status");
  el.setAttribute("aria-label", label);
  for (let i = 0; i < 3; i++) {
    const bar = document.createElement("div");
    bar.className = "skeleton-bar";
    bar.style.width = i === 2 ? "60%" : "100%";
    el.appendChild(bar);
  }
  root.appendChild(el);
}

export function renderEmpty(root: HTMLElement, title: string, hint: string, actionLabel?: string, onAction?: () => void): void {
  root.replaceChildren();
  const el = document.createElement("div");
  el.className = "state state-empty";
  const h = document.createElement("p");
  h.className = "state-title";
  h.textContent = title;
  const b = document.createElement("p");
  b.className = "state-body";
  b.textContent = hint;
  el.append(h, b);
  if (actionLabel && onAction) {
    const btn = document.createElement("button");
    btn.textContent = actionLabel;
    btn.addEventListener("click", onAction);
    el.appendChild(btn);
  }
  root.appendChild(el);
}

export function renderError(root: HTMLElement, info: ErrorInfo): void {
  root.replaceChildren();
  const el = document.createElement("div");
  el.className = "state state-error";
  el.setAttribute("role", "alert");
  const h = document.createElement("p");
  h.className = "state-title";
  h.textContent = info.what;
  const b = document.createElement("p");
  b.className = "state-body";
  b.textContent = `原因：${info.why}`;
  el.append(h, b);
  if (info.onAction) {
    const btn = document.createElement("button");
    btn.textContent = info.action;
    btn.addEventListener("click", info.onAction);
    el.appendChild(btn);
  } else {
    const a = document.createElement("p");
    a.className = "state-body";
    a.textContent = `你可以：${info.action}`;
    el.appendChild(a);
  }
  root.appendChild(el);
}

export function renderForbidden(root: HTMLElement, hint: string): void {
  root.replaceChildren();
  const el = document.createElement("div");
  el.className = "state state-forbidden";
  const h = document.createElement("p");
  h.className = "state-title";
  h.textContent = "无权限";
  const b = document.createElement("p");
  b.className = "state-body";
  b.textContent = hint;
  el.append(h, b);
  root.appendChild(el);
}