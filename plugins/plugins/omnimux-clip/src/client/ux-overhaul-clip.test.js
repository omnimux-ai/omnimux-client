import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeClipT } from './i18n/translate.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (rel) => readFileSync(join(HERE, rel), 'utf8')

describe('UX overhaul regression: omnimux-clip', () => {
  it('ClipStage exports ClipErrorBoundary with theme tokens and OpenReelStudioTab wraps OpenReelApp', () => {
    const stage = read('./ClipStage.jsx')
    const studio = read('./OpenReelStudioTab.jsx')
    const editor = read('./OpenReelEditor.jsx')
    assert.match(stage, /export class ClipErrorBoundary/)
    assert.doesNotMatch(stage, /#111113|#ffffff/)
    assert.match(stage, /<details[\s\S]*查看技术详情/)
    assert.match(studio, /import \{ ClipErrorBoundary \} from '\.\/ClipStage\.jsx'/)
    for (const entry of [stage, studio]) {
      assert.doesNotMatch(entry, /openreel\/web\/App/)
      assert.match(entry, /<ClipErrorBoundary>\s*<OpenReelEditor\b/)
    }
    assert.match(editor, /lazy\(\(\) => import\('\.\/openreel\/web\/App\.tsx'\)\)/)
    assert.match(editor, /<Suspense fallback=\{fallback\}>\s*<OpenReelApp\b/)
  })

  it('RecentProjects requires inline confirmation before clearing saves, persists removal via clearProjectSaves, and keeps failures loud', () => {
    const src = read('./openreel/web/components/welcome/RecentProjects.tsx')
    const autoSave = read('./openreel/web/services/auto-save.ts')
    assert.match(src, /confirmRemoveId/)
    assert.match(src, /setConfirmRemoveId\(project\.id\)/)
    assert.match(src, /Clear auto-saves and remove\?/)
    assert.match(src, /Confirm remove/)
    assert.match(src, /t\("Cancel"\)/)
    assert.match(src, /autoSaveManager\.clearProjectSaves\(projectId\)/)
    assert.match(src, /checkForRecovery\(undefined,\s*\{\s*throwOnError:\s*true\s*\}\)/)
    assert.match(src, /if\s*\(errorMsg\)\s*\{\s*return\s*\(\s*<div[^>]*>\s*<p role="alert"/)
    assert.match(autoSave, /options\?:\s*\{\s*throwOnError\?:\s*boolean\s*\}/)
    assert.match(src, /setErrorMsg\(t\("Could not remove project from recent list\."\)\)/)
    assert.match(src, /setErrorMsg\(t\("Could not open project\. Try again\."\)\)/)
    assert.match(src, /setErrorMsg\(t\("Could not load recent projects\."\)\)/)
    assert.doesNotMatch(autoSave, /clearProjectSaves\([^)]*\)[^{]*\{\s*if\s*\(\s*!this\.db\s*\)\s*return/)
    assert.doesNotMatch(autoSave, /clearAllSaves\([^)]*\)[^{]*\{\s*if\s*\(\s*!this\.db\s*\)\s*return/)
    assert.match(src, /t\("Today"\)/)
    assert.match(src, /t\("Yesterday"\)/)
    assert.match(src, /t\("days ago"\)/)
    assert.match(src, /t\("weeks ago"\)/)
    assert.match(src, /role="group"[\s\S]*?flex flex-col gap-2/)
    assert.match(src, /<p[^>]*break-words[^>]*>\s*\{t\("Clear auto-saves and remove\?"\)\}/)
    assert.doesNotMatch(src, /<span[^>]*truncate[^>]*>\{t\("Clear auto-saves and remove\?"\)\}/)
  })

  it('RecoveryDialog requires two-step confirmation before clearing all saved projects', () => {
    const src = read('./openreel/web/components/welcome/RecoveryDialog.tsx')
    assert.match(src, /confirmClearAll/)
    assert.match(src, /setConfirmClearAll\(true\)/)
    assert.match(src, /Confirm clear all/)
    assert.doesNotMatch(src, />[\s\n]*•[\s\n]*</)
  })

  it('ExportProgressOverlay removes middle dot and useCanvasIngestion preserves initial upstream returning=false on retry', () => {
    const overlay = read('./openreel/web/components/editor/ExportProgressOverlay.tsx')
    const ingestion = read('./hooks/useCanvasIngestion.ts')
    assert.doesNotMatch(overlay, /\{stage\}\s*·\s*\{formatEta/)
    assert.match(ingestion, /pending\.set\(failKey,\s*\{\s*item,\s*returning:\s*false\s*\}\)/)
    assert.match(ingestion, /importCanvasFile\(entry\.item,\s*scope,\s*entry\.returning\)/)
    assert.match(ingestion, /importPending\(\[\[id,\s*entry\]\]\)/)
  })

  it('PreviewProxyControls removes middle dots in both zh and en locales', () => {
    const controls = read('./openreel/web/components/editor/PreviewProxyControls.tsx')
    assert.equal(controls.includes('·'), false, 'PreviewProxyControls must contain zero middle dots')

    const enT = makeClipT('en')
    const zhT = makeClipT('zh')
    assert.equal(enT('Creating proxy ({0}%)', [42]), 'Creating proxy (42%)')
    assert.equal(zhT('Creating proxy ({0}%)', [42]), '正在创建代理 42%')
    assert.equal(enT('Proxy ready'), 'Proxy ready')
    assert.equal(zhT('Proxy ready'), '代理已就绪')
    assert.equal(zhT('Up to 540p (Faster)'), '最高 540p（更快）')
    assert.equal(zhT('Up to 720p (Balanced)'), '最高 720p（均衡）')
    assert.equal(zhT('Up to 1080p (Clearer)'), '最高 1080p（更清晰）')
  })
})
