// Shadow Root 容器分配（§8.4）：每个插件页面独立 Shadow Root，
// 插件样式只作用于自己的 Shadow Tree；只注入 token 与四态组件样式。
import tokenCss from "./tokens.css";
import statesCss from "./states.css";

export interface PluginSurface {
  shadow: ShadowRoot;
  root: HTMLElement;
}

const SHADOW_BASE = `
* { box-sizing: border-box; }
:host { display: block; }
.plugin-root { font-family: var(--font-stack); font-size: var(--text-2); line-height: var(--line-height); color: var(--color-text); }
.plugin-root p, .plugin-root li { max-width: var(--measure); }
.plugin-root h1 { font-size: var(--text-4); margin: 0 0 var(--space-3); }
.plugin-root h2 { font-size: var(--text-3); margin: var(--space-4) 0 var(--space-2); }
.plugin-root button { font: inherit; cursor: pointer; background: var(--color-accent); color: var(--color-accent-contrast); border: none; border-radius: var(--radius-1); padding: var(--space-2) var(--space-4); }
.plugin-root button.secondary { background: var(--color-surface); color: var(--color-text); border: 1px solid var(--color-border); }
.plugin-root input, .plugin-root select, .plugin-root textarea { font: inherit; color: var(--color-text); border: 1px solid var(--color-border); border-radius: var(--radius-1); padding: var(--space-2); background: var(--color-surface); }
.plugin-root table { border-collapse: collapse; width: 100%; }
.plugin-root th, .plugin-root td { border: 1px solid var(--color-border); padding: var(--space-2) var(--space-3); text-align: left; }
`;

export function createPluginSurface(hostEl: HTMLElement, pluginId: string): PluginSurface {
  const wrapper = document.createElement("section");
  wrapper.className = "plugin-surface";
  wrapper.dataset.pluginId = pluginId;
  hostEl.appendChild(wrapper);
  const shadow = wrapper.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = tokenCss + "\n" + statesCss + "\n" + SHADOW_BASE;
  shadow.appendChild(style);
  const root = document.createElement("div");
  root.className = "plugin-root";
  shadow.appendChild(root);
  return { shadow, root };
}