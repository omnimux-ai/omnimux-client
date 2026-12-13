import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  MANIFEST_TOOLS_RATCHET,
  findToolNamesInSource,
  parseInventoryTools,
} from './verify-plugin-agent-tools.mjs'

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
})
