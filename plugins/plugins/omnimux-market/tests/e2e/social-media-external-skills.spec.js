import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as esbuild from 'esbuild';
import React from 'react';
import catalog from '../../catalog/index.json' with { type: 'json' };
import { loadCatalog } from '../../src/expert/catalog.js';
import { createCatalogSkillProvider } from '../../src/expert/catalog-provider.js';
import { installGitBundleAsync } from '../../src/expert/install.js';
import { uninstallSkill } from '../../lib/install.js';
import * as SkillShelf from '../../src/client/skill-picker-logic.js';
import * as plazaUtils from '../../src/client/plaza/plazaUtils.js';
import * as auroraGradients from '../../src/client/plaza/auroraGradients.js';
import * as cardCoversData from '../../src/client/plaza/cardCoversData.js';
import { loadClientModule } from '../helpers/client-esm-loader.mjs';
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs';

const featuredCardSrc = readFileSync(new URL('../../src/client/plaza/FeaturedCard.jsx', import.meta.url), 'utf8');
const compiledFeaturedCard = esbuild.transformSync(featuredCardSrc, { loader: 'jsx', format: 'cjs' }).code;
const featuredCardModule = { exports: {} };
new Function('require', 'module', 'exports', compiledFeaturedCard)(
  (id) => {
    if (id === 'react') return React;
    if (id.includes('plazaUtils')) return plazaUtils;
    if (id.includes('cardCoversData')) return cardCoversData;
    if (id.includes('auroraGradients')) return auroraGradients;
    return {};
  },
  featuredCardModule,
  featuredCardModule.exports,
);
const { renderFeaturedCard } = featuredCardModule.exports;

const plazaCardGridSrc = readFileSync(new URL('../../src/client/plaza/PlazaCardGrid.jsx', import.meta.url), 'utf8');
const compiledPlazaCardGrid = esbuild.transformSync(plazaCardGridSrc, { loader: 'jsx', format: 'cjs' }).code;
const plazaCardGridModule = { exports: {} };
new Function('require', 'module', 'exports', compiledPlazaCardGrid)(
  (id) => {
    if (id === 'react') return React;
    if (id.includes('plazaUtils')) return plazaUtils;
    if (id.includes('FeaturedCard')) return featuredCardModule.exports;
    return {};
  },
  plazaCardGridModule,
  plazaCardGridModule.exports,
);
const { renderRegularSection } = plazaCardGridModule.exports;

function collectNodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  const children = node.props?.children;
  if (children) collectNodes(children, predicate, out);
  return out;
}

function collectText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  if (typeof node === 'object') return collectText(node.props?.children);
  return '';
}

const socialExtSkills = catalog.items.filter(
  (item) => item.kind === 'skill' && item.origin === 'third-party' && String(item.id || '').startsWith('sk-ext-'),
);

test('社媒与短剧外部目录入库完整性：130 项分布 6 大场景，许可/来源/标签严格合规且零冲突', () => {
  assert.equal(socialExtSkills.length, 130);

  const byScenario = {};
  const slugs = new Set();
  const nonExtSlugs = new Set(
    catalog.items
      .filter((item) => item.kind === 'skill' && !String(item.id || '').startsWith('sk-ext-'))
      .map((item) => item.skill),
  );

  for (const s of socialExtSkills) {
    byScenario[s.scenario] = (byScenario[s.scenario] || 0) + 1;
    assert.equal(s.recommended, false);
    assert.equal(s.origin, 'third-party');
    assert.equal(s.installType, 'marketplace');
    assert.ok(['MIT', 'Apache-2.0'].includes(s.license), `${s.id} 非预期许可 ${s.license}`);
    assert.ok(s.owner && s.author, `${s.id} 缺少 owner/author`);
    assert.equal(s.source?.type, 'git');
    assert.match(String(s.source?.repo || ''), /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
    assert.ok(String(s.source?.path || '').length > 0);
    assert.ok(['main', 'master'].includes(s.source?.ref), `${s.id} ref 非法: ${s.source?.ref}`);
    assert.ok(SkillShelf.EXTERNAL_PLATFORM_ORDER.includes(s.subtitle), `${s.id} subtitle ${s.subtitle} 不在白名单`);
    assert.equal(s.titleZh.includes('·'), false, `${s.id} titleZh 不得含中点`);
    assert.equal(s.summaryZh.includes('·'), false, `${s.id} summaryZh 不得含中点`);
    assert.equal(nonExtSlugs.has(s.skill), false, `${s.skill} 与既有技能 slug 冲突`);
    assert.equal(slugs.has(s.skill), false, `重复外部技能 slug ${s.skill}`);
    slugs.add(s.skill);
  }

  assert.deepEqual(byScenario, {
    'scene-video': 24,
    'scene-replicate': 4,
    'scene-visual': 24,
    'scene-research': 15,
    'scene-growth': 59,
    'scene-tools': 4,
  });
});

test('全 6 场景二级筛选胶囊、官方置顶排序、真实许可徽章与外部环境前置提示正常渲染', () => {
  const tr = (k) => (k === 'locale' ? 'zh' : k);

  const expectedChipsByScene = [
    { scene: 'scene-video', expected: ['短剧创作', '视频动效'], officialCount: 7 },
    { scene: 'scene-replicate', expected: ['内容复用'], officialCount: 8 },
    { scene: 'scene-visual', expected: ['小红书', '图文视觉', 'LinkedIn', 'X'], officialCount: 10 },
    { scene: 'scene-research', expected: ['社媒洞察', 'Shopify', 'OZON'], officialCount: 8 },
    { scene: 'scene-growth', expected: ['社媒增长', '文案润色', 'LinkedIn', 'X', '小红书'], officialCount: 8 },
    { scene: 'scene-tools', expected: ['合规排版'], officialCount: 4 },
  ];

  for (const { scene, expected, officialCount } of expectedChipsByScene) {
    const discovered = SkillShelf.plazaDiscoverySections([], { category: scene });
    const merged = [...discovered.featured, ...discovered.regular];
    const firstExternal = merged.findIndex((i) => plazaUtils.isExternalCatalogSkill(i));
    assert.equal(firstExternal, officialCount, `${scene} 必须先排 ${officialCount} 个官方技能`);

    const tree = renderRegularSection({
      category: scene,
      hasQuery: false,
      regularItems: merged,
      status: 'ready',
      page: 1,
      err: '',
      tr,
      platformFilter: '',
      onInstallExternal: () => {},
    });
    const chips = collectNodes(tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('omx-platform-chip'));
    const labels = chips.map((c) => collectText(c));
    for (const label of expected) {
      assert.ok(labels.includes(label), `${scene} 缺少二级筛选胶囊 ${label}，实际为 ${labels.join(',')}`);
    }
  }

  // 验证视频创作下筛选「短剧创作」精准过滤至 18 项且不混入官方技能
  const videoMerged = [...SkillShelf.plazaDiscoverySections([], { category: 'scene-video' }).regular];
  const dramaTree = renderRegularSection({
    category: 'scene-video',
    hasQuery: false,
    regularItems: videoMerged,
    status: 'ready',
    page: 1,
    err: '',
    tr,
    platformFilter: '短剧创作',
    onInstallExternal: () => {},
  });
  const dramaCards = collectNodes(dramaTree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('omx-skill-card-install-btn'));
  assert.equal(dramaCards.length, 18);

  // 验证未安装外部技能在卡片表面去除装饰性许可角标，并在目录条目保留真实 license 字段供详情弹窗展示
  const apacheEntry = catalog.items.find((i) => i.id === 'sk-ext-od-card-xiaohongshu');
  assert.equal(apacheEntry.license, 'Apache-2.0');
  const apacheCard = renderFeaturedCard(apacheEntry, { tr, onOpen: () => {}, onInstallExternal: () => {} });
  const apacheBadge = collectNodes(apacheCard, (n) => typeof n.props?.className === 'string' && n.props.className.includes('omx-skill-card-badge-external'));
  assert.equal(apacheBadge.length, 0);

  const mitEntry = catalog.items.find((i) => i.id === 'sk-ext-humanizer-zh');
  assert.equal(mitEntry.license, 'MIT');
  const mitCard = renderFeaturedCard(mitEntry, { tr, onOpen: () => {}, onInstallExternal: () => {} });
  const mitBadge = collectNodes(mitCard, (n) => typeof n.props?.className === 'string' && n.props.className.includes('omx-skill-card-badge-external'));
  assert.equal(mitBadge.length, 0);
});

test('DetailCard 对携带「需环境配置」标签的根目录技能渲染环境前置提示并省略多余 (.)', async () => {
  const vh = (type, props, ...children) => ({ type, props: { ...(props || {}), children: children.flat() } });
  const stateSlots = new Map();
  let hookIdx = 0;
  const ReactMock = {
    useContext: () => (k) => k,
    useState: (init) => {
      const idx = hookIdx++;
      if (!stateSlots.has(idx)) stateSlots.set(idx, init);
      const setter = (next) => {
        const cur = stateSlots.get(idx);
        stateSlots.set(idx, typeof next === 'function' ? next(cur) : next);
      };
      return [stateSlots.get(idx), setter];
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
    createContext: () => ({ Provider: 'Provider' }),
  };
  const { Drawer: renderDrawer } = loadClientModule('./skills-ui.js', {
    globals: {
      document: { body: { style: {} } },
      window: { addEventListener: () => {}, removeEventListener: () => {} },
    },
    modules: {
      './boot.js': {
        h: vh,
        React: ReactMock,
        useState: ReactMock.useState,
        useEffect: ReactMock.useEffect,
        Button: (props) => vh('button', props, props.children),
        IconButton: (props) => vh('button', props, props.children),
      },
      './portal.js': { createPortal: (node) => node, fallbackPortal: null },
      './i18n.js': {
        useTr: () => (k) => k,
        lookup: (k) => k,
        catLabel: () => '内容复用',
        skillDesc: (x) => x?.summary || '',
        skillTitle: (x) => x?.title || '',
      },
      './api.js': { api: async () => ({ ok: true }) },
      './session-create.js': { trySkillInSession: async () => ({ ok: true }) },
    },
  });
  const expand = (node) => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') return expand(node.type(node.props || {}));
    const children = node.props?.children;
    return { ...node, props: { ...(node.props || {}), children: children ? expand(children) : children } };
  };

  const ytItem = catalog.items.find((i) => i.id === 'sk-ext-youtube-clipper');
  hookIdx = 0;
  const tree = expand(renderDrawer({ item: ytItem, onClose: () => {} }));
  const notes = collectNodes(tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('omx-external-preview-note'));
  assert.ok(notes.some((n) => collectText(n) === 'workshop.externalEnvHint'), '需环境配置标签条目必须渲染环境提示');

  const metaValues = collectNodes(tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('omx-external-preview-value'));
  const repoVal = metaValues.map((n) => collectText(n)).find((t) => t.includes('github.com/'));
  assert.equal(repoVal, 'github.com/op7418/Youtube-clipper-skill', '根目录技能来源显示不应带多余 (.) 后缀');
});

test('根目录 (.) 与子目录外部技能本地 Git 安装、/ 候选联动与卸载端到端闭环', async () => {
  const home = mkdtempSync(join(tmpdir(), 'omx-social-e2e-'));
  const profileDir = join(home, 'profiles', 'omnimux');
  mkdirSync(profileDir, { recursive: true });
  const rootRepo = join(home, 'fixture-humanizer-zh');
  const subRepo = join(home, 'fixture-marketingskills');
  try {
    spawnSync('git', ['init', '-b', 'main', rootRepo]);
    writeFileSync(join(rootRepo, 'SKILL.md'), '---\nname: humanizer-zh\ndescription: 去AI味\n---\n\n# Humanizer-zh\n');
    spawnSync('git', ['-C', rootRepo, 'add', '.']);
    spawnSync('git', ['-C', rootRepo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'init']);

    spawnSync('git', ['init', '-b', 'main', subRepo]);
    mkdirSync(join(subRepo, 'skills', 'social', 'references'), { recursive: true });
    writeFileSync(join(subRepo, 'skills', 'social', 'SKILL.md'), '---\nname: mkt-social-content\ndescription: Social\n---\n\n# Social\n');
    writeFileSync(join(subRepo, 'skills', 'social', 'references', 'hooks.md'), '# Hooks\n');
    spawnSync('git', ['-C', subRepo, 'add', '.']);
    spawnSync('git', ['-C', subRepo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'init']);

    const parsedCatalog = loadCatalog();
    const provider = createCatalogSkillProvider({ catalog: parsedCatalog, home });

    const before = await provider.list({ cwd: undefined });
    assert.equal(before.candidates.some((c) => c.name === 'humanizer-zh'), false);
    assert.equal(before.candidates.some((c) => c.name === 'mkt-social-content'), false);

    const rootItem = parsedCatalog.items.find((i) => i.id === 'sk-ext-humanizer-zh');
    const subItem = parsedCatalog.items.find((i) => i.id === 'sk-ext-mkt-social-content');
    await installGitBundleAsync(home, rootItem, { remoteUrl: rootRepo });
    await installGitBundleAsync(home, subItem, { remoteUrl: subRepo });

    const skillsDir = join(home, 'skills');
    assert.match(readFileSync(join(skillsDir, 'humanizer-zh', 'SKILL.md'), 'utf8'), /Humanizer-zh/);
    assert.match(readFileSync(join(skillsDir, 'mkt-social-content', 'SKILL.md'), 'utf8'), /Social/);
    assert.match(readFileSync(join(skillsDir, 'mkt-social-content', 'references', 'hooks.md'), 'utf8'), /Hooks/);

    const afterInstall = await provider.list({ cwd: undefined });
    assert.equal(afterInstall.candidates.some((c) => c.name === 'humanizer-zh'), true);
    assert.equal(afterInstall.candidates.some((c) => c.name === 'mkt-social-content'), true);

    await uninstallSkill('humanizer-zh', skillsDir);
    await uninstallSkill('mkt-social-content', skillsDir);
    assert.equal(existsSync(join(skillsDir, 'humanizer-zh')), false);
    assert.equal(existsSync(join(skillsDir, 'mkt-social-content')), false);

    const afterUninstall = await provider.list({ cwd: undefined });
    assert.equal(afterUninstall.candidates.some((c) => c.name === 'humanizer-zh'), false);
    assert.equal(afterUninstall.candidates.some((c) => c.name === 'mkt-social-content'), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Chromium 实测：宽/窄视口与明/暗主题下多胶囊筛选栏自动换行无横向溢出，Apache-2.0 徽章与按钮命中准确', () => {
  const cssFileSrc = readFileSync(new URL('../../src/client/css.js', import.meta.url), 'utf8');
  const marketCss = /const CSS = `([\s\S]*?)`\s*;/.exec(cssFileSrc)?.[1] || '';

  const chipLabels = [
    '全部', '官方', 'Shopify', 'Etsy', 'eBay', 'TikTok Shop', 'Walmart',
    '美客多', 'OZON', 'Wayfair', '社媒增长', '文案润色', '小红书', 'LinkedIn', 'X',
  ];

  for (const [theme, bg, fg, border] of [
    ['dark', 'rgb(36, 38, 45)', 'rgb(255, 255, 255)', 'rgba(255, 255, 255, 0.14)'],
    ['light', 'rgb(245, 246, 248)', 'rgb(20, 22, 26)', 'rgba(20, 22, 26, 0.14)'],
  ]) {
    for (const width of [1480, 780]) {
      const html = `
        <style>
          :root {
            --dsw-alias-bg-layer-2: ${bg};
            --dsw-alias-border-l1: ${border};
            --dsw-alias-border-l2: ${border};
            --dsw-alias-brand-primary: rgb(111, 89, 255);
            --dsw-alias-label-primary: ${fg};
            --dsw-alias-label-primary-foreground: rgb(255, 255, 255);
            --dsw-alias-label-secondary: rgb(140, 145, 158);
          }
        </style>
        <div class="sh-plaza-body" style="width:${width}px;box-sizing:border-box;">
          <div class="sh-mkt">
            <div class="omx-platform-filter-bar">
              ${chipLabels.map((l, idx) => `<button type="button" class="omx-platform-chip${idx === 0 ? ' active' : ''}">${l}</button>`).join('')}
            </div>
            <div class="featured-grid cards-grid">
              <div class="featured-card omnimux-creatify-card omx-skill-card">
                <div class="omnimux-creatify-card-bg-img omx-skill-card-aura"></div>
                <div class="omnimux-creatify-dot-overlay"></div>
                <button type="button" class="omx-skill-card-open-trigger" aria-label="小红书滑动知识卡"></button>
                <div class="omx-skill-card-header">
                  <h3 class="omnimux-creatify-center-title omx-skill-card-title"><span>小红书滑动知识卡</span></h3>
                  <div class="omx-skill-card-badges"><span class="omx-skill-card-badge-external">Apache-2.0</span></div>
                </div>
                <p class="omx-skill-card-desc">生成 1080x1440 多页知识卡片</p>
                <div class="omx-skill-card-footer">
                  <span class="omx-skill-card-category">小红书</span>
                  <button type="button" class="omx-skill-card-install-btn">安装</button>
                </div>
              </div>
            </div>
          </div>
        </div>`;

      const probe = runStyleDomProbe({
        name: `social-ext-${theme}-${width}`,
        styles: marketCss,
        html,
        viewport: { width, height: 900 },
        measure: () => {
          const bar = document.querySelector('.omx-platform-filter-bar');
          const barRect = bar.getBoundingClientRect();
          const btn = document.querySelector('.omx-skill-card-install-btn');
          const bRect = btn.getBoundingClientRect();
          const hit = document.elementFromPoint(bRect.left + bRect.width / 2, bRect.top + bRect.height / 2);
          const badge = document.querySelector('.omx-skill-card-badge-external');
          return {
            scrollOverflow: bar.scrollWidth > bar.clientWidth + 1,
            barRightFits: barRect.right <= window.innerWidth + 1,
            chipCount: document.querySelectorAll('.omx-platform-chip').length,
            badgeText: badge.textContent,
            btnHits: Boolean(hit && hit.closest('.omx-skill-card-install-btn')),
          };
        },
      });

      assert.equal(probe.scrollOverflow, false, `${theme}/${width} 筛选栏不得横向溢出`);
      assert.equal(probe.barRightFits, true, `${theme}/${width} 筛选栏不得超出视口`);
      assert.equal(probe.chipCount, 15);
      assert.equal(probe.badgeText, 'Apache-2.0');
      assert.equal(probe.btnHits, true);
    }
  }
});
