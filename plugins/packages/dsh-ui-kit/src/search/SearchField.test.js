import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const srcDir = dirname(here)
const pkgRoot = dirname(srcDir)
const searchCss = readFileSync(join(here, 'SearchField.module.css'), 'utf8')
const inputCss = readFileSync(join(srcDir, 'field', 'InputField.module.css'), 'utf8')
const dropdownCss = readFileSync(join(srcDir, 'field', 'DropdownSelect.module.css'), 'utf8')

describe('Field and SearchField placeholder contrast contract', () => {
  it('uses valid CSS selectors and WCAG AA contrast tokens (--dsw-alias-label-secondary light / --dsw-alias-label-tertiary dark)', () => {
    const targets = [
      ['SearchField.module.css', searchCss, /\.input::placeholder\s*\{[^}]*color:\s*var\(--dsw-alias-label-secondary\)/, /body\[data-ds-dark-theme\]\s+\.input::placeholder\s*\{[^}]*color:\s*var\(--dsw-alias-label-tertiary\)/],
      ['InputField.module.css', inputCss, /\.input::placeholder\s*\{[^}]*color:\s*var\(--dsw-alias-label-secondary\)/, /body\[data-ds-dark-theme\]\s+\.input::placeholder\s*\{[^}]*color:\s*var\(--dsw-alias-label-tertiary\)/],
      ['DropdownSelect.module.css', dropdownCss, /\.placeholder\s*\{[^}]*color:\s*var\(--dsw-alias-label-secondary\)/, /body\[data-ds-dark-theme\]\s+\.placeholder\s*\{[^}]*color:\s*var\(--dsw-alias-label-tertiary\)/],
    ]

    for (const [name, css, lightRe, darkRe] of targets) {
      assert.match(css, lightRe, `${name} 亮色占位文本必须使用 --dsw-alias-label-secondary`)
      assert.match(css, darkRe, `${name} 暗色占位文本必须使用 --dsw-alias-label-tertiary`)
      assert.doesNotMatch(css, /:global\(/, `${name} 不得使用 :global(...)（dsh-ui-kit 自研 CSS transform 不剥离 :global 包装）`)
      assert.doesNotMatch(css, /placeholder[\s\S]{0,60}--dsw-alias-label-dimmed/, `${name} 禁止对 placeholder 使用低对比度 --dsw-alias-label-dimmed`)
    }
  })

  it('built lib/index.js emits valid body[data-ds-dark-theme] placeholder selectors for all field controls without :global(', () => {
    const builtPath = join(pkgRoot, 'lib', 'index.js')
    assert.equal(existsSync(builtPath), true, 'dsh-ui-kit/lib/index.js 必须已构建入库')
    const built = readFileSync(builtPath, 'utf8')
    assert.doesNotMatch(built, /:global\(/, '构建产物不得包含原样泄漏的 :global(')
    assert.match(built, /body\[data-ds-dark-theme\]\s+\.dshUk-SearchField-input::placeholder/)
    assert.match(built, /body\[data-ds-dark-theme\]\s+\.dshUk-InputField-input::placeholder/)
    assert.match(built, /body\[data-ds-dark-theme\]\s+\.dshUk-DropdownSelect-placeholder/)
  })

  it('SearchField stretch removes the default 260px max-width cap in source and built CSS', () => {
    assert.match(searchCss, /\.stretch\s*\{[^}]*max-width:\s*none;/s)
    const builtPath = join(pkgRoot, 'lib', 'index.js')
    assert.equal(existsSync(builtPath), true)
    const built = readFileSync(builtPath, 'utf8')
    assert.match(built, /\.dshUk-SearchField-stretch\s*\{[^}]*max-width:\s*none;/s)
  })
})
