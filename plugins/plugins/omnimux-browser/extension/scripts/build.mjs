/**
 * Build all three extension targets sequentially into dist/ (or dist-firefox/
 * with --firefox):
 * background (es|iife) → content (iife) → panel (React). The first target
 * cleans the output; the later ones append. Pass --watch for dev rebuilds.
 */

import { spawn, spawnSync } from 'node:child_process'
import { delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const watch = process.argv.includes('--watch')

// --firefox switches the manifest and background bundle for the Firefox build.
const firefox = process.argv.includes('--firefox')
if (firefox) {
  process.env.EXT_TARGET = 'firefox'
}

const configs = [
  'vite.background.config.ts',
  'vite.content.config.ts',
  // 抖音主世界采集桥：document_start 注入，manifest 的第二个 content_scripts 条目。
  'vite.capture-main.config.ts',
  // X/Twitter 主世界只读视频变体旁听桥：document_start 注入，零外站请求。
  'vite.x-media-main.config.ts',
  ...(firefox ? [] : ['vite.offscreen.config.ts']),
  'vite.panel.config.ts',
]

const binDir = fileURLToPath(new URL('../node_modules/.bin', import.meta.url))
const env = {
  ...process.env,
  PATH: [binDir, process.env.PATH].filter(Boolean).join(delimiter),
}

if (watch) {
  // 三个 watcher 并行启动（串行时第一个永不停机，后面的永远不会启动）。
  const children = configs.map((config) => spawn('vite', ['build', '--config', config, '--watch'], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env,
  }))
  for (const child of children) {
    child.on('exit', (code) => { if (code !== 0) process.exit(code ?? 1) })
  }
} else {
  for (const config of configs) {
    const result = spawnSync('vite', ['build', '--config', config], {
      cwd: root,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env,
    })
    if (result.status !== 0) process.exit(result.status ?? 1)
  }
}
