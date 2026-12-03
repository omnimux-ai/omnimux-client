import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureClipDirs, resolveClipPaths } from '../../paths.js'
import { createMediaIndexStore, indexMediaFile } from '../mediaIndex.js'

test('live FFmpeg mediaIndex extracts real scene cuts, signalstats, optional blurdetect, and pass-1 loudness', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clip-live-index-'))
  try {
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: join(dir, 'home'), env: {} }))
    const indexStore = createMediaIndexStore({ paths })
    const mp4 = join(dir, 'multi-scene.mp4')
    const res = spawnSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=navy:s=320x180:r=24:d=1.5',
      '-f', 'lavfi', '-i', 'color=c=yellow:s=320x180:r=24:d=1.5',
      '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=44100:duration=3',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a]volume=-18dB[a]',
      '-map', '[v]', '-map', '[a]',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-profile:v', 'baseline',
      '-c:a', 'aac', '-b:a', '96k',
      '-movflags', '+faststart', mp4,
    ], { encoding: 'utf8' })
    assert.equal(res.status, 0, res.stderr)

    const sha256 = createHash('sha256').update(readFileSync(mp4)).digest('hex')
    const first = await indexMediaFile({
      paths,
      indexStore,
      filePath: mp4,
      sha256,
      displayName: 'multi-scene.mp4',
    })
    assert.equal(first.cached, false)
    assert.equal(first.mediaKind, 'video')
    assert.ok(first.sceneCuts.length >= 1, `expected scene cut near 1.5s, got ${JSON.stringify(first.sceneCuts)}`)
    assert.ok(first.sceneCuts.some((t) => t >= 1.3 && t <= 1.7), `cuts=${JSON.stringify(first.sceneCuts)}`)
    assert.ok(first.videoQuality.sampleFrames >= 2)
    assert.ok(Number.isFinite(first.videoQuality.avgBrightness))
    assert.equal(first.audio.silent, false)
    assert.ok(Number.isFinite(first.audio.integratedLufs))

    const second = await indexMediaFile({
      paths,
      indexStore,
      filePath: mp4,
      sha256,
    })
    assert.equal(second.cached, true)
    assert.deepEqual(second.sceneCuts, first.sceneCuts)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
