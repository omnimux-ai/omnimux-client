import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

const PLUGIN_ROOT = resolve(import.meta.dirname, '..')

const UI_TEXT_FILES = [
  'src/client.js',
  'src/pairing.ts',
  'locale/zh.json',
  'locale/en.json',
  'extension/_locales/zh_CN/messages.json',
  'extension/_locales/zh_TW/messages.json',
  'extension/_locales/en/messages.json',
  'extension/welcome/welcome.js',
  'extension/src/panel/strings.ts',
  'extension/src/panel/components/SceneBadge.tsx',
  'extension/src/platform/registry.ts',
  'extension/src/content/page-sensor.ts',
  'extension/src/content/index.ts',
  'extension/src/fab-visibility.ts',
  'extension/src/content/fab-companion.ts',
  'extension/src/content/twitter-velocity/badge.ts',
  'extension/src/content/twitter-velocity/panel.ts',
  'extension/src/content/twitter-poster/modal.ts',
  'extension/src/content/twitter-share-menu/copy.ts',
]

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '')
}

describe('omnimux-browser zero middle dot contract', () => {
  for (const relPath of UI_TEXT_FILES) {
    it(`${relPath} contains no UI middle dots (\\u00b7)`, () => {
      const content = stripComments(readFileSync(resolve(PLUGIN_ROOT, relPath), 'utf8'))
      const lines = content.split('\n')
      const hits: string[] = []
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]!
        if (!line.includes('\u00b7')) continue
        // Webpage DOM parsers legitimately split third-party Twitter timestamps/metadata on '\u00b7'.
        const stripped = line.replace(/\.split\(['"]\u00b7['"]\)/g, '')
        if (stripped.includes('\u00b7')) {
          hits.push(`L${i + 1}: ${line.trim()}`)
        }
      }
      assert.equal(hits.length, 0, `Found middle dots in ${relPath}:\n${hits.join('\n')}`)
    })
  }
})
