/**
 * @file plugins-column.js
 * OmniMux 插件专栏：消费单一目录真源与活跃 Profile 运行态已安装列表，如实呈现四档状态。
 */

import { h } from "./boot.js";
import { marketRuntime } from "./runtime-state.js";
import {
  OMNIMUX_PLUGIN_CATEGORIES,
  OMNIMUX_PLUGINS_CATALOG,
  OMNIMUX_PLUGIN_BY_ID,
  PREVIEW_PLUGINS_CATALOG,
} from "../builtin-plugins-catalog.js";

function renderPluginIconSvg(iconKey) {
  const p = {
    width: 18,
    height: 18,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
  };

  switch (iconKey) {
    case "inspiration":
      return h("svg", p,
        h("path", { d: "M9 18h6M10 22h4" }),
        h("path", { d: "M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5.76.76 1.23 1.52 1.41 2.5" }),
      );
    case "assets":
      return h("svg", p,
        h("rect", { x: "2", y: "4", width: "20", height: "5", rx: "2" }),
        h("path", { d: "M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9M10 13h4" }),
      );
    case "products":
      return h("svg", p,
        h("path", { d: "M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" }),
        h("path", { d: "M3 6h18M16 10a4 4 0 0 1-8 0" }),
      );
    case "influencer":
      return h("svg", p,
        h("circle", { cx: "11", cy: "8", r: "4" }),
        h("path", { d: "M4 20a7 7 0 0 1 14 0" }),
        h("path", { d: "M19 3v4M17 5h4" }),
      );
    case "clip":
      return h("svg", p,
        h("path", { d: "M20.2 6 3 11l-.9-2.4 17.2-5Z" }),
        h("path", { d: "m6.2 5.3 3.1 4M12.4 3.4l3.1 4" }),
        h("rect", { width: "20", height: "12", x: "2", y: "8", rx: "2" }),
      );
    case "video":
      return h("svg", p,
        h("rect", { width: "20", height: "20", x: "2", y: "2", rx: "2.18" }),
        h("path", { d: "M7 2v20M17 2v20M2 12h20M2 7h5M2 17h5M17 17h5M17 7h5" }),
      );
    case "viewer":
      return h("svg", p,
        h("path", { d: "M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" }),
        h("circle", { cx: "12", cy: "12", r: "3" }),
      );
    case "publish":
      return h("svg", p,
        h("circle", { cx: "18", cy: "5", r: "3" }),
        h("circle", { cx: "6", cy: "12", r: "3" }),
        h("circle", { cx: "18", cy: "19", r: "3" }),
        h("line", { x1: "8.59", x2: "15.42", y1: "13.51", y2: "17.49" }),
        h("line", { x1: "15.41", x2: "8.59", y1: "6.51", y2: "10.49" }),
      );
    case "accounts":
      return h("svg", p,
        h("path", { d: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" }),
        h("circle", { cx: "9", cy: "7", r: "4" }),
        h("path", { d: "M22 21v-2a4 4 0 0 0-3-3.87" }),
        h("path", { d: "M16 3.13a4 4 0 0 1 0 7.75" }),
      );
    case "analytics":
      return h("svg", p,
        h("line", { x1: "18", x2: "18", y1: "20", y2: "10" }),
        h("line", { x1: "12", x2: "12", y1: "20", y2: "4" }),
        h("line", { x1: "6", x2: "6", y1: "20", y2: "14" }),
      );
    case "tiktok-selection":
      return h("svg", p,
        h("polyline", { points: "22 7 13.5 15.5 8.5 10.5 2 17" }),
        h("polyline", { points: "16 7 22 7 22 13" }),
      );
    case "workflow":
      return h("svg", p,
        h("line", { x1: "6", x2: "6", y1: "3", y2: "15" }),
        h("circle", { cx: "18", cy: "6", r: "3" }),
        h("circle", { cx: "6", cy: "18", r: "3" }),
        h("path", { d: "M18 9a9 9 0 0 1-9 9" }),
      );
    case "browser":
      return h("svg", p,
        h("circle", { cx: "12", cy: "12", r: "10" }),
        h("line", { x1: "2", x2: "22", y1: "12", y2: "12" }),
        h("path", { d: "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" }),
      );
    case "bots":
      return h("svg", p,
        h("rect", { width: "16", height: "12", x: "4", y: "8", rx: "2" }),
        h("path", { d: "M12 4v4M9 14h.01M15 14h.01" }),
      );
    case "social":
      return h("svg", p,
        h("circle", { cx: "9", cy: "8", r: "4" }),
        h("path", { d: "M2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1" }),
        h("circle", { cx: "18", cy: "9", r: "2.5" }),
        h("path", { d: "M18.5 14a4 4 0 0 1 3.5 4v1" }),
      );
    case "core":
      return h("svg", p,
        h("rect", { x: "4", y: "4", width: "16", height: "16", rx: "2" }),
        h("rect", { x: "9", y: "9", width: "6", height: "6" }),
        h("path", { d: "M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" }),
      );
    case "market":
    default:
      return h("svg", p,
        h("circle", { cx: "12", cy: "8", r: "6" }),
        h("path", { d: "M15.477 12.89 17 22l-5-3-5 3 1.523-9.11" }),
      );
  }
}

function translateSafe(tr, key, fallback) {
  if (typeof tr === "function") {
    const val = tr(key);
    if (val && val !== key) return val;
  }
  return fallback;
}

function resolvePluginBadge(plugin, isEn, tr) {
  if (plugin.isProtected) {
    return {
      className: "sh-tag blue",
      text: translateSafe(tr, "pluginsColumn.coreBadge", isEn ? "Core" : "核心内置"),
    };
  }
  if (plugin.tier === "beta") {
    return {
      className: "sh-tag orange",
      text: translateSafe(tr, "pluginsColumn.betaBadge", isEn ? "Beta" : "内测版"),
    };
  }
  if (plugin.tier === "alpha") {
    return {
      className: "sh-tag",
      text: translateSafe(tr, "pluginsColumn.alphaBadge", isEn ? "Dev Only" : "本地研发"),
    };
  }
  return {
    className: "sh-tag builtin-quiet",
    text: translateSafe(tr, "pluginsColumn.builtinBadge", isEn ? "Built-in" : "已内置"),
  };
}

function resolveDisplayedPlugins(opts) {
  const { installedPlugins, pluginsStatus, releaseChannel } = opts;
  if (Array.isArray(installedPlugins)) {
    const resolved = [];
    const seen = new Set();
    for (const item of installedPlugins) {
      if (!item || typeof item.id !== "string" || seen.has(item.id)) continue;
      const canonical = OMNIMUX_PLUGIN_BY_ID.get(item.id);
      if (!canonical) continue;
      if (releaseChannel !== "development" && canonical.tier === "alpha") continue;
      seen.add(item.id);
      resolved.push({
        ...canonical,
        isProtected: Boolean(canonical.isProtected || item.isProtected),
      });
    }
    return resolved;
  }
  if (!pluginsStatus) {
    return PREVIEW_PLUGINS_CATALOG;
  }
  return [];
}

function renderPluginChevronSvg() {
  return h("svg", {
    className: "sh-plugin-chevron",
    width: 14,
    height: 14,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
  }, h("path", { d: "m9 18 6-6-6-6" }));
}

function releaseActiveProductStage(win, doc) {
  const targetWin = win ?? (typeof window !== "undefined" ? window : undefined);
  const targetDoc = doc ?? (typeof document !== "undefined" ? document : undefined);
  const dataset = targetDoc?.documentElement?.dataset;
  const current = dataset?.dshProductStage;
  if (!current) return false;
  try {
    targetWin?.__omnimuxStage?.release?.(current);
  } catch (err) {
    console.debug("[omnimux-market] release product stage failed:", err);
  }
  try {
    if (dataset.dshProductStage === current) delete dataset.dshProductStage;
  } catch (err) {
    console.debug("[omnimux-market] clear product stage dataset failed:", err);
  }
  try {
    if (targetWin && typeof targetWin.dispatchEvent === "function" && typeof CustomEvent === "function") {
      targetWin.dispatchEvent(new CustomEvent("dsh-product-stage", { detail: { id: null } }));
    }
  } catch (err) {
    console.debug("[omnimux-market] dispatch product stage release event failed:", err);
  }
  return true;
}

function openHostPluginDetail(packageName, options = {}) {
  const pkg = typeof packageName === "string" ? packageName.trim() : "";
  if (!pkg) return { ok: false, reason: "invalid" };
  const nav = Object.prototype.hasOwnProperty.call(options, "pluginNavigation")
    ? options.pluginNavigation
    : (typeof marketRuntime.getPluginNavigation === "function"
      ? marketRuntime.getPluginNavigation()
      : undefined);
  if (typeof nav?.openBundle !== "function") {
    return { ok: false, reason: "unavailable" };
  }
  try {
    nav.openBundle(pkg);
    releaseActiveProductStage(options.win, options.doc);
    return { ok: true };
  } catch (err) {
    console.warn("[omnimux-market] openBundle failed:", err);
    return {
      ok: false,
      reason: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

function renderPluginRowCard(plugin, opts) {
  const { isEn, tr, onOpenPlugin } = opts;
  const isZh = !isEn;
  const title = isZh ? plugin.titleZh : plugin.titleEn;
  const desc = isZh ? plugin.descZh : plugin.descEn;
  const isLocked = Boolean(plugin.isProtected);
  const canOpen = typeof onOpenPlugin === "function";
  const badge = resolvePluginBadge(plugin, isEn, tr);
  const openDetailHint = translateSafe(tr, "pluginsColumn.openDetail", isEn ? "View plugin details" : "查看插件详情");
  const children = [
    h("div", { className: "sh-plugin-icon-wrap" },
      renderPluginIconSvg(plugin.iconKey),
    ),
    h("div", { className: "sh-plugin-info" },
      h("div", { className: "sh-plugin-name" }, title),
      h("div", { className: "sh-plugin-desc" }, desc),
    ),
    h("div", { className: "sh-plugin-switch-cell" },
      h("span", { className: badge.className }, badge.text),
      canOpen ? renderPluginChevronSvg() : null,
    ),
  ];

  if (canOpen) {
    // exempt-ui01 clickable plugin detail card
    return h("button", {
      key: plugin.id,
      type: "button",
      className: "sh-plugin-card is-clickable" + (isLocked ? " is-locked" : ""),
      "data-plugin-id": plugin.id,
      "data-plugin-tier": plugin.tier,
      title: openDetailHint,
      onClick: () => onOpenPlugin(plugin),
    }, ...children);
  }

  return h("div", {
    key: plugin.id,
    className: "sh-plugin-card" + (isLocked ? " is-locked" : ""),
    "data-plugin-id": plugin.id,
    "data-plugin-tier": plugin.tier,
  }, ...children);
}

function renderSkeletonCards() {
  const cards = [];
  for (let i = 0; i < 6; i += 1) {
    cards.push(
      h("div", { key: `sk-${i}`, className: "sh-plugin-card is-skeleton" },
        h("div", { className: "sh-plugin-skeleton-icon" }),
        h("div", { className: "sh-plugin-skeleton-lines" },
          h("div", { className: "sh-plugin-skeleton-line" }),
          h("div", { className: "sh-plugin-skeleton-line short" }),
        ),
        h("div", { className: "sh-plugin-skeleton-badge" }),
      ),
    );
  }
  return h("div", { className: "sh-plugins-column-wrap" },
    h("div", { className: "sh-plugins-grid", "aria-busy": "true" }, ...cards),
  );
}

function isRenderableComponent(comp) {
  return typeof comp === "function" || (Boolean(comp) && typeof comp === "object" && "$$typeof" in comp);
}

function PluginsColumnTab(opts = {}) {
  const {
    searchQuery = "",
    tr,
    isEn = false,
    installedPlugins,
    pluginsStatus,
    pluginsError,
    onRetryPlugins,
  } = opts;

  if (pluginsStatus === "loading" || pluginsStatus === "idle") {
    return renderSkeletonCards();
  }

  if (pluginsStatus === "error") {
    const errText = pluginsError || translateSafe(tr, "pluginsColumn.loadError", isEn ? "Failed to load installed plugins" : "无法加载已安装插件列表");
    const retryText = translateSafe(tr, "pluginsColumn.retry", isEn ? "Retry" : "重试");
    const btn = isRenderableComponent(opts.Button) ? opts.Button : "button";
    const retryProps = btn === "button"
      ? { type: "button", className: "sh-plugins-error-retry", onClick: onRetryPlugins }
      : { size: "sm", variant: "outline", className: "sh-plugins-error-retry", onClick: onRetryPlugins };
    return h("div", { className: "sh-plugins-error-container", role: "alert" },
      h("p", { className: "sh-plugins-error-msg" }, errText),
      typeof onRetryPlugins === "function" ? h(btn, retryProps, retryText) : null,
    );
  }

  const activeCatalog = resolveDisplayedPlugins(opts);
  const q = String(searchQuery || "").trim().toLowerCase();

  if (activeCatalog.length === 0 && !q) {
    const emptyInstalledMsg = translateSafe(tr, "pluginsColumn.emptyInstalled", isEn ? "No plugins installed in this profile" : "当前环境暂无已安装的功能插件");
    return h("div", { className: "sh-plugins-empty-container" },
      h("p", { className: "sh-mkt-status" }, emptyInstalledMsg),
    );
  }

  const filteredGroups = OMNIMUX_PLUGIN_CATEGORIES.map((cat) => {
    const catPlugins = activeCatalog.filter((it) => it.categoryId === cat.id);
    const matching = catPlugins.filter((it) => {
      if (!q) return true;
      const matchStr = `${it.titleZh} ${it.titleEn} ${it.descZh} ${it.descEn} ${it.id}`.toLowerCase();
      return matchStr.includes(q);
    });
    return {
      ...cat,
      plugins: matching,
    };
  }).filter((grp) => grp.plugins.length > 0);

  const totalMatches = filteredGroups.reduce((acc, g) => acc + g.plugins.length, 0);

  if (totalMatches === 0) {
    const emptyMsg = translateSafe(tr, "pluginsColumn.emptySearch", isEn ? "No matching plugins found" : "未找到匹配的插件");
    return h("div", { className: "sh-plugins-empty-container" },
      h("p", { className: "sh-mkt-status" }, emptyMsg),
    );
  }

  return h("div", { className: "sh-plugins-column-wrap" },
    ...filteredGroups.map((grp) =>
      h("div", { key: grp.id, className: "sh-plugins-category-group" },
        h("h3", { className: "sh-plugins-category-title" }, isEn ? grp.titleEn : grp.titleZh),
        h("div", { className: "sh-plugins-grid" },
          ...grp.plugins.map((plg) => renderPluginRowCard(plg, { isEn, tr, onOpenPlugin: opts.onOpenPlugin })),
        ),
      ),
    ),
  );
}

function renderPluginsColumnTab(opts) {
  return PluginsColumnTab(opts);
}

export {
  OMNIMUX_PLUGIN_CATEGORIES,
  OMNIMUX_PLUGINS_CATALOG,
  PREVIEW_PLUGINS_CATALOG,
  PluginsColumnTab,
  openHostPluginDetail,
  renderPluginsColumnTab,
};
