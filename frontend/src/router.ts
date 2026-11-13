// hash 路由（§8.2）：插件路由只能注册 #/plugins/{pluginId}/... 下的路径；
// pluginId 为 slug（小写字母/数字/中划线）。核心路由：#/login #/home #/settings #/admin。

export type RouteParams = Record<string, string>;
export type RouteHandler = (root: HTMLElement, params: RouteParams) => void | Promise<void>;

interface Route {
  pattern: string;
  handler: RouteHandler;
}

const routes: Route[] = [];
let currentRoot: HTMLElement | null = null;
let notFound: RouteHandler = (_root, _p) => {};

/** CR-09：路由异步失败时的统一错误渲染（由壳注入四态组件）。 */
export type RouteErrorHandler = (root: HTMLElement, error: unknown, retry: () => void) => void;
let onRouteError: RouteErrorHandler = (root, error) => {
  root.replaceChildren();
  const p = document.createElement("p");
  p.setAttribute("role", "alert");
  p.textContent = `页面加载失败：${error instanceof Error ? error.message : String(error)}`;
  root.appendChild(p);
};

export function setRouteErrorHandler(handler: RouteErrorHandler): void {
  onRouteError = handler;
}

const PLUGIN_ROUTE = /^\/plugins\/([a-z0-9-]+)(\/.*)?$/;
const SLUG = /^[a-z0-9-]+$/;

export function registerRoute(pattern: string, handler: RouteHandler): void {
  if (pattern.startsWith("/plugins/")) {
    const m = PLUGIN_ROUTE.exec(pattern);
    if (!m || !SLUG.test(m[1])) {
      throw new Error(`plugin route must be /plugins/{slug}/...: ${pattern}`);
    }
  }
  routes.push({ pattern, handler });
}

export function setNotFound(handler: RouteHandler): void {
  notFound = handler;
}

export function navigate(path: string): void {
  window.location.hash = `#${path}`;
}

export function currentPath(): string {
  const h = window.location.hash.replace(/^#/, "");
  return h === "" ? "/home" : h;
}

function match(path: string): { handler: RouteHandler; params: RouteParams } | null {
  for (const r of routes) {
    if (r.pattern === path) return { handler: r.handler, params: {} };
    // 前缀匹配：/plugins/{id} 前缀路由承接其下子路径
    if (r.pattern.endsWith("/*") && path.startsWith(r.pattern.slice(0, -1))) {
      return { handler: r.handler, params: { rest: path.slice(r.pattern.length - 1) } };
    }
    const pm = PLUGIN_ROUTE.exec(r.pattern);
    const cm = PLUGIN_ROUTE.exec(path);
    if (pm && cm && pm[1] === cm[1] && r.pattern === `/plugins/${pm[1]}`) {
      return { handler: r.handler, params: { rest: cm[2] ?? "/" } };
    }
  }
  return null;
}

export function startRouter(root: HTMLElement): void {
  currentRoot = root;
  let renderToken = 0;
  const render = (path: string) => {
    const token = ++renderToken;
    // 每次渲染用独立容器：迟到的旧 handler 只能写进已脱离文档的节点。
    const view = document.createElement("div");
    view.className = "route-view";
    root.replaceChildren(view);
    const m = match(path);
    const retry = () => {
      if (renderToken === token) render(path);
    };
    Promise.resolve()
      .then(() => (m ? m.handler(view, m.params) : notFound(view, {})))
      .catch((error) => {
        if (renderToken !== token) return;
        view.replaceChildren();
        onRouteError(view, error, retry);
      });
  };
  window.addEventListener("hashchange", () => render(currentPath()));
  render(currentPath());
}

export function pluginIdOf(path: string): string | null {
  const m = PLUGIN_ROUTE.exec(path);
  return m ? m[1] : null;
}