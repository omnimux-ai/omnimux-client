import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from './index.js'

test('assets_delete rejects without confirm and allows re-promotion after deletion', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'assets-delete-promoter-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp

  t.after(() => {
    if (prevHome !== undefined) process.env.DSH_HOME = prevHome
    else delete process.env.DSH_HOME
    rmSync(tmp, { recursive: true, force: true })
  })

  const registered = new Map()
  apply(
    {
      tools: {
        register(tool) {
          registered.set(tool.name, tool)
        },
      },
      systemPrompt: { section() {} },
    },
    { catalogDir: tmp },
  )

  const samplePath = join(tmp, 'sample.txt')
  writeFileSync(samplePath, 'hello asset promoter', 'utf8')

  const uploadRes = await registered.get('assets_upload').execute({
    path: samplePath,
    title: 'Sample Text',
    agent: 'qa-agent',
  })
  const artifactId = uploadRes?.artifact?.id
  assert.ok(artifactId)

  const createTool = registered.get('assets_create')
  const deleteTool = registered.get('assets_delete')

  const first = await createTool.execute({ artifact_id: artifactId, type: 'knowledge' })
  assert.equal(first.ok, true)
  const firstId = first.asset?.id
  assert.ok(firstId)

  await assert.rejects(
    () => deleteTool.execute({ id: firstId, confirm: false }),
    (err) => err.code === 'confirmation-required',
  )

  const removed = await deleteTool.execute({ id: firstId, confirm: true })
  assert.equal(removed.ok, true)
  assert.equal(removed.deleted, true)

  const second = await createTool.execute({ artifact_id: artifactId, type: 'knowledge' })
  assert.equal(second.ok, true)
  assert.ok(second.asset?.id)
  assert.notEqual(second.asset.id, firstId)
})
