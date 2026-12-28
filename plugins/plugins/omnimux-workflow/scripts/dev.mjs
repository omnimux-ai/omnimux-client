/**
 * Dev watcher: rebuild the four bundles on change (esbuild watch, 1-2s
 * rebuilds). The dsh web page needs a manual refresh; canvas.js is fetched
 * with a fresh manifest hash so caching never serves a stale island.
 */
import { spawn } from 'node:child_process'
import { watch } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { realNode, nodeEnv } from './resolve-node.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const scripts = ['build-host.mjs', 'build-client.mjs', 'build-canvas.mjs', 'build-director.mjs']

function run(script) {
  const child = spawn(realNode(), [join('scripts', script)], { cwd: root, stdio: 'inherit', env: nodeEnv() })
  child.on('exit', (code) => {
    if (code !== 0) console.error(`[${script}] exited with ${code}`)
  })
  return child
}

function resolveBuildScripts(dir, file) {
  if (!file) return []
  const normalized = String(file).replace(/\\/g, '/')
  if (dir === 'scripts') {
    if (!/^build-[^/]+\.mjs$/.test(normalized)) return []
    if (scripts.includes(normalized)) return [normalized]
    return []
  }
  const top = normalized.split('/')[0]
  if (top === 'canvas') return ['build-canvas.mjs']
  if (top === 'client') return ['build-client.mjs']
  if (top === 'director') return ['build-director.mjs']
  if (top === 'shared') return ['build-host.mjs', 'build-client.mjs', 'build-canvas.mjs', 'build-director.mjs']
  return ['build-host.mjs']
}

console.log('initial builds...')
for (const script of scripts) run(script)

const timers = new Map()
for (const dir of ['src', 'scripts']) {
  watch(join(root, dir), { recursive: true }, (_event, file) => {
    for (const script of resolveBuildScripts(dir, file)) {
      if (timers.get(script)) clearTimeout(timers.get(script))
      timers.set(script, setTimeout(() => {
        console.log(`\n[dev] ${dir}/${file} changed -> ${script}`)
        run(script)
      }, 150))
    }
  })
}

console.log('watching src/ and scripts/ — refresh dsh web to pick up changes')
