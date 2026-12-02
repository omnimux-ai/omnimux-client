// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { findElements, LocatorError, renderFound } from '../src/content/find.ts'

describe('browser_snapshot(query) element locator (find.ts)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.hidden === 'true') {
        return { width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0, x: 0, y: 0, toJSON: () => ({}) }
      }
      return { width: 120, height: 32, top: 10, left: 10, bottom: 42, right: 130, x: 10, y: 10, toJSON: () => ({}) }
    })
  })

  it('finds elements by text, role, and selector while filtering hidden unless includeHidden=true', () => {
    document.body.innerHTML = `
      <button id="publish-btn">Publish draft</button>
      <div id="hidden-proxy" data-hidden="true" contenteditable="true" aria-label="Hidden editor"></div>
      <a href="/next">Next step</a>
    `

    const visibleOnly = findElements({ text: 'Publish', includeHidden: false })
    expect(visibleOnly).toHaveLength(1)
    expect(visibleOnly[0]?.selector).toContain('publish-btn')
    expect(visibleOnly[0]?.role).toBe('button')

    const hiddenSkipped = findElements({ text: 'Hidden editor', includeHidden: false })
    expect(hiddenSkipped).toHaveLength(0)

    const hiddenIncluded = findElements({ text: 'Hidden editor', includeHidden: true })
    expect(hiddenIncluded).toHaveLength(1)
    expect(hiddenIncluded[0]?.visible).toBe(false)
    expect(hiddenIncluded[0]?.editable).toBe(true)

    const byRole = findElements({ role: 'link' })
    expect(byRole).toHaveLength(1)
    expect(byRole[0]?.label).toBe('Next step')
  })

  it('rejects invalid CSS selectors with LocatorError and renders results without middle dots', () => {
    expect(() => findElements({ selector: '[[[' })).toThrow(LocatorError)

    document.body.innerHTML = '<button id="go">Go</button>'
    const found = findElements({ selector: '#go' })
    const btn = document.getElementById('go')!
    const text = renderFound(found, { selector: '#go' }, (el) => el === btn ? 3 : undefined)
    expect(text).toContain('[3] button "Go"')
    expect(text).not.toContain('·')
  })
})
