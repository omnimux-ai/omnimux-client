import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  MOTION_MAX_FRAMES,
  MOTION_MAX_HTML_BYTES,
  MOTION_MAX_PARAMS_BYTES,
  scanSceneHtml,
  validateMotionRenderInput,
} from './sceneValidator.js'

const VALID_HTML = `<!doctype html>
<html>
<head><title>Chart</title></head>
<body>
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="10" y="10" width="80" height="80"/></svg>
  <img src="/assets/product_hero" />
  <script src="/libs/gsap.min.js"></script>
  <script>
    window.__OMNIMUX_MOTION__.onFrame((t, ctx) => {
      document.body.dataset.p = String(ctx.progress);
    });
  </script>
</body>
</html>`

describe('sceneValidator', () => {
  it('accepts valid scene with inline SVG xmlns, /libs/, /assets/, and custom params', () => {
    const res = validateMotionRenderInput({
      name: '  KPI Chart  ',
      html: VALID_HTML,
      width: 1080,
      height: 1920,
      fps: 30,
      durationSec: 4,
      webgl: false,
      params: { revenue: 48, accent: '#2563eb' },
      assets: [{ alias: 'product_hero', libraryAssetId: 'ast_1', fileId: 'file_1' }],
    })
    assert.equal(res.name, 'KPI Chart')
    assert.equal(res.width, 1080)
    assert.equal(res.height, 1920)
    assert.equal(res.fps, 30)
    assert.equal(res.totalFrames, 120)
    assert.equal(res.durationSec, 4)
    assert.deepEqual(res.params, { revenue: 48, accent: '#2563eb' })
    assert.equal(res.assets.length, 1)
    assert.equal(res.assets[0].kind, 'library-file')
  })

  it('rejects odd/oversized dimensions, invalid fps, duration bounds, and frame budget > 600', () => {
    assert.throws(() => validateMotionRenderInput({ html: VALID_HTML, width: 1081 }), (err) => err.code === 'motion-invalid-scene')
    assert.throws(() => validateMotionRenderInput({ html: VALID_HTML, height: 2160 }), (err) => err.code === 'motion-invalid-scene')
    assert.throws(() => validateMotionRenderInput({ html: VALID_HTML, fps: 29 }), (err) => err.code === 'motion-invalid-scene')
    assert.throws(() => validateMotionRenderInput({ html: VALID_HTML, durationSec: 0.2 }), (err) => err.code === 'motion-invalid-scene')
    assert.throws(() => validateMotionRenderInput({ html: VALID_HTML, durationSec: 15, fps: 60 }), (err) => {
      assert.equal(err.code, 'motion-invalid-scene')
      assert.ok(err.details.errors[0].includes(String(MOTION_MAX_FRAMES)))
      return true
    })
  })

  it('rejects HTML/params byte overflows and prototype-pollution keys', () => {
    const bigHtml = `<div>${'a'.repeat(MOTION_MAX_HTML_BYTES + 32)}</div>`
    assert.throws(() => validateMotionRenderInput({ html: bigHtml }), (err) => err.code === 'motion-invalid-scene')

    const bigParams = { text: 'x'.repeat(MOTION_MAX_PARAMS_BYTES + 64) }
    assert.throws(() => validateMotionRenderInput({ html: VALID_HTML, params: bigParams }), (err) => err.code === 'motion-invalid-scene')

    const polluted = JSON.parse('{"__proto__":{"polluted":true}}')
    assert.throws(() => validateMotionRenderInput({ html: VALID_HTML, params: polluted }), (err) => err.code === 'motion-invalid-scene')
  })

  it('blocks external URLs, <base>, WebSocket/EventSource/sendBeacon, and SVG/HTML data URIs', () => {
    for (const badHtml of [
      '<html><head><base href="https://evil.com/"></head></html>',
      '<script src="https://cdn.example.com/chart.js"></script>',
      '<img src="http://127.0.0.1:45120/secret.png" />',
      '<script src="//evil.com/x.js"></script>',
      '<a href="javascript:alert(1)">x</a>',
      '<img src="file:///etc/passwd" />',
      '<script>new WebSocket("ws://127.0.0.1:45120")</script>',
      '<script>navigator.sendBeacon("/x", "1")</script>',
      '<iframe src="data:text/html,<script>1</script>"></iframe>',
      '<img src="data:image/svg+xml;utf8,<svg></svg>" />',
    ]) {
      const errs = scanSceneHtml(badHtml)
      assert.ok(errs.length > 0, `Expected scanSceneHtml to block: ${badHtml}`)
    }
  })

  it('validates asset handles and forbids raw host paths or duplicate aliases', () => {
    assert.throws(() => validateMotionRenderInput({
      html: VALID_HTML,
      assets: [{ alias: 'a', path: '/etc/passwd' }],
    }), (err) => err.code === 'motion-invalid-scene')

    assert.throws(() => validateMotionRenderInput({
      html: VALID_HTML,
      assets: [
        { alias: 'dup', libraryAssetId: 'ast_1' },
        { alias: 'dup', libraryAssetId: 'ast_2' },
      ],
    }), (err) => err.code === 'motion-invalid-scene')
  })

  it('allows omitting html on update when fallback provides prior html', () => {
    const updated = validateMotionRenderInput(
      { params: { value: 99 } },
      { isUpdate: true, fallback: { name: 'KPI', width: 1080, height: 1920, fps: 30, durationSec: 4, html: VALID_HTML, params: { value: 10 } } },
    )
    assert.equal(updated.html, VALID_HTML)
    assert.deepEqual(updated.params, { value: 99 })
  })

  it('avoids data: false positives in JS identifiers and blocks obfuscated schemes, srcset, and @import', () => {
    const cleanJsAndBacktickImg = `<html><body><script>const obj = { data: value }; const tag = "metadata:v1"; const p = \`data:image/png;base64,iVBOR\`;</script></body></html>`
    assert.deepEqual(scanSceneHtml(cleanJsAndBacktickImg), [])

    for (const evasiveHtml of [
      '<iframe src="da\tta:text/html,<script>1</script>"></iframe>',
      '<iframe src="&#100;ata:text/html,<script>1</script>"></iframe>',
      '<script src="ht\ttps://evil.com/x.js"></script>',
      '<img srcset="//evil.com/a.png 1x" />',
      '<style>@import "//evil.com/a.css";</style>',
    ]) {
      const errs = scanSceneHtml(evasiveHtml)
      assert.ok(errs.length > 0, `Expected scanSceneHtml to block evasive input: ${evasiveHtml}`)
    }
  })
})
