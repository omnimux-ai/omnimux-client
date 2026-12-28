/**
 * scripts/i18n-lint.test.mjs
 * Verification tests for i18n-lint (forbidden terms + full zh/en key parity).
 */

import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { ALLOWED_MIDDOT_PROPER_NOUNS, lintI18n } from './i18n-lint.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PLUGINS_ROOT = resolve(__dirname, '..')

function makeFixturePlugin(callback) {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-i18n-lint-'))
  try {
    const pDir = join(dir, 'plugins/sample-plugin')
    mkdirSync(join(pDir, 'locale'), { recursive: true })
    mkdirSync(join(pDir, 'src/client'), { recursive: true })
    writeFileSync(join(pDir, 'locale/zh.json'), JSON.stringify({ meta: { title: '示例' } }))
    writeFileSync(join(pDir, 'locale/en.json'), JSON.stringify({ meta: { title: 'Sample' } }))
    return callback(dir, pDir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('i18n-lint.mjs', () => {
  it('passes on the real repository with all zh/en pairs and locale files', () => {
    const result = lintI18n(PLUGINS_ROOT)
    assert.deepEqual(result.errors, [])
    assert.ok(result.checkedParityPairs >= 25, `expected >=25 parity pairs, got ${result.checkedParityPairs}`)
    assert.ok(result.scannedFiles >= 40, `expected >=40 scanned files, got ${result.scannedFiles}`)
  })

  it('catches forbidden terms while avoiding false positives on 替换一个', () => {
    makeFixturePlugin((rootDir, pDir) => {
      writeFileSync(
        join(pDir, 'src/client/locales.js'),
        [
          'export const zh = {',
          "  bad1: '我已完成支付',",
          "  bad2: '请换一个方案',",
          "  ok: '替换一个已有文件',",
          '}',
          "export const en = { bad1: 'Paid', bad2: 'Pick another', ok: 'Replace existing file' }",
        ].join('\n'),
      )
      const result = lintI18n(rootDir)
      assert.equal(result.errors.length, 2)
      assert.ok(result.errors.some((e) => e.includes('我已完成支付')))
      assert.ok(result.errors.some((e) => e.includes('请换一个方案')))
      assert.equal(result.errors.some((e) => e.includes('替换一个已有文件')), false)
    })
  })

  it('catches missing keys in src/client/locales.js', () => {
    makeFixturePlugin((rootDir, pDir) => {
      writeFileSync(
        join(pDir, 'src/client/locales.js'),
        "export const zh = { a: '甲', onlyZh: '仅中文' }\nexport const en = { a: 'A' }\n",
      )
      const result = lintI18n(rootDir)
      assert.equal(result.errors.length, 1)
      assert.match(result.errors[0], /missing in en \(1\): onlyZh/)
    })
  })

  it('catches missing keys in locale/zh.json vs locale/en.json', () => {
    makeFixturePlugin((rootDir, pDir) => {
      writeFileSync(join(pDir, 'locale/zh.json'), JSON.stringify({ meta: { title: '示例' } }))
      writeFileSync(join(pDir, 'locale/en.json'), JSON.stringify({ meta: { title: 'Sample', description: 'Desc' } }))
      const result = lintI18n(rootDir)
      assert.equal(result.errors.length, 1)
      assert.match(result.errors[0], /missing in zh \(1\): meta\.description/)
    })
  })

  it('catches missing keys in src/client/i18n.js (ZH vs EN)', () => {
    makeFixturePlugin((rootDir, pDir) => {
      writeFileSync(
        join(pDir, 'src/client/i18n.js'),
        'const ZH = { ok: "好" };\nconst EN = { ok: "OK", extraEn: "Extra" };\nexport { ZH, EN };\n',
      )
      const result = lintI18n(rootDir)
      assert.equal(result.errors.length, 1)
      assert.match(result.errors[0], /missing in zh \(1\): extraEn/)
    })
  })

  it('catches missing keys in src/canvas/i18n/dict.{zh,en}.ts', () => {
    makeFixturePlugin((rootDir, pDir) => {
      mkdirSync(join(pDir, 'src/canvas/i18n'), { recursive: true })
      writeFileSync(join(pDir, 'src/canvas/i18n/dict.zh.ts'), "const zh = { a: '甲', onlyZh: '多' } as const;\nexport default zh;\n")
      writeFileSync(join(pDir, 'src/canvas/i18n/dict.en.ts'), "const en: Record<string, string> = { a: 'A' };\nexport default en;\n")
      const result = lintI18n(rootDir)
      assert.equal(result.errors.length, 1)
      assert.match(result.errors[0], /dict\.\{zh,en\}\.ts.*missing in en \(1\): onlyZh/)
    })
  })

  it('resolves spread imports and cross-file re-exports across modules', () => {
    makeFixturePlugin((rootDir, pDir) => {
      mkdirSync(join(pDir, 'src/shared'), { recursive: true })
      writeFileSync(join(pDir, 'src/shared/base.js'), "export const zh = { base: '基础' }\nexport const en = { base: 'Base' }\n")
      writeFileSync(join(pDir, 'src/client/collection-locales.js'), "export const collectionZh = { c1: '一' }\nexport const collectionEn = { c1: 'One' }\n")
      writeFileSync(
        join(pDir, 'src/client/locales.js'),
        [
          "import { zh as baseZh, en as baseEn } from '../shared/base.js'",
          "import { collectionZh, collectionEn } from './collection-locales.js'",
          "export const zh = { ...baseZh, ...collectionZh, extra: '额外' }",
          "export const en = { ...baseEn, ...collectionEn }",
        ].join('\n'),
      )
      const result = lintI18n(rootDir)
      assert.equal(result.errors.length, 1)
      assert.match(result.errors[0], /missing in en \(1\): extra/)
    })
  })

  it('reports malformed JS/TS syntax errors in result.errors without throwing', () => {
    makeFixturePlugin((rootDir, pDir) => {
      writeFileSync(join(pDir, 'src/client/locales.js'), 'export const zh = { broken: \n')
      const result = lintI18n(rootDir)
      assert.ok(result.errors.length >= 1)
      assert.match(result.errors[0], /failed to parse/)
    })
  })

  it('rejects UI middots in locale files, extension strings, and manifests while allowing full-line comments and proper nouns', () => {
    makeFixturePlugin((rootDir, pDir) => {
      mkdirSync(join(pDir, 'extension/src/panel'), { recursive: true })
      mkdirSync(join(pDir, 'extension/_locales/zh_CN'), { recursive: true })
      writeFileSync(
        join(pDir, 'src/client/locales.js'),
        [
          '// Comment with · separator stays ignored',
          "export const zh = { allowed: '韦斯·安德森', bad: '状态 · 就绪' }",
          "export const en = { allowed: 'Wes Anderson', bad: 'Status Ready' }",
        ].join('\n'),
      )
      writeFileSync(join(pDir, 'extension/src/panel/strings.ts'), "export const S = { fill: '一键填写' }\n")
      writeFileSync(join(pDir, 'extension/_locales/zh_CN/messages.json'), JSON.stringify({ title: { message: '助手 · 测试' } }))
      writeFileSync(join(pDir, 'dsh.manifest.json'), JSON.stringify({ name: 'test', description: '工具 · 预览' }))
      assert.ok(ALLOWED_MIDDOT_PROPER_NOUNS instanceof RegExp)
      const result = lintI18n(rootDir)
      assert.equal(result.errors.length, 4)
      assert.ok(result.errors.some((e) => /\[Forbidden Middot\].*locales\.js:2/.test(e)))
      assert.ok(result.errors.some((e) => /\[Forbidden Term\].*strings\.ts:1/.test(e)))
      assert.ok(result.errors.some((e) => /\[Forbidden Middot\].*messages\.json:1/.test(e)))
      assert.ok(result.errors.some((e) => /\[Manifest Middot Issue\].*dsh\.manifest\.json:1/.test(e)))
    })
  })

  it('recursively scans split imported locale sub-files exactly once and preserves parity checks', () => {
    makeFixturePlugin((rootDir, pDir) => {
      mkdirSync(join(pDir, 'src/canvas/i18n/domains'), { recursive: true })
      mkdirSync(join(pDir, 'src/client/locales'), { recursive: true })
      writeFileSync(
        join(pDir, 'src/canvas/i18n/domains/core.ts'),
        [
          "export const zh = { a: '一键生成', b: '甲 · 乙', onlyZh: '缺失' } as const",
          "export const en = { a: 'Generate', b: 'A B' } as const",
        ].join('\n'),
      )
      writeFileSync(
        join(pDir, 'src/canvas/i18n/dict.zh.ts'),
        "import { zh as coreZh } from './domains/core.ts'\nconst zh = { ...coreZh } as const\nexport default zh\n",
      )
      writeFileSync(
        join(pDir, 'src/canvas/i18n/dict.en.ts'),
        "import { en as coreEn } from './domains/core.ts'\nconst en = { ...coreEn }\nexport default en\n",
      )
      writeFileSync(
        join(pDir, 'src/client/locales/sub.js'),
        "export const zh = { c: '我已完成' }\nexport const en = { c: 'Done' }\n",
      )
      writeFileSync(
        join(pDir, 'src/client/locales.js'),
        [
          "import { zh as subZh, en as subEn } from './locales/sub.js'",
          'export const zh = { ...subZh }',
          'export const en = { ...subEn }',
        ].join('\n'),
      )
      const result = lintI18n(rootDir)
      assert.equal(result.errors.filter((e) => /\[Forbidden Term\].*domains\/core\.ts:1/.test(e)).length, 1)
      assert.equal(result.errors.filter((e) => /\[Forbidden Middot\].*domains\/core\.ts:1/.test(e)).length, 1)
      assert.equal(result.errors.filter((e) => /\[Forbidden Term\].*locales\/sub\.js:1/.test(e)).length, 1)
      assert.equal(result.errors.filter((e) => /\[Key Parity\].*dict\.\{zh,en\}\.ts.*missing in en \(1\): onlyZh/.test(e)).length, 1)
      assert.equal(result.errors.length, 4)
    })
  })
})
