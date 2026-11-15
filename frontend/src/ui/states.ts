// 四态组件（§8.4 ui.*）：插件必须使用，不得自绘。
// 空态告诉用户此刻能做什么并给入口；错误三要素（§6.7）。
// V3.2（ADR-17 17.5）：显式命名 slot —— 渲染任一状态只写 status 槽，
// 不得隐式清空同容器内的 notice / body。

export interface ErrorInfo {
  what: string;
  why: string;
  action: string;
  onAction?: () => void;
}

/** 显式命名槽：status / notice / body 各自独立挂载点。 */
export interface StateSlots {
  status: HTMLElement;
  notice: HTMLElement;
  body: HTMLElement;
}

export type StateTarget = HTMLElement | StateSlots;

export function isStateSlots(target: StateTarget): target is StateSlots {
  return (
    typeof target === "object" &&
    target !== null &&
    "status" in target &&
    "notice" in target &&
    "body" in target
  );
}

/** 纯决策：四态渲染应该写哪个槽；旧式单容器返回 null（= 该容器自身）。 */
export function slotForState(target: StateTarget): "status" | null {
  return isStateSlots(target) ? "status" : null;
}

/** 在容器里建立三个命名槽；迁移期页面可继续传单容器，行为不变。 */
export function createStateSlots(container: HTMLElement): StateSlots {
  const make = (name: string): HTMLElement => {
    const el = document.createElement("div");
    el.dataset.svSlot = name;
    container.appendChild(el);
    return el;
  };
  return { status: make("status"), notice: make("notice"), body: make("body") };
}

function statusRoot(target: StateTarget): HTMLElement {
  return isStateSlots(target) ? target.status : target;
}

export function renderLoading(target: StateTarget, label = "加载中"): void {
  const root = statusRoot(target);
  root.replaceChildren();
  const el = document.createElement("div");
  el.className = "state state-loading";
  el.setAttribute("role", "status");
  el.setAttribute("aria-label", label);
  for (let i = 0; i < 3; i += 1) {
    const bar = document.createElement("div");
    bar.className = "skeleton-bar";
    bar.style.width = i === 2 ? "60%" : "100%";
    el.appendChild(bar);
  }
  root.appendChild(el);
}

export function renderEmpty(target: StateTarget, title: string, hint: string, actionLabel?: string, onAction?: () => void): void {
  const root = statusRoot(target);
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

export function renderError(target: StateTarget, info: ErrorInfo): void {
  const root = statusRoot(target);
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

export function renderForbidden(target: StateTarget, hint: string): void {
  const root = statusRoot(target);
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