import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import {
  buildSessionFileResourceAddress,
  installWorkspaceLinkIntercept,
  isCandidateFilePath,
  normalizeWorkspaceRelativePath,
  shouldInterceptWorkspaceRelativeLink,
} from './workspace-link-intercept.js'

describe('workspace-link-intercept', () => {
  it('normalizes valid workspace-relative file paths and strips hash/query suffixes', () => {
    assert.equal(normalizeWorkspaceRelativePath('./docs/demo.png'), 'docs/demo.png')
    assert.equal(normalizeWorkspaceRelativePath('src/client/index.js'), 'src/client/index.js')
    assert.equal(normalizeWorkspaceRelativePath('README.md'), 'README.md')
    assert.equal(normalizeWorkspaceRelativePath('src/../package.json'), 'package.json')
    assert.equal(normalizeWorkspaceRelativePath('docs/guide.md#L12'), 'docs/guide.md')
    assert.equal(normalizeWorkspaceRelativePath('docs/guide.md?raw=1#L2'), 'docs/guide.md')
    assert.equal(normalizeWorkspaceRelativePath('src\\client\\app.ts'), 'src/client/app.ts')
  })

  it('rejects traversal, absolute, home, drive, UNC, scheme, directory, and control-char paths', () => {
    for (const bad of [
      '../outside.txt',
      'a/../../etc/passwd',
      '/etc/passwd',
      '~/secret.md',
      '~',
      'C:/Windows/win.ini',
      'C:\\Windows\\win.ini',
      '//server/share/a.txt',
      'https://example.com/a.md',
      'http://127.0.0.1:3000/a.md',
      'mailto:a@b.com',
      'javascript:alert(1)',
      'data:text/plain,hello',
      'docs/dir/',
      '.',
      './',
      '',
      'a\0b.txt',
      'docs/\nfile.md',
      '%2e%2e/outside.txt',
      'docs/%2e%2e/%2e%2e/etc/passwd',
      '%2e%2e%2fsecret.md',
      '..%5coutside.txt',
      '%2fetc/passwd',
      'C%3a/Windows/win.ini',
      'file%3A///etc/passwd',
      'docs/a%00b.md',
      'docs/%E0%A4%A.md',
    ]) {
      assert.equal(normalizeWorkspaceRelativePath(bad), null, `expected reject: ${JSON.stringify(bad)}`)
    }
    assert.equal(normalizeWorkspaceRelativePath('docs/my%20file.md'), 'docs/my file.md')
    assert.equal(normalizeWorkspaceRelativePath('docs/%E6%8A%A5%E5%91%8A.md'), 'docs/报告.md')
  })

  it('filters candidate file paths and resolves same-origin relative anchors only', () => {
    assert.equal(isCandidateFilePath('README.md'), true)
    assert.equal(isCandidateFilePath('docs/evidence/demo.png'), true)
    assert.equal(isCandidateFilePath('--flag'), false)
    assert.equal(isCandidateFilePath('a => b.ts'), false)
    assert.equal(isCandidateFilePath('https://example.com/doc.md'), false)

    assert.equal(
      shouldInterceptWorkspaceRelativeLink('./docs/demo.png', 'http://127.0.0.1:43120/docs/demo.png', 'http://127.0.0.1:43120'),
      'docs/demo.png',
    )
    assert.equal(
      shouldInterceptWorkspaceRelativeLink('docs/my file.md', 'http://127.0.0.1:43120/docs/my%20file.md', 'http://127.0.0.1:43120'),
      'docs/my file.md',
    )
    assert.equal(
      shouldInterceptWorkspaceRelativeLink('https://example.com/a.md', 'https://example.com/a.md', 'http://127.0.0.1:43120'),
      null,
    )
    assert.equal(
      shouldInterceptWorkspaceRelativeLink('#section', 'http://127.0.0.1:43120/#section', 'http://127.0.0.1:43120'),
      null,
    )
    assert.equal(
      shouldInterceptWorkspaceRelativeLink('../outside.txt', 'http://127.0.0.1:43120/outside.txt', 'http://127.0.0.1:43120'),
      null,
    )
    assert.equal(
      shouldInterceptWorkspaceRelativeLink('settings', 'http://127.0.0.1:43120/sessions/abc/settings', 'http://127.0.0.1:43120'),
      null,
    )
    assert.equal(
      shouldInterceptWorkspaceRelativeLink('docs/my%20file.md', 'http://127.0.0.1:43120/docs/my%20file.md', 'http://127.0.0.1:43120'),
      'docs/my file.md',
    )
    assert.equal(
      buildSessionFileResourceAddress('sess-1', shouldInterceptWorkspaceRelativeLink('docs/my%20file.md', 'http://127.0.0.1:43120/docs/my%20file.md', 'http://127.0.0.1:43120')),
      'dsh-resource://file/session/sess-1/docs/my%20file.md',
    )
  })

  it('encodes session file resource addresses matching DSH canonical URI format', () => {
    assert.equal(
      buildSessionFileResourceAddress('sess:1', 'docs/my file #1?v=2.md'),
      'dsh-resource://file/session/sess:1/docs/my%20file%20%231%3Fv%3D2.md',
    )
  })

  it('intercepts plain left clicks and skips modified, prevented, missing-session, or external clicks', () => {
    const dom = new JSDOM(`<!doctype html><html><body>
      <a id="ok" href="./docs/guide.md#L12">guide</a>
      <a id="dl" href="./docs/guide.md" download>dl</a>
      <a id="blank" href="./docs/guide.md" target="_blank">blank</a>
      <div data-omnimux-no-link-intercept><a id="optout" href="./docs/guide.md">optout</a></div>
      <a id="ext" href="https://example.com/guide.md">ext</a>
      <a id="esc" href="../secret.md">esc</a>
      <a id="dir" href="docs/sub/">dir</a>
    </body></html>`, { url: 'http://127.0.0.1:43120/' })
    const doc = dom.window.document
    const opened = []
    let sessionId = 'sess-1'
    let sidebarRight = { openResource: (address) => opened.push(address) }

    const dispose = installWorkspaceLinkIntercept(doc, {
      selfOrigin: 'http://127.0.0.1:43120',
      getSidebarRight: () => sidebarRight,
      getSessionId: () => sessionId,
    })

    try {
      const click = (id, init = {}) => {
        const el = doc.getElementById(id)
        const ev = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init })
        el.dispatchEvent(ev)
        return ev
      }

      // Valid click is prevented and routed to openResource
      const evOk = click('ok')
      assert.equal(evOk.defaultPrevented, true)
      assert.deepEqual(opened, ['dsh-resource://file/session/sess-1/docs/guide.md'])

      // Modified clicks stay untouched
      assert.equal(click('ok', { metaKey: true }).defaultPrevented, false)
      assert.equal(click('ok', { ctrlKey: true }).defaultPrevented, false)
      assert.equal(click('ok', { shiftKey: true }).defaultPrevented, false)
      assert.equal(click('ok', { altKey: true }).defaultPrevented, false)
      assert.equal(click('ok', { button: 1 }).defaultPrevented, false)

      // External, escaping, directory, download, _blank, and opted-out links are untouched
      assert.equal(click('dl').defaultPrevented, false)
      assert.equal(click('blank').defaultPrevented, false)
      assert.equal(click('optout').defaultPrevented, false)
      assert.equal(click('ext').defaultPrevented, false)
      assert.equal(click('esc').defaultPrevented, false)
      assert.equal(click('dir').defaultPrevented, false)

      // Missing session or sidebarRight.openResource leaves click untouched
      sessionId = undefined
      assert.equal(click('ok').defaultPrevented, false)
      sessionId = 'sess-1'
      sidebarRight = null
      assert.equal(click('ok').defaultPrevented, false)

      // Already prevented events are ignored
      sidebarRight = { openResource: (address) => opened.push(address) }
      const prePrevented = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
      prePrevented.preventDefault()
      doc.getElementById('ok').dispatchEvent(prePrevented)
      assert.equal(opened.length, 1)

      // Disposer is idempotent and stops intercepting
      dispose()
      dispose()
      assert.equal(click('ok').defaultPrevented, false)
      assert.equal(opened.length, 1)
    } finally {
      dispose()
      dom.window.close()
    }
  })

  it('passes replaceTab when an unpinned preview slot exists and omits it when absent/pinned', () => {
    const dom = new JSDOM('<!doctype html><html><body><a id="ok" href="./docs/next.md">next</a></body></html>', {
      url: 'http://127.0.0.1:43120/',
    })
    const doc = dom.window.document
    const calls = []
    let replaceable = 'preview-slot-1'
    const dispose = installWorkspaceLinkIntercept(doc, {
      selfOrigin: 'http://127.0.0.1:43120',
      getSidebarRight: () => ({
        openResource: (address, opts) => calls.push({ address, opts }),
      }),
      getSessionId: () => 'sess-1',
      getReplaceablePreviewTabId: () => replaceable,
    })
    try {
      const click = () => doc.getElementById('ok').dispatchEvent(
        new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }),
      )
      click()
      replaceable = undefined
      click()
      assert.deepEqual(calls, [
        { address: 'dsh-resource://file/session/sess-1/docs/next.md', opts: { replaceTab: 'preview-slot-1' } },
        { address: 'dsh-resource://file/session/sess-1/docs/next.md', opts: undefined },
      ])
    } finally {
      dispose()
      dom.window.close()
    }
  })
})
