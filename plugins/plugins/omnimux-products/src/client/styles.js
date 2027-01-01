export const STYLES_ID = 'omnimux-products-styles'

export const PRODUCTS_CSS = `
/* 全站一级页骨架契约类（Issue 1977 · 契约 §二·补）：整页唯一滚动区 + 导航栈到顶吸附，声明与其它插件逐字一致 */
.omx-stage-sticky {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--dsw-alias-bg-base, #111215);
  flex-shrink: 0;
}
.omx-stage-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}

/* ── 一级视图（列表）：常驻挂载，关页与切子屏都保活滚动与筛选 ───────────── */
.omnimux-products-stage {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary, inherit);
  overflow-y: auto;
  overflow-x: hidden;
  pointer-events: auto;
}
.omnimux-products-stage[data-visible="false"] {
  display: none !important;
  pointer-events: none;
}
.omnimux-products-list-view {
  position: relative;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.omnimux-products-list-view > [role="separator"][aria-orientation="horizontal"] {
  width: auto;
  margin-inline: 20px;
}

/* Link import bar: one quiet row above the product name.
   The row reuses the kit's InputField / Button as-is — the bar owns only the
   row layout and the status line, so the field frame (32px / 8px radius /
   bg-layer-1 / border-l2 / focus ring) is identical to every other field. */
.omnimux-products-url-import-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.omnimux-products-url-import-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-products-url-import-field {
  flex: 1;
  min-width: 0;
}
.omnimux-products-url-import-status {
  margin: 0;
  padding-left: 2px;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  animation: omnimux-products-fade-in var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-products-url-import-status-success {
  color: var(--dsw-alias-state-success-primary);
}
.omnimux-products-url-import-status-error {
  color: var(--dsw-alias-state-error-primary);
}

/* Layer 2: Action Row */
.omnimux-products-action-row {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 20px 12px;
}

/* 新建分流菜单：触发器与浮层同属一个容器，指针从按钮挪进浮层不会触发收起。
   浮层的抬升只靠描边与层级底色表达，不引入任何自造阴影或颜色。 */
.omnimux-products-create-menu {
  position: relative;
  display: inline-flex;
  flex: none;
}
.omnimux-products-menu-card {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 40;
  min-width: 320px;
  max-width: 380px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px;
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  animation: omnimux-products-menu-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-products-menu-item {
  width: 100%;
  height: auto;
  padding: 8px 10px;
  justify-content: flex-start;
  gap: 10px;
  border-radius: 8px;
  text-align: left;
  white-space: normal;
}
.omnimux-products-menu-item > span {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
}
.omnimux-products-menu-item-icon {
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
}
.omnimux-products-menu-item-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.omnimux-products-menu-item-title {
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.omnimux-products-menu-item-desc {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  white-space: normal;
}
.omnimux-products-stage-toolbar {
  flex: none;
  padding: 0 20px 12px;
  height: 44px;
}
.omnimux-products-selection {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 20px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  animation: omnimux-products-banner-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-products-selection-actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
  align-items: center;
}
.omnimux-products-error {
  margin: 0;
  padding: 6px 20px;
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
  animation: omnimux-products-banner-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-products-empty {
  border: 1px dashed var(--dsw-alias-border-l4);
  border-radius: 12px;
  min-height: 160px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
}
.omnimux-products-empty p { margin: 0; }
.omnimux-products-icon {
  flex: none;
  display: inline-block;
  vertical-align: middle;
}
/* ── 二级全屏子屏：同 Tab 内覆盖列表，无模态遮罩 ─────────────────────────── */
.omnimux-products-subscreen {
  position: absolute;
  inset: 0;
  z-index: 300;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary, inherit);
  pointer-events: auto;
  -webkit-app-region: no-drag;
  animation: omnimux-products-fade-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-products-subscreen > .dshUk-PageHeader-pageHeader,
.omnimux-products-subscreen .dshUk-PageHeader-breadcrumb,
html body .omnimux-products-subscreen,
html body .omnimux-products-subscreen[data-window-drag-exclude],
html body .omnimux-products-subscreen[data-window-drag-exclude] > .dshUk-PageHeader-pageHeader,
html body .omnimux-products-subscreen[data-window-drag-exclude] [class*="PageHeader"],
html body .omnimux-products-subscreen[data-window-drag-exclude] header,
html body .omnimux-products-subscreen[data-window-drag-exclude] .dshUk-PageHeader-breadcrumb {
  -webkit-app-region: no-drag;
}
html body .omnimux-products-subscreen[data-window-drag-exclude] button,
html body .omnimux-products-subscreen[data-window-drag-exclude] [role="button"],
.omnimux-products-subscreen button,
.omnimux-products-subscreen [role="button"] {
  -webkit-app-region: no-drag;
}
.omnimux-products-topics-entry {
  align-self: start;
  max-width: 100%;
  color: var(--dsw-alias-brand-text);
}
.omnimux-products-topics-view {
  container: product-topics / inline-size;
  overflow: hidden;
}
.omnimux-products-topics-title {
  color: var(--dsw-alias-label-primary);
  font-size: 20px;
  font-weight: 600;
  line-height: 28px;
  margin: 0;
  outline: none;
}
.omnimux-products-topics-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 12px 20px 24px;
}
.omnimux-products-topics-toolbar,
.omnimux-products-topics-filters,
.omnimux-products-topics-actions,
.omnimux-products-topics-card-head,
.omnimux-products-topics-related {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.omnimux-products-topics-toolbar,
.omnimux-products-topics-card-head,
.omnimux-products-topics-related {
  justify-content: space-between;
}
.omnimux-products-topics-toolbar,
.omnimux-products-topics-filters,
.omnimux-products-topics-related {
  margin-bottom: 12px;
}
.omnimux-products-topics-filters > * {
  min-width: 0;
  max-width: 100%;
}
.omnimux-products-topics-filter {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.omnimux-products-topics-filter > span {
  flex: none;
}
.omnimux-products-topics-filter > :last-child {
  min-width: 0;
}
.omnimux-products-topics-actions {
  justify-content: flex-end;
}
.omnimux-products-topics-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
}
.omnimux-products-topics-table th {
  text-align: start;
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-module-platform);
  padding: 8px 12px;
}
.omnimux-products-topics-table th:first-child {
  border-start-start-radius: 8px;
  border-end-start-radius: 8px;
}
.omnimux-products-topics-table th:last-child {
  border-start-end-radius: 8px;
  border-end-end-radius: 8px;
  text-align: end;
}
.omnimux-products-topics-table td {
  padding: 8px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  overflow-wrap: anywhere;
}
.omnimux-products-topics-table :is(th, td):nth-child(3),
.omnimux-products-topics-table :is(th, td):nth-child(4) {
  width: 64px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.omnimux-products-topics-term {
  max-width: 100%;
  color: var(--dsw-alias-brand-text);
}
.omnimux-products-topics-list,
.omnimux-products-topics-dialog {
  display: grid;
  gap: 12px;
  min-width: 0;
}
.omnimux-products-topics-card,
.omnimux-products-topics-related {
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  padding: 12px 16px;
  overflow-wrap: anywhere;
}
.omnimux-products-topics-card h2,
.omnimux-products-topics-related h2 {
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  margin: 0;
}
.omnimux-products-topics-card p {
  color: var(--dsw-alias-label-secondary);
  margin: 8px 0;
}
.omnimux-products-topics-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  gap: 8px;
  margin-top: 8px;
}
.omnimux-products-topics-meta a,
.omnimux-products-topics-details a,
.omnimux-products-topics-sources a,
.omnimux-products-topics-table a {
  color: var(--dsw-alias-brand-text);
}
.omnimux-products-topics-meta button {
  max-width: 100%;
}
.omnimux-products-topics-adopted {
  color: var(--dsw-alias-state-success-primary);
  font-size: 12px;
}
.omnimux-products-topics-details {
  margin-top: 8px;
}
.omnimux-products-topics-details summary {
  cursor: pointer;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.omnimux-products-topics-details dl,
.omnimux-products-topics-details dd {
  margin: 0;
}
.omnimux-products-topics-details dl > div {
  margin-top: 8px;
}
.omnimux-products-topics-details dt {
  font-weight: 600;
}
.omnimux-products-topics-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  margin: 8px 0 12px;
  border-radius: 8px;
  color: var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-products-topics-notice p {
  margin: 0;
  flex: 1;
}
.omnimux-products-topics-loading {
  min-height: 120px;
  display: grid;
  place-items: center;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-products-topics-goal {
  display: grid;
  gap: 6px;
}
.omnimux-products-topics-goal textarea {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  padding: 8px 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
}
.omnimux-products-topics-goal textarea:focus-visible {
  outline: 2px solid var(--dsw-alias-border-selected);
  outline-offset: 1px;
}
.omnimux-products-topics-request-options {
  display: flex;
  align-items: end;
  flex-wrap: wrap;
  gap: 12px;
}
.omnimux-products-topics-request-options > label:last-child {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
}
.omnimux-products-topics-research {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.omnimux-products-topics-error {
  color: var(--dsw-alias-state-error-primary);
  margin: 0;
}
.omnimux-products-topics-preview,
.omnimux-products-topics-sources {
  margin: 0;
  padding-inline-start: 20px;
}
.omnimux-products-topics-preview p {
  margin: 0 0 8px;
  overflow-wrap: anywhere;
}

@container product-topics (max-width: 520px) {
  .omnimux-products-topics-scroll {
    padding-inline: 12px;
  }
  .omnimux-products-topics-table thead {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .omnimux-products-topics-table,
  .omnimux-products-topics-table tbody {
    display: block;
  }
  .omnimux-products-topics-table tbody tr {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, auto);
    border: 1px solid var(--dsw-alias-border-l2);
    border-radius: 8px;
    margin-bottom: 8px;
    padding: 8px;
  }
  .omnimux-products-topics-table td:nth-child(n) {
    width: auto;
    text-align: start;
    border-bottom: 0;
    padding: 4px;
  }
  .omnimux-products-topics-table td[data-caption]::before {
    content: attr(data-caption) " ";
    color: var(--dsw-alias-label-secondary);
    font-size: 12px;
  }
  .omnimux-products-topics-table td:last-child {
    grid-column: 1 / -1;
  }
}
@container product-topics (max-width: 260px) {
  .omnimux-products-topics-table tbody tr {
    grid-template-columns: minmax(0, 1fr);
  }
  .omnimux-products-topics-table .omnimux-products-topics-actions {
    justify-content: flex-start;
  }
}

.omnimux-products-form-view {
  overflow: hidden;
}
.omnimux-products-form-divider {
  margin: 0 20px !important;
  width: calc(100% - 40px) !important;
  flex-shrink: 0;
}
.omnimux-products-form-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 20px;
}
.omnimux-products-back-path {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  -webkit-app-region: no-drag;
}
.omnimux-products-back-sep {
  color: var(--dsw-alias-label-dimmed);
  font-size: 12px;
}
.omnimux-products-back-current {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 26ch;
}
.omnimux-products-dirty-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-brand-primary, var(--dsw-alias-button-primary-fill));
  flex: none;
  align-self: center;
}

/* 双栏：容器查询折叠成单栏，两栏常驻 React 树、不重挂载 */
/* 容器查询的容器必须是「被查询元素的祖先」：把它放在表单根上，双栏这一层才是
   可折叠的查询目标。同一元素既做容器又做查询目标永远不会命中。 */
.omnimux-products-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  container-type: inline-size;
}
.omnimux-products-form-columns {
  display: flex;
  flex-direction: column;
  gap: 24px;
}
.omnimux-products-form-col-left,
.omnimux-products-form-col-right {
  display: flex;
  flex-direction: column;
  gap: 24px;
  min-width: 0;
}
@container (min-width: 900px) {
  .omnimux-products-form-columns {
    flex-direction: row;
    align-items: flex-start;
  }
  .omnimux-products-form-col-left { flex: 1.15; }
  .omnimux-products-form-col-right { flex: 1; max-width: 520px; }
}

/* 常驻底部动作条：内容区滚动到任何位置都可见 */
.omnimux-products-form-footer {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 20px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base);
}
.omnimux-products-form-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-products-unsaved-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  width: 100%;
}

/* 表单分区 */
.omnimux-products-form-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.omnimux-products-form-section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.omnimux-products-form-section-heading { min-width: 0; }
.omnimux-products-form-section-title {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.omnimux-products-form-section-desc {
  margin: 2px 0 0;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-products-form-section-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-products-form-section-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

/* 双端首屏截图卡片 */
.omnimux-products-shot-grid {
  width: 100%;
  align-items: stretch;
}
.omnimux-products-shot-cell {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.omnimux-products-shot-cell.is-missing {
  height: 100%;
  box-sizing: border-box;
  justify-content: center;
  border: 1px dashed var(--dsw-alias-border-l4);
  border-radius: 8px;
  padding: 12px;
  min-height: 120px;
}
.omnimux-products-shot-card { cursor: pointer; }
.omnimux-products-shot-stage {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  padding: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-products-shot-img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  object-position: center;
  border-radius: 4px;
  outline: 1px solid var(--dsw-alias-border-l1);
  outline-offset: -1px;
  transition: transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-products-shot-card:hover:not([aria-disabled="true"]) .omnimux-products-shot-img {
  transform: scale(1.02);
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-products-shot-img { transition: none; }
  .omnimux-products-shot-card:hover:not([aria-disabled="true"]) .omnimux-products-shot-img { transform: none; }
}
.omnimux-products-shot-hint {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}

.omnimux-products-name-row { display: flex; align-items: center; gap: 8px; }
.omnimux-products-at { color: var(--dsw-alias-label-tertiary); font-size: 18px; }
.omnimux-products-name-field { flex: 1; min-width: 0; }
.omnimux-products-grid-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.omnimux-products-span2 { grid-column: 1 / -1; }
.omnimux-products-textarea {
  width: 100%;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 13px;
  color: inherit;
  background: transparent;
  box-sizing: border-box;
  resize: vertical;
  font: inherit;
}
.omnimux-products-strategy {
  border-top: 1px solid var(--dsw-alias-border-l2);
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.omnimux-products-strategy-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.omnimux-products-strategy-title { font-size: 13px; font-weight: 500; }
.omnimux-products-strategy-hint {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  margin-top: 2px;
}
.omnimux-products-drop {
  width: 100%;
  min-height: 96px;
  border: 1px dashed var(--dsw-alias-border-l4);
  border-radius: 12px;
  color: var(--dsw-alias-label-tertiary);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 13px;
  padding: 16px;
  box-sizing: border-box;
  text-align: center;
}
.omnimux-products-drop-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.omnimux-products-filelist {
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-products-filelist li {
  display: flex;
  flex-wrap: nowrap;
  gap: 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  align-items: center;
  min-width: 0;
}
/* The row currently serving as the cover: a straight left rule plus a surface tint. */
.omnimux-products-filelist-row {
  padding: 6px 8px;
  border-radius: 6px;
  border-left: 2px solid transparent;
  background: var(--dsw-alias-bg-layer-1);
  border-top: 1px solid var(--dsw-alias-border-l1);
  border-right: 1px solid var(--dsw-alias-border-l1);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  box-sizing: border-box;
}
.omnimux-products-filelist-row.is-cover {
  background: var(--dsw-alias-bg-module-platform);
  border-left-color: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary);
}
.omnimux-products-filelist-row.is-missing {
  background: var(--dsw-alias-bg-layer-1);
  border-left-color: var(--dsw-alias-state-warn-primary);
  color: var(--dsw-alias-label-secondary);
}
.omnimux-products-media-kind-icon {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.omnimux-products-media-kind-icon:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omnimux-products-media-kind-static {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-tertiary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.omnimux-products-filelist-main {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow: hidden;
}
.omnimux-products-filelist-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.omnimux-products-filelist-meta {
  font-size: 11px;
  line-height: 15px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-products-filelist-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.omnimux-products-media-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 15px;
  font-weight: 500;
  background: var(--dsw-alias-bg-module-platform);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.omnimux-products-media-badge-missing {
  background: var(--dsw-alias-state-warn-tertiary);
  border-color: var(--dsw-alias-state-warn-secondary);
  color: var(--dsw-alias-state-warn-label);
}
.omnimux-products-thumb-wrap {
  position: relative;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.omnimux-products-thumb-button {
  all: unset;
  display: block;
  cursor: zoom-in;
  border-radius: 8px;
  overflow: hidden;
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  line-height: 0;
}
.omnimux-products-thumb-button:hover {
  transform: scale(1.05);
  box-shadow: 0 0 0 2px var(--dsw-alias-button-primary-fill);
}
.omnimux-products-thumb-button:focus-visible {
  outline: 2px solid var(--dsw-alias-button-primary-fill);
  outline-offset: 2px;
}
.omnimux-products-media-thumb {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 8px;
  object-fit: cover;
  background: var(--dsw-alias-bg-module-platform);
  display: block;
}
.omnimux-products-thumb-popover {
  position: absolute;
  left: calc(100% + 12px);
  top: 50%;
  transform: translateY(-50%) scale(0.95);
  z-index: 120;
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: 12px;
  padding: 8px;
  box-shadow: var(--dsw-shadow-lv2, 0 16px 36px rgba(0, 0, 0, 0.45));
  transition: opacity var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              visibility var(--omnimux-motion-dur-base, 200ms);
  width: 190px;
  box-sizing: border-box;
}
.omnimux-products-thumb-wrap:hover .omnimux-products-thumb-popover,
.omnimux-products-thumb-button:focus-visible + .omnimux-products-thumb-popover {
  opacity: 1;
  visibility: visible;
  transform: translateY(-50%) scale(1);
}
.omnimux-products-popover-image {
  width: 100%;
  height: 174px;
  object-fit: contain;
  border-radius: 8px;
  background: var(--dsw-alias-bg-module-platform);
  display: block;
}
.omnimux-products-popover-footer {
  margin-top: 6px;
  padding: 0 4px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.omnimux-products-popover-hint {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-products-lightbox-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-mask-1);
  padding: 24px;
  box-sizing: border-box;
  animation: omnimux-products-fade-in var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-products-lightbox-container {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  max-width: 90vw;
  max-height: 90vh;
}
.omnimux-products-lightbox-image {
  max-width: 90vw;
  max-height: 82vh;
  object-fit: contain;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l3);
  box-shadow: var(--dsw-shadow-lv3, 0 24px 64px rgba(0, 0, 0, 0.75));
  display: block;
}
.omnimux-products-lightbox-caption {
  margin-top: 12px;
  padding: 4px 12px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  max-width: 80vw;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-products-lightbox-close {
  position: absolute !important;
  top: 20px;
  right: 20px;
  background: var(--dsw-alias-bg-layer-2) !important;
  border: 1px solid var(--dsw-alias-border-l2) !important;
  color: var(--dsw-alias-label-primary) !important;
  border-radius: 50% !important;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) !important;
}
.omnimux-products-lightbox-close:hover {
  background: var(--dsw-alias-bg-layer-3) !important;
  transform: scale(1.08);
}
.omnimux-products-filelist-name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
}

/* Asset library link picker & material preview modals (opaque L2 surface, zero backdrop-filter) */
.omnimux-products-asset-picker-modal.omnimux-products-asset-picker-modal,
.omnimux-products-material-preview-modal.omnimux-products-material-preview-modal {
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
}
.omnimux-products-asset-picker-body,
.omnimux-products-material-preview-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 220px;
  max-height: 62vh;
  min-width: 0;
}
.omnimux-products-asset-picker-toolbar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: none;
}
.omnimux-products-asset-picker-search-row {
  display: flex;
  align-items: center;
  width: 100%;
  min-width: 0;
}
.omnimux-products-asset-picker-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.omnimux-products-asset-picker-chip {
  border-radius: 999px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-products-asset-picker-chip.is-active {
  background: var(--dsw-alias-appearance-selected-fill);
  border: 1px solid var(--dsw-alias-appearance-selected-border);
  color: var(--dsw-alias-label-primary);
}
.omnimux-products-asset-picker-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.omnimux-products-asset-picker-status {
  margin: 0;
  padding: 20px 12px;
  text-align: center;
  font-size: 13px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-products-asset-picker-error {
  margin: 0;
  padding: 16px 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  text-align: center;
  font-size: 13px;
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-products-asset-picker-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.omnimux-products-asset-picker-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 52px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  cursor: pointer;
  box-sizing: border-box;
  min-width: 0;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-products-asset-picker-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l2);
}
.omnimux-products-asset-picker-row.is-selected {
  background: var(--dsw-alias-appearance-selected-fill);
  border-color: var(--dsw-alias-appearance-selected-border);
}
.omnimux-products-asset-picker-row.is-linked {
  opacity: 0.65;
  cursor: default;
}
.omnimux-products-asset-picker-row.is-static {
  cursor: default;
}
.omnimux-products-asset-picker-row:focus-visible {
  outline: 2px solid var(--dsw-alias-button-primary-fill);
  outline-offset: 1px;
}
.omnimux-products-asset-picker-check {
  flex: none;
  width: 16px;
  height: 16px;
  border-radius: 4px;
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-base);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-on-color);
}
.omnimux-products-asset-picker-row.is-selected .omnimux-products-asset-picker-check,
.omnimux-products-asset-picker-row.is-linked .omnimux-products-asset-picker-check {
  background: var(--dsw-alias-button-primary-fill);
  border-color: var(--dsw-alias-button-primary-fill);
}
.omnimux-products-asset-picker-thumb {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 6px;
  overflow: hidden;
  background: var(--dsw-alias-bg-module-platform);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.omnimux-products-asset-picker-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omnimux-products-asset-picker-thumb-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-products-asset-picker-info {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omnimux-products-asset-picker-name-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.omnimux-products-asset-picker-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.omnimux-products-asset-picker-meta {
  font-size: 11px;
  line-height: 15px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-products-asset-picker-drill {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.omnimux-products-asset-picker-crumb {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-products-asset-picker-crumb-text {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-products-asset-picker-footer {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.omnimux-products-asset-picker-count {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-products-asset-picker-footer-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.omnimux-products-material-text-pre {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-y: auto;
  max-height: 52vh;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
.omnimux-products-material-media-el {
  max-width: 100%;
  max-height: 52vh;
  object-fit: contain;
  border-radius: 8px;
  background: var(--dsw-alias-bg-base);
  display: block;
  margin: 0 auto;
}
.omnimux-products-material-audio-el {
  width: 100%;
  margin: 16px 0;
}
.omnimux-products-categories { display: flex; flex-direction: column; gap: 8px; }
.omnimux-products-tags { display: flex; flex-wrap: wrap; gap: 6px; }
.omnimux-products-tag {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-module-platform);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.omnimux-products-tag-remove { flex: none; }
.omnimux-products-section { display: flex; flex-direction: column; gap: 8px; }
.omnimux-products-section-title { font-size: 13px; font-weight: 500; }
.omnimux-products-section-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.omnimux-products-seg-row {
  display: grid;
  grid-template-columns: 1fr 96px 28px;
  gap: 6px;
}
.omnimux-products-comp-row {
  display: grid;
  grid-template-columns: 1fr 1fr 28px;
  gap: 6px;
}
.omnimux-products-label {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  margin: 0;
}

/* Strategy fields: one persistent label per control.
   The metrics mirror the kit InputField label (12px / 16px / 500 /
   label-secondary) so a kit field and a plugin textarea read identically. */
.omnimux-products-field {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.omnimux-products-field-control {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.omnimux-products-field-label {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-products-field-label-text {
  min-width: 0;
  overflow-wrap: anywhere;
}
/* The inline "one per line" hint, e.g. 产品供给（每行一项）. The separator is
   parentheses-free whitespace, keeping screen reader output clean. */
.omnimux-products-field-tag {
  flex: none;
  font-size: 12px;
  line-height: 16px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-products-seg-pct {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.omnimux-products-seg-pct > :first-child {
  flex: 1;
  min-width: 0;
}
.omnimux-products-seg-unit {
  flex: none;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

/* One angle, one card: a bounded surface with its own header, so the angle
   boundaries stay readable at a glance. */
.omnimux-products-angle-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.omnimux-products-angle-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-products-angle-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-products-angle-index {
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-products-angle-priority {
  flex: none;
}
.omnimux-products-angle-remove {
  margin-left: auto;
}
.omnimux-products-state-importing {
  opacity: 0.78;
}
.omnimux-products-state-import-failed {
  border-color: var(--dsw-alias-state-error-primary);
}
.omnimux-products-import-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

@keyframes omnimux-products-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes omnimux-products-menu-in {
  from { opacity: 0.94; transform: translateY(-4px) scale(0.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes omnimux-products-banner-in {
  from { opacity: 0.94; transform: translateY(-4px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-products-url-import-status,
  .omnimux-products-menu-card,
  .omnimux-products-selection,
  .omnimux-products-error,
  .omnimux-products-subscreen,
  .omnimux-products-lightbox-backdrop {
    animation: none;
  }
  .omnimux-products-thumb-button,
  .omnimux-products-thumb-popover,
  .omnimux-products-lightbox-close,
  .omnimux-products-asset-picker-row {
    transition: none;
  }
  .omnimux-products-thumb-button:hover,
  .omnimux-products-lightbox-close:hover {
    transform: none;
  }
}
`

export function injectProductsStyles() {
  if (typeof document === 'undefined') return
  let styleNode = document.getElementById(STYLES_ID)
  if (!styleNode) {
    styleNode = document.createElement('style')
    styleNode.id = STYLES_ID
    document.head.appendChild(styleNode)
  }
  if (styleNode.textContent !== PRODUCTS_CSS) styleNode.textContent = PRODUCTS_CSS
}
