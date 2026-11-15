// 插件样式（§8.4）：只注入自己的 Shadow Root；只消费 tokens.css 变量；
// 无渐变、无装饰插画、无 emoji。数字统一 .tnum。

/**
 * mobile 断点族唯一来源（ADR-17 17.6）：
 * `mobile ⟺ 逻辑宽度 < 768`。样式派生只允许 `BP_MOBILE_PX - 1`（767px）。
 */
export const BP_MOBILE_PX = 768;
/** 独立的 narrow 增强断点，不属于 mobile 唯一性门禁。 */
export const BP_NARROW_MAX_PX = 520;

export const PLUGIN_CSS = `
.sv-header { display: flex; align-items: flex-end; justify-content: space-between; gap: var(--space-4); border-bottom: 1px solid var(--color-border); margin-bottom: var(--space-3); flex-wrap: wrap; }
.sv-header h1 { margin: 0 0 var(--space-2); }
.sv-tabs { display: flex; gap: var(--space-1); margin-bottom: -1px; }
.sv-tab { padding: var(--space-2) var(--space-3); color: var(--color-text-muted); text-decoration: none; border-bottom: 2px solid transparent; font-size: var(--text-2); }
.sv-tab[aria-current="page"] { color: var(--color-text); border-bottom-color: var(--color-accent); font-weight: var(--weight-emph); }
.sv-toolbar { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: flex-end; margin-bottom: var(--space-3); }
.sv-field { display: flex; flex-direction: column; gap: 2px; font-size: var(--text-1); color: var(--color-text-muted); }
.sv-field input, .sv-field select { padding: var(--space-1) var(--space-2); font-size: var(--text-2); min-width: 0; }
.sv-field input[type="text"], .sv-field input[type="search"] { min-width: 160px; }
.sv-actions { display: flex; gap: var(--space-2); align-items: center; flex-wrap: wrap; }
.sv-actions button { padding: var(--space-1) var(--space-3); }
.sv-meta { color: var(--color-text-muted); font-size: var(--text-1); }
.sv-strong { font-weight: var(--weight-emph); }
.sv-sep { color: var(--color-border); }
.sv-badge { display: inline-block; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-full); font-size: var(--text-1); color: var(--color-text-muted); }
.sv-badge.warn { color: var(--color-warning); border-color: var(--color-warning); background: var(--color-warning-bg); }

.sv-week-wrap { border: 1px solid var(--color-border); border-radius: var(--radius-2); background: var(--color-surface); overflow: auto; max-height: 72vh; }
.sv-slot-wrap { border: 1px solid var(--color-border); border-radius: var(--radius-2); background: var(--color-surface); overflow: auto; max-height: 72vh; }
.sv-slot-table { border-collapse: collapse; width: 100%; font-size: var(--text-1); }
.sv-slot-table th, .sv-slot-table td { border: 1px solid var(--color-border-subtle); padding: var(--space-1); vertical-align: top; }
.sv-slot-table thead th { position: sticky; top: 0; z-index: 2; background: var(--color-surface); color: var(--color-text-muted); font-weight: var(--weight-body); text-align: center; }
.sv-slot-no { width: 64px; white-space: nowrap; color: var(--color-text-muted); font-weight: var(--weight-body); text-align: center; background: var(--color-surface-inset); }
.sv-slot-cell { min-width: 104px; background: var(--color-surface); }
.sv-slot-empty { background: var(--color-surface); }
.sv-slot-course { display: block; width: 100%; margin-bottom: 2px; padding: var(--space-1) var(--space-2); text-align: left; font: inherit; color: var(--color-text); background: var(--color-accent-bg); border: 1px solid var(--color-accent); border-radius: var(--radius-1); cursor: pointer; }
.sv-slot-course:hover { box-shadow: var(--shadow-overlay); }
.sv-slot-course:focus-visible { outline: var(--focus-ring); outline-offset: 1px; }
.sv-slot-course strong { display: block; font-weight: var(--weight-emph); }
.sv-slot-meta { display: block; color: var(--color-text-muted); }
.sv-week-head { display: grid; grid-template-columns: 52px repeat(7, minmax(104px, 1fr)); position: sticky; top: 0; z-index: 3; background: var(--color-surface); border-bottom: 1px solid var(--color-border); }
.sv-week-head > div { padding: var(--space-2); font-size: var(--text-1); color: var(--color-text-muted); text-align: center; border-left: 1px solid var(--color-border-subtle); }
.sv-week-head > div:first-child { border-left: none; }
.sv-week-body { display: grid; grid-template-columns: 52px repeat(7, minmax(104px, 1fr)); position: relative; }
.sv-ruler { position: relative; border-right: 1px solid var(--color-border-subtle); }
.sv-tick { position: absolute; right: var(--space-1); transform: translateY(-50%); font-size: var(--text-1); color: var(--color-text-muted); white-space: nowrap; }
.sv-day { position: relative; border-left: 1px solid var(--color-border-subtle); }
.sv-day:first-of-type { border-left: none; }
.sv-day-line { position: absolute; left: 0; right: 0; border-top: 1px solid var(--color-border-subtle); }
.sv-hit { position: absolute; outline: 2px solid transparent; outline-offset: 0; }
.sv-hit:hover, .sv-hit:focus-within { outline-color: var(--color-accent); z-index: 2; }
.sv-entry { position: absolute; left: 0; right: 0; background: var(--color-accent-bg); border: 1px solid var(--color-accent); border-radius: var(--radius-1); overflow: hidden; padding: 2px var(--space-1); font-size: var(--text-1); line-height: var(--line-height-grid); color: var(--color-text); text-align: left; }
.sv-entry-body { position: relative; z-index: 1; }
.sv-entry-title { font-weight: var(--weight-emph); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sv-entry-meta { color: var(--color-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sv-entry-break { position: absolute; left: 0; right: 0; background: var(--color-surface-inset); border-top: 1px dashed var(--color-border); border-bottom: 1px dashed var(--color-border); color: var(--color-text-muted); font-size: var(--text-1); display: flex; align-items: center; justify-content: center; overflow: hidden; }
.sv-entry-clickable { cursor: pointer; }
.sv-entry-clickable:hover { border-color: var(--color-accent); box-shadow: var(--shadow-overlay); }
.sv-entry-clickable:focus-visible { outline: var(--focus-ring); outline-offset: 1px; }
.sv-link-button { background: none; border: none; padding: 0; color: var(--color-accent); cursor: pointer; font: inherit; text-align: left; }
.sv-link-button:hover { text-decoration: underline; }
.sv-link-button:disabled { color: var(--color-text-muted); cursor: default; }
.sv-conflict { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-danger); font-size: var(--text-1); font-weight: var(--weight-emph); white-space: nowrap; }
.sv-conflict svg { flex: none; }
.sv-legend { display: flex; gap: var(--space-3); align-items: center; flex-wrap: wrap; margin-top: var(--space-2); }

.sv-mobile { display: none; }
.sv-day-switch { display: flex; gap: var(--space-1); flex-wrap: wrap; margin-bottom: var(--space-2); }
.sv-day-switch button { padding: var(--space-1) var(--space-2); }
.sv-cards { display: flex; flex-direction: column; gap: var(--space-2); }
.sv-card { border: 1px solid var(--color-border); border-radius: var(--radius-2); background: var(--color-surface); padding: var(--space-2) var(--space-3); display: flex; flex-direction: column; gap: var(--space-1); }
.sv-card-head { display: flex; justify-content: space-between; gap: var(--space-2); align-items: baseline; }
.sv-card-nav { display: flex; justify-content: space-between; gap: var(--space-2); }
.sv-mini-bar { position: relative; height: 6px; background: var(--color-surface-inset); border-radius: var(--radius-full); overflow: hidden; }
.sv-mini-bar > span { position: absolute; top: 0; bottom: 0; background: var(--color-accent); }

.sv-list { margin-top: var(--space-4); }
.sv-list table { font-size: var(--text-2); }
.sv-list th { background: var(--color-surface); font-size: var(--text-1); color: var(--color-text-muted); font-weight: var(--weight-emph); }
.sv-list td, .sv-list th { padding: var(--space-1) var(--space-2); }
.sv-cell-sub { display: block; color: var(--color-text-muted); font-size: var(--text-1); }

.sv-config-layout { display: grid; grid-template-columns: 230px 1fr; gap: var(--space-4); align-items: start; }
.sv-config-list { border: 1px solid var(--color-border); border-radius: var(--radius-2); background: var(--color-surface); overflow: hidden; }
.sv-config-item { display: flex; flex-direction: column; gap: 2px; width: 100%; text-align: left; padding: var(--space-2) var(--space-3); border: none; border-bottom: 1px solid var(--color-border-subtle); background: transparent; color: var(--color-text); border-radius: 0; }
.sv-config-item[aria-current="true"] { background: var(--color-accent-bg); }
.sv-config-item:last-child { border-bottom: none; }
.sv-day-editor { border: 1px solid var(--color-border); border-radius: var(--radius-2); background: var(--color-surface); margin-bottom: var(--space-3); overflow: hidden; }
.sv-day-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); padding: var(--space-2) var(--space-3); border-bottom: 1px solid var(--color-border-subtle); flex-wrap: wrap; }
.sv-day-head h3 { margin: 0; font-size: var(--text-2); }
.sv-slot-table { width: 100%; }
.sv-slot-table th, .sv-slot-table td { padding: var(--space-1) var(--space-2); border-color: var(--color-border-subtle); }
.sv-slot-table input { width: 100%; padding: var(--space-1); font-size: var(--text-2); }
.sv-slot-table td.sv-num { width: 64px; }
.sv-slot-table td.sv-time { width: 96px; }
.sv-slot-table td.sv-op { width: 72px; }
.sv-empty-day { padding: var(--space-2) var(--space-3); color: var(--color-text-muted); font-size: var(--text-1); }

.sv-form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: var(--space-2); margin-bottom: var(--space-3); }
.sv-form-grid .sv-field input, .sv-form-grid .sv-field select { width: 100%; }
.sv-errors { border: 1px solid var(--color-danger-border); background: var(--color-danger-bg); color: var(--color-danger); border-radius: var(--radius-1); padding: var(--space-2) var(--space-3); margin: var(--space-2) 0; font-size: var(--text-2); }
.sv-errors ul { margin: var(--space-1) 0 0; padding-left: var(--space-4); }
.sv-notice { border: 1px solid var(--color-accent); background: var(--color-accent-bg); border-radius: var(--radius-1); padding: var(--space-2) var(--space-3); margin: var(--space-2) 0; font-size: var(--text-2); }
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
.sv-hint { font-size: var(--text-1); color: var(--color-text-muted); }
.sv-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

@media (max-width: ${BP_MOBILE_PX - 1}px) {
  .sv-week-wrap { display: none; }
  .sv-mobile { display: block; }
  .sv-desktop-only { display: none; }
  .sv-config-layout { grid-template-columns: 1fr; }
  .sv-impact-grid { grid-template-columns: 1fr 1fr; }
  .sv-toolbar { gap: var(--space-2); }
  .sv-field input[type="text"], .sv-field input[type="search"] { min-width: 120px; }
}
@media (max-width: ${BP_NARROW_MAX_PX}px) {
  .sv-impact-grid { grid-template-columns: 1fr; }
}

/* V3.2 component tokens（ADR-17 17.6）：装饰性视觉只走 --sv-*，改版不改组件逻辑。 */
.sv-entry { border-radius: var(--sv-card-radius); padding: var(--sv-card-padding); background: var(--sv-card-bg); border: var(--sv-card-border); box-shadow: var(--sv-card-shadow); display: flex; flex-direction: column; gap: var(--sv-card-gap); }
.sv-entry-title { font-size: var(--sv-card-title-size); }
.sv-week-wrap, .sv-slot-wrap { border-radius: var(--sv-card-radius); }
.sv-mobile-card { border-radius: var(--sv-card-radius); padding: var(--sv-card-padding); }
.sv-mobile-cards { display: flex; flex-direction: column; gap: var(--sv-mobile-card-gap); }
.sv-notices .sv-notice { border-radius: var(--sv-notice-radius); padding: var(--sv-notice-padding); }
.sv-picker { border-radius: var(--sv-picker-radius); }
.sv-toolbar { gap: var(--sv-toolbar-gap); background: var(--sv-toolbar-bg); border-radius: var(--sv-toolbar-radius); }
.sv-slot-course { border-radius: var(--sv-slot-radius); }
.sv-slot-table th, .sv-slot-table td { padding: var(--sv-cell-padding); border: var(--sv-cell-border); }
.sv-week-head { height: var(--sv-grid-header-height); }
.sv-week-body { --sv-hour: var(--sv-hour-height); }
.sv-list-item, .sv-equivalence-list .sv-list-item { padding: var(--sv-list-item-padding); }
`;
