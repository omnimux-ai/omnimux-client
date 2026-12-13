import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { apply as applyInfluencer } from './index.js'

describe('omnimux-influencer local preset delete confirm guard', () => {
  it('requires confirm: true only when target is delete_local_preset', async () => {
    const home = mkdtempSync(join(tmpdir(), 'inf-preset-confirm-'))
    const registeredTools = new Map()
    try {
      applyInfluencer(
        {
          tools: {
            register(tool) {
              registeredTools.set(tool.name, tool)
              return () => registeredTools.delete(tool.name)
            },
          },
          systemPrompt: { section: () => () => {} },
        },
        { home },
      )

      const saveTool = registeredTools.get('influencer_save_asset')
      assert.ok(saveTool)
      assert.equal(saveTool.parameters.properties.confirm.type, 'boolean')

      const saved = await saveTool.execute({
        target: 'local_preset',
        name: 'Studio Preset',
        tier: 'normal',
        selection: { gender: 'female' },
      })
      const presetId = saved?.preset?.id
      assert.ok(presetId)

      await assert.rejects(
        () => saveTool.execute({ target: 'delete_local_preset', presetId }),
        (err) => err.code === 'confirm-required',
      )
      await assert.rejects(
        () => saveTool.execute({ target: 'delete_local_preset', presetId, confirm: false }),
        (err) => err.code === 'confirm-required',
      )

      const delRes = await saveTool.execute({ target: 'delete_local_preset', presetId, confirm: true })
      assert.equal(delRes.deleted, true)
      const secondDel = await saveTool.execute({ target: 'delete_local_preset', presetId, confirm: true })
      assert.equal(secondDel.deleted, false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
