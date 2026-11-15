// 插件样式（§8.4）：只注入自己的 Shadow Root；只消费 tokens.css 变量；
// 无渐变、无装饰插画、无 emoji。数字统一 .tnum。
// v2（2026-11-16 WBET 改版）：类名与 components/** 实际产出对齐（旧规则里的 .sv-day/.sv-ruler
// 等已不存在），并补上工具栏层级、周表横线、通知分级、移动卡与选择器样式。

/**
 * mobile 断点族唯一来源（ADR-17 17.6）：
 * `mobile ⟺ 逻辑宽度 < 768`。样式派生只允许 `BP_MOBILE_PX - 1`（767px）。
 */
export const BP_MOBILE_PX = 768;
/** 独立的 narrow 增强断点，不属于 mobile 唯一性门禁。 */
export const BP_NARROW_MAX_PX = 520;

export const PLUGIN_CSS = `
/* 页头与页签 */
.sv-header { display: flex; align-items: flex-end; justify-content: space-between; gap: var(--space-4); border-bottom: 1px solid var(--color-border); margin-bottom: var(--space-3); flex-wrap: wrap; }
.sv-header h1 { margin: 0 0 var(--space-2); letter-spacing: var(--tracking-tight); }
.sv-tabs { display: flex; gap: var(--space-1); margin-bottom: -1px; }
.sv-tab { padding: var(--space-2) var(--space-3); color: var(--color-text-muted); text-decoration: none; border-bottom: 2px solid transparent; font-size: var(--text-2); }
.sv-tab:hover { color: var(--color-text); }
.sv-tab[aria-current="page"] { color: var(--color-text); border-bottom-color: var(--color-accent); font-weight: var(--weight-emph); }
.sv-tab:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); }

/* 工具栏：周切换是主操作组，其余进 ⋯ 菜单与分段控件（需求 2） */
.sv-toolbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--sv-toolbar-gap); background: var(--sv-toolbar-bg); border-radius: var(--sv-toolbar-radius); padding-bottom: var(--space-2); border-bottom: 1px solid var(--color-border); margin-bottom: var(--space-3); }
.sv-weeknav { gap: var(--space-2); }
.sv-week-label { font-family: var(--font-mono); font-size: var(--text-2); min-width: 132px; text-align: center; }
.sv-toolbar-side { display: flex; align-items: center; gap: var(--space-2); }
.sv-segmented { display: inline-flex; border: 1px solid var(--color-border); border-radius: var(--radius-1); overflow: hidden; background: var(--color-surface); }
.sv-segmented .sv-seg { border: none; border-right: 1px solid var(--color-border); border-radius: 0; background: transparent; color: var(--color-text-muted); padding: var(--space-1) var(--space-3); font-size: var(--text-2); }
.sv-segmented .sv-seg:last-child { border-right: none; }
.sv-segmented .sv-seg:hover { background: var(--color-surface-inset); color: var(--color-text); }
.sv-segmented .sv-seg[aria-pressed="true"] { background: var(--color-text); color: var(--color-surface); }
.sv-overflow { position: relative; }
.sv-overflow-summary { list-style: none; cursor: pointer; padding: var(--space-1) var(--space-3); border: 1px solid var(--color-text); border-radius: var(--radius-1); line-height: 1.5; }
.sv-overflow-summary::-webkit-details-marker { display: none; }
.sv-overflow-summary:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); }
.sv-overflow-menu { position: absolute; right: 0; top: calc(100% + var(--space-1)); z-index: 20; min-width: 176px; display: flex; flex-direction: column; gap: 2px; padding: var(--space-1); background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--sv-picker-radius); box-shadow: var(--shadow-overlay); }
.sv-menu-item { text-align: left; border: none; border-radius: var(--radius-1); background: transparent; color: var(--color-text); padding: var(--space-2) var(--space-3); font-size: var(--text-2); }
.sv-menu-item:hover { background: var(--color-surface-inset); }

.sv-field { display: flex; flex-direction: column; gap: 2px; font-size: var(--text-1); color: var(--color-text-muted); }
.sv-field input, .sv-field select { padding: var(--space-1) var(--space-2); font-size: var(--text-2); min-width: 0; }
.sv-field input[type="text"], .sv-field input[type="search"] { min-width: 160px; }
.sv-actions { display: flex; gap: var(--space-2); align-items: center; flex-wrap: wrap; }
.sv-actions button { padding: var(--space-1) var(--space-3); }
.sv-meta { color: var(--color-text-muted); font-size: var(--text-1); font-family: var(--font-mono); margin: 0 0 var(--space-2); }
.sv-strong { font-weight: var(--weight-emph); }
.sv-sep { color: var(--color-border); }
.sv-badge { display: inline-block; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-1); font-size: var(--text-1); color: var(--color-text-muted); font-family: var(--font-mono); }
.sv-badge.warn { color: var(--color-warning); border-color: var(--color-warning); background: var(--color-warning-bg); }
.sv-hint { font-size: var(--text-1); color: var(--color-text-muted); }
.sv-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

/* 周表：表头 7 列 + 左侧时间轴；课程卡按分钟几何绝对定位在列内 */
.sv-week-wrap { border: 1px solid var(--color-border); border-radius: var(--sv-card-radius); background: var(--color-surface); overflow: auto; max-height: 72vh; }
.sv-week-head { display: grid; grid-template-columns: 52px repeat(7, minmax(104px, 1fr)); position: sticky; top: 0; z-index: 3; min-height: var(--sv-grid-header-height); background: var(--color-surface); border-bottom: 1px solid var(--color-border); }
.sv-week-head > div { padding: var(--space-2); font-size: var(--text-1); color: var(--color-text-muted); text-align: center; border-left: 1px solid var(--color-border-subtle); }
.sv-week-head > div:first-child { border-left: none; }
.sv-week-head-cell .sv-meta { display: block; font-size: var(--text-1); }
.sv-week-body { display: grid; grid-template-columns: 52px minmax(0, 1fr); position: relative; --sv-hour: var(--sv-hour-height); }
.sv-week-ruler { position: relative; border-right: 1px solid var(--color-border-subtle); }
.sv-ruler-tick { position: absolute; right: var(--space-1); transform: translateY(-50%); font-size: var(--text-1); color: var(--color-text-muted); white-space: nowrap; }
.sv-ruler-tick:first-child { transform: none; }
.sv-week-cols { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); position: relative; }
.sv-week-col { position: relative; border-left: 1px solid var(--color-border-subtle); }
.sv-week-col:first-of-type { border-left: none; }
.sv-week-lines { position: absolute; inset: 0; pointer-events: none; }
.sv-grid-line { position: absolute; left: 0; right: 0; border-top: 1px solid var(--color-border-subtle); }

/* 课程卡 */
.sv-entry { position: absolute; left: 0; right: 0; overflow: hidden; text-align: left; font-size: var(--text-1); line-height: var(--line-height-grid); color: var(--color-text); border-radius: var(--sv-card-radius); padding: var(--sv-card-padding); background: var(--sv-card-bg); border: var(--sv-card-border); border-left: 3px solid var(--color-accent); box-shadow: var(--sv-card-shadow); display: flex; flex-direction: column; gap: var(--sv-card-gap); }
.sv-entry-body { position: relative; z-index: 1; }
.sv-entry-title { font-size: var(--sv-card-title-size); font-weight: var(--weight-emph); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sv-entry-segments { display: flex; flex-wrap: wrap; gap: 0 var(--space-1); color: var(--color-text-muted); overflow: hidden; }
.sv-seg { white-space: nowrap; }
.sv-seg + .sv-seg::before { content: "·"; margin-right: var(--space-1); color: var(--color-border); }
.sv-entry-clickable, .sv-entry { cursor: pointer; }
.sv-entry:hover, .sv-entry-clickable:hover { background: var(--color-accent-bg); border-color: var(--color-accent); box-shadow: var(--shadow-overlay); }
.sv-entry:focus-visible, .sv-entry-clickable:focus-visible { outline: var(--focus-ring); outline-offset: 1px; }
.sv-hit { position: absolute; outline: 2px solid transparent; outline-offset: 0; }
.sv-hit:hover, .sv-hit:focus-within { outline-color: var(--color-accent); z-index: 2; }
.sv-link-button { background: none; border: none; padding: 0; color: var(--color-accent); cursor: pointer; font: inherit; text-align: left; }
.sv-link-button:hover { text-decoration: underline; }
.sv-link-button:disabled { color: var(--color-text-muted); cursor: default; }
.sv-conflict { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-danger); font-size: var(--text-1); font-weight: var(--weight-emph); white-space: nowrap; }
.sv-conflict svg { flex: none; }
.sv-legend { display: flex; gap: var(--space-3); align-items: center; flex-wrap: wrap; margin-top: var(--space-2); }

/* 节次表 */
.sv-slot-wrap { border: 1px solid var(--color-border); border-radius: var(--sv-card-radius); background: var(--color-surface); overflow: auto; max-height: 72vh; }
.sv-slot-table { border-collapse: collapse; width: 100%; font-size: var(--text-1); }
.sv-slot-table th, .sv-slot-table td { border: var(--sv-cell-border); padding: var(--sv-cell-padding); vertical-align: top; }
.sv-slot-table thead th { position: sticky; top: 0; z-index: 2; background: var(--color-surface); color: var(--color-text-muted); font-weight: var(--weight-body); text-align: center; }
.sv-slot-no { width: 64px; white-space: nowrap; color: var(--color-text-muted); font-weight: var(--weight-body); text-align: center; background: var(--color-surface-inset); }
.sv-slot-empty { background: var(--color-surface); }
.sv-slot-course { display: block; width: 100%; margin-bottom: 2px; padding: var(--space-1) var(--space-2); text-align: left; font: inherit; color: var(--color-text); background: var(--color-accent-bg); border: 1px solid var(--color-accent-border); border-radius: var(--sv-slot-radius); cursor: pointer; }
.sv-slot-course:hover { border-color: var(--color-accent); box-shadow: var(--shadow-overlay); }
.sv-slot-course:focus-visible { outline: var(--focus-ring); outline-offset: 1px; }
.sv-slot-course strong { display: block; font-weight: var(--weight-emph); }

/* 移动卡 */
.sv-mobile { display: none; }
.sv-mobile-cards { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--sv-mobile-card-gap); }
.sv-mobile-card { width: 100%; display: flex; flex-direction: column; gap: var(--sv-card-gap); text-align: left; color: var(--color-text); background: var(--sv-card-bg); border: var(--sv-card-border); border-left: 3px solid var(--color-accent); border-radius: var(--sv-card-radius); padding: var(--sv-card-padding); }
.sv-mobile-card:hover { background: var(--color-accent-bg); }
.sv-mobile-card:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); }
.sv-ratio { display: block; height: 4px; background: var(--color-surface-inset); border-radius: var(--radius-full); overflow: hidden; }
.sv-ratio > span { display: block; height: 100%; background: var(--color-accent); }
.sv-mini-bar { position: relative; height: 6px; background: var(--color-surface-inset); border-radius: var(--radius-full); overflow: hidden; }
.sv-mini-bar > span { position: absolute; top: 0; bottom: 0; background: var(--color-accent); }
.sv-day-switch { display: flex; gap: var(--space-1); flex-wrap: wrap; margin-bottom: var(--space-2); }
.sv-day-switch button { padding: var(--space-1) var(--space-2); }
.sv-cards { display: flex; flex-direction: column; gap: var(--space-2); }
.sv-card { border: 1px solid var(--color-border); border-radius: var(--radius-2); background: var(--color-surface); padding: var(--space-2) var(--space-3); display: flex; flex-direction: column; gap: var(--space-1); }
.sv-card-head { display: flex; justify-content: space-between; gap: var(--space-2); align-items: baseline; }
.sv-card-nav { display: flex; justify-content: space-between; gap: var(--space-2); }

/* 等价列表 */
.sv-equivalence-list { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--color-border); }
.sv-equivalence-list li { border-bottom: 1px solid var(--color-border); }
.sv-equivalence-list .sv-list-item { width: 100%; text-align: left; background: transparent; border: none; border-radius: 0; color: var(--color-text); font-size: var(--text-2); padding: var(--sv-list-item-padding); }
.sv-equivalence-list .sv-list-item:hover { background: var(--color-surface-inset); }
.sv-equivalence-list .sv-list-item:focus-visible { outline: var(--focus-ring); outline-offset: -2px; }
.sv-list { margin-top: var(--space-4); }
.sv-list table { font-size: var(--text-2); }
.sv-list th { background: var(--color-surface); font-size: var(--text-1); color: var(--color-text-muted); font-weight: var(--weight-emph); }
.sv-list td, .sv-list th { padding: var(--space-1) var(--space-2); }
.sv-cell-sub { display: block; color: var(--color-text-muted); font-size: var(--text-1); }

/* 节次时间配置 / 版本与发布（沿用既有结构） */
.sv-config-layout { display: grid; grid-template-columns: 230px 1fr; gap: var(--space-4); align-items: start; }
.sv-config-list { border: 1px solid var(--color-border); border-radius: var(--radius-2); background: var(--color-surface); overflow: hidden; }
.sv-config-item { display: flex; flex-direction: column; gap: 2px; width: 100%; text-align: left; padding: var(--space-2) var(--space-3); border: none; border-bottom: 1px solid var(--color-border-subtle); background: transparent; color: var(--color-text); border-radius: 0; }
.sv-config-item[aria-current="true"] { background: var(--color-accent-bg); border-left: 2px solid var(--color-accent); color: var(--color-accent); }
.sv-config-item:last-child { border-bottom: none; }
.sv-day-editor { border: 1px solid var(--color-border); border-radius: var(--radius-2); background: var(--color-surface); margin-bottom: var(--space-3); overflow: hidden; }
.sv-day-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); padding: var(--space-2) var(--space-3); border-bottom: 1px solid var(--color-border-subtle); flex-wrap: wrap; }
.sv-day-head h3 { margin: 0; font-size: var(--text-2); }
.sv-slot-table { width: 100%; }
.sv-slot-table input { width: 100%; padding: var(--space-1); font-size: var(--text-2); }
.sv-slot-table td.sv-num { width: 64px; }
.sv-slot-table td.sv-time { width: 96px; }
.sv-slot-table td.sv-op { width: 72px; }
.sv-empty-day { padding: var(--space-2) var(--space-3); color: var(--color-text-muted); font-size: var(--text-1); }
.sv-form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: var(--space-2); margin-bottom: var(--space-3); }
.sv-form-grid .sv-field input, .sv-form-grid .sv-field select { width: 100%; }
.sv-errors { border: 1px solid var(--color-danger-border); background: var(--color-danger-bg); color: var(--color-danger); border-radius: var(--radius-1); padding: var(--space-2) var(--space-3); margin: var(--space-2) 0; font-size: var(--text-2); }
.sv-errors ul { margin: var(--space-1) 0 0; padding-left: var(--space-4); }
.sv-notice { border: 1px solid var(--color-border); border-left: 3px solid var(--color-text-muted); background: var(--color-surface); border-radius: var(--sv-notice-radius); padding: var(--sv-notice-padding); margin: var(--space-2) 0; font-size: var(--text-2); }
.sv-notices { display: flex; flex-direction: column; gap: var(--space-2); margin-bottom: var(--space-3); }
.sv-notices:empty { display: none; }
.sv-notices .sv-notice { margin: 0; display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: baseline; }
.sv-notices .sv-notice span { color: var(--color-text-muted); }
.sv-notice-warning { border-left-color: var(--color-warning); background: var(--color-warning-bg); }
.sv-notice-error { border-left-color: var(--color-danger); background: var(--color-danger-bg); }
.sv-notice-info { border-left-color: var(--color-accent); background: var(--color-accent-bg); }
.sv-warn { border: 1px solid var(--color-warning); background: var(--color-warning-bg); color: var(--color-text); border-radius: var(--radius-1); padding: var(--space-2) var(--space-3); margin: var(--space-2) 0; font-size: var(--text-2); }
.sv-danger { border: 1px solid var(--color-danger-border); background: var(--color-danger-bg); color: var(--color-danger); border-radius: var(--radius-1); padding: var(--space-2) var(--space-3); margin: var(--space-2) 0; font-size: var(--text-2); }
.sv-success { border: 1px solid var(--color-success); background: var(--color-success-bg); border-radius: var(--radius-1); padding: var(--space-2) var(--space-3); margin: var(--space-2) 0; font-size: var(--text-2); }
.sv-block { margin-bottom: var(--space-4); }
.sv-block h2 { margin-top: 0; }
.sv-inline { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
.sv-impact-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--space-2); margin: var(--space-2) 0; }
.sv-impact-col { border: 1px solid var(--color-border); border-radius: var(--radius-1); background: var(--color-surface); padding: var(--space-2); }
.sv-impact-col h3 { margin: 0 0 var(--space-1); font-size: var(--text-2); }
.sv-impact-col p { margin: 0; font-size: var(--text-1); color: var(--color-text-muted); }
.sv-impact-list { margin: 0; padding-left: var(--space-4); font-size: var(--text-1); }
.sv-versions { display: flex; flex-direction: column; gap: var(--space-1); }
.sv-version-row { display: flex; justify-content: space-between; gap: var(--space-2); align-items: center; border: 1px solid var(--color-border-subtle); border-radius: var(--radius-1); padding: var(--space-1) var(--space-2); font-size: var(--text-2); flex-wrap: wrap; }

/* 实例选择器（不静默取 weeks[0]） */
.sv-picker { border: 1px solid var(--color-border); background: var(--color-surface); border-radius: var(--sv-picker-radius); padding: var(--space-3); box-shadow: var(--shadow-overlay); margin-bottom: var(--space-3); }
.sv-picker:empty { display: none; }
.sv-picker-options { list-style: none; margin: var(--space-2) 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--space-2); }

@media (max-width: ${BP_MOBILE_PX - 1}px) {
  .sv-week-wrap { display: none; }
  .sv-mobile { display: block; }
  .sv-desktop-only { display: none; }
  .sv-config-layout { grid-template-columns: 1fr; }
  .sv-impact-grid { grid-template-columns: 1fr 1fr; }
  .sv-toolbar { align-items: flex-start; }
  .sv-toolbar-side { width: 100%; justify-content: space-between; }
  .sv-overflow-menu { right: auto; left: 0; }
  .sv-week-label { min-width: 104px; }
  .sv-field input[type="text"], .sv-field input[type="search"] { min-width: 120px; }
  .sv-meta { margin-bottom: var(--space-3); }
}
@media (max-width: ${BP_NARROW_MAX_PX}px) {
  .sv-impact-grid { grid-template-columns: 1fr; }
  .sv-weeknav { width: 100%; }
  .sv-week-label { flex: 1; }
}
`;
