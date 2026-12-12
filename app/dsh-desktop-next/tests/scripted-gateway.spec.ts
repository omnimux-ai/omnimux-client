import { afterEach, describe, expect, it } from 'vitest'
import { firstChatPrompt, firstChatRule } from '../e2e/support/first-chat.ts'
import { ScriptedGateway } from '../e2e/support/scripted-gateway.ts'

describe('ScriptedGateway', () => {
  const gateways: ScriptedGateway[] = []

  afterEach(async () => {
    while (gateways.length > 0) {
      await gateways.pop()?.close()
    }
  })

  it('implements RFC 8628 device code flow through pending, approved, token, and pricing endpoints', async () => {
    const gateway = await ScriptedGateway.start({ pollIntervalSeconds: 1 })
    gateways.push(gateway)
    gateway.setNextDeviceFlow({ autoApproveAfterPolls: 2 })

    const codeRes = await fetch(`${gateway.baseUrl}/api/user/device/code`, { method: 'POST' })
    expect(codeRes.status).toBe(200)
    const codeJson = (await codeRes.json()) as {
      success: boolean
      data: { device_code: string; user_code: string; verification_uri_complete: string }
    }
    expect(codeJson.success).toBe(true)
    expect(codeJson.data.verification_uri_complete).toContain(codeJson.data.user_code)

    const tokenUrl = `${gateway.baseUrl}/api/user/device/token`
    const grantType = 'urn:ietf:params:oauth:grant-type:device_code'

    const poll1 = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_code: codeJson.data.device_code, grant_type: grantType }),
    })
    expect((await poll1.json()) as { code: string }).toMatchObject({ code: 'authorization_pending' })

    const poll2 = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_code: codeJson.data.device_code, grant_type: grantType }),
    })
    const poll2Json = (await poll2.json()) as { success: boolean; data: { access_token: string; username: string } }
    expect(poll2Json.success).toBe(true)
    expect(poll2Json.data.username).toBe('e2e_tester')

    const unauthSelf = await fetch(`${gateway.baseUrl}/api/user/self`)
    expect(unauthSelf.status).toBe(401)

    const authHeaders = { Authorization: `Bearer ${poll2Json.data.access_token}` }
    const selfRes = await fetch(`${gateway.baseUrl}/api/user/self`, { headers: authHeaders })
    expect(selfRes.status).toBe(200)
    expect((await selfRes.json()) as { data: { username: string } }).toMatchObject({
      success: true,
      data: { username: 'e2e_tester' },
    })

    const tokensRes = await fetch(`${gateway.baseUrl}/api/token/?p=0&page_size=20`, { headers: authHeaders })
    const tokensJson = (await tokensRes.json()) as { success: boolean; data: { items: Array<{ id: number }>; total: number } }
    expect(tokensJson.success).toBe(true)
    expect(tokensJson.data.items).toHaveLength(1)

    const keyRes = await fetch(`${gateway.baseUrl}/api/token/${String(tokensJson.data.items[0]!.id)}/key`, {
      method: 'POST',
      headers: authHeaders,
    })
    const keyJson = (await keyRes.json()) as { success: boolean; data: { key: string } }
    expect(keyJson.success).toBe(true)
    expect(keyJson.data.key).toMatch(/^sk-[A-Za-z0-9]{48}$/u)

    const pricingRes = await fetch(`${gateway.baseUrl}/api/pricing`)
    expect(pricingRes.status).toBe(200)
    const pricingJson = (await pricingRes.json()) as { success: boolean; data: unknown[] }
    expect(pricingJson.success).toBe(true)
    expect(Array.isArray(pricingJson.data)).toBe(true)
    expect(pricingJson.data.length).toBeGreaterThan(0)

    const unauthInspRes = await fetch(`${gateway.baseUrl}/api/inspiration/v1/inspirations?type=video&page=1&page_size=48`)
    expect(unauthInspRes.status).toBe(401)
    const inspRes = await fetch(`${gateway.baseUrl}/api/inspiration/v1/inspirations?type=video&page=1&page_size=48`, {
      headers: authHeaders,
    })
    expect(inspRes.status).toBe(200)
    expect((await inspRes.json()) as { items: unknown[]; total: number; page: number; page_size: number }).toEqual({
      items: [],
      total: 0,
      page: 1,
      page_size: 48,
    })
    expect(gateway.getUnexpectedRequests()).toEqual([])
  })

  it('supports denied and expired device token states plus unexpected route audit', async () => {
    const gateway = await ScriptedGateway.start()
    gateways.push(gateway)
    const grantType = 'urn:ietf:params:oauth:grant-type:device_code'

    const code1 = (await (await fetch(`${gateway.baseUrl}/api/user/device/code`, { method: 'POST' })).json()) as {
      data: { device_code: string }
    }
    gateway.denyLatestDeviceCode()
    const denied = await fetch(`${gateway.baseUrl}/api/user/device/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_code: code1.data.device_code, grant_type: grantType }),
    })
    expect((await denied.json()) as { code: string }).toMatchObject({ success: false, code: 'access_denied' })

    const code2 = (await (await fetch(`${gateway.baseUrl}/api/user/device/code`, { method: 'POST' })).json()) as {
      data: { device_code: string }
    }
    gateway.expireLatestDeviceCode()
    const expired = await fetch(`${gateway.baseUrl}/api/user/device/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_code: code2.data.device_code, grant_type: grantType }),
    })
    expect((await expired.json()) as { code: string }).toMatchObject({ success: false, code: 'expired_token' })

    const unknown = await fetch(`${gateway.baseUrl}/unexpected-endpoint`)
    expect(unknown.status).toBe(404)
    expect(gateway.getUnexpectedRequests().map(r => r.pathname)).toEqual(['/unexpected-endpoint'])
  })

  it.each(['title', 'chat'])('holds only the first chat stream when %s arrives first', async first => {
    const gateway = await ScriptedGateway.start()
    gateways.push(gateway)
    gateway.addChatRule(firstChatRule)
    const controller = new AbortController()
    const send = (content: string) => fetch(`${gateway.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stream: true, model: 'gpt-6.1-sol', messages: [{ role: 'user', content }] }),
      signal: controller.signal,
    })
    const title = `Generate the session title from this JSON array: ${JSON.stringify([firstChatPrompt])}`
    try {
      const a = await send(first === 'title' ? title : firstChatPrompt)
      const b = await send(first === 'title' ? firstChatPrompt : title)
      const [chatResponse, titleResponse] = first === 'title' ? [b, a] : [a, b]
      expect(gateway.getChatRequests().filter(firstChatRule.match)).toHaveLength(1)
      await gateway.waitForChatHold(firstChatRule.holdKey)
      expect(await titleResponse.text()).toContain('Golden E2E Session')
      expect(gateway.releaseChatHold(firstChatRule.holdKey)).toBe(true)
      const reply = await chatResponse.text()
      for (const chunk of firstChatRule.chunks) expect(reply).toContain(chunk)
      expect(reply).toContain('[DONE]')
    } finally {
      controller.abort()
    }
  })

  it('streams OpenAI-compatible SSE chunks with deterministic hold gate and records requests', async () => {
    const gateway = await ScriptedGateway.start()
    gateways.push(gateway)

    gateway.addChatRule({
      match: 'E2E_STREAM_TEST',
      chunks: ['Hello ', 'Golden ', 'World'],
      holdAfterFirstChunk: true,
    })

    const res = await fetch(`${gateway.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-6.1-sol',
        stream: true,
        messages: [
          { role: 'user', content: 'Run E2E_STREAM_TEST now' },
          { role: 'user', content: '<system-reminder>\nAvailable skills list\n</system-reminder>' },
        ],
      }),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    const firstRead = await reader.read()
    const firstChunkText = decoder.decode(firstRead.value)
    expect(firstChunkText).toContain('Hello ')
    expect(firstChunkText).not.toContain('World')

    expect(gateway.releaseNextChatHold()).toBe(true)

    let remaining = ''
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      remaining += decoder.decode(value, { stream: true })
    }
    expect(remaining).toContain('Golden ')
    expect(remaining).toContain('World')
    expect(remaining).toContain('[DONE]')
    expect(gateway.getChatRequests()).toHaveLength(1)
    expect(gateway.getChatRequests()[0]?.lastUserText).toContain('E2E_STREAM_TEST')
  })
})
