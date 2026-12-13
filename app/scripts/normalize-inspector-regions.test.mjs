import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeRegions } from './normalize-inspector-regions.mjs'

test('virtual CSS source regions are independent of the build root and retain executable bytes', () => {
  const prefix = '//#region \\0dsh-devtools:css:'
  const css = 'chrome-devtools-frontend/front_end/ui/example.css.mjs'
  const code = 'const content = "css:example";'
  for (const directory of ['/checkout/a/', 'C:\\build\\source\\']) {
    const id = directory + (directory.includes('\\') ? css.replaceAll('/', '\\') : css)
    const input = prefix + id + '\r\n' + code
    const expected = prefix + css + '\r\n' + code
    assert.equal(normalizeRegions(input), expected)
    assert.equal(normalizeRegions(expected), expected)
  }
  assert.throws(() => normalizeRegions(prefix + '/unrecognized/source'), /Unknown Inspector/)
})
