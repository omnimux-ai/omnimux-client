/**
 * scripts/scan-ui-gates.test.mjs
 * Test Suite for Static UI Gate Scanner (scripts/scan-ui-gates.mjs)
 * Contract: docs/system_design.md (T04), design.md (L1)
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCANNER_PATH = join(__dirname, 'scan-ui-gates.mjs')

describe('Static UI Gate Scanner (scan-ui-gates.mjs)', () => {
  it('当前仓库全量客户端代码扫描通过（Exit Code 0，0 严重违规）', () => {
    const res = spawnSync('node', [SCANNER_PATH], {
      encoding: 'utf8',
      cwd: join(__dirname, '..'),
    })
    assert.equal(res.status, 0, `扫描器应该正常通过，输出: ${res.stdout}\n错误: ${res.stderr}`)
    assert.ok(res.stdout.includes('0 违规拦截'), '应输出 0 违规拦截')
  })

  it('在隔离合成目录中捕获 UI01、UI05、UI07 并返回 Exit Code 1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-scan-ui-'))
    try {
      const demoClient = join(dir, 'omnimux-demo/src/client')
      mkdirSync(demoClient, { recursive: true })
      writeFileSync(join(demoClient, 'BadView.jsx'), 'export const Bad = () => <button>Raw</button>\n')
      writeFileSync(join(demoClient, 'sidebar-coordinator.js'), 'export const css = ".x { backdrop-filter: blur(4px); }"\n')
      writeFileSync(join(demoClient, 'sidebar-entry.js'), 'export function go(stage) { stage.toggle("x") }\n')

      const res = spawnSync('node', [SCANNER_PATH], {
        encoding: 'utf8',
        cwd: join(__dirname, '..'),
        env: { ...process.env, OMNIMUX_PLUGINS_DIR: dir },
      })
      assert.equal(res.status, 1, `合成违规应阻断退出 1，实际 output: ${res.stdout}`)
      assert.ok(res.stdout.includes('[UI01]'), '应报 UI01')
      assert.ok(res.stdout.includes('[UI05]'), '应报 UI05')
      assert.ok(res.stdout.includes('[UI07]'), '应报 UI07')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
