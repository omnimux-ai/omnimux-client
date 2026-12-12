import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  BOTS_E2E_DIAGNOSTIC_PATTERNS,
  BOTS_E2E_ORACLE_OPTIONS,
  completeByokOpenAiOnboarding,
} from './bots-m1-flow.ts'
import { createGoldenSandbox, launchGoldenElectron, type GoldenElectronSession } from './electron-harness.ts'
import { ScriptedGateway } from './scripted-gateway.ts'

type ExtensionPage = {
  evaluate(expression: string): Promise<unknown>
  waitFor(expression: string, options?: { timeoutMs: number }): Promise<unknown>
}
type ExtensionBrowser = {
  extensionServiceWorker(): Promise<{ extensionId: string } | null>
  newPage(url: string): Promise<ExtensionPage>
  assertSingleSpawn(): Promise<boolean>
  close(): Promise<void>
}

const repo = resolve(import.meta.dirname, '../../../..')
const extensionDir = resolve(repo, 'plugins/plugins/omnimux-browser/extension/dist')
const { launchExtensionBrowser } = createRequire(import.meta.url)(
  resolve(repo, 'plugins/scripts/lib/extension-e2e.mjs'),
) as { launchExtensionBrowser(options: { extensionDir: string }): Promise<ExtensionBrowser> }
const FIXTURE_TITLE = 'OmniMux isolated browser acceptance'
const MARKER = 'GOLDEN_BROWSER_TABS'
const WAIT_MS = 25_000

async function waitForWorker(browser: ExtensionBrowser): Promise<string> {
  const deadline = Date.now() + WAIT_MS
  while (Date.now() < deadline) {
    const worker = await browser.extensionServiceWorker()
    if (worker !== null) return worker.extensionId
    await delay(100)
  }
  throw new Error('The compiled Browser extension did not start its service worker')
}

async function connectExtension(panel: ExtensionPage, wsUrl: string, pairing: string): Promise<void> {
  await panel.waitFor(`Boolean(document.querySelector('header.topbar'))`)
  const opened = await panel.evaluate(`(() => {
    const buttons = [...document.querySelectorAll('header.topbar button')];
    const button = buttons.find(el => /(?:打开设置|Open Settings|Settings)/i.test(el.getAttribute('aria-label') ?? ''));
    button?.click();
    return Boolean(button);
  })()`)
  assert.equal(opened, true, 'Open extension settings')
  await panel.waitFor(`Boolean(document.querySelector('input[type="password"]'))`)
  // Pairing uses a new synthetic value for each isolated browser. Never include it in diagnostics.
  await panel.evaluate(`(() => {
    const address = document.querySelector('input[placeholder*="自动检测"], input[placeholder*="Auto-detect" i]');
    const secret = document.querySelector('input[type="password"]');
    if (!address || !secret) throw new Error('Extension connection controls are missing');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const [input, value] of [[address, ${JSON.stringify(wsUrl)}], [secret, ${JSON.stringify(pairing)}]]) {
      set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  })()`)
  const saved = await panel.evaluate(`(() => {
    const button = [...document.querySelectorAll('button.primary')].find(el => /^(?:保存并连接|Save & Connect)$/i.test(el.textContent.trim()));
    button?.click();
    return Boolean(button);
  })()`)
  assert.equal(saved, true, 'Save extension connection settings')
}

async function askForTabs(panel: ExtensionPage): Promise<void> {
  await panel.waitFor(`Boolean(document.querySelector('.composer-box textarea:not(:disabled)'))`, { timeoutMs: WAIT_MS })
  await panel.evaluate(`(() => {
    const editor = document.querySelector('.composer-box textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, ${JSON.stringify(MARKER)});
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  const send = 'button.clean-send-btn.active:not(:disabled)'
  await panel.waitFor(`Boolean(document.querySelector(${JSON.stringify(send)}))`)
  await panel.evaluate(`document.querySelector(${JSON.stringify(send)}).click()`)
  const allowButton = `Array.from(document.querySelectorAll('.approval-dialog button')).find(el => /^(?:仅允许这一次|Allow once)$/iu.test(el.textContent.trim()))`
  await panel.waitFor(`Boolean(${allowButton})`, { timeoutMs: WAIT_MS })
  const request = await panel.evaluate(`document.querySelector('.approval-detail strong')?.textContent?.trim()`)
  assert.match(String(request ?? ''), /^(?:读取所有已打开标签页的标题和链接|Read the titles and URLs of all open tabs)$/u)
  await panel.evaluate(`(${allowButton}).click()`)
}

async function useConfiguredModel(panel: ExtensionPage): Promise<void> {
  const trigger = 'button.amp-trigger:not(:disabled)'
  await panel.waitFor(`Boolean(document.querySelector(${JSON.stringify(trigger)}))`, { timeoutMs: WAIT_MS })
  await panel.evaluate(`document.querySelector(${JSON.stringify(trigger)}).click()`)
  await panel.waitFor(`Boolean(document.querySelector('.amp-panel [role="switch"]'))`)
  await panel.evaluate(`document.querySelector('.amp-panel [role="switch"][aria-checked="true"]')?.click()`)
  await panel.waitFor(`Boolean(document.querySelector('.amp-panel [role="switch"][aria-checked="false"]'))`)
  await panel.evaluate(`document.querySelector(${JSON.stringify(trigger)}).click()`)
}

async function main(): Promise<void> {
  const sandbox = createGoldenSandbox('product-browser-extension', { initialPreferences: { browserAccess: true } })
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
      `<!doctype html><html lang="en"><title>${FIXTURE_TITLE}</title><h1>${FIXTURE_TITLE}</h1></html>`,
    )
  })
  let gateway: ScriptedGateway | undefined
  let session: GoldenElectronSession | undefined
  let browser: ExtensionBrowser | undefined
  try {
    await new Promise<void>((accept, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', accept)
    })
    const address = server.address()
    assert.ok(address !== null && typeof address !== 'string')
    const fixtureUrl = `http://127.0.0.1:${address.port}/`
    gateway = await ScriptedGateway.start()
    const pairing = randomBytes(32).toString('base64url')
    session = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      env: { DSH_EXT_TOKEN: pairing },
      oracleOptions: BOTS_E2E_ORACLE_OPTIONS,
      enableTracing: false,
    })
    const release = await session.page.waitForFunction(() => {
      const renderer = window as Window & { __DSH_BOOT__?: { release?: { version?: string; commit?: string } } }
      return renderer.__DSH_BOOT__?.release
    }, undefined, { timeout: 55_000 }).then(handle => handle.jsonValue())
    const { dsh } = JSON.parse(await readFile(resolve(repo, 'dsh-version.json'), 'utf8')) as {
      dsh: { sourceVersion: string; commit: string }
    }
    assert.equal(release?.version, dsh.sourceVersion)
    assert.ok(release?.commit === dsh.commit || release?.commit === dsh.commit.slice(0, 7), 'Browser connected to the candidate Host')
    await session.dismissPreviewNoticeIfPresent()
    await completeByokOpenAiOnboarding(session.page, gateway)
    const bridgeStatus = async (): Promise<{ wsUrl: string; connected: boolean }> => session!.page.evaluate(async () => {
      const response = await fetch('/ext/bridge-status')
      if (!response.ok) throw new Error(`Bridge status HTTP ${response.status}`)
      return response.json()
    })
    const status = await bridgeStatus()
    assert.match(status.wsUrl, /^ws:\/\/127\.0\.0\.1:\d+\/ext\/bridge$/u)
    assert.equal(status.connected, false)
    browser = await launchExtensionBrowser({ extensionDir })
    const id = await waitForWorker(browser)
    const fixture = await browser.newPage(fixtureUrl)
    assert.equal(await fixture.evaluate('document.title'), FIXTURE_TITLE)
    const panel = await browser.newPage(`chrome-extension://${id}/panel/index.html`)
    await connectExtension(panel, status.wsUrl, pairing)
    const deadline = Date.now() + WAIT_MS
    while (!(await bridgeStatus()).connected) {
      if (Date.now() >= deadline) throw new Error('The Desktop Host did not observe the extension connection')
      await delay(100)
    }

    const callId = 'call_golden_browser_tabs'
    gateway.addChatRule({
      match: request => request.lastUserText.includes(MARKER)
        && request.messages.some(message => message.role === 'tool' && message.tool_call_id === callId),
      chunks: ['GOLDEN_BROWSER_RESULT'],
    })
    gateway.addChatRule({
      match: MARKER,
      chunks: [],
      finishReason: 'tool_calls',
      toolCalls: [{ id: callId, name: 'browser_list_tabs', arguments: {} }],
    })
    await useConfiguredModel(panel)
    await askForTabs(panel)
    const followUp = await gateway.waitForChatRequest(request => request.messages.some(
      message => message.role === 'tool' && message.tool_call_id === callId,
    ), WAIT_MS)
    const tabList = followUp.messages.find(message => message.tool_call_id === callId)
    const listing = JSON.stringify(tabList?.content) ?? ''
    assert.ok(listing.includes(fixtureUrl), 'The controlled extension did not return the fixture URL')
    assert.ok(listing.includes(FIXTURE_TITLE), 'The controlled extension did not return the fixture title')
    await panel.waitFor(`document.body.innerText.includes('GOLDEN_BROWSER_RESULT')`, { timeoutMs: WAIT_MS })
    assert.equal(await browser.assertSingleSpawn(), true)
    assert.equal(gateway.getUnexpectedRequests().length, 0)
    await browser.close()
    await session.close({ allowedDiagnosticPatterns: BOTS_E2E_DIAGNOSTIC_PATTERNS })
    console.log('The isolated Chrome extension connected to Desktop and returned the local test tab.')
  } finally {
    try { await browser?.close() }
    finally {
      try { await session?.close({ skipOracleAssert: true, skipDiagnosticsAssert: true }) }
      finally {
        try { await gateway?.close() }
        finally {
          try {
            if (server.listening) await new Promise<void>((accept, reject) => server.close(error => error ? reject(error) : accept()))
          } finally { await sandbox.cleanup() }
        }
      }
    }
  }
}

await main()
