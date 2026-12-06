import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, 'RuntimeModeSection.jsx'), 'utf8')

describe('RuntimeModeSection preserves user model choices at their source', () => {
  it('has no client model blacklist or parallel known-model list', () => {
    assert.doesNotMatch(source, /OBSOLETE_MODEL_IDS/)
    assert.doesNotMatch(source, /CLI_KNOWN_MODELS/)
  })

  it('does not clear saved model choices while rendering settings', () => {
    assert.doesNotMatch(source, /scope\.set\('runtimeAgentModel',\s*''\)/)
    assert.doesNotMatch(source, /setAgentModel\(''\)/)
  })

  it('uses current host-discovered models for local tool settings and preserves a staged onboarding choice', () => {
    assert.match(source, /Array\.isArray\(selectorCatalog\?\.models\)/)
    assert.match(source, /hasLocalTool && Array\.isArray\(selected\?\.cliModels\)/)
    assert.match(source, /const stagedModel = isOnboarding \|\| agentModels\.includes\(agentModel\) \? agentModel : ''/)
    assert.match(source, /const selectedModel = chatOnlyFooter \? chatOnlyModel : stagedModel/)
    assert.match(source, /value=\{selectedModel\}/)
    assert.doesNotMatch(source, /value: agentModel, label: agentModel/)
  })

  it('stages a model choice locally and submits it through the Host on continue', () => {
    assert.match(source, /const handleModelChange = \(nextModel\) => \{/)
    assert.match(source, /setAgentModel\(nextModel\)/)
    assert.match(source, /const saved = await api\('\/omnimux\/agents\/select',[\s\S]*?\{ id: agent.id, requireComposer, model: stagedModel,/)
    assert.doesNotMatch(source, /scope\.set\('runtimeAgentModel'/)
  })
})
