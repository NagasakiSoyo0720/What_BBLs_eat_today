// 插件样式（§8.4）：只注入自己的 Shadow Root；只消费 tokens.css 变量；
// 无渐变装饰、无插画、无 emoji。数字统一等宽。
// redesign v4：两态（选人 / 呈现）、7 天 × N 带、单色课程块、浮层识别。

/**
 * mobile 断点族唯一来源（ADR-17 17.6）：
 * `mobile ⟺ 逻辑宽度 < 768`。样式派生只允许 `BP_MOBILE_PX - 1`（767px）。
 * redesign 后课表始终是 7 天周表，断点只影响工具栏排布与人带宽，不改变刻度。
 */
export const BP_MOBILE_PX = 768;
/** 独立的 narrow 增强断点，不属于 mobile 唯一性门禁。 */
export const BP_NARROW_MAX_PX = 520;

export const PLUGIN_CSS = `
/* 页头 */
.sv-header { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-4); border-bottom: 1px solid var(--color-border); padding-bottom: var(--space-3); margin-bottom: var(--space-4); }
.sv-header h1 { margin: 0; }

/* 工具栏：左侧学期与周次，右侧参与者摘要与面板入口 */
.sv-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sv-toolbar-gap); background: var(--sv-toolbar-bg); border-radius: var(--sv-toolbar-radius); padding-bottom: var(--space-2); margin-bottom: var(--space-2); }
.sv-toolbar-group { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); }
.sv-field { display: flex; align-items: baseline; gap: var(--space-2); font-size: var(--text-1); color: var(--color-text-muted); }
.sv-field-label { color: var(--color-text-muted); }
.sv-select, .sv-input { font: inherit; font-size: var(--text-2); color: var(--color-text); background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 0; padding: var(--space-1) var(--space-2); }
.sv-select:focus-visible, .sv-input:focus-visible { outline: var(--focus-ring); outline-offset: 0; border-color: var(--color-accent); }
.sv-week-switch { display: flex; align-items: center; gap: var(--space-1); }
.sv-week-label { font-size: var(--text-2); font-variant-numeric: tabular-nums; min-width: 64px; text-align: center; }
.sv-step { font: inherit; cursor: pointer; background: transparent; color: var(--color-text); border: 1px solid var(--color-border); border-radius: 0; padding: var(--space-1) var(--space-3); }
.sv-step:hover { border-color: var(--color-text); }
.sv-btn { font: inherit; cursor: pointer; background: transparent; color: var(--color-text); border: 1px solid var(--color-border); border-radius: 0; padding: var(--space-1) var(--space-3); }
.sv-btn:hover { border-color: var(--color-text); background: var(--color-surface-inset); }
.sv-link { font: inherit; cursor: pointer; background: none; border: none; padding: 0; color: var(--color-accent); text-decoration: none; }
.sv-link:hover { text-decoration: underline; text-underline-offset: 2px; }
.sv-summary { font-size: var(--text-1); color: var(--color-text-muted); font-variant-numeric: tabular-nums; }
.sv-term-label { color: var(--color-text); }
.sv-mode-note { margin: 0 0 var(--space-2); font-size: var(--text-1); color: var(--color-text-muted); }
.sv-step:focus-visible, .sv-btn:focus-visible, .sv-link:focus-visible, .sv-participant:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); }

/* 顺序键 */
.sv-key { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-4); font-size: var(--text-1); color: var(--color-text-muted); padding: var(--space-1) 0 var(--space-3); border-bottom: 1px solid var(--color-border); margin-bottom: var(--space-3); }
.sv-key-item { display: inline-flex; align-items: baseline; gap: var(--space-1); }
.sv-key-no { font-family: var(--font-mono); font-size: var(--text-1); color: var(--color-text-muted); min-width: 1.2em; }
.sv-key-unavailable { margin-left: var(--space-1); color: var(--color-text-muted); }

/* 网格：横轴固定 7 天，纵轴共享一个刻度。表头单独占第一行，
   刻度尺与课程区（.sv-days）共享第二行，保证 0% 与课程区顶边重合。 */
.sv-grid-scroll { overflow-y: auto; max-height: calc(100vh - 300px); min-height: 360px; }
.sv-grid-body { display: grid; grid-template-columns: 56px minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); height: max(520px, calc(100vh - 320px)); border-top: 1px solid var(--color-border); }
.sv-ruler-corner { grid-area: 1 / 1; border-right: 1px solid var(--color-border); border-bottom: 1px solid var(--color-border); }
.sv-day-heads { grid-area: 1 / 2; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); }
.sv-day-head { min-height: var(--sv-grid-header-height); display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-1); padding: var(--sv-cell-padding) var(--space-1); font-size: var(--text-1); border-bottom: 1px solid var(--color-border); border-left: 1px solid var(--color-border-subtle); }
.sv-day-head:first-child { border-left: none; }
.sv-ruler { grid-area: 2 / 1; position: relative; min-height: var(--sv-hour-height); border-right: 1px solid var(--color-border); }
.sv-tick { position: absolute; right: var(--space-1); transform: translateY(-50%); font-size: var(--text-1); color: var(--color-text-muted); font-variant-numeric: tabular-nums; line-height: 1; }
.sv-tick:first-child { transform: none; }
.sv-days { grid-area: 2 / 2; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); min-width: 0; }
.sv-day { display: flex; flex-direction: column; min-width: 0; min-height: 0; border-left: 1px solid var(--color-border-subtle); }
.sv-day:first-child { border-left: none; }
.sv-day-date { color: var(--color-text-muted); font-variant-numeric: tabular-nums; }
.sv-day-head.sv-day-today { border-bottom-color: var(--color-accent); }
.sv-bands { position: relative; flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: repeat(var(--band-count, 1), minmax(0, 1fr)); }
.sv-band { position: relative; min-width: 0; border-left: var(--sv-cell-border); border-radius: var(--sv-slot-radius); }
.sv-band:first-child { border-left: none; }
.sv-band-unavailable { display: flex; align-items: flex-start; justify-content: center; padding: var(--space-2) var(--sv-cell-padding); font-size: var(--text-1); color: var(--color-text-muted); background-image: repeating-linear-gradient(45deg, var(--color-border-subtle) 0 1px, transparent 1px 6px); }

/* 课程块：单色，几何只由时长或节次推导；文字不参与定高 */
.sv-entry { position: absolute; overflow: hidden; box-sizing: border-box; background: var(--color-accent); color: var(--color-surface); border: 1px solid var(--color-accent); border-radius: var(--sv-card-radius); padding: var(--space-1); display: flex; flex-direction: column; gap: var(--sv-card-gap); }
.sv-entry-clickable { cursor: pointer; }
.sv-entry:focus-visible { outline: 1px solid var(--color-text); outline-offset: -2px; }
.sv-entry-name { font-size: var(--text-1); font-weight: var(--weight-emph); line-height: var(--line-height-grid); overflow: hidden; text-overflow: ellipsis; }
.sv-entry-meta { font-size: var(--text-1); line-height: var(--line-height-grid); opacity: 0.9; overflow: hidden; }
[data-sv-density="compact"] .sv-entry { padding: 0; }
[data-sv-density="compact"] .sv-entry-name, [data-sv-density="compact"] .sv-entry-meta { display: none; }

/* 课程浮层：窄带与纯色块的识别手段，只读 */
.sv-tooltip { display: none; position: absolute; left: 0; top: 100%; z-index: 4; margin-top: 2px; width: max-content; max-width: 240px; padding: var(--sv-notice-padding); background: var(--color-surface); color: var(--color-text); border: 1px solid var(--color-text); border-radius: var(--sv-notice-radius); font-size: var(--text-1); line-height: var(--line-height-grid); box-shadow: var(--sv-card-shadow); }
.sv-entry:hover .sv-tooltip, .sv-entry:focus-visible .sv-tooltip { display: block; }

/* 选人面板：非模态，浮在主区右侧 */
.sv-panel { position: fixed; top: 96px; right: 24px; z-index: 20; width: 300px; max-height: 70vh; overflow-y: auto; background: var(--sv-card-bg); border: var(--sv-card-border); border-radius: var(--sv-picker-radius); box-shadow: var(--sv-card-shadow); padding: var(--sv-card-padding); }
.sv-panel-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-2); }
.sv-panel-title { font-size: var(--sv-card-title-size); font-weight: var(--weight-title); margin: 0; }
.sv-panel-hint { font-size: var(--text-1); color: var(--color-text-muted); margin: var(--space-2) 0; }
.sv-panel-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--sv-mobile-card-gap); }
.sv-panel-item { display: flex; flex-direction: column; gap: 2px; }
.sv-participant { display: flex; align-items: baseline; gap: var(--space-2); width: 100%; text-align: left; font: inherit; cursor: pointer; padding: var(--sv-list-item-padding); background: transparent; color: var(--color-text); border: 1px solid var(--color-border); border-radius: 0; }
.sv-participant:hover { border-color: var(--color-text); }
.sv-participant-selected { border-color: var(--color-accent); color: var(--color-accent); }
.sv-participant:disabled { cursor: default; opacity: 0.5; }
.sv-participant-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sv-participant-reason { font-size: var(--text-1); color: var(--color-text-muted); padding-left: var(--space-3); }

/* 通知、刻度提示与四态 */
.sv-notices { margin-bottom: var(--space-2); }
.sv-notice { margin: 0 0 var(--space-1); padding: var(--sv-notice-padding); border-left: 1px solid var(--color-text); background: var(--color-surface-inset); font-size: var(--text-1); }
.sv-notice-muted { border-left-color: var(--color-border); color: var(--color-text-muted); }
.sv-axis-note { margin: 0 0 var(--space-3); font-size: var(--text-1); color: var(--color-text-muted); }
.sv-state { border: 1px solid var(--color-border); padding: var(--space-5); }
.sv-state-title { margin: 0 0 var(--space-2); font-weight: var(--weight-title); }
.sv-state-body { margin: 0 0 var(--space-3); color: var(--color-text-muted); }
.sv-meta { font-size: var(--text-1); color: var(--color-text-muted); }

/* 窄窗：仍保留 7 天，只收紧工具栏与面板 */
@media (max-width: ${BP_MOBILE_PX - 1}px) {
  .sv-toolbar { align-items: flex-start; }
  .sv-panel { position: static; width: auto; max-height: none; margin-bottom: var(--space-3); }
  .sv-grid-body { grid-template-columns: 40px minmax(0, 1fr); }
  .sv-key { gap: var(--space-1) var(--space-2); }
  .sv-day-head { flex-direction: column; gap: 0; }
}
@media (max-width: ${BP_NARROW_MAX_PX}px) {
  .sv-summary { display: none; }
}
`;
