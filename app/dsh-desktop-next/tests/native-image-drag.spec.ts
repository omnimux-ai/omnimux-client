import { afterEach, expect, it, vi } from 'vitest'
import { installNativeImageDragGuard } from '../src/client/native-image-drag.ts'

class ImageElement {}

afterEach(() => { vi.unstubAllGlobals() })

function renderer() {
  const window = new EventTarget()
  vi.stubGlobal('window', window)
  vi.stubGlobal('HTMLImageElement', ImageElement)
  const dispatch = (source: object, kinds: readonly string[], handled = false) => {
    const event = new Event('dragstart', { bubbles: true, cancelable: true, composed: true })
    Object.defineProperties(event, {
      composedPath: { value: () => [source, window] },
      dataTransfer: { value: { items: kinds.map(kind => ({ kind })) } },
    })
    if (handled) event.preventDefault()
    window.dispatchEvent(event)
    return event
  }
  return { dispatch }
}

it('cancels the default image file drag while its renderer effect is installed', () => {
  const { dispatch } = renderer()
  const image = new ImageElement()
  expect(dispatch(image, ['string', 'file']).defaultPrevented).toBe(false)
  const uninstall = installNativeImageDragGuard()
  expect(dispatch(image, ['string', 'file']).defaultPrevented).toBe(true)
  uninstall()
  expect(dispatch(image, ['string', 'file']).defaultPrevented).toBe(false)
})

it('preserves already handled image drags and leaves links and internal non-file drags alone', () => {
  const { dispatch } = renderer()
  const uninstall = installNativeImageDragGuard()
  try {
    const image = new ImageElement()
    expect(dispatch(image, ['file'], true).defaultPrevented).toBe(true)
    expect(dispatch(image, ['string']).defaultPrevented).toBe(false)
    expect(dispatch({}, ['string']).defaultPrevented).toBe(false)
    expect(dispatch({}, ['file']).defaultPrevented).toBe(false)
  } finally {
    uninstall()
  }
})
