// 插件样式：只消费 tokens.css 变量；因渲染在 Shadow Root 内，不会影响其他插件（§8.4）。
// 无渐变、无装饰插画、无 emoji；状态用文字 + 边框/底色表达。
export const PLUGIN_CSS = `
.pi-page { display: flex; flex-direction: column; gap: var(--space-4); }
.pi-intro { color: var(--color-text-muted); margin: 0; }
.pi-steps {
  list-style: none; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: var(--space-1); padding: 0; margin: 0;
}
.pi-step {
  border: 1px solid var(--color-border); border-radius: var(--radius-1);
  background: var(--color-surface); padding: var(--space-2);
  font-size: var(--text-1); color: var(--color-text-muted);
  display: flex; flex-direction: column; gap: 2px; min-width: 0;
}
.pi-step-no { font-family: var(--font-mono); font-weight: var(--weight-title); color: var(--color-text); }
.pi-step[data-state="active"] {
  border-color: var(--color-accent); border-left: 3px solid var(--color-accent);
  background: var(--color-accent-bg); color: var(--color-text);
}
.pi-step[data-state="done"] { border-color: var(--color-success); }
.pi-step[data-state="blocked"] {
  border-color: var(--color-danger-border); background: var(--color-danger-bg); color: var(--color-text);
}
.pi-step[data-state="skipped"] { border-style: dashed; background: var(--color-surface-inset); opacity: 0.72; }
.pi-step[data-state="skipped"] .pi-step-no { color: var(--color-text-muted); font-weight: var(--weight-body); }
.pi-section {
  border: 1px solid var(--color-border); border-radius: var(--radius-2);
  background: var(--color-surface); padding: var(--space-4); margin-bottom: var(--space-4);
}
.pi-section > h2 { margin: 0 0 var(--space-3); font-size: var(--text-3); }
.pi-section > h2 .pi-step-tag {
  font-size: var(--text-1); color: var(--color-text-muted); font-weight: var(--weight-body);
  margin-left: var(--space-2);
}
.pi-muted { color: var(--color-text-muted); font-size: var(--text-1); }
.pi-diagnostics { border: 1px solid var(--color-border); border-radius: var(--radius-2); padding: var(--space-3); margin: var(--space-3) 0; background: var(--color-surface); }
.pi-diagnostics summary { cursor: pointer; font-size: var(--text-2); }
.pi-diagnostics pre { background: var(--color-surface-inset); padding: var(--space-2); border-radius: var(--radius-1); font-size: var(--text-1); overflow-x: auto; }
.pi-paste { width: 100%; font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: var(--text-1); border: 1px solid var(--color-border); border-radius: var(--radius-1); padding: var(--space-2); background: var(--color-surface); color: var(--color-text); resize: vertical; }
.pi-paste-preview { margin: var(--space-3) 0; }
.pi-danger-text { color: var(--color-danger); }
.pi-warn-text { color: var(--color-warning); font-size: var(--text-1); }
.pi-success-text { color: var(--color-success); }
.pi-stats {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: var(--space-2); margin-bottom: var(--space-3);
}
.pi-stat {
  border: 1px solid var(--color-border-subtle); border-radius: var(--radius-1);
  padding: var(--space-2) var(--space-3);
}
.pi-stat-label { font-size: var(--text-1); color: var(--color-text-muted); }
.pi-stat-value { font-size: var(--text-3); font-weight: var(--weight-title); }
.pi-scroll { overflow-x: auto; }
.pi-table { width: 100%; border-collapse: collapse; }
.pi-table th, .pi-table td {
  border: 1px solid var(--color-border); padding: var(--space-2);
  text-align: left; vertical-align: top; font-size: var(--text-2);
}
.pi-table th {
  background: var(--color-surface-inset); color: var(--color-text-muted);
  font-size: var(--text-1); font-weight: var(--weight-emph); white-space: nowrap;
}
.pi-table input, .pi-table select {
  width: 100%; min-width: 72px; padding: var(--space-1) var(--space-2);
  font-size: var(--text-2);
}
.pi-table input[type="number"] { min-width: 56px; }
.pi-draft-table { min-width: 880px; }
.pi-draft-row[data-low="true"] td { background: var(--color-warning-bg); }
.pi-draft-row[data-conflict="true"] td { background: var(--color-danger-bg); }
.pi-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }
.pi-actions button { padding: var(--space-1) var(--space-3); }
/* 次级动作收口：不常用的取数方式进「更多方式」，主行只留一个主按钮 + 一个伴生动作。 */
.pi-more { position: relative; }
.pi-more > summary { list-style: none; cursor: pointer; color: var(--color-text-muted); font-size: var(--text-2); padding: var(--space-1) var(--space-2); }
.pi-more > summary::-webkit-details-marker { display: none; }
.pi-more > summary::after { content: " ▾"; font-size: var(--text-1); }
.pi-more-menu { position: absolute; right: 0; top: calc(100% + var(--space-1)); z-index: 20; min-width: 200px; display: flex; flex-direction: column; gap: 2px; padding: var(--space-1); background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-2); box-shadow: var(--shadow-overlay); }
.pi-more-menu button { text-align: left; border: none; padding: var(--space-2) var(--space-3); border-radius: var(--radius-1); background: transparent; }
.pi-more-menu button:hover { background: var(--color-surface-inset); }
.pi-badge {
  display: inline-flex; align-items: center; gap: var(--space-1);
  font-size: var(--text-1); line-height: 1.4; padding: 0 var(--space-2);
  border: 1px solid var(--color-border); border-radius: var(--radius-1);
  background: var(--color-surface); color: var(--color-text-muted);
  white-space: nowrap;
}
.pi-badge[data-kind="error"] {
  color: var(--color-danger); background: var(--color-danger-bg); border-color: var(--color-danger-border);
}
.pi-badge[data-kind="warn"] {
  color: var(--color-warning); background: var(--color-warning-bg); border-color: var(--color-warning);
}
.pi-badge[data-kind="info"] {
  color: var(--color-accent); background: var(--color-accent-bg); border-color: var(--color-accent);
}
.pi-badge[data-kind="success"] {
  color: var(--color-success); background: var(--color-success-bg); border-color: var(--color-success);
}
.pi-flag-icon {
  display: inline-block; width: 14px; height: 14px; line-height: 13px; text-align: center;
  border: 1px solid currentColor; border-radius: var(--radius-full);
  font-size: 10px; font-weight: var(--weight-title);
}
.pi-notice {
  border: 1px solid var(--color-border); border-left: 3px solid var(--color-warning);
  background: var(--color-surface); border-radius: var(--radius-1);
  padding: var(--space-2) var(--space-3); margin-bottom: var(--space-2);
  font-size: var(--text-2);
}
.pi-notice[data-kind="danger"] { border-left-color: var(--color-danger); background: var(--color-danger-bg); }
.pi-notice[data-kind="info"] { border-left-color: var(--color-accent); background: var(--color-accent-bg); }
.pi-issue-list { list-style: none; padding: 0; margin: var(--space-2) 0 0; display: flex; flex-direction: column; gap: var(--space-2); }
.pi-issue { border: 1px solid var(--color-border-subtle); border-radius: var(--radius-1); padding: var(--space-2) var(--space-3); }
.pi-issue-head { display: flex; gap: var(--space-2); align-items: baseline; flex-wrap: wrap; }
.pi-issue-ref { color: var(--color-text-muted); font-size: var(--text-1); }
.pi-drop { border: 1px dashed var(--color-border); border-radius: var(--radius-2); padding: var(--space-6) var(--space-4); text-align: center; background: var(--color-surface); }
.pi-drop input[type="file"] { max-width: 100%; }
.pi-source-card { border: 1px solid var(--color-border-subtle); border-radius: var(--radius-2); padding: var(--space-4); background: var(--color-surface); display: flex; flex-direction: column; gap: var(--space-3); }
.pi-source-head { display: flex; gap: var(--space-2); align-items: baseline; flex-wrap: wrap; }
.pi-source-head h3 { margin: 0; font-size: var(--text-2); }
.pi-edu-fields { display: flex; flex-direction: column; gap: var(--space-2); }
.pi-field { display: flex; flex-direction: column; gap: var(--space-1); }
.pi-field-label { font-size: var(--text-1); color: var(--color-text-muted); }
.pi-input {
  width: 100%; padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border); border-radius: var(--radius-1);
  background: var(--color-surface-inset); color: var(--color-text);
  font-size: var(--text-2);
}
.pi-input:focus { outline: 2px solid var(--color-accent); outline-offset: -1px; }
/* 同格多节课：角落一个小按钮，逐层切换，只影响当前格 */
.pi-layer-cell { position: relative; padding-right: var(--space-6); }
.pi-layer-toggle {
  position: absolute; top: 2px; right: 2px;
  min-width: 26px; padding: 0 4px;
  font-size: var(--text-1); line-height: 16px;
  border: 1px solid var(--color-border); border-radius: var(--radius-1);
  background: var(--color-accent-bg); color: var(--color-text);
  cursor: pointer;
}
.pi-layer-toggle:hover { background: var(--color-accent); color: var(--color-surface); }
.pi-pre {
  max-height: 280px; overflow: auto; margin: var(--space-2) 0 0; padding: var(--space-3);
  border: 1px solid var(--color-border-subtle); border-radius: var(--radius-1);
  background: var(--color-surface-inset); font-size: var(--text-1); line-height: var(--line-height-grid);
  white-space: pre-wrap; word-break: break-all;
}
.pi-raw {
  margin-top: var(--space-1); font-size: var(--text-1); color: var(--color-text-muted);
  word-break: break-all;
}
.pi-form-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: var(--space-3); margin-bottom: var(--space-3);
}
.pi-field { display: flex; flex-direction: column; gap: var(--space-1); }
.pi-field label { font-size: var(--text-1); color: var(--color-text-muted); }
.pi-field input, .pi-field select { width: 100%; }
.pi-check { display: flex; gap: var(--space-2); align-items: flex-start; margin: var(--space-2) 0; }
.pi-check input { margin-top: 3px; }
.pi-confirm-box { border-top: 1px solid var(--color-border); margin-top: var(--space-4); padding-top: var(--space-3); }
.pi-confirm-reasons { margin: var(--space-2) 0; padding-left: var(--space-5); }
.pi-confirm-reasons li { margin-bottom: var(--space-1); }
.pi-impact-table { margin-top: var(--space-2); }
.pi-summary-line { margin: var(--space-1) 0; }
.pi-grid-preview {
  border: 1px solid var(--color-border); border-radius: var(--radius-2);
  background: var(--color-surface-inset); padding: var(--space-3);
  margin-bottom: var(--space-3);
}
.pi-grid-preview > summary {
  cursor: pointer; font-weight: var(--weight-emph); font-size: var(--text-2);
}
.pi-md { margin-top: var(--space-2); overflow-x: auto; }
.pi-md h3 { font-size: var(--text-2); margin: var(--space-3) 0 var(--space-2); }
.pi-md table { width: 100%; border-collapse: collapse; margin-bottom: var(--space-2); }
.pi-md th, .pi-md td {
  border: 1px solid var(--color-border); padding: var(--space-1) var(--space-2);
  font-size: var(--text-1); text-align: left; vertical-align: top;
}
.pi-md th {
  background: var(--color-surface); color: var(--color-text-muted); white-space: nowrap;
}
.pi-md ul { margin: var(--space-2) 0; padding-left: var(--space-4); font-size: var(--text-1); }
.pi-md p { font-size: var(--text-1); color: var(--color-text-muted); margin: var(--space-1) 0; }
.pi-extras-row > td { background: var(--color-surface-inset); }
.pi-extras {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: var(--space-2); padding: var(--space-2) 0;
}
.pi-extras > p { grid-column: 1 / -1; margin: 0 0 var(--space-1); }
.pi-extra-field {
  display: grid; grid-template-columns: auto 84px minmax(0, 1fr);
  align-items: center; gap: var(--space-1); font-size: var(--text-1);
}
.pi-extra-label { color: var(--color-text-muted); white-space: nowrap; }
.pi-extra-field input[type="text"] { min-width: 0; }
@media (max-width: 980px) {
  .pi-steps { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  .pi-steps { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .pi-section { padding: var(--space-3); }
}
`;
