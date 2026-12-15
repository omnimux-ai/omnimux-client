import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { prepareHeadlessTransport } from './transport.js'

describe('prepareHeadlessTransport FFmpeg classification', () => {
  it('classifies ffmpeg-missing from oversized video preparation as headless-skill-transport-unavailable instead of exceeded', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-transport-test-'))
    const bigVideo = join(dir, 'big.mp4')
    // Exceeds INLINE_REQUEST_BYTES (~9 MB) when base64-encoded
    writeFileSync(bigVideo, Buffer.alloc(8 * 1024 * 1024, 1))

    let executedCap = ''
    try {
      await assert.rejects(
        prepareHeadlessTransport(
          {
            prompt: 'analyze video',
            references: [{ type: 'video', pathOrUrl: bigVideo, mime: 'video/mp4' }],
          },
          {
            videoProcess: {
              async execute(req) {
                executedCap = req.capability
                const err = new Error('FFmpeg missing')
                err.code = 'ffmpeg-missing'
                err.hint = '安装 FFmpeg（如 winget install Gyan.FFmpeg）'
                throw err
              },
            },
          },
        ),
        (err) => {
          assert.ok(err instanceof OmnimuxError)
          assert.equal(err.code, 'headless-skill-transport-unavailable')
          assert.notEqual(err.code, 'headless-skill-transport-exceeded')
          assert.match(err.message, /FFmpeg/)
          assert.equal(err.message.includes('·'), false)
          return true
        },
      )
      assert.equal(executedCap, 'video_inline_analysis_prepare')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
