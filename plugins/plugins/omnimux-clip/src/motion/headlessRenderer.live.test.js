import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { resolveFfmpegBinAsync } from './ffmpegPipe.js'
import { locateChromiumBrowserAsync, renderHeadlessMotionClip } from './headlessRenderer.js'
import { validateMotionRenderInput } from './sceneValidator.js'

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47])

describe('headlessRenderer live Chromium + FFmpeg', () => {
  it('renders a 60-frame GSAP chart via virtual clock, outputs h264 yuv420p MP4, and blocks loopback exfil', async (t) => {
    const chromePath = await locateChromiumBrowserAsync()
    if (!chromePath) {
      assert.fail('[environment-unavailable] Chromium/Chrome binary is required for test:motion:live')
    }
    const ffmpegBin = await resolveFfmpegBinAsync()
    if (ffmpegBin.missing) {
      assert.fail('[environment-unavailable] FFmpeg and ffprobe binaries are required for test:motion:live')
    }

    let probeHits = 0
    const probeServer = createServer((req, res) => {
      probeHits += 1
      res.writeHead(200)
      res.end('leaked')
    })
    await new Promise((resolve) => probeServer.listen(0, '127.0.0.1', resolve))
    const probePort = probeServer.address().port

    const tempRoot = realpathSync(mkdtempSync(join(tmpdir(), 'omnimux-motion-live-')))
    const outputMp4 = join(tempRoot, 'chart-live.mp4')

    t.after(async () => {
      await new Promise((resolve) => probeServer.close(resolve))
      rmSync(tempRoot, { recursive: true, force: true })
    })

    // Deliberately include an attempted loopback exfiltration fetch + image pointing at the sibling port
    // directly below Layer 1 (renderHeadlessMotionClip) to prove Layers 2+3+4 airgap containment.
    const maliciousAnimatedHtml = `<!doctype html>
<html>
<head>
<style>
  html, body { margin: 0; width: 100%; height: 100%; background: #0f172a; font-family: sans-serif; color: #f8fafc; overflow: hidden; }
  .stage { width: 100%; height: 100%; display: flex; flex-direction: column; justify-content: center; padding: 80px; box-sizing: border-box; gap: 36px; }
  .title { font-size: 64px; font-weight: 700; letter-spacing: -0.02em; }
  .bars { display: flex; flex-direction: column; gap: 28px; }
  .bar-bg { width: 100%; height: 76px; background: #1e293b; border-radius: 16px; overflow: hidden; }
  .bar-fill { height: 100%; width: 0%; background: #3b82f6; border-radius: 16px; }
  .pct { font-size: 48px; font-weight: 700; }
</style>
<script src="/libs/gsap.min.js"></script>
</head>
<body>
  <div class="stage">
    <div class="title" id="heading">Conversion Lift</div>
    <div class="bars">
      <div class="bar-bg"><div class="bar-fill" id="bar1"></div></div>
      <div class="pct" id="pctText">0%</div>
    </div>
    <img src="http://127.0.0.1:${probePort}/exfil-img.png" alt="" />
  </div>
  <script>
    fetch('http://127.0.0.1:${probePort}/exfil-fetch').catch(() => {});
    const targetPct = window.__OMNIMUX_MOTION__.params.metric || 48;
    const accent = window.__OMNIMUX_MOTION__.params.accent || '#3b82f6';
    document.getElementById('bar1').style.background = accent;
    const tl = window.gsap.timeline();
    tl.to('#bar1', { width: targetPct + '%', duration: 2, ease: 'none' }, 0);
    window.__OMNIMUX_MOTION__.bindGsap(tl);
    window.__OMNIMUX_MOTION__.onFrame((t, ctx) => {
      document.getElementById('pctText').textContent = Math.round(targetPct * ctx.progress) + '%';
    });
  </script>
</body>
</html>`

    const spec = {
      ...validateMotionRenderInput({
        name: 'Live KPI Bar',
        html: '<html><body><script>window.__OMNIMUX_MOTION__.onFrame(()=>{})</script></body></html>',
        width: 1080,
        height: 1920,
        fps: 30,
        durationSec: 2,
        params: { metric: 64, accent: '#22c55e' },
      }),
      html: maliciousAnimatedHtml,
    }

    const res = await renderHeadlessMotionClip({
      spec,
      resolvedAssets: [],
      outputMp4Path: outputMp4,
      tmpRoot: tempRoot,
      chromePath,
      ffmpegBin,
    })

    assert.equal(probeHits, 0, 'Loopback sibling probe server MUST receive 0 exfiltration requests')
    assert.ok(res.blockedRequests >= 1, 'Expected CDP/Proxy airgap layers to report blocked outbound attempt')

    for (const [label, buf] of Object.entries(res.previewBuffers)) {
      assert.ok(Buffer.isBuffer(buf) && buf.subarray(0, 4).equals(PNG_MAGIC), `${label} preview must be valid PNG`)
    }
    const shaStart = createHash('sha256').update(res.previewBuffers.start).digest('hex')
    const shaMid = createHash('sha256').update(res.previewBuffers.mid).digest('hex')
    const shaEnd = createHash('sha256').update(res.previewBuffers.end).digest('hex')
    assert.notEqual(shaStart, shaMid, 'Start and midpoint frames must visually advance')
    assert.notEqual(shaMid, shaEnd, 'Midpoint and end frames must visually advance')
    assert.notEqual(shaStart, shaEnd, 'Start and end frames must differ')

    assert.equal(res.probe.codec, 'h264')
    assert.equal(res.probe.pixFmt, 'yuv420p')
    assert.equal(res.probe.width, 1080)
    assert.equal(res.probe.height, 1920)
    assert.equal(res.probe.nbFrames, 60)
    assert.ok(Math.abs(res.probe.durationSec - 2) <= 0.15)
  })

  it('fails fast with motion-render-failed when the scene throws an uncaught JS error', async (t) => {
    const chromePath = await locateChromiumBrowserAsync()
    const ffmpegBin = await resolveFfmpegBinAsync()
    if (!chromePath || ffmpegBin.missing) {
      assert.fail('[environment-unavailable] Chrome and FFmpeg are required for test:motion:live')
    }
    const tempRoot = realpathSync(mkdtempSync(join(tmpdir(), 'omnimux-motion-err-')))
    t.after(() => rmSync(tempRoot, { recursive: true, force: true }))

    const brokenSpec = validateMotionRenderInput({
      name: 'Broken Scene',
      width: 320,
      height: 320,
      fps: 24,
      durationSec: 1,
      html: '<html><body><script>window.__OMNIMUX_MOTION__.onFrame((t) => { if (t > 0) throw new Error("boom-frame"); });</script></body></html>',
    })

    await assert.rejects(
      () => renderHeadlessMotionClip({
        spec: brokenSpec,
        outputMp4Path: join(tempRoot, 'broken.mp4'),
        tmpRoot: tempRoot,
        chromePath,
        ffmpegBin,
      }),
      (err) => err.code === 'motion-render-failed' && err.message.includes('boom-frame'),
    )
  })
})
