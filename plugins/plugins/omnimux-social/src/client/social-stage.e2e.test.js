import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { apply, SOCIAL_TOOL_NAMES } from '../index.js'
import { createHttpHandler } from '../http-routes.js'
import { EXPLORE_ITEM_ID, SOCIAL_TAB_ID } from './nav-constants.js'
import { STYLES } from './styles.js'
import { en, zh } from './locales.js'

const dirs = []
async function makeDir() {
  const d = await mkdtemp(join(tmpdir(), 'omx-soc-e2e-'))
  dirs.push(d)
  return d
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('Stage 1 end-to-end HTTP + tool parity & UI client invariants', () => {
  it('runs complete account lifecycle through HTTP routes backed by plugin apply dispatcher', async () => {
    const dir = await makeDir()
    const registeredTools = new Map()
    const mockCtx = {
      tools: {
        register: (tool) => registeredTools.set(tool.name, tool),
        list: () => [...registeredTools.values()],
      },
      logger: { warn: () => {}, info: () => {} },
      effect: () => {},
    }

    const handle = apply(mockCtx, {
      releaseChannel: 'development',
      home: dir,
      dshHome: join(dir, 'dsh'),
    })
    assert.deepEqual([...registeredTools.keys()].sort(), [...SOCIAL_TOOL_NAMES].sort())

    const http = createHttpHandler(handle.dispatcher, mockCtx.logger)
    const ov = await http.dispatch({ method: 'GET', url: '/omnimux/social/overview' })
    assert.equal(ov.status, 200)
    assert.equal(ov.body.driver, 'pibrowse')

    const created = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { platform: 'tiktok', handle: '@e2e_user', group: 'qa' },
    })
    assert.equal(created.status, 200)
    const accountId = created.body.account.id

    // Agent tool cannot toggle agent_usable (UI-Only lock)
    const agentAttempt = await registeredTools.get('social_accounts_manage').execute({
      action: 'update',
      accountId,
      agent_usable: true,
    })
    assert.equal(agentAttempt.ok, false)
    assert.equal(agentAttempt.error, 'account-permission-owner-only')

    // Direct UI endpoint toggles agent_usable on
    const uiToggle = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/accounts/${accountId}/agent-usable`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { agent_usable: true },
    })
    assert.equal(uiToggle.status, 200)
    assert.equal(uiToggle.body.account.agent_usable, true)

    const audited = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/accounts/${accountId}/consistency`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: {},
    })
    assert.equal(audited.status, 200)
    assert.equal(audited.body.result.accountId, accountId)

    const delDenied = await http.dispatch({
      method: 'DELETE',
      url: `/omnimux/social/accounts/${accountId}`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { confirm: false },
    })
    assert.equal(delDenied.status, 400)

    const delOk = await http.dispatch({
      method: 'DELETE',
      url: `/omnimux/social/accounts/${accountId}`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { confirm: true },
    })
    assert.equal(delOk.status, 200)
    assert.equal(delOk.body.deleted.id, accountId)
  })

  it('satisfies Stage client contract constants, 4-char tab titles, zero middle-dot text, and built bundle output', async () => {
    assert.equal(SOCIAL_TAB_ID, 'omnimux-social:workbench')
    assert.equal(EXPLORE_ITEM_ID, 'social')
    assert.equal(zh.tabAccounts.length, 4)
    assert.equal(zh.tabEnv.length, 4)
    assert.ok(STYLES.includes('.omx-stage-sticky'))
    assert.ok(STYLES.includes('.omx-stage-scroll'))
    for (const val of [...Object.values(zh), ...Object.values(en)]) {
      assert.equal(val.includes('·'), false, `unexpected middot in locale value: ${val}`)
    }
    const clientBundle = await readFile(join(dirname(fileURLToPath(import.meta.url)), '../../lib/client.js'), 'utf8')
    assert.ok(clientBundle.includes('id: "omnimux-social"'))
    assert.ok(clientBundle.includes('omnimux-social:workbench'))
  })
})
