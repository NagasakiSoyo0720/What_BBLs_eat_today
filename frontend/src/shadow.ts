// Shadow Root 容器分配（§8.4）：每个插件页面独立 Shadow Root，
// 插件样式只作用于自己的 Shadow Tree；注入 token、四态组件与通用组件基座各一份。
import tokenCss from "./tokens.css";
import statesCss from "./states.css";
import kitCss from "./ui/kit.css";

export interface PluginSurface {
  shadow: ShadowRoot;
  root: HTMLElement;
}

const SHADOW_BASE = `
* { box-sizing: border-box; }
:host { display: block; }
.plugin-root { font-family: var(--font-stack); font-size: var(--text-2); line-height: var(--line-height); color: var(--color-text); }
.plugin-root p, .plugin-root li { max-width: var(--measure); }
.plugin-root h1 { font-size: var(--text-4); letter-spacing: var(--tracking-tight); margin: 0 0 var(--space-3); }
.plugin-root h2 { font-size: var(--text-3); font-weight: var(--weight-title); margin: var(--space-4) 0 var(--space-2); }
.plugin-root a { color: var(--blue); }
/* 未迁移插件仍在用裸 button 与 .primary/.secondary/.danger/.link；
   统一映射到 kit 形态，避免每个插件自绘一套。kit.css 就绪后新页面直接用 .k-*。 */
.plugin-root button { font: inherit; cursor: pointer; background: transparent; color: var(--ink); border: 1px solid var(--line); border-radius: 0; padding: var(--space-2) var(--space-4); }
.plugin-root button:hover { background: var(--paper); border-color: var(--ink); }
.plugin-root button.primary { background: var(--ink); color: var(--white); border-color: var(--ink); }
.plugin-root button.primary:hover { background: var(--ink); border-color: var(--blue); }
.plugin-root button.secondary { background: transparent; color: var(--ink); border: 1px solid var(--line); }
.plugin-root button.danger { color: var(--ink); border-color: var(--ink); background: transparent; }
.plugin-root button.link { background: none; border: none; padding: 0; color: var(--blue); }
.plugin-root button:disabled { opacity: 0.5; cursor: default; }
.plugin-root input, .plugin-root select, .plugin-root textarea { font: inherit; color: var(--ink); border: 1px solid var(--line); border-radius: 0; padding: var(--space-2); background: var(--white); }
.plugin-root table { border-collapse: collapse; width: 100%; }
.plugin-root th, .plugin-root td { border-bottom: 1px solid var(--line); padding: var(--space-2) var(--space-3); text-align: left; }
.plugin-root th { font-size: var(--text-1); color: var(--ink-muted); font-weight: var(--weight-emph); }
.plugin-root button:focus-visible, .plugin-root a:focus-visible, .plugin-root input:focus-visible, .plugin-root select:focus-visible, .plugin-root textarea:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); }
`;

export function createPluginSurface(hostEl: HTMLElement, pluginId: string): PluginSurface {
  const wrapper = document.createElement("section");
  wrapper.className = "plugin-surface";
  wrapper.dataset.pluginId = pluginId;
  hostEl.appendChild(wrapper);
  const shadow = wrapper.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = [tokenCss, statesCss, kitCss, SHADOW_BASE].join("\n");
  shadow.appendChild(style);
  const root = document.createElement("div");
  root.className = "plugin-root";
  shadow.appendChild(root);
  return { shadow, root };
}
