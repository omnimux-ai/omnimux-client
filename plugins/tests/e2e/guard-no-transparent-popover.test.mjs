import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  scanPopoverOpacity,
  checkContentForTransparencyViolations,
  isL1GlassSurfaceSelector,
} from '../../scripts/guard-no-transparent-popover.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const root = path.resolve(__dirname, '../../')

test('硬门禁 1: 全库实际代码防透底与 Token 兜底扫描 (0 违规通过)', () => {
  const { scannedFiles, violations } = scanPopoverOpacity()
  assert.ok(scannedFiles > 0, '必须扫描到有效的源文件')
  const fatalViolations = violations.filter((v) => v.fatal)
  assert.equal(
    fatalViolations.length,
    0,
    `全库严禁存在浮层透底违规，实际违规项: ${JSON.stringify(fatalViolations)}`
  )
})

test('硬门禁 2: sidebar-coordinator.js 不得再定义自绘探索浮层（入口已迁至官方「更多」菜单）', () => {
  const coordinatorPath = path.join(root, 'plugins/omnimux/src/client/sidebar-coordinator.js')
  assert.ok(fs.existsSync(coordinatorPath), 'sidebar-coordinator.js 必须存在')
  const content = fs.readFileSync(coordinatorPath, 'utf8')

  // 自绘「探索」常驻行与浮动菜单已退役（#3785）：该浮层的深色底约束随之失去守卫对象。
  // 若它被重新引入，就会在官方「更多」菜单之外多出一个不受本门禁约束的浮层 —— 这里挡回退。
  assert.equal(
    /\.omnimux-explore-menu\s*\{/.test(content),
    false,
    'sidebar-coordinator.js 不得再定义 .omnimux-explore-menu 浮层样式（入口已在官方「更多」菜单）'
  )
  assert.equal(
    content.includes('omnimux-sidebar-explore-styles'),
    false,
    'sidebar-coordinator.js 不得再注入探索浮层样式节点'
  )
})

test('硬门禁 3: 故障注入测试 (Fault Injection) - 验证门禁能够确定性硬拦截违规代码', () => {
  // 故障样本 A: 菜单包含 backdrop-filter 伪毛玻璃
  const faultySnippetA = `
    .omnimux-sample-menu {
      position: fixed;
      background: #1c1c1f;
      backdrop-filter: blur(16px);
    }
  `
  const violationsA = checkContentForTransparencyViolations(faultySnippetA, 'mock-a.css')
  assert.ok(
    violationsA.some((v) => v.rule === 'POPOVER_NO_BACKDROP_BLUR' && v.fatal),
    '门禁必须精确拦截包含 backdrop-filter 的浮层菜单'
  )

  // 故障样本 B: 探索菜单裸写未定义的 var(--dsw-alias-bg-elevated)
  const faultySnippetB = `
    .omnimux-explore-menu {
      position: fixed;
      background: var(--dsw-alias-bg-elevated);
    }
  `
  const violationsB = checkContentForTransparencyViolations(faultySnippetB, 'sidebar-coordinator.js')
  assert.ok(
    violationsB.some((v) => v.rule === 'NO_BARE_BG_ELEVATED' && v.fatal),
    '门禁必须精确拦截裸写未定义变量 var(--dsw-alias-bg-elevated)'
  )

  // 故障样本 C: 探索菜单滥用中浅灰 --dsw-alias-bg-overlay (#61666b) 导致严重白灰偏色
  const faultySnippetC = `
    .omnimux-explore-menu {
      position: fixed;
      background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2, #1c1c1f));
    }
  `
  const violationsC = checkContentForTransparencyViolations(faultySnippetC, 'sidebar-coordinator.js')
  assert.ok(
    violationsC.some((v) => v.rule === 'POPOVER_NO_BG_OVERLAY_DISCOLORATION' && v.fatal),
    '门禁必须精确拦截滥用 --dsw-alias-bg-overlay 造成的浅灰偏色缺陷'
  )
})

const clientTemplate = 'omnimux/src/client/styles.js'
const clientStylesheet = 'omnimux/src/client/styles.css'

function clientPopoverTemplate(...rules) {
  return [
    'export const HUB_CSS = `',
    '.omnimux-plugins-footer { display: flex; }',
    '.omnimux-plugins-popover {',
    '  background: var(--dsw-alias-bg-primary, var(--dsw-bg, #16181d));',
    ...rules,
    '}',
    '`',
  ].join('\n')
}

test('客户端模板样式拦截 @media 对浮层底色和滤镜的覆写', () => {
  const content = clientPopoverTemplate(
    '  @media (max-width: 390px) {',
    '    background-color: transparent;',
    '    backdrop-filter: blur(6px);',
    '  }',
  )
  const violations = checkContentForTransparencyViolations(content, clientTemplate)
  assert.deepEqual(violations.map(({ rule, line, fatal }) => [rule, line, fatal]), [
    ['POPOVER_NO_BACKDROP_BLUR', 5, true],
    ['POPOVER_EXPLICIT_TRANSPARENT_BG', 5, true],
  ])
  assert.ok(violations.every(({ message }) => message.includes('.omnimux-plugins-popover')))
})

test('客户端样式表拦截条件块和自引用对浮层的稳态覆写', () => {
  const content = [
    '.omnimux-plugins-popover {',
    '  background: var(--dsw-alias-bg-primary);',
    '  @supports (display: grid) {',
    '    @container (max-width: 390px) {',
    '      background-color: rgb(22 24 29 / 50%);',
    '    }',
    '  }',
    '  & { opacity: 0.55; }',
    '  &[data-density="compact, regular"] { -webkit-backdrop-filter: blur(6px); }',
    '}',
  ].join('\n')
  const violations = checkContentForTransparencyViolations(content, clientStylesheet)
  assert.deepEqual(violations.map(({ rule, line, fatal }) => [rule, line, fatal]), [
    ['POPOVER_NON_OPAQUE_BG', 4, true],
    ['POPOVER_LOW_OPACITY', 8, true],
    ['POPOVER_NO_BACKDROP_BLUR', 9, true],
  ])
})

test('客户端模板样式分别判定浮层和嵌套子控件', () => {
  const content = clientPopoverTemplate(
    '  @media (max-width: 390px) {',
    '    & > .omnimux-plugins-menu-item {',
    '      background: var(--dsw-alias-bg-elevated);',
    '      opacity: 0.55;',
    '      backdrop-filter: blur(6px);',
    '    }',
    '    & .omnimux-plugins-menu-hint { background-color: transparent; }',
    '    &::after { background-color: transparent; }',
    '  }',
    '  @starting-style { opacity: 0; }',
  )
  assert.deepEqual(checkContentForTransparencyViolations(content, clientTemplate), [])
})

test('画布扫描覆盖选择器组、主题覆写和不以 menu 或 popover 结尾的 Portal 表面', (t) => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'omnimux-popover-'))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  const canvas = path.join(dir, 'omnimux-workflow', 'src', 'canvas')
  const unrelated = path.join(dir, 'other', 'src', 'canvas')
  fs.mkdirSync(canvas, { recursive: true })
  fs.mkdirSync(unrelated, { recursive: true })
  const stylesheet = path.join(canvas, 'theme.css')
  fs.writeFileSync(stylesheet, [
    '/* Canvas popover rules */',
    '.ordinary-card, .wf-video-param-popover { background: var(--dsw-alias-bg-elevated); }',
    '@media (min-width: 0px) {',
    '  body[data-ds-dark-theme] > :is(.wf-custom-select-dropdown, .next-dropdown) {',
    '    background-color: var(--dsw-alias-bg-overlay);',
    '  }',
    '}',
    '.wf-attachment-preview-card { background: white; -webkit-backdrop-filter: blur(4px); }',
  ].join('\n'))
  fs.writeFileSync(path.join(unrelated, 'theme.css'), '.irrelevant-menu { backdrop-filter: blur(4px) }')

  const result = scanPopoverOpacity({ dir })
  assert.equal(result.scannedFiles, 1)
  assert.ok(result.violations.every((violation) => violation.file === stylesheet))
  for (const [rule, line] of [
    ['NO_BARE_BG_ELEVATED', 2],
    ['POPOVER_NO_BG_OVERLAY_DISCOLORATION', 4],
    ['POPOVER_NO_BACKDROP_BLUR', 8],
  ]) {
    assert.ok(result.violations.some((v) => v.fatal && v.rule === rule && v.line === line), rule)
  }
})

test('画布扫描拦截嵌套父规则在子选择器前后的违规声明', () => {
  const stylesheet = [
    '@media (min-width: 0px) {',
    '  .wf-video-param-popover {',
    '    background: var(--dsw-alias-bg-elevated);',
    '    backdrop-filter: blur(20px);',
    '    & .wf-cfg-popover__section { min-width: 0; }',
    '  }',
    '  .wf-custom-select-dropdown {',
    '    & .wf-popover-item { content: "};{"; }',
    '    background-color: var(--dsw-alias-bg-overlay)',
    '  }',
    '}',
  ].join('\n')
  const violations = checkContentForTransparencyViolations(stylesheet, 'omnimux-workflow/src/canvas/theme.css')
  for (const [rule, line] of [
    ['NO_BARE_BG_ELEVATED', 2],
    ['POPOVER_NO_BACKDROP_BLUR', 2],
    ['POPOVER_NO_BG_OVERLAY_DISCOLORATION', 7],
  ]) {
    assert.ok(violations.some((entry) => entry.rule === rule && entry.fatal && entry.line === line), rule)
  }
})

test('画布扫描分别判断嵌套父规则和子选择器的表面', () => {
  const stylesheet = [
    '.wf-video-param-popover {',
    '  & .wf-cfg-popover__section {',
    '    background: var(--dsw-alias-bg-elevated);',
    '    backdrop-filter: blur(4px);',
    '  }',
    '  background: var(--dsw-alias-bg-layer-1);',
    '}',
  ].join('\n')
  assert.deepEqual(checkContentForTransparencyViolations(stylesheet, 'omnimux-workflow/src/canvas/theme.css'), [])
})

const canvasStylesheet = 'omnimux-workflow/src/canvas/theme.css'

function assertRejectedNestedOverride(prelude) {
  const stylesheet = [
    '.wf-video-param-popover {',
    '  background: var(--dsw-alias-bg-layer-1);',
    `  ${prelude} {`,
    '    background: var(--dsw-alias-bg-elevated);',
    '    backdrop-filter: blur(20px);',
    '  }',
    '}',
  ].join('\n')
  const violations = checkContentForTransparencyViolations(stylesheet, canvasStylesheet)
  assert.deepEqual(violations.map(({ rule, line, fatal }) => [rule, line, fatal]), [
    ['POPOVER_NO_BACKDROP_BLUR', 3, true],
    ['NO_BARE_BG_ELEVATED', 3, true],
  ])
  assert.ok(violations.every(({ message }) => message.includes('.wf-video-param-popover')))
}

test('画布扫描拦截 @media 对同一浮层的覆写', () => assertRejectedNestedOverride('@media (max-width: 390px)'))
test('画布扫描拦截 @supports 对同一浮层的覆写', () => assertRejectedNestedOverride('@supports (display: grid)'))
test('画布扫描拦截 @container 对同一浮层的覆写', () => assertRejectedNestedOverride('@container canvas (max-width: 640px)'))
test('画布扫描拦截 @layer 对同一浮层的覆写', () => assertRejectedNestedOverride('@layer narrow'))
test('画布扫描拦截 @scope 对同一浮层的覆写', () => assertRejectedNestedOverride('@scope (&)'))
test('画布扫描拦截 @starting-style 对同一浮层的覆写', () => assertRejectedNestedOverride('@starting-style'))
test('画布扫描拦截裸 & 对同一浮层的覆写', () => assertRejectedNestedOverride('&'))
test('画布扫描拦截带属性选择器的 & 覆写', () => assertRejectedNestedOverride('&[data-density="compact, regular > wide"]'))
test('画布扫描拦截 &:hover 对同一浮层的覆写', () => assertRejectedNestedOverride('&:hover'))
test('画布扫描拦截带修饰类的 & 覆写', () => assertRejectedNestedOverride('&.modifier'))
test('画布扫描拦截 :is 和 :where 里的 & 覆写', () => assertRejectedNestedOverride(':is(.ordinary-card, :where(&))'))
test('画布扫描拦截同时列出子控件和浮层自身的覆写', () => assertRejectedNestedOverride('& > .child, &:focus-visible'))

test('画布扫描跨多层条件和状态块继承紧邻的浮层选择器', () => {
  const stylesheet = [
    '.ordinary-card, .wf-video-param-popover {',
    '  background: var(--dsw-alias-bg-layer-1);',
    '  @media (max-width: 390px) {',
    '    &[data-state="open"] {',
    '      @supports (display: grid) {',
    '        background-color: var(--dsw-alias-bg-overlay);',
    '      }',
    '    }',
    '  }',
    '}',
  ].join('\n')
  const violations = checkContentForTransparencyViolations(stylesheet, canvasStylesheet)
  assert.deepEqual(violations.map(({ rule, line, fatal }) => [rule, line, fatal]), [
    ['POPOVER_NO_BG_OVERLAY_DISCOLORATION', 5, true],
  ])
})

test('画布扫描在后代、子代、兄弟和伪元素规则里独立判定目标', () => {
  const declarations = 'background: var(--dsw-alias-bg-elevated); backdrop-filter: blur(4px);'
  const stylesheet = [
    '.wf-video-param-popover {',
    '  background: var(--dsw-alias-bg-layer-1);',
    `  & .wf-cfg-popover__section { @media (max-width: 390px) { ${declarations} } }`,
    `  @supports (display: grid) { & > .child { ${declarations} } }`,
    `  & + .sibling, & ~ [data-sibling] { ${declarations} }`,
    `  & [data-role="a, b > c"] { ${declarations} }`,
    `  & :is(.ordinary-card, .ordinary-section) { ${declarations} }`,
    `  &::after { ${declarations} }`,
    `  & > .wf-custom-select-dropdown { background: white; backdrop-filter: blur(4px); }`,
    '}',
  ].join('\n')
  const violations = checkContentForTransparencyViolations(stylesheet, canvasStylesheet)
  assert.deepEqual(violations.map(({ rule, line, fatal }) => [rule, line, fatal]), [
    ['POPOVER_NO_BACKDROP_BLUR', 9, true],
  ])
  assert.match(violations[0].message, /\.wf-custom-select-dropdown/)
})

test('画布扫描保留行内控件的作用域令牌、弹窗遮罩及浮层子项样式', () => {
  const stylesheet = [
    '.wf-canvas-root { --dsw-alias-bg-elevated: var(--dsw-alias-bg-layer-1); }',
    '.wf-canvas-root .wf-panel-shell__card { background: var(--dsw-alias-bg-elevated); backdrop-filter: blur(4px); }',
    '.wf-modal-overlay { background: var(--dsw-alias-bg-mask-1); }',
    '.wf-popover-portal { background: var(--dsw-alias-bg-layer-1); /* backdrop-filter: blur(4px); */ }',
    '.wf-popover-portal--above { top: 10px; }',
    '.wf-popover-portal > .wf-popover-item { background: transparent; }',
    '.wf-attachment-preview-card::after { background: transparent; }',
  ].join('\n')
  assert.deepEqual(checkContentForTransparencyViolations(stylesheet, 'omnimux-workflow/src/canvas/theme.css'), [])
})

test('画布扫描拦截 @media 半透明底色覆写，即使父规则已有实体底色', () => {
  const stylesheet = [
    '.wf-video-param-popover {',
    '  background: var(--dsw-alias-bg-layer-1);',
    '  @media (max-width: 390px) {',
    '    background-color: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 50%, transparent);',
    '  }',
    '}',
  ].join('\n')
  const violations = checkContentForTransparencyViolations(stylesheet, canvasStylesheet)
  assert.deepEqual(violations.map(({ rule, line, fatal }) => [rule, line, fatal]), [
    ['POPOVER_NON_OPAQUE_BG', 3, true],
  ])
  assert.match(violations[0].message, /\.wf-video-param-popover/)
})

test('画布扫描拦截裸 & 内降低浮层稳态 opacity 的覆写', () => {
  const stylesheet = [
    '.wf-video-param-popover {',
    '  background: var(--dsw-alias-bg-layer-1);',
    '  & { opacity: 0.55; }',
    '  @media (max-width: 390px) { OPACITY: 55% !important; }',
    '}',
  ].join('\n')
  const violations = checkContentForTransparencyViolations(stylesheet, canvasStylesheet)
  assert.deepEqual(violations.map(({ rule, line, fatal }) => [rule, line, fatal]), [
    ['POPOVER_LOW_OPACITY', 3, true],
    ['POPOVER_LOW_OPACITY', 4, true],
  ])
  assert.ok(violations.every(({ message }) => message.includes('.wf-video-param-popover')))
})

test('画布扫描允许子控件使用定义在浮层上的 CSS 自定义属性', () => {
  const stylesheet = [
    '.wf-video-param-popover {',
    '  background: var(--dsw-alias-bg-layer-1);',
    '  & {',
    '    --wf-qa-child-background: transparent;',
    '    --wf-qa-child-background-color: none;',
    '    --wf-qa-child-backdrop-filter: blur(20px);',
    '    --wf-qa-child-webkit-backdrop-filter: blur(20px);',
    '    --wf-qa-child-opacity: 0.55;',
    '    --wf-qa-child-label: "note; background-color: transparent; opacity: 0.55;";',
    '    > button {',
    '      background: var(--wf-qa-child-background);',
    '      opacity: var(--wf-qa-child-opacity);',
    '    }',
    '  }',
    '}',
  ].join('\n')
  assert.deepEqual(checkContentForTransparencyViolations(stylesheet, canvasStylesheet), [])
})

test('画布扫描要求实体浮层具有真实背景声明', () => {
  const stylesheet = '.wf-video-param-popover { --wf-qa-child-background: Canvas; }'
  const violations = checkContentForTransparencyViolations(stylesheet, canvasStylesheet)
  assert.deepEqual(violations.map(({ rule, line, fatal }) => [rule, line, fatal]), [
    ['POPOVER_MUST_HAVE_OPAQUE_BG', 1, true],
  ])
})

test('画布扫描区分底色声明中的不透明与半透明 alpha', () => {
  const stylesheet = [
    '.wf-video-param-popover {',
    '  background: var(--dsw-alias-bg-layer-1);',
    '  &.narrow { background: #1728; }',
    '  &.wide { background-color: rgb(17 119 34 / 50%) !important; }',
    '  &.large { background-color: rgba(17, 119, 34, 1); }',
    '}',
  ].join('\n')
  const violations = checkContentForTransparencyViolations(stylesheet, canvasStylesheet)
  assert.deepEqual(violations.map(({ rule, line, fatal }) => [rule, line, fatal]), [
    ['POPOVER_NON_OPAQUE_BG', 3, true],
    ['POPOVER_NON_OPAQUE_BG', 4, true],
  ])
})

test('画布扫描允许入场关键帧和过渡起始状态中的瞬时 opacity', () => {
  const stylesheet = [
    '.wf-video-param-popover {',
    '  background: var(--dsw-alias-bg-layer-1);',
    '  opacity: 100%;',
    '  animation: wf-cfg-popover-in 150ms ease-out;',
    '  @starting-style { opacity: 0; }',
    '}',
    '@keyframes wf-cfg-popover-in {',
    '  from { opacity: 0; }',
    '  to { opacity: 1; }',
    '}',
  ].join('\n')
  assert.deepEqual(checkContentForTransparencyViolations(stylesheet, canvasStylesheet), [])
})

test('L1 磨砂白名单：允许共享 Token 或高密度+降级回退，拒绝低密度或缺失回退', () => {
  const sharedL1 = [
    '.dshUk-PageHeader-glass {',
    '  background: var(--omnimux-surface-l1-bg);',
    '  backdrop-filter: var(--omnimux-surface-l1-backdrop);',
    '}',
  ].join('\n')
  assert.deepEqual(checkContentForTransparencyViolations(sharedL1, clientStylesheet), [])

  const customValidL1 = [
    '.omx-floating-toolbar {',
    '  background: rgba(255, 255, 255, 0.78);',
    '  backdrop-filter: blur(20px) saturate(180%);',
    '}',
    '@media (prefers-reduced-transparency: reduce) {',
    '  .omx-floating-toolbar { background: var(--dsw-alias-bg-base); backdrop-filter: none; }',
    '}',
  ].join('\n')
  assert.deepEqual(checkContentForTransparencyViolations(customValidL1, clientStylesheet), [])

  const lowAlphaL1 = [
    '.omx-sticky-header {',
    '  background: rgba(255, 255, 255, 0.35);',
    '  backdrop-filter: var(--omnimux-surface-l1-backdrop);',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkContentForTransparencyViolations(lowAlphaL1, clientStylesheet).map((v) => [v.rule, v.fatal]),
    [['L1_GLASS_INSUFFICIENT_BACKDROP', true]],
  )

  const missingFallbackL1 = [
    '.omx-floating-dock {',
    '  background: rgba(27, 27, 29, 0.78);',
    '  backdrop-filter: blur(20px);',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkContentForTransparencyViolations(missingFallbackL1, clientStylesheet).map((v) => [v.rule, v.fatal]),
    [['L1_GLASS_MISSING_REDUCED_TRANSPARENCY_FALLBACK', true]],
  )

  const transparentL1 = [
    '.omx-composer-dock {',
    '  background: transparent;',
    '  backdrop-filter: var(--omnimux-surface-l1-backdrop);',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkContentForTransparencyViolations(transparentL1, clientStylesheet).map((v) => [v.rule, v.fatal]),
    [
      ['POPOVER_EXPLICIT_TRANSPARENT_BG', true],
      ['L1_GLASS_INSUFFICIENT_BACKDROP', true],
    ],
  )

  const colorMixOkL1 = [
    '.omx-root { --sticky-solid: color-mix(in srgb, var(--dsw-alias-bg-base) 94%, transparent); }',
    '.omx-sticky-header {',
    '  background: var(--sticky-solid);',
    '  backdrop-filter: blur(12px);',
    '}',
    '@media (prefers-reduced-transparency: reduce) {',
    '  .omx-sticky-header { background: var(--dsw-alias-bg-base); backdrop-filter: none; }',
    '}',
  ].join('\n')
  assert.deepEqual(checkContentForTransparencyViolations(colorMixOkL1, clientStylesheet), [])

  const colorMixWeakL1 = [
    '.omx-root { --sticky-weak: color-mix(in srgb, var(--dsw-alias-bg-base) 35%, transparent); }',
    '.omx-sticky-header {',
    '  background: var(--sticky-weak);',
    '  backdrop-filter: blur(12px);',
    '}',
    '@media (prefers-reduced-transparency: reduce) {',
    '  .omx-sticky-header { background: var(--dsw-alias-bg-base); backdrop-filter: none; }',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkContentForTransparencyViolations(colorMixWeakL1, clientStylesheet).map((v) => [v.rule, v.fatal]),
    [['L1_GLASS_INSUFFICIENT_BACKDROP', true]],
  )

  const reducedTransparencyReset = [
    '@media (prefers-reduced-transparency: reduce) {',
    '  .omx-sticky-header { background: var(--dsw-alias-bg-base); backdrop-filter: none; }',
    '}',
  ].join('\n')
  assert.deepEqual(checkContentForTransparencyViolations(reducedTransparencyReset, clientStylesheet), [])
})

test('L1 白名单不可被 L2 浮层伪装或混合选择器绕过', () => {
  const disguisedMenu = [
    '.omnimux-sample-menu[data-omnimux-surface="l1-glass"] {',
    '  background: var(--omnimux-surface-l1-bg);',
    '  backdrop-filter: var(--omnimux-surface-l1-backdrop);',
    '}',
  ].join('\n')
  assert.ok(
    checkContentForTransparencyViolations(disguisedMenu, clientStylesheet)
      .some((v) => v.rule === 'POPOVER_NO_BACKDROP_BLUR' && v.fatal),
  )

  const disguisedCanvasPopover = [
    '.wf-video-param-popover[data-omnimux-surface="l1-glass"] {',
    '  background: var(--omnimux-surface-l1-bg);',
    '  backdrop-filter: var(--omnimux-surface-l1-backdrop);',
    '}',
  ].join('\n')
  assert.ok(
    checkContentForTransparencyViolations(disguisedCanvasPopover, canvasStylesheet)
      .some((v) => v.rule === 'POPOVER_NO_BACKDROP_BLUR' && v.fatal),
  )

  const mixedSelector = [
    '.omx-page-header, .omx-sample-popover {',
    '  background: var(--omnimux-surface-l1-bg);',
    '  backdrop-filter: var(--omnimux-surface-l1-backdrop);',
    '}',
  ].join('\n')
  assert.ok(
    checkContentForTransparencyViolations(mixedSelector, clientStylesheet)
      .some((v) => v.rule === 'POPOVER_NO_BACKDROP_BLUR' && v.fatal),
  )

  const l1Bypasses = [
    [
      'bg-weak suffix',
      '.omx-page-header { background: var(--omnimux-surface-l1-bg-weak); backdrop-filter: var(--omnimux-surface-l1-backdrop); }',
      'L1_GLASS_INSUFFICIENT_BACKDROP',
    ],
    [
      'l1-bg transparent fallback',
      '.omx-page-header { background: var(--omnimux-surface-l1-bg, transparent); backdrop-filter: var(--omnimux-surface-l1-backdrop); }',
      'L1_GLASS_INSUFFICIENT_BACKDROP',
    ],
    [
      'shadowed l1-bg low alpha',
      ':root { --omnimux-surface-l1-bg: rgba(255, 255, 255, 0.05); }\n.omx-page-header { background: var(--omnimux-surface-l1-bg); backdrop-filter: var(--omnimux-surface-l1-backdrop); }',
      'L1_GLASS_INSUFFICIENT_BACKDROP',
    ],
    [
      'backdrop-custom suffix',
      '.omx-page-header { background: var(--omnimux-surface-l1-bg); backdrop-filter: var(--omnimux-surface-l1-backdrop-custom); }',
      'L1_GLASS_MISSING_REDUCED_TRANSPARENCY_FALLBACK',
    ],
    [
      'color-mix transparent operand',
      '.omx-sticky-header { background: color-mix(in srgb, #0000 90%, transparent); backdrop-filter: var(--omnimux-surface-l1-backdrop); }',
      'L1_GLASS_INSUFFICIENT_BACKDROP',
    ],
    [
      'nested & override',
      '.omx-page-header { background: var(--omnimux-surface-l1-bg); &[data-scrolled="true"] { background: rgba(255,255,255,0.1); backdrop-filter: blur(20px); } }',
      'L1_GLASS_INSUFFICIENT_BACKDROP',
    ],
    [
      'unrelated reduced-transparency media',
      '.omx-floating-toolbar { background: rgba(255,255,255,0.8); backdrop-filter: blur(20px); }\n@media (prefers-reduced-transparency: reduce) { .unrelated { color: red; } }',
      'L1_GLASS_MISSING_REDUCED_TRANSPARENCY_FALLBACK',
    ],
    [
      'later low-alpha background overrides earlier opaque background',
      '.omx-page-header { background: rgba(255,255,255,0.8); background-color: rgba(255,255,255,0.1); backdrop-filter: var(--omnimux-surface-l1-backdrop); }',
      'L1_GLASS_INSUFFICIENT_BACKDROP',
    ],
    [
      'attribute comma selector',
      '.omx-page-header[data-foo="a, b"] { background: rgba(255,255,255,0.1); backdrop-filter: var(--omnimux-surface-l1-backdrop); }',
      'L1_GLASS_INSUFFICIENT_BACKDROP',
    ],
    [
      'mixed L1 and non-L2 card',
      '.omx-page-header, .some-card { background: rgba(255,255,255,0.1); backdrop-filter: var(--omnimux-surface-l1-backdrop); }',
      'L1_GLASS_INSUFFICIENT_BACKDROP',
    ],
    [
      'L2 blur with webkit none override',
      '.omx-sample-menu { background: #1c1c1f; backdrop-filter: blur(20px); -webkit-backdrop-filter: none; }',
      'POPOVER_NO_BACKDROP_BLUR',
    ],
    [
      'L2 webkit blur with standard none override',
      '.omx-sample-menu { background: #1c1c1f; -webkit-backdrop-filter: blur(20px); backdrop-filter: none; }',
      'POPOVER_NO_BACKDROP_BLUR',
    ],
    [
      'L1 blur with webkit none override',
      '.omx-page-header { background: rgba(255,255,255,0.1); backdrop-filter: blur(20px); -webkit-backdrop-filter: none; }',
      'L1_GLASS_INSUFFICIENT_BACKDROP',
    ],
    [
      'fake reduced-transparency reset leaving standard blur active',
      '.omx-floating-toolbar { background: rgba(255,255,255,0.8); backdrop-filter: blur(20px); }\n@media (prefers-reduced-transparency: reduce) { .omx-floating-toolbar { background: var(--dsw-alias-bg-base); backdrop-filter: blur(20px); -webkit-backdrop-filter: none; } }',
      'L1_GLASS_MISSING_REDUCED_TRANSPARENCY_FALLBACK',
    ],
    [
      'fake reduced-transparency reset with webkit none only',
      '.omx-floating-toolbar { background: rgba(255,255,255,0.8); backdrop-filter: blur(20px); }\n@media (prefers-reduced-transparency: reduce) { .omx-floating-toolbar { background: var(--dsw-alias-bg-base); -webkit-backdrop-filter: none; } }',
      'L1_GLASS_MISSING_REDUCED_TRANSPARENCY_FALLBACK',
    ],
    [
      'fake reduced-transparency reset inside nested hover',
      '.omx-floating-toolbar { background: rgba(255,255,255,0.8); backdrop-filter: blur(20px); }\n@media (prefers-reduced-transparency: reduce) { .omx-floating-toolbar { &:hover { background: var(--dsw-alias-bg-base); backdrop-filter: none; } } }',
      'L1_GLASS_MISSING_REDUCED_TRANSPARENCY_FALLBACK',
    ],
    [
      'standalone l1-glass attribute low alpha',
      '[data-omnimux-surface="l1-glass"] { background: rgba(255,255,255,0.1); backdrop-filter: blur(20px); }',
      'L1_GLASS_INSUFFICIENT_BACKDROP',
    ],
    [
      'custom class with l1-glass attribute low alpha',
      '.custom-bar[data-omnimux-surface="l1-glass"] { background: rgba(255,255,255,0.1); backdrop-filter: blur(20px); }',
      'L1_GLASS_INSUFFICIENT_BACKDROP',
    ],
  ]
  for (const [label, snippet, expectedRule] of l1Bypasses) {
    const hits = checkContentForTransparencyViolations(snippet, clientStylesheet)
    assert.ok(
      hits.some((v) => v.rule === expectedRule && v.fatal),
      `Expected ${expectedRule} for "${label}", got: ${JSON.stringify(hits)}`,
    )
  }

  assert.equal(isL1GlassSurfaceSelector('[data-omnimux-surface="l1-glass"]'), true)
  const validAttrL1 = [
    '[data-omnimux-surface="l1-glass"] {',
    '  background: var(--omnimux-surface-l1-bg);',
    '  backdrop-filter: var(--omnimux-surface-l1-backdrop);',
    '}',
  ].join('\n')
  assert.deepEqual(checkContentForTransparencyViolations(validAttrL1, clientStylesheet), [])
})

test('L2 浮层严禁裸用半透明菜单令牌（允许 rgb(from ... / 1) 与自定义属性覆写）', () => {
  const bareSpecific = checkContentForTransparencyViolations(
    '.omx-sample-menu { background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2)); }',
    clientStylesheet,
  )
  assert.ok(
    bareSpecific.some((v) => v.rule === 'POPOVER_NO_TRANSLUCENT_MENU_TOKEN' && v.fatal),
    `Expected POPOVER_NO_TRANSLUCENT_MENU_TOKEN for bare --dsw-specific-menu, got: ${JSON.stringify(bareSpecific)}`,
  )

  const bareSurfaceFill = checkContentForTransparencyViolations(
    '.omx-sample-popover { background: var(--dsw-menu-surface-fill); }',
    clientStylesheet,
  )
  assert.ok(
    bareSurfaceFill.some((v) => v.rule === 'POPOVER_NO_TRANSLUCENT_MENU_TOKEN' && v.fatal),
    `Expected POPOVER_NO_TRANSLUCENT_MENU_TOKEN for bare --dsw-menu-surface-fill, got: ${JSON.stringify(bareSurfaceFill)}`,
  )

  const opaqueLayer2 = '.omx-sample-menu { background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base)); }'
  assert.deepEqual(checkContentForTransparencyViolations(opaqueLayer2, clientStylesheet), [])

  const relativeOpaque = [
    '.omx-sample-popover {',
    '  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base)));',
    '  background-color: rgb(from var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base))) r g b / 1);',
    '}',
  ].join('\n')
  assert.deepEqual(checkContentForTransparencyViolations(relativeOpaque, clientStylesheet), [])

  const customPropOverride = [
    '.omx-sample-menu {',
    '  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));',
    '  --dsw-menu-surface-fill: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));',
    '}',
  ].join('\n')
  assert.deepEqual(checkContentForTransparencyViolations(customPropOverride, clientStylesheet), [])

  for (const bypass of [
    '.omx-sample-menu { background: no-repeat var(--dsw-specific-menu); }',
    '.omx-sample-menu { background: color-mix(in srgb, var(--dsw-specific-menu) 90%, white); }',
    '.omx-sample-menu { background: rgb(from var(--dsw-specific-menu) r g b); }',
    '.omx-sample-menu { background: rgb(from var(--dsw-specific-menu) r g b / 0.5) no-repeat; }',
  ]) {
    const hits = checkContentForTransparencyViolations(bypass, clientStylesheet)
    assert.ok(
      hits.some((v) => v.rule === 'POPOVER_NO_TRANSLUCENT_MENU_TOKEN' && v.fatal),
      `Expected POPOVER_NO_TRANSLUCENT_MENU_TOKEN for bypass "${bypass}", got: ${JSON.stringify(hits)}`,
    )
  }

  const l1Translucent = '.omx-page-header { background: var(--dsw-specific-menu); backdrop-filter: blur(20px); }'
  const l1Hits = checkContentForTransparencyViolations(l1Translucent, clientStylesheet)
  assert.ok(
    l1Hits.some((v) => v.rule === 'L1_GLASS_INSUFFICIENT_BACKDROP' && v.fatal),
    `Expected L1_GLASS_INSUFFICIENT_BACKDROP for translucent menu token on L1 glass, got: ${JSON.stringify(l1Hits)}`,
  )

  const viewerDir = path.join(root, 'plugins/omnimux-viewer/src/media-viewer')
  const viewerScan = scanPopoverOpacity({ dir: viewerDir })
  assert.ok(viewerScan.scannedFiles > 0, 'scanPopoverOpacity must scan omnimux-viewer/src/media-viewer/')
  assert.equal(viewerScan.violations.filter((v) => v.fatal).length, 0)
})
