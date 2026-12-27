import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { en, zh } from './locales.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const esbuild = require('esbuild')

async function bundleComponent(entryPath) {
  const result = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react/jsx-runtime', 'dsh-ui-kit', '@deepseek-ai/dsh-client-ui-primitives', 'dsh-ui-kit/native-file-picker', 'dsh-ui-kit/social-platforms'],
  })
  return result.outputFiles[0].text
}

describe('Anti-Risk P0 UI wiring and locale hygiene', () => {
  it('bundles RiskGuardTab and RuntimeEnvTab with new anti-risk controls and zero middle dots', async () => {
    const riskCode = await bundleComponent(resolve(__dirname, 'RiskGuardTab.jsx'))
    assert.ok(riskCode.includes('data-risk-kpi-strip'))
    assert.ok(riskCode.includes('data-risk-alerts-card'))
    assert.ok(riskCode.includes('data-align-locale-btn'))
    assert.ok(riskCode.includes('data-lock-exit-ip-btn'))
    assert.ok(riskCode.includes('data-unlock-exit-ip-btn'))

    const runtimeCode = await bundleComponent(resolve(__dirname, 'RuntimeEnvTab.jsx'))
    assert.ok(runtimeCode.includes('data-proxy-purity'))
    assert.ok(runtimeCode.includes('data-proxy-usage'))

    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    const sample = renderToStaticMarkup(
      React.createElement('div', null, zh.riskCollisionCardTitle, zh.riskAlignLocaleBtn, zh.riskLockExitIpBtn, zh.proxyExitSamePlatWarn),
    )
    assert.equal(sample.includes('·'), false)
  })
})
