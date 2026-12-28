import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import * as esbuild from 'esbuild'
import {
  STANDARD_CLIENT_EXTERNALS,
  buildPluginClientBundle,
  wrapModuleLoaderBundle,
} from './client-bundle.mjs'

describe('host-kit client-bundle helper', () => {
  it('exposes the canonical host-provided externals list frozen', () => {
    assert.equal(Object.isFrozen(STANDARD_CLIENT_EXTERNALS), true)
    assert.ok(STANDARD_CLIENT_EXTERNALS.includes('react'))
    assert.ok(STANDARD_CLIENT_EXTERNALS.includes('@deepseek-ai/dsh-client-ui-primitives'))
  })

  it('wraps CJS output in window.__ModuleLoader__.load with configurable style', () => {
    const doubleQuoted = wrapModuleLoaderBundle('demo-plugin', 'exports.ok = true;')
    assert.match(doubleQuoted, /^window\.__ModuleLoader__\.load\(\{/)
    assert.match(doubleQuoted, /id: "demo-plugin"/)
    assert.match(doubleQuoted, /var module = \{ exports: \{\} \};/)
    assert.match(doubleQuoted, /exports\.ok = true;/)

    const singleQuoted = wrapModuleLoaderBundle('demo-bots', 'exports.n = 1;', {
      quote: "'",
      moduleVarKind: 'const',
    })
    assert.match(singleQuoted, /id: 'demo-bots'/)
    assert.match(singleQuoted, /const module = \{ exports: \{\} \};/)
  })

  it('bundles a plugin entry to lib/client.js and leaves externals unresolved', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-client-bundle-'))
    try {
      const entryDir = join(dir, 'src', 'client')
      const fs = await import('node:fs')
      fs.mkdirSync(entryDir, { recursive: true })
      writeFileSync(
        join(entryDir, 'index.js'),
        "import React from 'react'\nexport const tag = React ? 'ok' : 'no'\n",
      )
      const built = await buildPluginClientBundle({
        root: dir,
        id: 'test-plugin',
        esbuild,
        logLevel: 'silent',
      })
      const content = readFileSync(built.outFile, 'utf8')
      assert.equal(built.outFile, join(dir, 'lib', 'client.js'))
      assert.match(content, /id: "test-plugin"/)
      assert.match(content, /require\("react"\)/)
      assert.ok(built.bytes > 0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
