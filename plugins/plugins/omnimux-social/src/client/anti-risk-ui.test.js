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
    assert.ok(riskCode.includes('data-risk-card-menu'))
    assert.ok(riskCode.includes('data-risk-presets'))
    assert.ok(riskCode.includes('data-risk-kpi-diversity'))
    assert.ok(riskCode.includes('data-risk-diversity-alert'))
    assert.ok(riskCode.includes('data-risk-warmup-card'))
    assert.ok(riskCode.includes('data-cold-start-lock-badge'))
    assert.ok(riskCode.includes('data-warmup-form-error'))
    assert.ok(riskCode.includes('data-farm-form-error'))
    assert.ok(riskCode.includes('data-risk-go-verify-btn'))

    const runtimeCode = await bundleComponent(resolve(__dirname, 'RuntimeEnvTab.jsx'))
    assert.ok(runtimeCode.includes('data-proxy-purity'))
    assert.ok(runtimeCode.includes('data-proxy-usage'))
    assert.ok(runtimeCode.includes('data-proxy-sniff-btn'))
    assert.ok(runtimeCode.includes('data-proxy-loopback-optin'))
    assert.ok(runtimeCode.includes('data-proxy-suggested-kind'))
    assert.ok(runtimeCode.includes('data-profile-configure-btn'))
    assert.ok(runtimeCode.includes('data-profile-preview-modal'))
    assert.ok(runtimeCode.includes('data-profile-suggest-btn'))
    assert.ok(runtimeCode.includes('data-profile-preview-run-btn'))
    assert.ok(runtimeCode.includes('keep_custom'))

    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    const sample = renderToStaticMarkup(
      React.createElement(
        'div',
        null,
        zh.riskCollisionCardTitle,
        zh.riskAlignLocaleBtn,
        zh.riskLockExitIpBtn,
        zh.proxyExitSamePlatWarn,
        zh.proxySniffBtn,
        zh.profileConfigTitle,
        zh.riskWarmupCardTitle,
        zh.riskColdStartLockBadge,
        zh.riskGoVerifyBtn,
        zh.riskReadCooldownLabel,
        zh.riskAuditEvCaptcha,
        zh.riskCurrentPresetSummary,
        zh.riskWarmupActiveSummary,
        zh.riskWarmupIdleSummary,
        zh.riskCardHealthyStatus,
        zh.riskMoreActions,
        zh.pubAdvancedTitle,
        zh.pubAdvancedDefaultSummary,
        zh.pubAdvancedTagCover,
        zh.pubAdvancedTagSchedule,
        zh.pubAdvancedTagHeadlessOff,
        zh.accountsMoreActions,
      ),
    )
    assert.equal(sample.includes('·'), false)
    assert.equal(Object.values(zh).some((v) => typeof v === 'string' && v.includes('·')), false)
    assert.equal(Object.values(en).some((v) => typeof v === 'string' && v.includes('·')), false)
  })
})
