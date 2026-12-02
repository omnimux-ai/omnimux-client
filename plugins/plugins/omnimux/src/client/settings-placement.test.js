import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const socialClient = join(here, '../../../omnimux-social/src/client/index.js')
const socialStage = join(here, '../../../omnimux-social/src/client/SocialStage.jsx')

/**
 * @param {string} source
 * @returns {string[]}
 */
function sectionIds(source) {
  const ids = []
  const inject = /ctx\.slots\.inject\(\s*'settings\.section'[\s\S]*?id:\s*'([^']+)'/g
  for (const match of source.matchAll(inject)) ids.push(match[1])
  return ids
}

/**
 * @param {string} source
 * @returns {string[]}
 */
function pluginsTabIds(source) {
  const ids = []
  const inject = /ctx\.slots\.inject\(\s*'settings\.plugins\.tab'[\s\S]*?id:\s*'([^']+)'/g
  for (const match of source.matchAll(inject)) ids.push(match[1])
  return ids
}

/**
 * @param {string} source
 * @returns {string[]}
 */
function pluginItemKeys(source) {
  const keys = []
  const inject = /ctx\.slots\.inject\(\s*'settings\.plugin\.item'[\s\S]*?key:\s*'([^']+)'/g
  for (const match of source.matchAll(inject)) keys.push(match[1])
  return keys
}

describe('settings placement', () => {
  it('keeps only product chrome on the first-level Settings nav', () => {
    const hub = readFileSync(join(here, 'index.js'), 'utf8')
    assert.deepEqual(sectionIds(hub), ['omnimux-profile'])
    assert.deepEqual(pluginsTabIds(hub), ['omnimux-dsh-plugins'])
    assert.deepEqual(pluginItemKeys(hub), [])
    assert.match(hub, /ModelsSettingsCard/)
    assert.match(hub, /omnimux-model-settings/)
    assert.match(hub, /plugins\.bundle\.config/)
    assert.ok(!hub.includes("settings.section', () =>") || sectionIds(hub).length === 1)
  })

  it('registers social workbench as a converged workbench tab, not a Settings seat', () => {
    const source = readFileSync(socialClient, 'utf8')
    assert.deepEqual(sectionIds(source), [])
    assert.deepEqual(pluginsTabIds(source), [])
    assert.ok(!source.includes('settings.section'))
    assert.ok(!source.includes('settings.plugins.tab'))
    assert.match(source, /id:\s*'omnimux-social:workbench'|SOCIAL_TAB_ID/)
    assert.ok(source.includes('mountSidebarEntry('), 'mounts its sidebar coordinator entry')
  })

  it('SocialStage is rendered as a workbench tab', () => {
    const source = readFileSync(socialStage, 'utf8')
    assert.ok(!source.includes("'omnimux-app-open'"), 'no longer listens for the hub APP_OPEN_EVENT literal')
    assert.ok(!source.includes('WorkbenchFocusBar'), 'in-tab FocusBar removed; chat-toggle owns gui↔split')
    assert.ok(!/function claimProductStage|function readStageBox|PRODUCT_STAGE_CHROME/.test(source), 'does not duplicate the stage-claim protocol')
    assert.ok(!/import[^\n]*omnimux['"]/.test(source), 'must not import the hub package')
  })

  it('registers the native runtime setup on the onboarding child slot', () => {
    const hub = readFileSync(join(here, 'index.js'), 'utf8')
    assert.match(hub, /onboarding\.desktop\.runtime/, 'native runtime child slot must be registered')
    assert.match(hub, /id:\s*'omnimux-native-runtime'/, 'runtime setup registration must be present')
    assert.match(hub, /NativeRuntimeSetup/, 'native runtime component must be wired')
    assert.doesNotMatch(hub, /omnimux-runtime-guide|RuntimeGuideGate/, 'old full-screen guide must not be registered')
  })
})
