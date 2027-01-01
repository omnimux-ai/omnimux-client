import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { VideoError } from '../errors.js'
import { apply } from '../index.js'

const MULTI_CANONICAL_SLUGS = [
  'video_split',
  'video_unit_split',
  'video_scene_detect',
  'video_survey',
  'video_drive_prep',
  'audio_stems',
]

const VIDEO_TOOL_BUDGET_CHARS = 8596

let dir
let fakeFfmpeg
let fakeFfprobe

function registerVideoTools() {
  const tools = new Map()
  apply({
    tools: {
      register(def) {
        tools.set(def.name, def)
      },
    },
    provide() {},
    get(name) {
      if (name === 'ffmpegResolver') {
        return {
          resolveAsync: async () => ({
            ffmpeg: fakeFfmpeg,
            ffprobe: fakeFfprobe,
            version: 'test',
            missing: false,
          }),
        }
      }
      return undefined
    },
  })
  return tools
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'omnimux-video-dest-contract-'))
  fakeFfmpeg = join(dir, 'ffmpeg')
  fakeFfprobe = join(dir, 'ffprobe')
  await writeFile(fakeFfmpeg, `#!/bin/sh
echo "pts_time:1.0" >&2
exit 0
`)
  await writeFile(fakeFfprobe, `#!/bin/sh
cat <<'EOF'
{"streams":[{"codec_type":"video","codec_name":"h264","width":320,"height":240,"r_frame_rate":"30/1","avg_frame_rate":"30/1","nb_frames":"60"}],"format":{"duration":"2.0","size":"1234","bit_rate":"500000"}}
EOF
exit 0
`)
  await chmod(fakeFfmpeg, 0o755)
  await chmod(fakeFfprobe, 0o755)
})

after(async () => {
  await rm(dir, { recursive: true, force: true })
})

test('video_process tool schema lists canonical multi-output slugs within budget', () => {
  const tools = registerVideoTools()
  const proc = tools.get('video_process')
  assert.ok(proc)
  const destDesc = proc.parameters.properties.dest.description
  assert.match(destDesc, /^Output file .* Required except /)
  for (const slug of MULTI_CANONICAL_SLUGS) {
    assert.ok(destDesc.includes(slug), `dest.description must list canonical slug ${slug}`)
  }

  let totalChars = 0
  for (const tool of tools.values()) {
    totalChars += JSON.stringify({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }).length
  }
  assert.ok(totalChars <= VIDEO_TOOL_BUDGET_CHARS, `expected <= ${VIDEO_TOOL_BUDGET_CHARS}, got ${totalChars}`)
})

test('video_process video_survey missing/blank/non-string dest returns actionable remediation', async () => {
  const tools = registerVideoTools()
  const proc = tools.get('video_process')
  assert.ok(proc)

  const cases = [
    { mode: 'overview', maxTiles: 8, frameCount: 6, videoUrl: '/sample.mp4' },
    { mode: 'zoom', startSeconds: 0, endSeconds: 2, frameCount: 6, videoUrl: '/sample.mp4' },
    { mode: 'pack_ir', videoUrl: '/sample.mp4' },
  ]
  const invalidDests = [undefined, '', '   ', 42]

  for (const input of cases) {
    for (const dest of invalidDests) {
      await assert.rejects(
        () => proc.execute({ capability: 'video_survey', input, dest }),
        (err) => err instanceof VideoError
          && err.code === 'video-invalid-input'
          && err.message.includes('video_survey')
          && err.message.includes('output directory path')
          && err.message.includes('top-level "dest"'),
      )
    }
  }
})

test('video_process video_scene_detect allows read-only omit and explains remediation when writing frames', async () => {
  const tools = registerVideoTools()
  const proc = tools.get('video_process')
  assert.ok(proc)

  const readOnly = await proc.execute({
    capability: 'video_scene_detect',
    input: {
      videoUrl: '/sample.mp4',
      detector: 'ffmpeg',
      classifyTransitions: true,
      extractFrames: false,
      threshold: 0.3,
    },
  })
  assert.equal(readOnly.mode, 'live')
  assert.deepEqual(readOnly.files, [])

  const writeInputs = [
    { videoUrl: '/sample.mp4', detector: 'ffmpeg', classifyTransitions: true, threshold: 0.3 },
    { videoUrl: '/sample.mp4', detector: 'ffmpeg', classifyTransitions: true, extractFrames: true, threshold: 0.3 },
    { videoUrl: '/sample.mp4', detector: 'ffmpeg', extractFrames: false, extractShotFrames: true },
  ]
  for (const input of writeInputs) {
    await assert.rejects(
      () => proc.execute({ capability: 'video_scene_detect', input }),
      (err) => err instanceof VideoError
        && err.code === 'video-invalid-input'
        && err.message.includes('video_scene_detect')
        && err.message.includes('output directory path')
        && err.message.includes('top-level "dest"')
        && err.message.includes('input.extractFrames=false'),
    )
  }
})

test('video_process single-output and read-only capabilities enforce top-level dest contract', async () => {
  const tools = registerVideoTools()
  const proc = tools.get('video_process')
  assert.ok(proc)

  for (const dest of [undefined, '', '   ', {}]) {
    await assert.rejects(
      () => proc.execute({
        capability: 'video_trim',
        input: { videoUrl: '/sample.mp4', durationSeconds: 1 },
        dest,
      }),
      (err) => err instanceof VideoError
        && err.code === 'video-invalid-input'
        && err.message.includes('video_trim')
        && err.message.includes('output file path')
        && err.message.includes('top-level "dest"'),
    )
  }

  const meta = await proc.execute({
    capability: 'media_metadata',
    input: { mediaUrl: '/sample.mp4' },
  })
  assert.equal(meta.mode, 'live')
  assert.equal(meta.result.width, 320)
})
