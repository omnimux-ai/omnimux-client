# Fix: catalog-provider 缺失物理 resourceBase 与 path

## 根因与修复范围

- 问题：`plugins/plugins/omnimux-market/src/expert/catalog-provider.js` 的 `def()` 与 `createCatalogSkillProvider.list()` 省略了 `path` 与 `resourceBase` 字段。DSH `@deepseek-ai/dsh-skill` 的 `renderResourceHint` 在 `resourceBase === undefined` 时退化为 `Resources for this skill are managed by provider "omnimux-catalog".`，导致模型调用 `/app-social-video` 等目录技能时缺少 `Base directory for this skill:`，无法直接按相对路径读取 `references/` 与 `scripts/`。
- 改动：
  - `plugins/plugins/omnimux-market/package.json` 新增 `"imports": { "#host-kit": { "types": "./src/host-kit.d.ts", "default": "./lib/host-kit.js" } }`，使 `tsc` 与运行态（含 `src/expert/*.test.js` 和打包产物 `lib/expert/*.js`）统一复用 `@omnimux/host-kit` 的 `resolvePhysicalDir` 而无需重复实现。
  - `plugins/plugins/omnimux-market/src/expert/catalog-provider.js` 通过 `#host-kit` 引入 `resolvePhysicalDir`，新增 `resolveSkillLocation()`（保证 `resourceBase.path` 始终与 `dirname(resolvedPath)` 一致，防止部分解包错位）与 `resolveExistingSkillFile()`，在 `resolveSkillDefinition()`（本地已装、包内置、旧版/专家单文件、JIT 按需安装 4 条分支）和 `list()`（`catalog.items`、`bundled-skills.json`、`$DSH_HOME/skills`）中为已落盘技能统一附带物理 `path` 与 `resourceBase: { kind: 'directory', path }`，同时保持 `content` 原文不变。
  - `plugins/plugins/omnimux-market/src/expert/catalog-provider.test.js` 扩展目录技能子集契约镜像校验（`path`、`resourceBase`、`renderResourceHint`）并补齐 4 条解析分支、`app.asar.unpacked` 重写与回退、定义缺失边界、真实目录技能全量扫描测试。
- 兄弟路径排查：全仓检索 `registerProvider` 与 `resolvePhysicalDir` 后确认，`plugins/packages/host-kit/src/skills.js`、`plugins/plugins/omnimux-market/src/bundled-skills.ts` 与 `plugins/plugins/omnimux-market/src/expert-skills-plugin.ts`（委托 `createBundledSkillProvider`）均已通过 `resolvePhysicalDir` 附带 `path` 与 `resourceBase`；仅 `catalog-provider.js` 缺失。
- 范围外后续项：桌面正式打包配置（`app/dsh-desktop-next/package.json` 的 `asarUnpack` 与 `app/dsh-desktop-next/scripts/packaged-payload.ts` 的 `REQUIRED_UNPACKED`）当前仅解包 `**/node_modules/omnimux-*/skills/**/*`，未解包 `**/node_modules/omnimux-market/catalog/skills/**/*`。本次不触碰 `app/` 打包链路，留作后续独立 PR 补齐并按规执行 `dist:mac` 预演。

## 回归验证

### catalog-provider 为目录技能返回物理 resourceBase 与 path

- 输入范围：四类技能解析分支（包内置 `catalog/skills/<slug>/SKILL.md` 含真实 `app-social-video`、`$DSH_HOME/skills/<slug>/SKILL.md`、`catalog/skills/<name>.md` 与 `catalog/experts/<name>/**` 旧版/专家单文件布局、`catalog/skills/jit-pack-source` 触发 JIT 安装）、`catalog/bundled-skills.json` 条目（`bggg-data-amazon`、`hypit-setup`）、`app.asar` 与 `app.asar.unpacked` 双路径、缺失定义的目录候选、真实 `loadCatalog()` 全量 bundled 目录技能。
- 性质：只要技能 markdown 文件已存在（或经 JIT 安装落盘），`list()` 候选与 `get()` 定义均满足 DSH `validateCandidate`/`validateDefinition` 契约，附带存在且指向物理目录的 `path` 与 `resourceBase: { kind: 'directory', path }`，`app.asar` 且存在同级 `.asar.unpacked` 时优先返回解包物理路径，`renderResourceHint(def)` 输出 `Base directory for this skill:` 而非 `managed by provider` 回退文本；定义缺失的候选在 `list()` 中不伪造 `path`/`resourceBase` 且 `get()` 返回 `undefined`；已安装技能 `content` 原文与 frontmatter 保持不变。
- 属性用例：plugins/plugins/omnimux-market/src/expert/catalog-provider.test.js
- 撤回后失败：修复前执行 `node --test plugins/plugins/omnimux-market/src/expert/catalog-provider.test.js`（exit 1，`pass 14 / fail 4`）：`bundled-skills.json` 断言 `actual: undefined, expected: 'directory'`；`app-social-video` 断言 `app-social-video candidate must expose directory resourceBase`（`actual: undefined`）；`app.asar` 断言 `path` 为 `undefined`；全量真实目录扫描断言 `replicate-viral-video must return directory resourceBase`（`actual: undefined`）。
- 恢复后通过：修复后执行 `node --test plugins/plugins/omnimux-market/src/expert/catalog-provider.test.js`（exit 0，`tests 18 / pass 18 / fail 0`），并用真实 `@deepseek-ai/dsh-skill` 的 `renderSkillContent()` 校验构建产物 `lib/expert/catalog-provider.js` 对 `app-social-video` 输出 `Base directory for this skill:` 且 `references/01-app-brief-and-paywall-truth.md`、`references/desktop-runtime-binding.md`、`scripts/validate_app_social_plan.mjs` 均可按物理路径解析。
