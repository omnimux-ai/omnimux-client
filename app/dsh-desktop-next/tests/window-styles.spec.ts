import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installWindowStyles } from '../src/client/styles.ts'

const require = createRequire(import.meta.url)
afterEach(() => { vi.unstubAllGlobals() })

it('leaves the compact Plugins header and its clickable controls to the official macOS chrome', () => {
  let text = ''
  vi.stubGlobal('document', {
    createElement: () => ({ dataset: {}, textContent: '', remove: () => {} }),
    head: { append: (node: { textContent: string }) => { text = node.textContent } },
  })
  installWindowStyles()()
  const client = readFileSync(require.resolve('@deepseek-ai/dsh-client-ui-plugin-manager/client'), 'utf8')
  expect(/"data-plugin-page-header":\s*["`]list["`],\s*"data-window-drag"/u.test(client)).toBe(true)
  expect(/--plugin-header-compact-height:\s*52px/u.test(client)).toBe(true)
  const entry = require.resolve('@deepseek-ai/dsh-web-frontend/dist/index.html')
  const stylesheet = readFileSync(entry, 'utf8').match(/<link rel="stylesheet"[^>]*href="([^"]+)"/u)?.[1]
  if (stylesheet === undefined) throw new Error('Official web entry has no stylesheet')
  const css = readFileSync(join(dirname(entry), stylesheet), 'utf8')
  expect(css).toMatch(/html\[data-platform=darwin\] \[data-window-drag\]\{-webkit-app-region:drag\}/u)
  expect(css).toMatch(/\[data-window-drag-controls\]\) :is\(button,a,input,[^{}]*\[role=tab\][^{}]*\{-webkit-app-region:no-drag\}/u)
  expect(text).not.toMatch(/data-natural|--plugin-header-paint-height|\[data-plugin-bar\]/u)
})
