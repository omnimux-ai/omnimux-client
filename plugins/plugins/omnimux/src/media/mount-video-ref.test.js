import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mountMedia } from './mount.js'

describe('mountMedia video reference schema and ffmpegResolver forwarding', () => {
  it('documents video_multi_ref reference-video shape and duration pre-check and threads ffmpegResolver', async () => {
    const tools = []
    const provided = {}
    const captured = []
    const fakeResolver = { async resolveAsync() { return { missing: true, ffmpeg: '', ffprobe: '' } } }
    const ctx = {
      tools: { register(tool) { tools.push(tool) } },
      provide(name, api) { provided[name] = api },
      get(key) { return key === 'ffmpegResolver' ? fakeResolver : undefined },
    }
    mountMedia(ctx, {
      kind: 'video',
      execute: async (request) => {
        captured.push(request)
        return { mode: 'live' }
      },
      media: {},
      jsonOut: {},
    })

    const videoTool = tools.find((tool) => tool.name === 'omnimux_video_submit')
    assert.ok(videoTool)
    const params = videoTool.parameters.properties
    assert.match(params.operation.description, /video_multi_ref/)
    assert.match(params.references.description, /type:\s*"video"/)
    assert.match(params.references.description, /role:\s*"reference"/)
    assert.match(params.references.description, /totalMaxDurationSec/)
    assert.match(params.references.description, /video_trim/)

    await videoTool.execute({
      prompt: 'reference motion',
      dest: '/tmp/omnimux-video-ref-doc.mp4',
      operation: 'video_multi_ref',
      references: [{ type: 'video', role: 'reference', pathOrUrl: 'https://example.com/ref.mp4' }],
    }, {})
    await provided.videoGenerate.execute({
      prompt: 'reference motion',
      dest: '/tmp/omnimux-video-ref-doc-2.mp4',
    })

    assert.equal(captured.length, 2)
    assert.equal(captured[0].ffmpegResolver, fakeResolver)
    assert.equal(captured[1].ffmpegResolver, fakeResolver)

    const imageTools = []
    mountMedia({
      tools: { register(tool) { imageTools.push(tool) } },
      provide() {},
    }, {
      kind: 'image',
      execute: async () => ({ mode: 'live' }),
      media: {},
      jsonOut: {},
    })
    const imageTool = imageTools.find((tool) => tool.name === 'omnimux_image_submit')
    assert.ok(imageTool)
    assert.equal(imageTool.parameters.properties.references.description, 'Additional typed media references.')
  })
})
