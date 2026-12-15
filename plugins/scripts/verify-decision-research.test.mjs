import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withFixtureRepo, runNodeCli, readRepoFile, REPO_ROOT } from './lib/git-fixture-repo.mjs'
import {
  DECISION_RESEARCH_SECTION,
  NO_RESEARCH_SECTION,
  NO_RESEARCH_TRAILER,
  classifyDecisionTriggers,
  detectPackageJsonRuntimeDepChange,
  extractCommitWaivers,
  parseDecisionResearchSections,
  resolveCliOptions,
  validateDecisionResearchRecord,
  verifyDecisionResearch,
} from './verify-decision-research.mjs'

const CLI_PATH = `${REPO_ROOT}/scripts/verify-decision-research.mjs`

const VALID_HEAVY_SPEC = `# Demo Decision

## 假设

通过静态路径规则和结构化模板校验可拦截无依据的重构。

## 证伪方式

在夹具仓库构造缺失字段、浮动版本和占位符用例，确认脚本返回退出码 1。

## ${DECISION_RESEARCH_SECTION}

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：覆盖插件门禁脚本与 CI 工作流校验，零新增三方依赖且不破坏常规 L1 开发效率。

### 对标 1：actions/labeler

- 来源：actions/labeler
- 固定版本：720a775701cf71475f3dc6170f56983c53e560da
- 证据引用：https://github.com/actions/labeler/blob/720a775701cf71475f3dc6170f56983c53e560da/src/changedFiles.ts
- 证据等级：source-read
- 许可证核验：MIT（仅借鉴声明式路径分类思路，未复制代码）
- 借鉴点：按声明式路径集合对 PR 变更面分类并输出命中规则。
- 不采用及原因：不采用其依赖 GitHub REST API 拉取文件清单的做法，因为 merge_group 与本地预检不可用。
- 反面样本或已知限制：Issue #12 暴露只读令牌触发权限失败，PR #923 暴露大 PR 文件列表膨胀。

### 对标 2：open-policy-agent/conftest

- 来源：open-policy-agent/conftest
- 固定版本：f51e3b9add90187dadb26a03b7c6503323908284
- 证据引用：https://github.com/open-policy-agent/conftest/blob/f51e3b9add90187dadb26a03b7c6503323908284/runner/test.go
- 证据等级：source-read
- 许可证核验：Apache-2.0（仅借鉴失败/告警/豁免三态理念，全部代码原创编写）
- 借鉴点：提供 --no-fail / 告警模式支持灰度上线，并把显式豁免纳入独立评估结果。
- 不采用及原因：不引入外部 Go 二进制与 Rego 语言，保持仓库零依赖 Node 脚本体系一致。
- 反面样本或已知限制：Issue #106 暴露多文档解析边界问题，增加外部工具维护成本。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 零代码成本，仅靠人工 PR 模板提示 | 容易漏检固定版本与占位符敷衍 | 快速合并时静默放行高危变更 | 放弃 |
| 方案 B（零依赖 Node 门禁） | 本地与 CI 同口径自动校验 | 无法核验外部链接内容语义真实性 | 新增非约定目录名时需同步补规则 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若灰度期常规 L1 误报率持续偏高且收窄路径后仍无法收敛，则推翻当前触发集合。
- 最小实验：在临时 Git 夹具仓运行全套边界用例并以严格模式验证本 PR 自身提交。
- 原创与许可证声明：全部门禁代码与测试用例均为原创实现，未复制第三方源码或资产。
`

const VALID_LIGHT_SPEC = `# Light Decision

## ${DECISION_RESEARCH_SECTION}

- 决策级别：L2-Light
- 决策类型：contract
- 决策边界：单模块内部追加可选配置字段并保持已有调用兼容。

### 对标 1：plugins/plugins/omnimux/src/protocol.js

- 来源：plugins/plugins/omnimux/src/protocol.js
- 固定版本：681a63b7fbf77f7adb015828d236bac217a13491
- 证据引用：plugins/plugins/omnimux/src/protocol.js:12
- 证据等级：source-read
- 借鉴点：沿用可选字段默认向后兼容的解析策略。
- 不采用及原因：不新增跨包协议版本字段，避免不必要迁移成本。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 无需调整已有调用方 | 扩展字段分散在多处读取 | 新增两个以上消费端时易遗漏默认值 | 放弃 |
| 方案 B（单处集中归一化） | 保持单一真源默认值 | 需要补写一条兼容测试 | 若外部跳过入口直接写配置则失效 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若出现旧版本配置无法解析即推翻当前选型。
- 最小实验：对新旧配置样本运行结构归一化单测验证退出码为 0。
- 原创与许可证声明：确认原创实现，未复制第三方代码或视觉资产。
`

test('detectPackageJsonRuntimeDepChange 区分运行时依赖变更与脚本/开发依赖改动', () => {
  const basePkg = JSON.stringify({
    name: 'demo',
    version: '1.0.0',
    scripts: { test: 'node --test' },
    dependencies: { yaml: '^2.8.0' },
    devDependencies: { eslint: '^8.0.0' },
  })
  const scriptAndDevOnly = JSON.stringify({
    name: 'demo',
    version: '1.0.1',
    scripts: { test: 'node --test', lint: 'eslint .' },
    dependencies: { yaml: '^2.9.0' },
    devDependencies: { eslint: '^9.0.0', vitest: '^2.0.0' },
  })
  assert.equal(detectPackageJsonRuntimeDepChange(basePkg, scriptAndDevOnly).changed, false)

  const addedRuntime = JSON.stringify({
    name: 'demo',
    dependencies: { yaml: '^2.8.0', zod: '^3.23.0' },
  })
  const addedCheck = detectPackageJsonRuntimeDepChange(basePkg, addedRuntime)
  assert.equal(addedCheck.changed, true)
  assert.match(addedCheck.reasons.join(' '), /zod/)

  const majorBump = JSON.stringify({
    name: 'demo',
    dependencies: { yaml: '^3.0.0' },
  })
  assert.equal(detectPackageJsonRuntimeDepChange(basePkg, majorBump).changed, true)

  const peerBump = JSON.stringify({
    name: 'demo',
    dependencies: { yaml: '^2.8.0' },
    peerDependencies: { react: '^19.0.0' },
  })
  const peerCheck = detectPackageJsonRuntimeDepChange(basePkg, peerBump)
  assert.equal(peerCheck.changed, true)
  assert.match(peerCheck.reasons.join(' '), /peerDependencies/)

  const zeroMinorBase = JSON.stringify({ name: 'demo', dependencies: { sdk: '^0.3.0-alpha.1' } })
  const zeroPatch = JSON.stringify({ name: 'demo', dependencies: { sdk: '^0.3.2' } })
  const zeroMinorBump = JSON.stringify({ name: 'demo', dependencies: { sdk: '^0.4.0' } })
  assert.equal(detectPackageJsonRuntimeDepChange(zeroMinorBase, zeroPatch).changed, false)
  assert.equal(detectPackageJsonRuntimeDepChange(zeroMinorBase, zeroMinorBump).changed, true)

  const zeroZeroBase = JSON.stringify({ name: 'demo', dependencies: { tiny: '^0.0.1' } })
  const zeroZeroBump = JSON.stringify({ name: 'demo', dependencies: { tiny: '^0.0.2' } })
  assert.equal(detectPackageJsonRuntimeDepChange(zeroZeroBase, zeroZeroBump).changed, true)
})

test('classifyDecisionTriggers 准确区分 L1、不可豁免 L2-Heavy 与可豁免 L2-Heavy/L2-Light', () => {
  const l1 = classifyDecisionTriggers({
    changes: [
      { status: 'M', oldPath: 'plugins/plugins/omnimux/src/helper.js', path: 'plugins/plugins/omnimux/src/helper.js' },
      { status: 'M', oldPath: 'docs/subsystems.md', path: 'docs/subsystems.md' },
    ],
  })
  assert.equal(l1.requiredLevel, 'L1')
  assert.equal(l1.triggers.length, 0)

  const nonWaivableNewPkg = classifyDecisionTriggers({
    changes: [{ status: 'A', oldPath: 'plugins/plugins/new-demo/src/index.js', path: 'plugins/plugins/new-demo/src/index.js' }],
    baseDirExists: () => false,
  })
  assert.equal(nonWaivableNewPkg.requiredLevel, 'L2-Heavy')
  assert.equal(nonWaivableNewPkg.waivable, false)
  assert.equal(nonWaivableNewPkg.triggers[0].ruleId, 'new-package-or-plugin')

  const existingPkgAddFile = classifyDecisionTriggers({
    changes: [{ status: 'A', oldPath: 'plugins/plugins/omnimux/src/extra.js', path: 'plugins/plugins/omnimux/src/extra.js' }],
    baseDirExists: dir => dir === 'plugins/plugins/omnimux',
  })
  assert.equal(existingPkgAddFile.requiredLevel, 'L1')

  const nonWaivableWorkflow = classifyDecisionTriggers({
    changes: [{ status: 'M', oldPath: '.github/workflows/quality-gate.yml', path: '.github/workflows/quality-gate.yml' }],
  })
  assert.equal(nonWaivableWorkflow.requiredLevel, 'L2-Heavy')
  assert.equal(nonWaivableWorkflow.waivable, false)

  const nonWaivableSecurity = classifyDecisionTriggers({
    changes: [{ status: 'M', oldPath: 'plugins/plugins/omnimux/src/ssrf.ts', path: 'plugins/plugins/omnimux/src/ssrf.ts' }],
  })
  assert.equal(nonWaivableSecurity.requiredLevel, 'L2-Heavy')
  assert.equal(nonWaivableSecurity.waivable, false)

  for (const testOnlyPath of [
    'plugins/plugins/omnimux/src/ssrf.test.ts',
    'plugins/scripts/release-check.test.mjs',
    'plugins/scripts/publish-matrix.test.mjs',
    'app/scripts/prepare-dsh-market.test.mjs',
  ]) {
    const res = classifyDecisionTriggers({ changes: [{ status: 'M', oldPath: testOnlyPath, path: testOnlyPath }] })
    assert.equal(res.requiredLevel, 'L1', testOnlyPath)
  }

  const crossSubsystem = classifyDecisionTriggers({
    changes: [
      { status: 'M', oldPath: 'app/dsh-desktop-next/src/main.ts', path: 'app/dsh-desktop-next/src/main.ts' },
      { status: 'M', oldPath: 'plugins/plugins/omnimux/src/index.ts', path: 'plugins/plugins/omnimux/src/index.ts' },
    ],
  })
  assert.equal(crossSubsystem.requiredLevel, 'L2-Heavy')
  assert.equal(crossSubsystem.waivable, true)

  const lightLabel = classifyDecisionTriggers({
    changes: [{ status: 'M', oldPath: 'plugins/plugins/omnimux/src/view.tsx', path: 'plugins/plugins/omnimux/src/view.tsx' }],
    labels: ['decision:light'],
  })
  assert.equal(lightLabel.requiredLevel, 'L2-Light')
  assert.equal(lightLabel.waivable, true)

  // 仓库主流后缀命名契约、打包发布脚本、安全守卫与扩展子包依赖均须命中 L2-Heavy
  for (const contractPath of [
    'plugins/packages/client-shared/src/model-contracts.js',
    'plugins/packages/client-shared/types/model-contracts.d.ts',
    'plugins/packages/dsh-ui-kit/src/index.d.ts',
    'plugins/packages/dsh-ui-kit/src/native-file-picker.d.ts',
    'plugins/plugins/omnimux-clip/src/tools-schema.js',
    'plugins/plugins/omnimux-video/src/understand/schemas.js',
    'plugins/plugins/omnimux-browser/extension/src/background/tool-protocol.ts',
    'app/dsh-desktop-next/src/desktop-contract.ts',
    'app/dsh-desktop-next/src/platform-ipc.ts',
    'app/dsh-desktop-next/src/preload-app.ts',
  ]) {
    const res = classifyDecisionTriggers({ changes: [{ status: 'M', oldPath: contractPath, path: contractPath }] })
    assert.equal(res.requiredLevel, 'L2-Heavy', contractPath)
    assert.equal(res.waivable, false, contractPath)
    assert.equal(res.triggers[0].ruleId, 'public-contract-or-cross-pkg-api', contractPath)
  }

  for (const secPath of [
    'app/scripts/sign-release-manifest.mjs',
    'app/scripts/r2-dist-sync.mjs',
    'app/scripts/build-release-metadata.mjs',
    'app/scripts/verify-version-advance.mjs',
    'app/dsh-desktop-next/scripts/package-mac.ts',
    'app/dsh-desktop-next/scripts/sign-packaged.ts',
    'app/dsh-desktop-next/scripts/release-mac.ts',
    'plugins/scripts/verify-publish-source.mjs',
    'plugins/scripts/authorization.mjs',
    'plugins/scripts/agent-tools-suite/security-guard.mjs',
    'plugins/plugins/omnimux/src/auth/api-key.js',
    'plugins/plugins/omnimux-browser/extension/src/security/approval.ts',
    'plugins/plugins/omnimux-browser/src/extension-origin-auth.ts',
    'plugins/plugins/omnimux-browser/src/upload-security.ts',
    'plugins/plugins/omnimux/src/url-policy.js',
    'app/dsh-desktop-next/src/sandbox-launch.ts',
  ]) {
    const res = classifyDecisionTriggers({ changes: [{ status: 'M', oldPath: secPath, path: secPath }] })
    assert.equal(res.requiredLevel, 'L2-Heavy', secPath)
    assert.equal(res.waivable, false, secPath)
    assert.equal(res.triggers[0].ruleId, 'security-ci-or-release-boundary', secPath)
  }

  const extPkg = 'plugins/plugins/omnimux-browser/extension/package.json'
  const extDep = classifyDecisionTriggers({
    changes: [{ status: 'M', oldPath: extPkg, path: extPkg }],
    readBaseBlob: () => '{"name":"ext","dependencies":{"a":"^1.0.0"}}',
    readHeadBlob: () => '{"name":"ext","dependencies":{"a":"^1.0.0","b":"^2.0.0"}}',
  })
  assert.equal(extDep.requiredLevel, 'L2-Heavy')
  assert.equal(extDep.triggers[0].ruleId, 'core-runtime-dependency')

  const crossSubExt = classifyDecisionTriggers({
    changes: [
      { status: 'M', oldPath: 'app/dsh-desktop-next/scripts/start.mjs', path: 'app/dsh-desktop-next/scripts/start.mjs' },
      { status: 'M', oldPath: 'plugins/plugins/omnimux-browser/extension/src/background/index.ts', path: 'plugins/plugins/omnimux-browser/extension/src/background/index.ts' },
    ],
  })
  assert.equal(crossSubExt.requiredLevel, 'L2-Heavy')
  assert.equal(crossSubExt.waivable, true)
  assert.equal(crossSubExt.triggers[0].ruleId, 'cross-subsystem-app-and-plugins')
})

test('validateDecisionResearchRecord 通过合法记录并拦截敷衍、降级与公开仓违规', () => {
  const heavyRecords = parseDecisionResearchSections(VALID_HEAVY_SPEC)
  assert.equal(heavyRecords.length, 1)
  assert.deepEqual(validateDecisionResearchRecord(heavyRecords[0], { requiredLevel: 'L2-Heavy' }).issues, [])

  const lightRecords = parseDecisionResearchSections(VALID_LIGHT_SPEC)
  assert.equal(lightRecords.length, 1)
  assert.deepEqual(validateDecisionResearchRecord(lightRecords[0], { requiredLevel: 'L2-Light' }).issues, [])

  // 多值行内代码枚举与正常技术正文尖括号（<script> / Promise<void>）不得误伤
  const backtickAndProseSpec = VALID_HEAVY_SPEC
    .replace('- 决策类型：workflow', '- 决策类型：`architecture`、`workflow`')
    .replace('- 证据等级：source-read', '- 证据等级：`source-read`、`official-doc`')
    .replace('按声明式路径集合对 PR 变更面分类并输出命中规则。', '吸收了 <script> 转义与 Promise<void> 异步返回边界约束。')
  const [backtickParsed] = parseDecisionResearchSections(backtickAndProseSpec)
  assert.deepEqual(validateDecisionResearchRecord(backtickParsed, { requiredLevel: 'L2-Heavy' }).issues, [])

  // L2-Light 缺少不采用及原因、或证据引用只写裸 owner/repo 均须拦截
  const lightMissingRejected = VALID_LIGHT_SPEC.replace('- 不采用及原因：不新增跨包协议版本字段，避免不必要迁移成本。\n', '')
  const [lightBad] = parseDecisionResearchSections(lightMissingRejected)
  assert.ok(validateDecisionResearchRecord(lightBad, { requiredLevel: 'L2-Light' }).issues.some(msg => msg.includes('不采用及原因')))

  const bareRepoAnchor = VALID_LIGHT_SPEC.replace('- 证据引用：plugins/plugins/omnimux/src/protocol.js:12', '- 证据引用：actions/labeler')
  const [bareAnchorParsed] = parseDecisionResearchSections(bareRepoAnchor)
  assert.ok(validateDecisionResearchRecord(bareAnchorParsed, { requiredLevel: 'L2-Light' }).issues.some(msg => msg.includes('证据引用')))

  // L2-Heavy 场景降级填写 L2-Light 须阻断
  const downgraded = validateDecisionResearchRecord(lightRecords[0], { requiredLevel: 'L2-Heavy' })
  assert.ok(downgraded.issues.some(msg => msg.includes('不得降级')))
  assert.ok(downgraded.issues.some(msg => msg.includes('至少须包含 2 条')))

  // 浮动分支、裸 main 链接、管道占位串、缺少反面样本与现状基线、含本机家目录路径均须阻断
  const sloppySpec = `# Bad
## ${DECISION_RESEARCH_SECTION}
- 决策级别：L2-Heavy
- 决策类型：architecture | contract | dependency
- 决策边界：短

### 对标 1：demo
- 来源：owner/repo
- 固定版本：main
- 证据引用：https://github.com/owner/repo/blob/main/index.ts
- 证据等级：source-read | official-doc
- 许可证核验：<说明>
- 借鉴点：参考了架构
- 不采用及原因：无
- 反面样本或已知限制：TBD

### 对标 2：demo
- 来源：owner/repo
- 固定版本：main
- 证据引用：/Users/alice/private/repo.ts
- 证据等级：source-read
- 许可证核验：MIT
- 借鉴点：同上
- 不采用及原因：不同场景
- 反面样本或已知限制：Issue #1

### 备选方案与权衡
| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 新建架构 | 更快 | 复杂 | 规模小时过重 | 放弃 / 采用 |

### 证伪条件与最小验证
- 推翻条件：TBD
- 最小实验：跑一下
- 原创与许可证声明：原创
`
  const [bad] = parseDecisionResearchSections(sloppySpec)
  const badCheck = validateDecisionResearchRecord(bad, { requiredLevel: 'L2-Heavy' })
  assert.ok(badCheck.issues.some(msg => msg.includes('管道枚举')))
  assert.ok(badCheck.issues.some(msg => msg.includes('决策边界')))
  assert.ok(badCheck.issues.some(msg => msg.includes('固定版本')))
  assert.ok(badCheck.issues.some(msg => msg.includes('/blob/main/')))
  assert.ok(badCheck.issues.some(msg => msg.includes('证据等级')))
  assert.ok(badCheck.issues.some(msg => msg.includes('许可证核验')))
  assert.ok(badCheck.issues.some(msg => msg.includes('不采用及原因')))
  assert.ok(badCheck.issues.some(msg => msg.includes('反面样本')))
  assert.ok(badCheck.issues.some(msg => msg.includes('来源与版本重复')))
  assert.ok(badCheck.issues.some(msg => msg.includes('5 列且不得留占位符')))
  assert.ok(badCheck.issues.some(msg => msg.includes('基于现状最小改动')))
  assert.ok(badCheck.issues.some(msg => msg.includes('推翻条件')))
  assert.ok(badCheck.issues.some(msg => msg.includes('本机绝对家目录路径')))
})

test('跳过代码块与 HTML 注释中的示例调研区块', () => {
  const masked = [
    '# Doc',
    '<!--',
    `## ${DECISION_RESEARCH_SECTION}`,
    '- 决策级别：L2-Heavy',
    '-->',
    '```markdown',
    `## ${DECISION_RESEARCH_SECTION}`,
    '- 决策级别：L2-Heavy',
    '```',
  ].join('\n')
  assert.equal(parseDecisionResearchSections(masked).length, 0)
})

test('git 夹具集成测试：阻断缺失/历史复用/高危豁免，并验证 trailer 护栏与 merge_group 隔离', () => {
  const HISTORICAL_SPEC = VALID_HEAVY_SPEC.replace(
    '覆盖插件门禁脚本与 CI 工作流校验，零新增三方依赖且不破坏常规 L1 开发效率。',
    '既有历史架构基线决策，已随早期工作流合并落地。',
  )
  withFixtureRepo(repo => {
    repo.write('plugins/plugins/omnimux/src/a.js', 'export const a = 1\n')
    repo.write('specs/existing.spec.md', HISTORICAL_SPEC + `\n## ${NO_RESEARCH_SECTION}\n\n沿用既定模块架构规范，不涉及新增公共接口或跨子系统改动。\n`)
    const base = repo.commit('chore: init baseline')

    // 1. 普通 L1 改动放行
    repo.write('plugins/plugins/omnimux/src/a.js', 'export const a = 2\n')
    const l1Commit = repo.commit('fix(omnimux): trivial bugfix')
    const l1Res = verifyDecisionResearch({ root: repo.root, base, head: l1Commit })
    assert.equal(l1Res.ok, true)
    assert.equal(l1Res.status, 'not-major-decision')

    // 2. 高危不可豁免路径：即使写了免调研声明也阻断
    repo.write('.github/workflows/quality-gate.yml', 'name: QG\n')
    repo.write('specs/workflow-change.spec.md', `# WF\n\n## ${NO_RESEARCH_SECTION}\n\n这里写了超过二十个非空白字符的免调研声明，试图跳过高危路径对标。\n`)
    const highRiskWaived = repo.commit('ci: tweak workflow with waiver')
    const hrRes = verifyDecisionResearch({ root: repo.root, base: l1Commit, head: highRiskWaived })
    assert.equal(hrRes.ok, false)
    assert.equal(hrRes.status, 'waiver-disallowed-for-high-risk')

    // 3. 高危路径补齐完整调研记录后放行
    repo.write('specs/workflow-change.spec.md', VALID_HEAVY_SPEC)
    const hrCovered = repo.commit('docs(spec): add decision research')
    const hrOk = verifyDecisionResearch({ root: repo.root, base: l1Commit, head: hrCovered })
    assert.equal(hrOk.ok, true)
    assert.equal(hrOk.status, 'covered')

    // 4. 历史防复用：复制基线既有调研记录被判无效
    repo.write('plugins/plugins/brand-new/src/index.js', 'export const x = 1\n')
    repo.write('specs/copied.spec.md', HISTORICAL_SPEC)
    const copiedCommit = repo.commit('feat: new plugin with copied spec')
    const copiedRes = verifyDecisionResearch({ root: repo.root, base: hrCovered, head: copiedCommit })
    assert.equal(copiedRes.ok, false)
    assert.equal(copiedRes.status, 'invalid-research-evidence')
    assert.ok(copiedRes.records[0].issues.some(msg => msg.includes('基线已有')))
  })

  // 5. trailer 护栏与 merge_group 前序隔离
  withFixtureRepo(repo => {
    repo.write('app/dsh-desktop-next/src/main.ts', 'export const m = 1\n')
    repo.write('plugins/plugins/omnimux/src/a.js', 'export const a = 1\n')
    const init = repo.commit('chore: init')

    // 前序高危提交（模拟 merge queue 前序 commit）
    repo.write('.github/workflows/ci.yml', 'name: CI\n')
    const predecessor = repo.commit('ci: predecessor high-risk commit')

    // 当前 PR 仅改 app/ 并带 major-decision 标签与 commit trailer（未触及 plugins/ 源码，允许 trailer）
    repo.write('app/dsh-desktop-next/src/main.ts', 'export const m = 2\n')
    const appWithTrailer = repo.commit(`feat(app): refactor window\n\n${NO_RESEARCH_TRAILER}: 沿用既有桌面窗口生命周期设计规范，仅作同类逻辑增量延展。`)
    const mqRes = verifyDecisionResearch({
      root: repo.root,
      base: `${appWithTrailer}^1`,
      head: appWithTrailer,
      labels: ['major-decision'],
    })
    assert.equal(mqRes.ok, true)
    assert.equal(mqRes.status, 'waived')
    assert.equal(mqRes.comparisonBase, predecessor)

    // 若从 predecessor 基线出发同时触及 app/ 与 plugins/ 产品源码，则拒绝仅用 commit trailer，必须写 specs/*.md
    repo.write('plugins/plugins/omnimux/src/a.js', 'export const a = 2\n')
    const crossWithTrailerOnly = repo.commit(`feat: cross change\n\n${NO_RESEARCH_TRAILER}: 尝试在改动插件源码时仅使用提交尾注跳过规格文档。`)
    const blockedTrailer = verifyDecisionResearch({
      root: repo.root,
      base: predecessor,
      head: crossWithTrailerOnly,
    })
    assert.equal(blockedTrailer.ok, false)
    assert.equal(blockedTrailer.status, 'trailer-waiver-disallowed-for-plugin-src')

    // 补充 spec 免调研声明后通过（跨子系统属于可豁免 L2-Heavy）
    repo.write('specs/cross-waiver.spec.md', `# Cross\n\n## ${NO_RESEARCH_SECTION}\n\n本改动沿用已合入的跨进程调用既有方案，仅补齐字段透传而不改变协议结构。\n`)
    const crossWithSpecWaiver = repo.commit('docs(spec): add spec waiver')
    const okWaived = verifyDecisionResearch({
      root: repo.root,
      base: predecessor,
      head: crossWithSpecWaiver,
    })
    assert.equal(okWaived.ok, true)
    assert.equal(okWaived.status, 'waived')

    // plugins/packages/*/src/ 同样禁止仅靠 commit trailer 跳过规格文件
    repo.write('plugins/packages/client-shared/src/helper.js', 'export const h = 1\n')
    const pkgSrcInit = repo.commit('chore: add package helper')
    repo.write('app/dsh-desktop-next/src/main.ts', 'export const m = 3\n')
    repo.write('plugins/packages/client-shared/src/helper.js', 'export const h = 2\n')
    const pkgCrossTrailer = repo.commit(`feat: pkg cross\n\n${NO_RESEARCH_TRAILER}: 尝试在改动共享包源码时仅用提交尾注跳过规格文档。`)
    const blockedPkgTrailer = verifyDecisionResearch({ root: repo.root, base: pkgSrcInit, head: pkgCrossTrailer })
    assert.equal(blockedPkgTrailer.ok, false)
    assert.equal(blockedPkgTrailer.status, 'trailer-waiver-disallowed-for-plugin-src')

    // 免调研声明若含本机家目录路径须显式报 invalid-research-waiver（而非缺失调研）
    repo.write('app/dsh-desktop-next/src/main.ts', 'export const m = 4\n')
    const dirtyTrailer = repo.commit(`feat(app): dirty path\n\n${NO_RESEARCH_TRAILER}: 参考 /Users/alice/private/note.md 的既有设计，沿用已有方案。`)
    const dirtyRes = verifyDecisionResearch({
      root: repo.root,
      base: pkgCrossTrailer,
      head: dirtyTrailer,
      labels: ['major-decision'],
    })
    assert.equal(dirtyRes.ok, false)
    assert.equal(dirtyRes.status, 'invalid-research-waiver')
  })
})

test('CLI 解析、--warn-only 退出码、extractCommitWaivers 与 --json 输出行为一致', () => {
  const opts = resolveCliOptions(['.', 'origin/main', '--warn-only', '--json'], {
    PR_TITLE: 'feat(gates): demo',
    PR_LABELS: '["major-decision","qa:pass"]',
  })
  assert.equal(opts.warnOnly, true)
  assert.equal(opts.json, true)
  assert.deepEqual(opts.labels, ['major-decision', 'qa:pass'])
  assert.equal(extractCommitWaivers([{ sha: '1234567890ab', body: `${NO_RESEARCH_TRAILER}: 沿用既有规格决策，本次仅为常规增量调整。` }]).length, 1)

  withFixtureRepo(repo => {
    repo.write('plugins/packages/shared/package.json', '{"name":"shared","exports":"./index.js"}\n')
    const base = repo.commit('chore: init')

    repo.write('plugins/packages/shared/package.json', '{"name":"shared","exports":{"." :"./index.js","./v2":"./v2.js"}}\n')
    repo.commit('feat(shared): change package exports')

    const strictFailed = runNodeCli([CLI_PATH, repo.root, base])
    assert.equal(strictFailed.status, 1)
    assert.match(strictFailed.stdout, /阻断/)
    assert.match(strictFailed.stdout, /docs\/decision-research-template\.md/)

    const warnPass = runNodeCli([CLI_PATH, repo.root, base, '--warn-only', '--json'])
    assert.equal(warnPass.status, 0)
    const parsed = JSON.parse(warnPass.stdout)
    assert.equal(parsed.mode, 'warn-only')
    assert.equal(parsed.ok, false)
    assert.equal(parsed.wouldBlock, true)
    assert.equal(parsed.requiredLevel, 'L2-Heavy')
    assert.equal(parsed.waivable, false)

    repo.write('specs/shared-exports.spec.md', VALID_HEAVY_SPEC)
    repo.commit('docs(spec): add research spec')
    const strictPassed = runNodeCli([CLI_PATH, repo.root, base])
    assert.equal(strictPassed.status, 0)
    assert.match(strictPassed.stdout, /已通过 1 份/)
  })
})

test('quality-gate.yml 与 governance-manifest.json 真实登记并执行重大决策调研门禁（元门禁）', () => {
  const workflow = readRepoFile(`${REPO_ROOT}/..`, '.github/workflows/quality-gate.yml')
  assert.ok(workflow, 'quality-gate.yml must exist')
  const executed = workflow
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))

  assert.ok(
    executed.some(line => /^node\s+--check\s+scripts\/verify-decision-research\.mjs\b/.test(line)),
    'quality-gate.yml must syntax-check verify-decision-research.mjs',
  )
  assert.ok(
    executed.some(line => /^node\s+--test\s+scripts\/verify-decision-research\.test\.mjs\b/.test(line)),
    'quality-gate.yml must execute verify-decision-research.test.mjs',
  )
  assert.ok(
    executed.includes('decision_base="$QA_BASE"') &&
      executed.includes('decision_base="${QA_HEAD}^1"') &&
      executed.includes('node scripts/verify-decision-research.mjs . "$decision_base" --head "$QA_HEAD" --warn-only'),
    'quality-gate.yml must execute verify-decision-research.mjs with merge_group base override',
  )

  const manifestText = readRepoFile(REPO_ROOT, 'scripts/governance-manifest.json')
  assert.ok(manifestText, 'governance-manifest.json must exist')
  const manifest = JSON.parse(manifestText)
  assert.ok(manifest.ciRequired.includes('verify-decision-research.mjs'), 'governance-manifest.json ciRequired must include verify-decision-research.mjs')
  assert.ok(manifest.ciRequired.includes('verify-decision-research.test.mjs'), 'governance-manifest.json ciRequired must include verify-decision-research.test.mjs')
})
