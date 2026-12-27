    import { Button, ConfirmModal, IconButton, React, h, useEffect, useState } from "./boot.js";
    import { fmt, fmtTime, iconSrc, initials } from "./format.js";
    import { catLabel, lookup, skillDesc, skillTitle, useTr } from "./i18n.js";
    import { DETAIL_TABS, TRACE } from "./constants.js";
    import { api } from "./api.js";
    import { trySkillInSession } from "./session-create.js";
    import { createPortal, fallbackPortal } from "./portal.js";

    function tSafe(tr, key, fallback, params) {
      if (typeof tr === "function") {
        const res = tr(key, params);
        if (res && res !== key) return res;
      }
      return fallback;
    }

    function Toast({ text, onDone }) {
      useEffect(() => {
        const t = setTimeout(onDone, 1600);
        return () => clearTimeout(t);
      }, [text, onDone]);
      return h("div", { className: "sh-toast" }, text);
    }

    function Icon({ item, className }) {
      const src = iconSrc(item.iconUrl);
      if (src) return h("img", { className, src, alt: "" });
      return h("div", { className }, initials(item.name || item.slug));
    }

    function Cards({ items, onOpen }) {
      const tr = useTr();
      if (!items?.length) return h("div", { className: "sh-hint" }, tr("search.empty"));
      return h(
        "div",
        { className: "sh-cards" },
        items.map((item) => {
          const meta = [
            catLabel(item, tr),
            item.downloads ? tr("meta.downloads", { n: fmt(item.downloads, tr) }) : null,
            item.version ? "v" + item.version : null,
          ].filter(Boolean).join(" / ");
          const rawTitle = typeof skillTitle === "function" ? skillTitle(item, tr) : (item.name || item.slug);
          const title = rawTitle && typeof rawTitle === "object"
            ? (rawTitle.name || rawTitle.title || item.slug || "")
            : String(rawTitle || item.slug || "");
          const rawDesc = typeof skillDesc === "function" ? skillDesc(item, tr) : (item.description || item.summary);
          const desc = rawDesc && typeof rawDesc === "object" ? "" : String(rawDesc || "");
          return h(
            Button,
            {
              key: item.slug || item.id,
              type: "button",
              variant: "ghost",
              className: "sh-card" + (item.installed ? " on" : ""),
              onClick: () => onOpen(item),
            },
            h(Icon, { item, className: "sh-icon" }),
            h("div", { className: "sh-meta" },
              h("div", { className: "sh-top" },
                h("div", { className: "sh-title", title }, title),
                item.installed ? h("span", { className: "sh-badge" }, tr("badge.installed")) : null,
              ),
              desc ? h("div", { className: "sh-desc" }, desc) : null,
              h("div", { className: "sh-footline" }, meta || item.slug),
            ),
          );
        }),
      );
    }

    function TabBar({ tab, onChange }) {
      const tr = useTr();
      return h("div", { className: "sh-tabs", role: "tablist" },
        DETAIL_TABS.map((it) => h(Button, {
          key: it.id,
          type: "button",
          role: "tab",
          variant: "ghost",
          size: "sm",
          className: "sh-tab" + (tab === it.id ? " on" : ""),
          "aria-selected": tab === it.id,
          onClick: () => onChange(it.id),
        }, tr(it.labelKey))),
      );
    }

    function normVer(v) {
      return String(v || "").trim().replace(/^v/i, "");
    }

    function VersionsPane({ data, currentVersion, installed, busy, onInstall }) {
      const tr = useTr();
      const items = data?.versions || [];
      if (!items.length) return h("p", { className: "sh-hint" }, tr("ver.none"));
      return h("div", null, items.map((v, idx) => {
        const ver = normVer(v.version);
        const current = !!installed && !!ver && normVer(currentVersion) === ver;
        return h("div", { key: ver || idx, className: "sh-ver-card" },
          h("div", { className: "sh-ver-main" },
            h("div", { className: "sh-ver-head" },
              h("b", null, "v" + ver),
              idx === 0 ? h("span", { className: "sh-tag blue" }, tr("ver.latest")) : null,
              current ? h("span", { className: "sh-tag green" }, tr("ver.current")) : null,
            ),
            h("div", { className: "sh-hint" }, fmtTime(v.createdAt, tr) || tr("ver.unknownDate")),
            h("p", { className: "sh-ver-log" }, v.changelog || tr("ver.noLog")),
          ),
          h(Button, {
            type: "button",
            size: "sm",
            variant: current ? "outline" : "primary",
            disabled: !!busy || current || !ver,
            loading: busy === ver,
            onClick: () => onInstall(ver),
          }, current ? tr("ver.this") : tr("ver.install")),
        );
      }));
    }

    function radarPoints(values, cx, cy, r) {
      return values.map((v, i) => {
        const a = -Math.PI / 2 + i * (Math.PI * 2 / 5);
        const rr = r * Math.max(0, Math.min(1, Number(v) / 5));
        return (cx + Math.cos(a) * rr).toFixed(1) + "," + (cy + Math.sin(a) * rr).toFixed(1);
      }).join(" ");
    }

    function DimIcon({ letter }) {
      const svg = { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" };
      if (letter === "T") return h("svg", svg, h("path", { d: "M12 3l8 4v5c0 5-3.4 8.4-8 9.5C7.4 20.4 4 17 4 12V7l8-4z" }));
      if (letter === "R") return h("svg", svg, h("path", { d: "M12 21V3M5 10l7-7 7 7" }));
      if (letter === "A") return h("svg", svg, h("circle", { cx: 12, cy: 12, r: 8 }), h("path", { d: "M12 8v8M8 12h8" }));
      if (letter === "C") return h("svg", svg, h("path", { d: "M5 4h11a3 3 0 010 6H5z" }), h("path", { d: "M5 10h12a3 3 0 010 6H8" }));
      return h("svg", svg, h("path", { d: "M13 3L5 14h7l-1 7 8-11h-7l1-7z" }));
    }

    function RadarChart({ scores }) {
      const cx = 90;
      const cy = 90;
      const r = 58;
      const full = TRACE.map(() => 5);
      return h("svg", { className: "sh-radar", viewBox: "0 0 180 180", width: 180, height: 180, "aria-hidden": "true" },
        [1, 2, 3, 4, 5].map((level) => h("polygon", {
          key: level,
          points: radarPoints(full.map(() => level), cx, cy, r),
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1,
        })),
        TRACE.map((d, i) => {
          const a = -Math.PI / 2 + i * (Math.PI * 2 / 5);
          return h("line", {
            key: d[0],
            x1: cx,
            y1: cy,
            x2: +(cx + Math.cos(a) * r).toFixed(1),
            y2: +(cy + Math.sin(a) * r).toFixed(1),
            stroke: "currentColor",
            strokeWidth: 1,
          });
        }),
        h("polygon", {
          points: radarPoints(scores, cx, cy, r),
          fill: "color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 16%, transparent)",
          stroke: "var(--dsw-alias-state-business-primary, #2563eb)",
          strokeWidth: 1.6,
        }),
        TRACE.map((d, i) => {
          const a = -Math.PI / 2 + i * (Math.PI * 2 / 5);
          return h("text", {
            key: "l" + d[0],
            x: +(cx + Math.cos(a) * (r + 16)).toFixed(1),
            y: +(cy + Math.sin(a) * (r + 16)).toFixed(1),
            textAnchor: "middle",
            dominantBaseline: "middle",
            fontSize: 12,
            fontWeight: 700,
            fill: d[4],
          }, d[1]);
        }),
      );
    }

    function evalGrade(score, tr) {
      const n = Number(score);
      if (!Number.isFinite(n)) return "";
      const tx = tr || lookup;
      if (n >= 4.5) return tx("grade.excellent");
      if (n >= 4) return tx("grade.good");
      if (n >= 3) return tx("grade.fair");
      return tx("grade.poor");
    }

    function StarIcon({ filled, size = 12 }) {
      return h("svg", {
        className: "sh-star-ico" + (filled ? " on" : ""),
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: filled ? "currentColor" : "none",
        stroke: "currentColor",
        strokeWidth: 2,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
      }, h("polygon", { points: "12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" }));
    }

    function StarGroup({ score }) {
      const n = Math.max(0, Math.min(5, Math.round(Number(score) || 0)));
      return h("span", { className: "sh-stars", "aria-hidden": "true" },
        [0, 1, 2, 3, 4].map((i) => h(StarIcon, { key: i, filled: i < n }))
      );
    }

    function isSafeItem(item) {
      const reports = [item?.security?.keen, item?.security?.sanbu].filter(Boolean);
      if (reports.some((r) => r.status === "malicious" || r.status === "suspicious")) return false;
      if (reports.some((r) => r.status === "benign")) return true;
      return !!(item?.integrity?.signed || item?.integrity?.contentHash);
    }

    function Marks({ item, detail }) {
      const tr = useTr();
      const grade = evalGrade(item.rating, tr);
      const rate = item.rating != null && Number.isFinite(Number(item.rating));
      const bluev = detail && item.verified;
      const safe = detail && isSafeItem(item);
      if (!rate && !bluev && !safe) return null;
      return h("div", { className: "sh-marks" },
        rate ? h("span", { className: "sh-rate", title: tr("rate.ai") },
          h(StarGroup, { score: item.rating }),
          " " + Number(item.rating).toFixed(1),
          grade ? " " + grade : "",
          detail ? " (" + tr("rate.ai") + ")" : "",
        ) : null,
        bluev ? h("span", { className: "sh-bluev", title: item.publisherName || tr("verified.account") },
          h("svg", { width: 14, height: 14, viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true" },
            h("circle", { cx: 8, cy: 8, r: 7, fill: "currentColor" }),
            h("path", { d: "M5 8.2L7 10.2L11.2 6", stroke: "var(--dsw-alias-label-primary-foreground)", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" }),
          ),
          h("span", null, item.publisherName || tr("verified")),
        ) : null,
        safe ? h("span", { className: "sh-safe", title: tr("sec.badge") },
          h(ShieldIcon),
          tr("sec.badge"),
        ) : null,
      );
    }

    function ShieldIcon() {
      return h("svg", { className: "sh-sec-ico", viewBox: "0 0 20 20", fill: "none", "aria-hidden": "true" },
        h("path", {
          d: "M3.15 2.35 10 .83l6.85 1.52c.38.09.65.42.65.82v8.32c0 1.67-.84 3.23-2.23 4.16L10 19.17l-5.27-3.52C3.34 14.72 2.5 13.16 2.5 11.49V3.17c0-.39.27-.73.65-.82Zm7.68 5.98V4.17L6.67 10h2.5v4.17L13.33 8.33H10.83Z",
          fill: "url(#shShield)",
        }),
        h("defs", null,
          h("linearGradient", { id: "shShield", x1: "10", y1: "0.83", x2: "10", y2: "19.17", gradientUnits: "userSpaceOnUse" },
            h("stop", { stopColor: "var(--dsw-alias-state-success-secondary, #A6E527)" }),
            h("stop", { offset: "1", stopColor: "var(--dsw-alias-state-success-primary, #0CBF5B)" }),
          ),
        ),
      );
    }

    function EvaluationPane({ data }) {
      const tr = useTr();
      const isEnUi = tr("locale") === "en";
      const ev = data?.evaluation;
      if (!ev) return h("p", { className: "sh-hint" }, tr("eval.none"));
      const scores = TRACE.map((d) => Number(ev.dimensions?.[d[0]]?.score) || 0);
      const grade = evalGrade(ev.score, tr);
      return h("div", null,
        h("div", { className: "sh-eval-hero" },
          h(RadarChart, { scores }),
          h("div", null,
            h("div", { className: "sh-eval-score" }, (ev.score != null ? ev.score : "-"), h("span", null, " / 5")),
            grade ? h("div", { className: "sh-eval-tag" }, tr("eval.grade", { g: grade })) : null,
            ev.userSummary ? h("p", { className: "sh-eval-sum" }, ev.userSummary) : null,
          ),
        ),
        h("div", { className: "sh-eval-h" }, tr("eval.detail")),
        TRACE.map((d) => {
          const dim = ev.dimensions?.[d[0]];
          const score = dim?.score;
          const barStyle = {
            "--bar-pct": ((Number(score) || 0) / 5 * 100) + "%",
            "--bar-tint": d[4],
          };
          return h("div", { key: d[0], className: "sh-eval-item", style: barStyle },
            h("div", { className: "sh-eval-top" },
              h("div", { className: "sh-eval-ico" }, h(DimIcon, { letter: d[1] })),
              h("div", { className: "sh-eval-name" }, tSafe(tr, "dim." + d[0], isEnUi ? d[2] : d[3])),
              h("div", { className: "sh-eval-sc" }, (score == null ? "-" : score) + " / 5"),
            ),
            h("div", { className: "sh-eval-bar" }, h("span")),
            dim?.userReason ? h("p", { className: "sh-eval-why" }, dim.userReason) : null,
          );
        }),
      );
    }

    function DetailSwitch({ checked, onChange, disabled }) {
      return h("div", {
        className: "toggle-wrap",
        role: "switch",
        "aria-checked": Boolean(checked),
        tabIndex: disabled ? -1 : 0,
        onClick: (e) => {
          e.stopPropagation();
          if (!disabled && onChange) onChange(!checked);
        },
        onKeyDown: (e) => {
          if ((e.key === "Enter" || e.key === " ") && !disabled && onChange) {
            e.preventDefault();
            e.stopPropagation();
            onChange(!checked);
          }
        },
      },
        h("div", { className: "switch-bg" + (checked ? " on" : "") },
          h("div", { className: "switch-knob" }),
        ),
      );
    }

    function DetailCard({ item, onClose, onInstalled, onUninstalled }) {
      const tr = useTr();
      const [toast, setToast] = useState("");
      const [working, setWorking] = useState("");
      const [view, setView] = useState(item);
      const [confirmUninstall, setConfirmUninstall] = useState(false);
      const [fileTree, setFileTree] = useState([]);
      const [selectedFile, setSelectedFile] = useState("SKILL.md");
      const [skillMd, setSkillMd] = useState("");
      const [metaYaml, setMetaYaml] = useState("");
      const [copied, setCopied] = useState(false);
      const [moreMenuOpen, setMoreMenuOpen] = useState(false);
      const [refDirOpen, setRefDirOpen] = useState(false);
      const [contentNonce, setContentNonce] = useState(0);
      const actionInFlightRef = React.useRef(false);

      useEffect(() => {
        setView((cur) => {
          const curKey = cur && (cur.slug || cur.token || cur.skillKey || cur.skill || cur.id);
          const nextKey = item && (item.slug || item.token || item.skillKey || item.skill || item.id);
          if (cur && curKey && curKey === nextKey) {
            return {
              ...cur,
              ...item,
              origin: item.origin || cur.origin,
              source: item.source || cur.source,
              subtitle: item.subtitle || cur.subtitle,
              license: item.license || cur.license,
              author: item.author || cur.author,
              owner: item.owner || cur.owner,
              titleZh: item.titleZh || cur.titleZh,
              titleEn: item.titleEn || cur.titleEn,
              summaryZh: item.summaryZh || cur.summaryZh,
              summaryEn: item.summaryEn || cur.summaryEn,
            };
          }
          return item;
        });
      }, [item]);

      useEffect(() => {
        let live = true;
        const slug = item.slug || item.token || item.skillKey || item.skill || "";
        if (!slug) return undefined;
        api("detail", { slug, catalogId: item.catalogId || item.id })
          .then((d) => {
            if (!live || !d) return;
            const card = (d.card && typeof d.card === "object") ? d.card : {};
            setView((cur) => ({
              ...cur,
              ...card,
              installed: d.installed ?? card.installed ?? cur.installed,
              preinstalled: d.preinstalled ?? card.preinstalled ?? cur.preinstalled,
              version: d.version || card.version || cur.version,
              description: card.description || cur.description,
              source: card.source || d.source || cur.source,
            }));
          })
          .catch(() => {});
        return () => { live = false; };
      }, [item.slug, item.token, item.skillKey, item.skill, item.catalogId, item.id]);

      useEffect(() => {
        if (!moreMenuOpen || typeof document === "undefined") return undefined;
        const onDocClick = () => setMoreMenuOpen(false);
        const onKey = (e) => {
          if (e.key === "Escape") setMoreMenuOpen(false);
        };
        document.addEventListener("click", onDocClick);
        document.addEventListener("keydown", onKey);
        return () => {
          document.removeEventListener("click", onDocClick);
          document.removeEventListener("keydown", onKey);
        };
      }, [moreMenuOpen]);

      useEffect(() => {
        let live = true;
        const slug = item.slug || item.token || item.skillKey || item.skill || "";
        if (!slug) return undefined;
        const isExternal = Boolean(view.origin === "third-party" || (view.source && view.source.type === "git"));
        api("skillContent", { slug })
          .then((d) => {
            if (!live || !d) return;
            if (d && d.found) {
              setFileTree(d.tree || []);
              setSkillMd(d.skillMd || "");
              setMetaYaml(d.metaYaml || "");
            } else if (isExternal || d.external) {
              setSkillMd("");
              setMetaYaml("");
              setFileTree([{ name: "SKILL.md", isDir: false }]);
            } else {
              setSkillMd("");
              setMetaYaml("");
              setFileTree([]);
            }
          })
          .catch(() => {});
        return () => { live = false; };
      }, [item.slug, item.token, item.skillKey, item.skill, view.installed, view.origin, contentNonce]);

      const handleInstall = async () => {
        if (actionInFlightRef.current) return;
        actionInFlightRef.current = true;
        setWorking("install");
        const slug = item.slug || item.token || item.skillKey || item.skill || "";
        const guide = view.installFlow === "session-guide" || item.installFlow === "session-guide";
        try {
          if (guide) {
            // 会话引导：装薄引导技能 + 预填提示 + 共享工具；不自动发送
            await trySkillInSession({
              ...view,
              ...item,
              slug,
              token: slug,
              catalogId: item.catalogId || item.id,
              installFlow: "session-guide",
              sessionPrefill: view.sessionPrefill || item.sessionPrefill,
              installed: false,
            });
            setView((cur) => ({ ...cur, installed: true, enabled: true }));
            item.installed = true;
            item.enabled = true;
            onInstalled?.(item);
            onClose?.();
            return;
          }
          await api("install", { slug, catalogId: item.catalogId || item.id });
          setView((cur) => ({ ...cur, installed: true, enabled: true }));
          item.installed = true;
          item.enabled = true;
          setContentNonce((n) => n + 1);
          onInstalled?.(item);
        } catch (e) {
          setToast(e.message || String(e));
        } finally {
          actionInFlightRef.current = false;
          setWorking("");
        }
      };

      const handleUninstall = async () => {
        if (actionInFlightRef.current) return;
        actionInFlightRef.current = true;
        setWorking("uninstall");
        const slug = item.slug || item.token || item.skillKey || item.skill || "";
        try {
          await api("uninstall", { slug });
          setView((cur) => ({ ...cur, installed: false }));
          item.installed = false;
          setSkillMd("");
          setMetaYaml("");
          setContentNonce((n) => n + 1);
          onUninstalled?.(item);
          setConfirmUninstall(false);
          setMoreMenuOpen(false);
        } catch (e) {
          setToast(e.message || String(e));
        } finally {
          actionInFlightRef.current = false;
          setWorking("");
        }
      };

      const handleTry = () => {
        trySkillInSession(view);
        onClose();
      };

      const isEnUi = tr("locale") === "en";
      const handleShare = () => {
        const slug = view.slug || view.skill || view.id || "";
        if (typeof navigator !== "undefined" && navigator.clipboard) {
          navigator.clipboard.writeText("/" + slug).catch(() => {});
        }
        setToast(tSafe(tr, "workshop.copiedCmd", (isEnUi ? "Copied command: /" : "已复制技能指令：/") + slug, { slug }));
      };

      const rawTitle = typeof skillTitle === "function" ? skillTitle(view, tr) : (view.name || view.title || item.slug || "");
      const title = typeof rawTitle === "object" ? (rawTitle.name || rawTitle.title || item.slug || "") : String(rawTitle || "");
      const emptyDesc = tSafe(tr, "overview.empty", isEnUi ? "No description" : "暂无描述");
      const rawDesc = typeof skillDesc === "function" ? skillDesc(view, tr) : (view.description || view.summary || emptyDesc);
      const desc = typeof rawDesc === "object" ? JSON.stringify(rawDesc) : String(rawDesc || emptyDesc);
      const category = catLabel(view, tr) || tSafe(tr, "workshop.catGeneral", isEnUi ? "General" : "通用");
      const isInstalled = Boolean(view.installed);
      const slug = view.slug || view.token || view.skillKey || view.skill || "";

      // 提取阶段标签 Badges
      const seenBadges = new Set();
      const badges = [];
      if (Array.isArray(view.tags) && view.tags.length) {
        for (const t of view.tags) {
          if (t === "精选" || t === "热门精选" || t === "新品上市") continue;
          const tagText = String(t);
          const badgeLabel = tagText.includes("/") || tagText === category ? tagText : (category + " / " + tagText);
          if (!seenBadges.has(badgeLabel)) {
            seenBadges.add(badgeLabel);
            badges.push(badgeLabel);
          }
        }
      }
      if (!badges.length && category) {
        badges.push(category);
      }

      const isExternalSkill = Boolean(view.origin === "third-party" || (view.source && view.source.type === "git"));
      const isExternalUninstalled = isExternalSkill && !isInstalled && !skillMd;

      // 解析 YAML frontmatter 和 Markdown 正文
      let yamlText = metaYaml;
      let markdownBody = skillMd;
      if (skillMd) {
        const match = skillMd.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
        if (match) {
          if (!yamlText) yamlText = match[1].trim();
          markdownBody = match[2].trim();
        }
      }
      if (!markdownBody && !isExternalUninstalled) {
        markdownBody = "# " + title + "\n\n" + desc;
      }

      const handleCopyYaml = () => {
        const toCopy = selectedFile === "meta.yaml" ? yamlText : (yamlText || skillMd);
        if (typeof navigator !== "undefined" && navigator.clipboard) {
          navigator.clipboard.writeText(toCopy).catch(() => {});
        }
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      };

      // 解析 Markdown 简单块
      const mdElements = [];
      const lines = markdownBody.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        if (line.startsWith("### ")) {
          mdElements.push(h("h3", { key: "h3-" + i }, line.slice(4)));
        } else if (line.startsWith("## ")) {
          mdElements.push(h("h2", { key: "h2-" + i }, line.slice(3)));
        } else if (line.startsWith("# ")) {
          mdElements.push(h("h1", { key: "h1-" + i }, line.slice(2)));
        } else if (line.startsWith("- ") || line.startsWith("* ")) {
          mdElements.push(h("li", { key: "li-" + i }, line.slice(2)));
        } else {
          mdElements.push(h("p", { key: "p-" + i }, line));
        }
      }

      // 仅基于真实文件列表构建目录树（无多文件时不伪造虚拟子节点）
      const treeItems = [];
      const fileIcon = () => h("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2" },
        h("path", { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" }),
        h("polyline", { points: "14 2 14 8 20 8" }),
      );
      for (const entry of Array.isArray(fileTree) ? fileTree : []) {
        if (!entry || !entry.name) continue;
        if (entry.isDir) {
          const children = Array.isArray(entry.children) ? entry.children : [];
          treeItems.push(
            h("div", {
              key: "tree-dir-" + entry.name,
              className: "ws-tree-node",
              onClick: () => setRefDirOpen(!refDirOpen),
            },
              h("svg", {
                width: "12",
                height: "12",
                viewBox: "0 0 24 24",
                fill: "none",
                stroke: "currentColor",
                strokeWidth: "2",
                style: { transform: refDirOpen ? "rotate(90deg)" : "none", transition: "transform .15s" },
              }, h("polyline", { points: "9 18 15 12 9 6" })),
              h("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2" },
                h("path", { d: "M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" }),
              ),
              h("span", null, entry.name),
            ),
          );
          if (refDirOpen) {
            for (const sub of children) {
              treeItems.push(
                h("div", {
                  key: "tree-sub-" + entry.name + "-" + sub,
                  className: "ws-tree-node ws-tree-sub" + (selectedFile === sub ? " active" : ""),
                  onClick: () => setSelectedFile(sub),
                },
                  fileIcon(),
                  h("span", null, sub),
                ),
              );
            }
          }
        } else {
          treeItems.push(
            h("div", {
              key: "tree-file-" + entry.name,
              className: "ws-tree-node" + (selectedFile === entry.name ? " active" : ""),
              onClick: () => setSelectedFile(entry.name),
            },
              fileIcon(),
              h("span", null, entry.name),
            ),
          );
        }
      }
      const showFileTree = treeItems.length > 1;

      const externalRepoText = view.source?.repo
        ? ("github.com/" + view.source.repo + (view.source.path && view.source.path !== "." ? " (" + view.source.path + ")" : ""))
        : (view.author || "Open Source");
      const requiresMpstats = Array.isArray(view.tags) && view.tags.includes("MPstats");
      const requiresEnvSetup = Array.isArray(view.tags) && view.tags.includes("需环境配置");
      const copyLabel = tSafe(tr, "workshop.copy", isEnUi ? "Copy" : "复制");
      const copiedLabel = tSafe(tr, "workshop.copied", isEnUi ? "Copied" : "已复制");
      const yamlBlock = yamlText
        ? h("div", { className: "ws-code-card" },
            h("div", { className: "ws-code-header" },
              h("span", { className: "ws-code-lang" }, "YAML"),
              h("button", { type: "button", className: "ws-code-copy", onClick: handleCopyYaml },
                copied ? h("svg", { width: "13", height: "13", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2.5" }, h("polyline", { points: "20 6 9 17 4 12" })) : h("svg", { width: "13", height: "13", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2" }, h("rect", { x: "9", y: "9", width: "13", height: "13", rx: "2", ry: "2" }), h("path", { d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" })),
                h("span", null, copied ? copiedLabel : copyLabel),
              ),
            ),
            h("pre", { className: "ws-code-pre" }, yamlText),
          )
        : null;
      const mainPreviewNode = isExternalUninstalled
        ? h("div", { className: "omx-external-preview-card" },
            h("h4", { className: "omx-external-preview-title" }, tr("workshop.externalPreviewTitle")),
            h("p", { className: "omx-external-preview-hint" }, tr("workshop.externalPreviewHint")),
            requiresMpstats ? h("p", { className: "omx-external-preview-note" }, tr("workshop.externalMpstatsHint")) : null,
            requiresEnvSetup ? h("p", { className: "omx-external-preview-note" }, tr("workshop.externalEnvHint")) : null,
            h("div", { className: "omx-external-preview-meta" },
              view.subtitle ? h("div", { className: "omx-external-preview-row" },
                h("span", { className: "omx-external-preview-label" }, tr("workshop.externalPlatformLabel")),
                h("span", { className: "omx-external-preview-value" }, view.subtitle),
              ) : null,
              h("div", { className: "omx-external-preview-row" },
                h("span", { className: "omx-external-preview-label" }, tr("workshop.externalSourceLabel")),
                h("span", { className: "omx-external-preview-value" }, externalRepoText),
              ),
              h("div", { className: "omx-external-preview-row" },
                h("span", { className: "omx-external-preview-label" }, tr("workshop.externalLicenseLabel")),
                h("span", { className: "omx-external-preview-value" }, view.license || "MIT"),
              ),
            ),
          )
        : (selectedFile === "meta.yaml" && yamlBlock ? yamlBlock : (
            h("div", null,
              yamlBlock,
              h("div", { className: "ws-markdown-body" }, mdElements),
            )
          ));

      const statusLabel = isInstalled
        ? tSafe(tr, "workshop.enabled", isEnUi ? "Enabled" : "已启用")
        : tSafe(tr, "workshop.uninstalled", isEnUi ? "Uninstalled" : "未安装");
      const shareLabel = tSafe(tr, "workshop.share", isEnUi ? "Share" : "分享");
      const moreLabel = tSafe(tr, "workshop.moreActions", isEnUi ? "More actions" : "更多操作");
      const copySlugLabel = tSafe(tr, "workshop.copySlug", isEnUi ? "Copy ID" : "复制标识");
      const uninstallActionLabel = tSafe(tr, "workshop.uninstallSkill", isEnUi ? "Uninstall skill" : "卸载技能");
      const uninstallTitle = tSafe(tr, "workshop.uninstall", isEnUi ? "Uninstall" : "卸载");
      const uninstallMsg = tSafe(tr, "workshop.confirmUninstall", isEnUi ? "Uninstall this skill?" : "确定卸载此技能吗？");
      const cancelLabel = tSafe(tr, "suite.install.cancel", isEnUi ? "Cancel" : "取消");

      const confirmNode = confirmUninstall
        ? (typeof ConfirmModal === "function"
          ? h(ConfirmModal, {
              open: true,
              onClose: () => { if (working !== "uninstall") setConfirmUninstall(false); },
              title: uninstallTitle,
              message: uninstallMsg,
              cancelLabel,
              confirmLabel: uninstallTitle,
              confirmVariant: "danger",
              confirmLoading: working === "uninstall",
              onConfirm: handleUninstall,
            })
          : h(Overlay, { onClose: () => { if (working !== "uninstall") setConfirmUninstall(false); } },
              h("div", { className: "modal-dialog", role: "dialog", "aria-modal": "true" },
                h("div", { className: "modal-header" }, h("h3", { className: "modal-title" }, uninstallTitle)),
                h("p", null, uninstallMsg),
                h("div", { style: { display: "flex", gap: "8px", justifyContent: "flex-end" } },
                  h(Button, { size: "sm", variant: "outline", disabled: working === "uninstall", onClick: () => setConfirmUninstall(false) }, cancelLabel),
                  h(Button, { size: "sm", variant: "danger", loading: working === "uninstall", onClick: handleUninstall }, uninstallTitle),
                ),
              ),
            ))
        : null;

      return h("div", { className: "modal-dialog ws-detail-dialog", role: "dialog", "aria-modal": "true" },
        // 顶部 Header 栏（关闭按钮已统一移至外侧右上方）
        h("div", { className: "ws-detail-header-row" },
          h("div", { className: "ws-detail-header-left" },
            h("h3", { className: "ws-detail-header-title" }, title),
            h("div", { className: "ws-detail-badges" },
              badges.map((b, idx) => h("span", { key: "b-" + idx, className: "ws-detail-badge" }, b)),
            ),
          ),
        ),
        // 简短描述段落
        h("p", { className: "ws-detail-desc" }, desc),
        // 主体分栏：左树（仅多文件真实存在时显示）右内容
        h("div", { className: "ws-detail-main" },
          showFileTree ? h("div", { className: "ws-detail-tree" }, treeItems) : null,
          h("div", { className: "ws-detail-content" }, mainPreviewNode),
        ),
        // 底部状态与操作栏
        h("div", { className: "ws-detail-footer" },
          h("div", { className: "ws-footer-status" },
            h("span", { className: "ws-footer-status-text" + (isInstalled ? " is-enabled" : "") }, statusLabel),
          ),
          h("div", { className: "ws-footer-actions" },
            h(Button, {
              size: "sm",
              variant: "outline",
              className: "ws-footer-btn ws-footer-share-btn",
              leadingIcon: h("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", "aria-hidden": "true" },
                h("circle", { cx: "18", cy: "5", r: "3" }),
                h("circle", { cx: "6", cy: "12", r: "3" }),
                h("circle", { cx: "18", cy: "19", r: "3" }),
                h("line", { x1: "8.59", y1: "13.51", x2: "15.42", y2: "17.49" }),
                h("line", { x1: "15.41", y1: "6.51", x2: "8.59", y2: "10.49" }),
              ),
              onClick: handleShare,
            }, shareLabel),
            h(Button, {
              size: "sm",
              variant: "primary",
              className: "ws-footer-btn ws-footer-install-btn",
              leadingIcon: h("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", "aria-hidden": "true" },
                h("path", { d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" }),
              ),
              disabled: Boolean(working),
              onClick: isInstalled ? handleTry : handleInstall,
              loading: working === "install",
            }, isInstalled ? tr("workshop.try") : tr("action.install")),
            h("div", { className: "ws-more-menu-wrap", onClick: (e) => e.stopPropagation() },
              h(typeof IconButton !== "undefined" ? IconButton : Button, {
                size: "sm",
                variant: "outline",
                className: "ws-footer-btn ws-footer-more-btn",
                "aria-label": moreLabel,
                "aria-expanded": moreMenuOpen,
                title: moreLabel,
                onClick: () => setMoreMenuOpen(!moreMenuOpen),
              },
                h("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", "aria-hidden": "true" },
                  h("circle", { cx: "12", cy: "5", r: "1.5" }),
                  h("circle", { cx: "12", cy: "12", r: "1.5" }),
                  h("circle", { cx: "12", cy: "19", r: "1.5" }),
                ),
              ),
              moreMenuOpen ? (
                h("div", { className: "ws-more-menu", role: "menu" },
                  h("button", {
                    type: "button",
                    role: "menuitem",
                    className: "ws-more-item",
                    onClick: () => {
                      if (typeof navigator !== "undefined" && navigator.clipboard) {
                        navigator.clipboard.writeText(slug).catch(() => {});
                      }
                      setToast(tSafe(tr, "workshop.copiedId", (isEnUi ? "Copied ID: " : "已复制标识：") + slug, { slug }));
                      setMoreMenuOpen(false);
                    },
                  }, copySlugLabel),
                  isInstalled && !view.preinstalled ? (
                    h("button", {
                      type: "button",
                      role: "menuitem",
                      className: "ws-more-item danger",
                      onClick: () => {
                        setMoreMenuOpen(false);
                        setConfirmUninstall(true);
                      },
                    }, uninstallActionLabel)
                  ) : null,
                )
              ) : null,
            ),
          ),
        ),
        confirmNode,
        toast ? h(Toast, { text: toast, onDone: () => setToast("") }) : null,
      );
    }

    const overlayStack = [];
    function Overlay({ children, onClose }) {
      useEffect(() => {
        const prev = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        overlayStack.push(onClose);
        const onKey = (e) => {
          if (e.key !== "Escape") return;
          if (overlayStack[overlayStack.length - 1] !== onClose) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          onClose();
        };
        window.addEventListener("keydown", onKey);
        return () => {
          const i = overlayStack.lastIndexOf(onClose);
          if (i >= 0) overlayStack.splice(i, 1);
          document.body.style.overflow = overlayStack.length ? "hidden" : prev;
          window.removeEventListener("keydown", onKey);
        };
      }, [onClose]);
      const portaled = createPortal !== fallbackPortal;
      const hostRef = React.useRef(null);
      useEffect(() => {
        if (portaled) return;
        const el = hostRef.current;
        if (!el) return;
        document.body.appendChild(el);
        return () => { el.remove(); };
      }, [portaled]);
      const overlay = h("div", { ref: portaled ? undefined : hostRef, className: "sh-overlay", onClick: (e) => { if (e.target === e.currentTarget) onClose(); } }, children);
      return portaled && typeof document !== "undefined" ? createPortal(overlay, document.body) : overlay;
    }

    function Drawer({ item, onClose, onInstalled, onUninstalled }) {
      const tr = useTr();
      const closeLabel = typeof tr === "function" ? (tr("action.close") || "关闭") : "关闭";
      return h(Overlay, { onClose },
        h("div", { className: "ws-detail-wrapper", onClick: (e) => e && e.stopPropagation && e.stopPropagation() },
          // exempt-ui01: modal close icon button
          h("button", {
            type: "button",
            className: "omnimux-modal-close-btn is-external ws-detail-external-close",
            "aria-label": closeLabel,
            title: closeLabel,
            onClick: onClose,
          },
            h("svg", {
              width: "14",
              height: "14",
              viewBox: "0 0 24 24",
              fill: "none",
              stroke: "currentColor",
              strokeWidth: "2.2",
              strokeLinecap: "round",
              strokeLinejoin: "round",
              "aria-hidden": "true",
            },
              h("line", { x1: "18", y1: "6", x2: "6", y2: "18" }),
              h("line", { x1: "6", y1: "6", x2: "18", y2: "18" }),
            ),
          ),
          h(DetailCard, { item, onClose, onInstalled, onUninstalled }),
        ),
      );
    }

    export { Cards, DetailSwitch, Drawer, Overlay, Toast };
