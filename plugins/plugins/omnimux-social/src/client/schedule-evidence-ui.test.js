import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { zh } from './locales.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const esbuild = require('esbuild')

function t(key) {
  return zh[key] || key
}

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

describe('PR 2 schedule, evidence, and notification UI wiring', () => {
  it('bundles PublishComposer, PublishRecordList, and PublishHubTab cleanly and exposes key UI controls', async () => {
    const composerCode = await bundleComponent(resolve(__dirname, 'PublishComposer.jsx'))
    assert.ok(composerCode.includes('data-schedule-mode'))
    assert.ok(composerCode.includes('data-schedule-panel'))
    assert.ok(composerCode.includes('data-schedule-preview'))

    const listCode = await bundleComponent(resolve(__dirname, 'PublishRecordList.jsx'))
    assert.ok(listCode.includes('data-evidence-thumb'))
    assert.ok(listCode.includes('data-evidence-lightbox'))
    assert.ok(listCode.includes('data-open-manager'))
    assert.ok(listCode.includes('pubStageScheduled'))
    assert.ok(listCode.includes('pubStagePausedSchedule'))
    assert.ok(listCode.includes('pubStageMissed'))

    const hubCode = await bundleComponent(resolve(__dirname, 'PublishHubTab.jsx'))
    assert.ok(hubCode.includes('data-pub-notify-open'))
    assert.ok(hubCode.includes('data-notify-modal'))
    assert.ok(hubCode.includes('data-schedule-banner'))
    assert.ok(hubCode.includes('data-emergency-pause-open'))
    assert.ok(hubCode.includes('data-resume-all-paused'))
    // Verify SSR static markup renders cleanly with zero middle dots
    const html = renderToStaticMarkup(React.createElement('div', null, t('pubScheduleBannerText'), t('pubNotifyModalTitle'), t('pubEvidenceTitle')))
    assert.equal(html.includes('·'), false)
  })
})
