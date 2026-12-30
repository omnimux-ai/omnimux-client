import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runNodeCli, withFixtureRepo } from './lib/git-fixture-repo.mjs'
import {
  MANIFEST_TOOLS_RATCHET,
  auditLazyDomainCoverage,
  auditRouteParity,
  findToolNamesInSource,
  parseInventoryTools,
  parseManagedDomainResolver,
  scanHttpWriteRoutesInSource,
  validateRouteParityDoc,
} from './verify-plugin-agent-tools.mjs'

const SCRIPT_PATH = fileURLToPath(new URL('./verify-plugin-agent-tools.mjs', import.meta.url))

describe('verify-plugin-agent-tools scanner and inventory parser', () => {
  it('resolves exported and local constant tool names without matching comments', () => {
    const sample = [
      '/*',
      ' * Do not scan commented helper tool(`fake_jsdoc_tool`)',
      ' */',
      '// tool("fake_line_comment_tool")',
      "export const STT_TOOL_NAME = 'omnimux_speech_to_text'",
      "const toolName = 'omnimux_page_fetch'",
      'ctx.tools.register({ name: STT_TOOL_NAME, output: jsonOut })',
      'ctx.tools.register({ name: toolName, output: jsonOut })',
      'const nav = (name) => defineTool({ name, output: adapter })',
      "export const navTools = [nav('browser_back')]",
      'const dynName = `omnimux_${kind}_submit`',
    ].join('\n')

    const found = findToolNamesInSource(sample)
    assert.equal(found.has('omnimux_speech_to_text'), true)
    assert.equal(found.has('omnimux_page_fetch'), true)
    assert.equal(found.has('browser_back'), true)
    assert.equal(found.has('omnimux_video_submit'), true)
    assert.equal(found.has('omnimux_image_submit'), true)
    assert.equal(found.has('omnimux_audio_submit'), true)
    assert.equal(found.has('fake_jsdoc_tool'), false)
    assert.equal(found.has('fake_line_comment_tool'), false)
  })

  it('keeps MANIFEST_TOOLS_RATCHET drained to empty', () => {
    assert.deepEqual(MANIFEST_TOOLS_RATCHET, {})
  })

  it('parses inventory table rows with status and confirm policies', () => {
    const doc = [
      '| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |',
      '|---|---|---|---|---|---|',
      '| 解绑账号 | 解绑按钮 | `omnimux_accounts_disconnect` | L1 | `Implemented` | 是 (`confirm: true`) |',
      '| 仅前端 | 视图切换 | — | UI-Only | `UI-Only` | 豁免 |',
      '| 规划中项 | 待开发 | `future_tool` | L2 | `Planned` | 否 |',
    ].join('\n')

    const parsed = parseInventoryTools(doc)
    assert.equal(parsed.tools.length, 2)
    assert.equal(parsed.tools[0].name, 'omnimux_accounts_disconnect')
    assert.equal(parsed.tools[0].status, 'Implemented')
    assert.equal(parsed.tools[0].confirm, '是 (`confirm: true`)')
    assert.equal(parsed.tools[1].name, 'future_tool')
    assert.equal(parsed.tools[1].status, 'Planned')
  })

  it('scans HTTP write/action routes while ignoring comments and generic method guards', () => {
    const sample = [
      "const IMPORT_PATH = '/discovery/import'",
      "// if (method === 'POST' && pathname === '/fake/comment')",
      "if (method === 'POST' || method === 'PUT' || method === 'DELETE') { assertLocalWrite(req) }",
      "if (method === 'POST' && parsed.kind === 'import-from-link') {}",
      "if (parsed.kind === 'item' && method === 'PUT') {}",
      "if (method === 'DELETE' && parsed.kind === 'item') {}",
      "if (method === 'POST' && pathname === IMPORT_PATH) {}",
      "if (path === '/media/index' && req.method === 'POST') {}",
    ].join('\n')

    assert.deepEqual(scanHttpWriteRoutesInSource(sample), [
      'DELETE kind:item',
      'POST /discovery/import',
      'POST /media/index',
      'POST kind:import-from-link',
      'PUT kind:item',
    ])
  })

  it('audits route-to-tool parity and rejects unmapped, stale, unknown tool, or terse ui-only entries', () => {
    const allTools = new Set(['products_create', 'products_update'])
    const ok = auditRouteParity({
      plugin: 'demo',
      scannedRoutes: ['POST kind:collection', 'POST kind:pick', 'POST kind:old'],
      parityPluginMap: {
        'POST kind:collection': { kind: 'tool', tools: ['products_create'] },
        'POST kind:pick': { kind: 'ui-only', reason: '调用原生系统文件选择弹窗，仅服务桌面交互' },
        'POST kind:old': { kind: 'legacy-ratchet', reason: '待后续逐插件清零' },
      },
      allRegisteredTools: allTools,
    })
    assert.deepEqual(ok.errors, [])
    assert.deepEqual(ok.ratchetRoutes, ['POST kind:old'])

    const bad = auditRouteParity({
      plugin: 'demo',
      scannedRoutes: ['POST kind:new', 'POST kind:broken', 'POST kind:short'],
      parityPluginMap: {
        'POST kind:broken': { kind: 'tool', tools: ['does_not_exist'] },
        'POST kind:short': { kind: 'ui-only', reason: 'UI' },
        'POST kind:stale': { kind: 'tool', tools: ['products_update'] },
      },
      allRegisteredTools: allTools,
    })
    assert.equal(bad.errors.length, 4)
    assert.match(bad.errors.join('\n'), /POST kind:new/)
    assert.match(bad.errors.join('\n'), /does_not_exist/)
    assert.match(bad.errors.join('\n'), /POST kind:short/)
    assert.match(bad.errors.join('\n'), /POST kind:stale/)
  })

  it('parses domains.js rules and rejects vertical tools escaping managed domains', () => {
    const domainsSource = [
      'export const MANAGED_DOMAIN_RULES = Object.freeze({',
      '  products: Object.freeze({',
      "    exact: Object.freeze(['products_list', 'products_create']),",
      '  }),',
      '  social_ops: Object.freeze({',
      "    prefixes: Object.freeze(['social_']),",
      '  }),',
      '})',
    ].join('\n')
    const resolveDomain = parseManagedDomainResolver(domainsSource)
    assert.equal(resolveDomain('products_list'), 'products')
    assert.equal(resolveDomain('social_publish'), 'social_ops')
    assert.equal(resolveDomain('mystery_tool'), null)

    const audit = auditLazyDomainCoverage({
      plugin: 'demo',
      codeTools: ['products_list', 'omnimux_models_list', 'mystery_tool'],
      resolveDomain,
    })
    assert.equal(audit.errors.length, 1)
    assert.match(audit.errors[0], /mystery_tool/)
  })

  it('validates route parity registry schema consistently and rejects array plugins', () => {
    assert.equal(validateRouteParityDoc({ version: 1, plugins: {} }), null)
    assert.match(validateRouteParityDoc({ version: 2, plugins: {} }), /version/)
    assert.match(validateRouteParityDoc({ version: 1, plugins: [] }), /plugins/)
    assert.match(validateRouteParityDoc(null), /普通对象/)
  })

  it('enforces route parity, ratchet freeze, lazy domains, schema validity, and fail-closed deletion in --base/--head CLI mode', () => {
    withFixtureRepo((repo) => {
      const runDiff = (base, head) => runNodeCli([SCRIPT_PATH, '--base', base, '--head', head], { cwd: repo.root })
      repo.write('plugins/docs/contracts/plugin-agent-tools-inventory.md', [
        '| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |',
        '|---|---|---|---|---|---|',
        '| 创建 | POST | `demo_create` | L1 | `Implemented` | 否 |',
      ].join('\n'))
      repo.write('plugins/plugins/omnimux/src/tools/domains.js', [
        'export const MANAGED_DOMAIN_RULES = Object.freeze({',
        '  demo: Object.freeze({',
        "    exact: Object.freeze(['demo_create']),",
        '  }),',
        '})',
      ].join('\n'))
      repo.write('plugins/plugins/demo/package.json', '{"name":"demo"}\n')
      repo.write('plugins/plugins/demo/src/index.js', [
        "ctx.tools.register({ name: 'demo_create', output: jsonOut })",
        "if (method === 'POST' && parsed.kind === 'create') {}",
        "if (method === 'POST' && parsed.kind === 'legacy') {}",
      ].join('\n'))
      repo.write('plugins/docs/contracts/plugin-route-tool-parity.json', JSON.stringify({
        version: 1,
        plugins: {
          demo: {
            'POST kind:create': { kind: 'tool', tools: ['demo_create'] },
            'POST kind:legacy': { kind: 'legacy-ratchet', reason: '存量未审计路由等待分批清零' },
          },
        },
      }, null, 2))
      const base = repo.commit('base')

      // (a) Newly added legacy-ratchet route fails closed
      repo.write('plugins/plugins/demo/src/index.js', [
        "ctx.tools.register({ name: 'demo_create', output: jsonOut })",
        "if (method === 'POST' && parsed.kind === 'create') {}",
        "if (method === 'POST' && parsed.kind === 'legacy') {}",
        "if (method === 'POST' && parsed.kind === 'extra') {}",
      ].join('\n'))
      repo.write('plugins/docs/contracts/plugin-route-tool-parity.json', JSON.stringify({
        version: 1,
        plugins: {
          demo: {
            'POST kind:create': { kind: 'tool', tools: ['demo_create'] },
            'POST kind:legacy': { kind: 'legacy-ratchet', reason: '存量未审计路由等待分批清零' },
            'POST kind:extra': { kind: 'legacy-ratchet', reason: '尝试新增棘轮豁免必须失败' },
          },
        },
      }, null, 2))
      const ratchetHead = repo.commit('add ratchet')
      const ratchetRes = runDiff(base, ratchetHead)
      assert.notEqual(ratchetRes.status, 0)
      assert.match(ratchetRes.stdout + ratchetRes.stderr, /禁止新增 legacy-ratchet.*POST kind:extra/)

      // (b) Unmapped HTTP write route fails closed
      repo.git(['checkout', '--detach', base])
      repo.write('plugins/plugins/demo/src/index.js', [
        "ctx.tools.register({ name: 'demo_create', output: jsonOut })",
        "if (method === 'POST' && parsed.kind === 'create') {}",
        "if (method === 'POST' && parsed.kind === 'legacy') {}",
        "if (method === 'POST' && parsed.kind === 'unmapped') {}",
      ].join('\n'))
      const unmappedHead = repo.commit('add unmapped route')
      const unmappedRes = runDiff(base, unmappedHead)
      assert.notEqual(unmappedRes.status, 0)
      assert.match(unmappedRes.stdout + unmappedRes.stderr, /POST kind:unmapped/)

      // (c) Vertical tool escaping domains.js fails closed
      repo.git(['checkout', '--detach', base])
      repo.write('plugins/docs/contracts/plugin-agent-tools-inventory.md', [
        '| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |',
        '|---|---|---|---|---|---|',
        '| 创建 | POST | `demo_create` | L1 | `Implemented` | 否 |',
        '| 逃逸 | POST | `demo_escape` | L1 | `Implemented` | 否 |',
      ].join('\n'))
      repo.write('plugins/plugins/demo/src/index.js', [
        "ctx.tools.register({ name: 'demo_create', output: jsonOut })",
        "ctx.tools.register({ name: 'demo_escape', output: jsonOut })",
        "if (method === 'POST' && parsed.kind === 'create') {}",
        "if (method === 'POST' && parsed.kind === 'legacy') {}",
      ].join('\n'))
      const escapeHead = repo.commit('add escaping tool')
      const escapeRes = runDiff(base, escapeHead)
      assert.notEqual(escapeRes.status, 0)
      assert.match(escapeRes.stdout + escapeRes.stderr, /demo_escape.*domains\.js/)

      // (d) Deleting route parity registry or domains.js fails closed
      repo.git(['checkout', '--detach', base])
      repo.remove('plugins/docs/contracts/plugin-route-tool-parity.json')
      repo.remove('plugins/plugins/omnimux/src/tools/domains.js')
      const deletedHead = repo.commit('delete registries')
      const deletedRes = runDiff(base, deletedHead)
      assert.notEqual(deletedRes.status, 0)
      assert.match(deletedRes.stdout + deletedRes.stderr, /plugin-route-tool-parity\.json/)
      assert.match(deletedRes.stdout + deletedRes.stderr, /domains\.js/)

      // (e) Corrupted/invalid-schema route parity registry fails closed
      repo.git(['checkout', '--detach', base])
      repo.write('plugins/docs/contracts/plugin-route-tool-parity.json', '{"version":1,"plugins":[]}\n')
      const badSchemaHead = repo.commit('bad schema')
      const badSchemaRes = runDiff(base, badSchemaHead)
      assert.notEqual(badSchemaRes.status, 0)
      assert.match(badSchemaRes.stdout + badSchemaRes.stderr, /格式无效.*plugins/)
    }, 'verify-tools-diff-')
  })
})
