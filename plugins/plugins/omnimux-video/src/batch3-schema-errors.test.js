import assert from 'node:assert/strict'
import test from 'node:test'
import { VideoError } from './errors.js'
import { apply, remapVideoParamError } from './index.js'

function collectVideoTools() {
  const tools = new Map()
  apply({
    tools: { register: (def) => tools.set(def.name, def) },
    provide: () => {},
    get: (name) => name === 'ffmpegResolver' ? { resolveAsync: async () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', version: 'test', missing: false }) } : undefined,
  })
  return tools
}

test('video_matting describes all 11 params and video_process.dest is optional', () => {
  const tools = collectVideoTools()
  const matting = tools.get('video_matting')
  const props = matting.parameters.properties
  assert.equal(Object.keys(props).length, 11)
  for (const [key, schema] of Object.entries(props)) {
    assert.equal(typeof schema.description, 'string', `${key} missing description`)
    assert.ok(schema.description.trim().length > 0, `${key} empty description`)
  }
  const proc = tools.get('video_process')
  assert.equal((proc.parameters.required ?? []).includes('dest'), false)
  assert.ok(proc.parameters.properties.input.description.includes('video_matting:'))
})

test('video_depth and video_matting remap validation errors to snake_case param names', async () => {
  const tools = collectVideoTools()
  await assert.rejects(
    () => tools.get('video_depth').execute({ video: '/tmp/a.mp4', dest: '/tmp/out.mp4', max_edge: -1 }),
    /max_edge/,
  )
  await assert.rejects(
    () => tools.get('video_matting').execute({ video: '/tmp/a.mp4', dest: '/tmp/out.mp4', background_color: 'red' }),
    /background_color/,
  )
  await assert.rejects(
    () => tools.get('video_matting').execute({ video: '/tmp/a.mp4', dest: '/tmp/out.mp4', edge_blur: 99 }),
    /edge_blur/,
  )
  const original = new VideoError('video-invalid-input', 'videoUrl invalid', {
    hint: 'h',
    stderrTail: 's',
    upstreamCode: 'u',
    tried: ['a'],
  })
  const remapped = remapVideoParamError(original)
  assert.equal(remapped.message, 'video invalid')
  assert.equal(remapped.code, 'video-invalid-input')
  assert.equal(remapped.hint, 'h')
  assert.equal(remapped.stderrTail, 's')
  assert.equal(remapped.upstreamCode, 'u')
  assert.deepEqual(remapped.tried, ['a'])
})
