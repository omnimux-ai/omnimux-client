import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const plugins = resolve(import.meta.dirname, '../plugins')
const modules = join(plugins, 'omnimux-browser', 'node_modules')
const producers = ['omnimux', 'omnimux-browser', 'omnimux-viewer']

// Each producer must augment the same type map as the public message factory.
// Separate compilations prevent the first resolved declaration from masking a stale one.
test('all four context sources reach the DSH message factory in every declaration order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-message-types-'))
  try {
    symlinkSync(modules, join(dir, 'node_modules'), 'junction')
    for (const name of producers) {
      copyFileSync(join(plugins, name, 'src/message-source.ts'), join(dir, name + '.mts'))
    }
    for (const first of producers) {
      const [a, b] = producers.filter(name => name !== first)
      for (const order of [[first, a, b], [first, b, a]]) {
        const imports = order.map(name => "import type {} from './" + name + ".mjs'")
        writeFileSync(join(dir, 'check.mts'), [...imports, `
          import { createUserMessage } from '@deepseek-ai/dsh-llm'
          const snapshot = { form: 'snapshot', sections: [{ name: 'context', text: 'value' }] } as const
          for (const source of [
            { kind: 'omnimux-session-model', plugin: 'omnimux', ...snapshot },
            { kind: 'omnimux-workbench', plugin: 'omnimux-workbench', ...snapshot },
            { kind: 'omnimux-browser-context', plugin: 'omnimux-browser', ...snapshot },
            { kind: 'omnimux-viewer', plugin: 'omnimux-viewer' },
          ] as const) createUserMessage({ content: [], source })
          // @ts-expect-error A missing producer must not be admitted.
          createUserMessage({ content: [], source: { kind: 'omnimux-unregistered' } })
          // @ts-expect-error A snapshot requires sections.
          createUserMessage({ content: [], source: { kind: 'omnimux-browser-context', plugin: 'omnimux-browser', form: 'snapshot' } })
        `].join('\n'))
        const result = spawnSync(process.execPath, [
          join(modules, 'typescript/bin/tsc'), '--target', 'es2024', '--module', 'nodenext',
          '--strict', '--skipLibCheck', '--noEmit', 'check.mts',
        ], { cwd: dir, encoding: 'utf8' })
        if (result.error) throw result.error
        assert.equal(result.status, 0, [order.join(', '), result.stdout, result.stderr].join('\n'))
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
