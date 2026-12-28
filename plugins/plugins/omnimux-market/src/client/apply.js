    import React from "react";
    import { createWorkbenchSidebarEntry } from "dsh-ui-kit/sidebar-entry";
    import { registerNativeWorkbenchTab } from "@omnimux/client-shared/native-workbench-tab";
    import * as SkillShelf from "./skill-picker-logic.js";
    import { EN, ZH, lookup } from "./i18n.js";
    import { marketRuntime } from "./runtime-state.js";
    import { DEFAULT_MARKET_EXPERTS, buildExpertStartersLookup, renderPlazaIcon } from "./plaza/plazaUtils.js";

    const h = React.createElement;
    const { useEffect, useState } = React;
    const PLAZA_TAB_ID = "omnimux-market:plaza";

    let cachedStagePromise = null;
    let cachedStageModule = null;
    function loadStageChunk() {
      if (cachedStageModule) return Promise.resolve(cachedStageModule);
      if (!cachedStagePromise) {
        const loader = typeof __dshLoadChunk === "function" ? __dshLoadChunk : null;
        if (!loader) return Promise.reject(new Error("omnimux-market: lazy chunk loader unavailable"));
        cachedStagePromise = Promise.resolve()
          .then(() => loader("./client.stage.js"))
          .then((mod) => {
            if (typeof mod?.ensureCss === "function") mod.ensureCss();
            cachedStageModule = mod;
            return mod;
          })
          .catch((err) => { cachedStagePromise = null; throw err; });
      }
      return cachedStagePromise;
    }

    function makeLazyView(exportName, { fallback = null } = {}) {
      return function LazyMarketView(props) {
        const [state, setState] = useState(() => ({ mod: cachedStageModule, error: null }));
        const [attempt, setAttempt] = useState(0);
        useEffect(() => {
          if (state.mod) return undefined;
          let cancelled = false;
          loadStageChunk()
            .then((mod) => { if (!cancelled) setState({ mod, error: null }); })
            .catch((error) => { if (!cancelled) setState({ mod: null, error }); });
          return () => { cancelled = true; };
        }, [state.mod, attempt]);
        const Comp = state.mod?.[exportName];
        if (!Comp) {
          if (!fallback) return null;
          return h(
            "div",
            { role: state.error ? "alert" : "status", style: { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "12px", height: "100%", color: "var(--dsw-alias-label-secondary)", background: "var(--dsw-alias-bg-base)" } },
            state.error
              ? [h("span", { key: "m" }, "加载失败"), h("button", { key: "r", type: "button", onClick: () => { setState({ mod: null, error: null }); setAttempt((n) => n + 1); } }, "重试")]
              : null,
          );
        }
        return h(Comp, props);
      };
    }

    const LazyPlazaView = makeLazyView("PlazaView", { fallback: true });
    const LazyConfigCard = makeLazyView("ConfigCard");
    const LazySearchToolView = makeLazyView("SearchToolView");
    const LazyPlazaSearchToolView = makeLazyView("PlazaSearchToolView");
    const LazyListToolView = makeLazyView("ListToolView");

    function LazySkillPickerButton(props) {
      const [mod, setMod] = useState(() => cachedStageModule);
      const [pendingOpen, setPendingOpen] = useState(false);
      const [loadError, setLoadError] = useState(false);
      useEffect(() => {
        if (!pendingOpen || mod) return undefined;
        let cancelled = false;
        loadStageChunk().then((loaded) => {
          if (!cancelled) {
            setLoadError(false);
            setMod(loaded);
          }
        }).catch((err) => {
          console.warn(`[omnimux-market] lazy skill picker load failed: ${err instanceof Error ? err.message : String(err)}`);
          if (!cancelled) {
            setLoadError(true);
            setPendingOpen(false);
          }
        });
        return () => { cancelled = true; };
      }, [pendingOpen, mod]);
      if (mod?.SkillPickerButton) return h(mod.SkillPickerButton, pendingOpen ? { ...props, defaultOpen: true } : props);
      const label = lookup("picker.title") || "Skill";
      const loadFailLabel = lookup("picker.loadFail");
      return h("button", {
        type: "button",
        "aria-label": label,
        title: loadError ? (loadFailLabel && loadFailLabel !== "picker.loadFail" ? loadFailLabel : label) : label,
        "data-omnimux-market-skill-picker": loadError ? "error" : "lazy",
        onPointerEnter: () => { void loadStageChunk().then((loaded) => { setLoadError(false); setMod(loaded); }).catch(() => {}); },
        onClick: () => { setLoadError(false); setPendingOpen(true); },
        style: {
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 28,
          height: 28,
          padding: 0,
          border: "none",
          borderRadius: 8,
          background: "transparent",
          color: "var(--dsw-alias-label-secondary, inherit)",
          cursor: "pointer",
        },
      }, h("svg", {
        width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", "aria-hidden": "true",
      }, h("path", { d: "M12 5v16", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round" }),
         h("path", { d: "M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round" })));
    }

    const inject = ["slots", "sessions"];
    // rc.6 list slots require `id`; rc.7+ keyed slots require `key`. Pass both.
    function registerSlot(slots, options, component) {
      const next = { ...options };
      if (next.id == null && next.key != null) next.id = String(next.key);
      if (next.key == null && next.id != null) next.key = next.id;
      return slots.register(next, component);
    }
    function apply(ctx) {
      const slots = ctx.slots;
      const sessions = ctx.sessions;
      marketRuntime.plazaSessions = sessions;
      try {
        // 不直接读 ctx.uiWorkspace：Cordis 客户端 Proxy 对未 inject 的服务会 throw。
        // uiWorkspace 是可选能力，懒取不到就保留 null，由 createReadySkillSession 回落 sessions.open。
        marketRuntime.plazaUiWorkspace = (typeof ctx.get === "function" ? ctx.get("uiWorkspace") : null) ?? marketRuntime.plazaUiWorkspace;
      } catch (err) {
        // 老壳没有 uiWorkspace：保留 null，由 createReadySkillSession 回落 sessions.open。
        console.debug("[omnimux-market] lazy uiWorkspace lookup failed:", err);
      }
      // pluginNavigation 仅在当前 Peer 具备 pluginManager/listBundles 权限时由 ui-plugin-manager 提供；
      // 严禁写入顶层 inject 或直接读 ctx.pluginNavigation，避免受限 Peer 卡在 waiting for activation。
      const getPluginNavigation = () => {
        if (typeof ctx.get !== "function") return undefined;
        try {
          return ctx.get("pluginNavigation") ?? undefined;
        } catch (err) {
          console.debug("[omnimux-market] lazy pluginNavigation lookup failed:", err);
          return undefined;
        }
      };
      const bindPluginNavigation = () => {
        marketRuntime.getPluginNavigation = getPluginNavigation;
        return () => {
          if (marketRuntime.getPluginNavigation === getPluginNavigation) {
            marketRuntime.getPluginNavigation = null;
          }
        };
      };
      if (typeof ctx.effect === "function") {
        ctx.effect(bindPluginNavigation, "omnimux-market-plugin-navigation");
      } else {
        bindPluginNavigation();
      }
      if (typeof ctx.inject === "function") {
        // 可选服务只能 ctx.inject 懒挂：写进顶层 inject 会让老壳整个插件停在 waiting for activation。
        ctx.inject(["uiWorkspace"], (c) => {
          try {
            marketRuntime.plazaUiWorkspace = c.uiWorkspace ?? c.get?.("uiWorkspace") ?? marketRuntime.plazaUiWorkspace;
          } catch {}
        });
        ctx.inject(["remote"], (c) => {
          try {
            marketRuntime.plazaRemote = c.remote ?? c.get?.("remote") ?? marketRuntime.plazaRemote;
          } catch {}
        });
        ctx.inject(["workspaces"], (c) => {
          try {
            marketRuntime.plazaWorkspaces = c.workspaces ?? c.get?.("workspaces");
          } catch {}
        });
      }
      if (!slots) return;
      ctx.inject(["locale"], (c) => {
        if (c.locale) {
          const bindLocale = () => {
            marketRuntime.locale = c.locale;
            return () => {
              if (marketRuntime.locale === c.locale) marketRuntime.locale = null;
            };
          };
          const syncSidebarLocale = () => {
            if (typeof window !== "undefined") {
              const entryLabel = document.querySelector(".omnimux-market-entry .omnimux-sidebar-nav-entry-label");
              const entryBtn = document.querySelector(".omnimux-market-entry");
              const titleText = lookup("plaza.title") || "Skills & Experts";
              if (entryLabel) entryLabel.textContent = titleText;
              if (entryBtn) {
                entryBtn.title = titleText;
                entryBtn.setAttribute("aria-label", titleText);
              }
            }
          };
          try {
            if (typeof c.effect === "function") {
              c.effect(bindLocale, "omnimux-market-locale-ref");
            } else {
              bindLocale();
            }
            if (typeof c.locale.subscribe === "function") {
              if (typeof c.effect === "function") {
                c.effect(() => {
                  const unsub = c.locale.subscribe(syncSidebarLocale);
                  return typeof unsub === "function" ? unsub : () => {};
                }, "omnimux-market-sidebar-locale-sync");
              } else {
                c.locale.subscribe(syncSidebarLocale);
              }
            }
          } catch {}
        }
        if (!c.locale || typeof c.locale.register !== "function") return;
        const registerLocales = () => {
          try {
            return c.locale.register("omnimux-market", { zh: ZH, en: EN });
          } catch {
            return () => {};
          }
        };
        if (typeof c.effect === "function") {
          c.effect(registerLocales, "omnimux-market-locale");
        } else {
          registerLocales();
        }
      });
      // css.js loads lazily with client.stage.js

      // 出厂预设技能库的**跨插件只读通道**。
      //
      // 技能数据（`catalog/preset-skills.json`）由本插件拥有；中枢（omnimux）不得
      // 导入本插件的私有模块，因此把「按 slug 解析一款已内置技能」这一件事
      // 收敛成一个窄接口挂到 window 上，与 `__omnimuxStage` / `__omnimuxWorkbench`
      // / `__omnimuxAttachments` 等既有跨插件 seam 同一形态。
      // 输入框下方的快捷方式据此判断「技能缺失即不渲染」。
      //
      // 通道**只收 slug、不收 sessionId，属有意设计**：`preset-skills.json` 是出厂
      // 预设的全局只读目录，解析结果与会话无关；加上会话 id 反而会让人以为存在
      // 会话级技能解析，诱导出第二份真源。会话级状态一律留在消费方自己的 store 里。
      if (typeof window !== "undefined") {
        ctx.effect(() => {
          const api = {
            resolvePresetSkill: (slug) => {
              try {
                return SkillShelf.findPresetSkill(slug);
              } catch {
                return null;
              }
            },
          };
          window.__omnimuxSkillLibrary = api;
          const startersSeam = typeof buildExpertStartersLookup === "function"
            ? buildExpertStartersLookup(typeof DEFAULT_MARKET_EXPERTS !== "undefined" ? DEFAULT_MARKET_EXPERTS : [])
            : null;
          if (startersSeam) window.__omnimuxExpertStarters = startersSeam;
          return () => {
            if (window.__omnimuxSkillLibrary === api) delete window.__omnimuxSkillLibrary;
            if (startersSeam && window.__omnimuxExpertStarters === startersSeam) delete window.__omnimuxExpertStarters;
          };
        }, "omnimux-market: preset skill library seam");
      }
      slots.inject("tool.call.toolview", () => registerSlot(
        slots,
        { name: "tool.call.toolview", key: "skillhub_search", locale: "omnimux-market" },
        LazySearchToolView,
      ));
      slots.inject("tool.call.toolview", () => registerSlot(
        slots,
        { name: "tool.call.toolview", key: "plaza_search", locale: "omnimux-market" },
        LazyPlazaSearchToolView,
      ));
      slots.inject("tool.call.toolview", () => registerSlot(
        slots,
        { name: "tool.call.toolview", key: "skillhub_list", locale: "omnimux-market" },
        LazyListToolView,
      ));
      slots.inject("settings.plugin.item", () => registerSlot(
        slots,
        { name: "settings.plugin.item", key: "omnimux-market", locale: "omnimux-market" },
        LazyConfigCard,
      ));
      // DSH 0.2.x moved a bundle's own configuration from `settings.plugin.item`
      // (keyed by settings namespace) to `plugins.bundle.config` (keyed by the
      // bundle package name) on the bundle's Plugins page. Keep both seats: the
      // retired one is inert on 0.2.x, the new one is inert on 0.1.5.
      slots.inject("plugins.bundle.config", () => registerSlot(
        slots,
        { name: "plugins.bundle.config", key: "omnimux-market", locale: "omnimux-market" },
        LazyConfigCard,
      ));
      slots.inject("conversation.input.left", () => registerSlot(
        slots,
        {
          name: "conversation.input.left",
          id: "omnimux-market-skill-picker",
          order: 10,
          label: () => lookup("picker.title") || "Skill",
          locale: "omnimux-market",
        },
        LazySkillPickerButton,
      ));

      const MARKET_ENTRY_ICON = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" preserveAspectRatio="xMidYMid meet"><rect x="1.75" y="1.75" width="5.5" height="5.5" rx="1.2" stroke="currentColor" stroke-width="1.4"/><rect x="8.75" y="1.75" width="5.5" height="5.5" rx="1.2" stroke="currentColor" stroke-width="1.4"/><rect x="1.75" y="8.75" width="5.5" height="5.5" rx="1.2" stroke="currentColor" stroke-width="1.4"/><rect x="8.75" y="8.75" width="5.5" height="5.5" rx="1.2" stroke="currentColor" stroke-width="1.4"/></svg>';

      function mountSidebarEntry() {
        return createWorkbenchSidebarEntry({
          id: "omnimux-market",
          rank: 4.1,
          tabId: PLAZA_TAB_ID,
          label: () => lookup("plaza.title") || "Skills & Experts",
          iconSvg: MARKET_ENTRY_ICON,
          access: "offline",
          customClassName: "omnimux-market-entry",
          datasetKey: "data-omnimux-market-entry",
          extraDatasetKeys: ["data-omnimux-esc-entry"],
          titleAttr: true,
        });
      }

      if (typeof ctx.effect === "function") {
        ctx.effect(() => mountSidebarEntry(), "omnimux-market-sidebar-entry");
      } else {
        mountSidebarEntry();
      }

      if (typeof ctx.inject === "function") {
        ctx.inject(["sidebarRight", "sidebarRightTabs", "slots"], (inner) => {
          const sidebarRight = inner.sidebarRight ?? inner.get?.("sidebarRight");
          const sidebarRightTabs = inner.sidebarRightTabs ?? inner.get?.("sidebarRightTabs");
          const innerSlots = inner.slots ?? inner.get?.("slots");
          if (!sidebarRightTabs || typeof sidebarRightTabs.register !== "function" || !innerSlots) return;
          try {
            window.__omnimuxWorkbench?.bind?.({ sidebarRight, sidebarRightTabs });
          } catch (error) {
            console.debug("[omnimux-market] workbench bind unavailable:", error);
          }
          let localeService = undefined;
          try {
            localeService = typeof ctx.get === "function" ? ctx.get("locale") : undefined;
          } catch (error) {
            console.debug("[omnimux-market] lazy locale lookup failed:", error);
          }
          const registerPlazaTab = () => registerNativeWorkbenchTab({
            sidebarRightTabs,
            slots: innerSlots,
            locale: localeService,
            inject: typeof inner.inject === "function" ? inner.inject.bind(inner) : (typeof ctx.inject === "function" ? ctx.inject.bind(ctx) : undefined),
          }, {
            id: PLAZA_TAB_ID,
            title: () => lookup("plaza.title") || "Skills & Experts",
            icon: renderPlazaIcon,
            order: 25,
            hidden: false,
            single: true,
            component: (props) => h(LazyPlazaView, { ...props }),
          });
          const registerEffect = typeof inner.effect === "function" ? inner.effect.bind(inner) : (typeof ctx.effect === "function" ? ctx.effect.bind(ctx) : null);
          if (registerEffect) {
            registerEffect(() => registerPlazaTab(), "omnimux-market: plaza tab");
          } else {
            registerPlazaTab();
          }
        });
      }
    }

    export { inject, apply };
