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
.plugin-root h1 { font-size: var(--text-4); letter-spacing: var(--tracking-tight); margin: 0 0 var(--space-3); }
.plugin-root h2 { font-size: var(--text-2); font-weight: var(--weight-title); margin: var(--space-4) 0 var(--space-2); }
/* 按钮层级（需求 2）：默认=次级描边，一屏只留一个 .primary；破坏性动作另加 .danger。 */
.plugin-root button { font: inherit; cursor: pointer; background: transparent; color: var(--color-text); border: 1px solid var(--color-text); border-radius: var(--radius-1); padding: var(--space-2) var(--space-4); transition: background-color .12s ease, border-color .12s ease, color .12s ease; }
.plugin-root button:hover { background: var(--color-surface-inset); }
.plugin-root button:active { background: var(--color-surface-inset); }
.plugin-root button.primary { background: var(--color-accent); color: var(--color-accent-contrast); border-color: var(--color-accent); }
.plugin-root button.primary:hover { background: var(--color-accent-hover); border-color: var(--color-accent-hover); }
.plugin-root button.primary:active { background: var(--color-accent-pressed); border-color: var(--color-accent-pressed); }
.plugin-root button.secondary { background: transparent; color: var(--color-text); border: 1px solid var(--color-border); }
.plugin-root button.danger { color: var(--color-danger); border-color: var(--color-danger-border); background: var(--color-danger-bg); }
.plugin-root button.danger:hover { border-color: var(--color-danger); }
.plugin-root button.link { background: none; border: none; padding: 0; color: var(--color-accent); }
.plugin-root button:disabled { opacity: 0.5; cursor: default; }
.plugin-root button:focus-visible, .plugin-root a:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); }
.plugin-root input, .plugin-root select, .plugin-root textarea { font: inherit; color: var(--color-text); border: 1px solid var(--color-border); border-radius: var(--radius-1); padding: var(--space-2); background: var(--color-surface); }
.plugin-root input:focus-visible, .plugin-root select:focus-visible, .plugin-root textarea:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); }
.plugin-root table { border-collapse: collapse; width: 100%; }
.plugin-root th, .plugin-root td { border-bottom: 1px solid var(--color-border); padding: var(--space-2) var(--space-3); text-align: left; }
.plugin-root th { font-family: var(--font-mono); font-size: var(--text-1); text-transform: uppercase; letter-spacing: var(--tracking-label); color: var(--color-text-muted); font-weight: var(--weight-body); }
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