import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildChromaKeyArgs,
  buildMattingCliArgs,
  buildMattingCompositeArgs,
  buildPortraitPrepArgs,
  buildUvMattingArgs,
  clearMattingPythonCache,
  execute,
  inferDespillType,
  validate,
} from './matting.js'

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

test('video_matting validate accepts valid portrait/chroma inputs and rejects invalid bounds', () => {
  assert.doesNotThrow(() => validate({ videoUrl: '/a.mp4' }))
  assert.doesNotThrow(() => validate({
    videoUrl: '/a.mp4',
    engine: 'chroma',
    background: 'color',
    backgroundColor: '#123456',
    keyColor: '#00ff00',
    similarity: 0.2,
    blend: 0.1,
    blurAmount: 16,
    edgeBlur: 2,
    despill: true,
    keepAudio: false,
  }))
  assert.throws(() => validate({}), /videoUrl/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', engine: 'magic' }), /invalid engine/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', mode: 'ultra' }), /invalid mode/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', background: 'rainbow' }), /invalid background/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', backgroundColor: 'green' }), /#RRGGBB/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', keyColor: '#fff' }), /#RRGGBB/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', blurAmount: 0 }), /blurAmount/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', blurAmount: 41 }), /blurAmount/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', edgeBlur: -1 }), /edgeBlur/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', similarity: 0 }), /similarity/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', blend: 1.5 }), /blend/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', despill: 'yes' }), /boolean/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', keepAudio: 1 }), /boolean/)
  // Coercion bypass guards
  assert.throws(() => validate({ videoUrl: '/a.mp4', maxEdge: '' }), /valid number/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', maxEdge: false }), /valid number/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', fps: true }), /valid number/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', startSeconds: '   ' }), /valid number/)
  assert.throws(() => validate({ videoUrl: '/a.mp4', durationSeconds: false }), /valid number/)
})

test('inferDespillType chooses green/blue only when dominant', () => {
  assert.equal(inferDespillType('#00b140'), 'green')
  assert.equal(inferDespillType('#0047bb'), 'blue')
  assert.equal(inferDespillType('#ff0000'), null)
  assert.equal(inferDespillType('#808080'), null)
})

test('buildChromaKeyArgs builds valid codecs and filter graphs for all 5 backgrounds', () => {
  const transparent = buildChromaKeyArgs({
    videoPath: '/in.mp4',
    dest: '/out.webm',
    input: { engine: 'chroma', background: 'transparent', keyColor: '#00b140', edgeBlur: 1.5 },
    hasAudioStream: true,
  })
  assert.ok(transparent.includes('libvpx-vp9'))
  assert.ok(transparent.includes('yuva420p'))
  assert.ok(transparent.includes('libopus'))
  assert.equal(transparent.includes('aac'), false)
  assert.ok(transparent.includes('webm'))
  const fcT = transparent[transparent.indexOf('-filter_complex') + 1]
  assert.match(fcT, /chromakey=color=0x00b140/)
  assert.match(fcT, /despill=type=green/)
  assert.match(fcT, /gblur=sigma=1\.5/)

  for (const bg of ['green', 'color', 'blur', 'mask']) {
    const args = buildChromaKeyArgs({
      videoPath: '/in.mp4',
      dest: '/out.mp4',
      input: { engine: 'chroma', background: bg, backgroundColor: '#2563eb', blurAmount: 14, edgeBlur: 0, despill: false },
      hasAudioStream: true,
    })
    assert.ok(args.includes('libx264'))
    assert.ok(args.includes('aac'))
    const fc = args[args.indexOf('-filter_complex') + 1]
    assert.equal(fc.includes('despill'), false)
    if (bg === 'blur') assert.match(fc, /gblur=sigma=14/)
    if (bg === 'color') assert.match(fc, /drawbox=.*0x2563eb@1/)
    if (bg === 'green') assert.match(fc, /drawbox=.*0x00b140@1/)
    if (bg === 'mask') assert.match(fc, /alphaextract/)
  }
})

test('buildMattingCompositeArgs builds valid filter graphs for all 5 backgrounds', () => {
  const transparent = buildMattingCompositeArgs({
    videoPath: '/in.mp4',
    mattePath: '/matte.mp4',
    dest: '/out.webm',
    input: { engine: 'portrait', background: 'transparent', edgeBlur: 2 },
    hasAudioStream: false,
  })
  assert.ok(transparent.includes('libvpx-vp9'))
  assert.ok(transparent.includes('-an'))
  assert.match(transparent[transparent.indexOf('-filter_complex') + 1], /alphamerge/)

  const color = buildMattingCompositeArgs({
    videoPath: '/in.mp4',
    mattePath: '/matte.mp4',
    dest: '/out.mp4',
    input: { engine: 'portrait', background: 'color', backgroundColor: '#112233' },
    hasAudioStream: true,
  })
  assert.ok(color.includes('libx264'))
  assert.ok(color.includes('aac'))
  assert.ok(color.includes('-f') && color.includes('mp4'))
  assert.match(color[color.indexOf('-filter_complex') + 1], /maskedmerge/)
  assert.match(color[color.indexOf('-filter_complex') + 1], /0x112233@1/)

  const prep = buildPortraitPrepArgs({
    videoPath: '/in.mp4',
    dest: '/prep.mp4',
    input: { startSeconds: 1.5, durationSeconds: 2, fps: 12 },
  })
  assert.ok(prep.includes('-ss') && prep.includes('1.5'))
  assert.ok(prep.includes('-t') && prep.includes('2'))
  assert.ok(prep.includes('fps=12'))
  assert.ok(prep.includes('-f') && prep.includes('mp4'))
})

test('buildMattingCliArgs and buildUvMattingArgs include expected options', () => {
  const cli = buildMattingCliArgs(
    { maxEdge: 512, fps: 24, startSeconds: 1, durationSeconds: 3, provider: 'cpu', temporal: false },
    { scriptPath: '/s/matting_engine.py', inputPath: '/in.mp4', outputPath: '/m.mp4', modelsDir: '/models', mode: 'quality' },
  )
  assert.deepEqual(cli, [
    '/s/matting_engine.py',
    '--preset', 'quality',
    '--input', '/in.mp4',
    '--output', '/m.mp4',
    '--max-edge', '512',
    '--fps', '24',
    '--start', '1',
    '--duration', '3',
    '--provider', 'cpu',
    '--no-temporal',
    '--models-dir', '/models',
  ])
  const uv = buildUvMattingArgs({
    scriptPath: '/s/matting_engine.py',
    input: { provider: 'auto' },
    inputPath: '/in.mp4',
    outputPath: '/m.mp4',
    mode: 'fast',
  })
  assert.equal(uv[0], 'run')
  assert.equal(uv.includes('onnxruntime'), true)
})

test('execute(chroma) never probes Python or uv', async () => {
  let pythonProbed = false
  let uvProbed = false
  const ffCalls = []
  const res = await execute(
    { videoUrl: '/in.mp4', engine: 'chroma', background: 'transparent' },
    {
      dest: '/out.webm',
      tmpDir: '/tmp',
      addFile() {},
      materialize: async (p) => p,
      runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'video' }, { codec_type: 'audio' }] }),
      runFfmpeg: async (args) => { ffCalls.push(args) },
      runMattingRuntimeProbe: async () => { pythonProbed = true; throw new Error('must not run') },
      runUvProbe: async () => { uvProbed = true; throw new Error('must not run') },
    },
  )
  assert.equal(pythonProbed, false)
  assert.equal(uvProbed, false)
  assert.equal(ffCalls.length, 1)
  assert.equal(res.result.engine, 'chroma')
  assert.equal(res.result.format, 'webm')
  assert.equal(res.result.audioPreserved, true)
})

test('execute(portrait) uses uv fallback and respects abort before dest write', async () => {
  clearMattingPythonCache()
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-matting-abort-'))
  const existingDest = join(dir, 'existing.webm')
  writeFileSync(existingDest, 'keep-me')
  const controller = new AbortController()
  const uvCalls = []
  try {
    await assert.rejects(
      () => execute(
        { videoUrl: '/in.mp4', engine: 'portrait', background: 'transparent', mode: 'fast' },
        {
          dest: existingDest,
          tmpDir: dir,
          signal: controller.signal,
          addFile() { throw new Error('must not touch dest after abort') },
          materialize: async (p) => p,
          runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'video' }] }),
          runFfmpeg: async () => { throw new Error('must not run ffmpeg after abort') },
          runMattingRuntimeProbe: async () => { throw new Error('no system python') },
          runUvProbe: async () => 'uv',
          runUv: async (args) => {
            uvCalls.push(args)
            controller.abort()
          },
        },
      ),
      (err) => err.code === 'video-canceled',
    )
    assert.equal(uvCalls.length, 1)
    assert.equal(readFileSync(existingDest, 'utf8'), 'keep-me')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    clearMattingPythonCache()
  }
})

test('live ffmpeg smoke: chroma-key produces WebM yuva420p and MP4 color/blur/mask', { skip: !hasFfmpeg() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-matting-live-'))
  try {
    const src = join(dir, 'green.mp4')
    // 1s green background with centered white box + 440Hz sine audio
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x00b140:s=160x120:r=10:d=0.6',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6',
      '-vf', 'drawbox=x=50:y=30:w=60:h=60:color=white:t=fill',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      src,
    ])
    const runRealFfmpeg = async (args) => {
      execFileSync('ffmpeg', ['-y', '-v', 'error', ...args])
    }
    const runRealFfprobe = async (args) => execFileSync('ffprobe', ['-v', 'error', ...args], { encoding: 'utf8' })

    const outWebm = join(dir, 'out.webm')
    const r1 = await execute(
      { videoUrl: src, engine: 'chroma', background: 'transparent', keyColor: '#00b140', edgeBlur: 1 },
      { dest: outWebm, tmpDir: dir, addFile() {}, materialize: async (p) => p, runFprobe: runRealFfprobe, runFfmpeg: runRealFfmpeg },
    )
    assert.equal(existsSync(outWebm), true)
    assert.equal(r1.result.format, 'webm')
    assert.equal(r1.result.audioPreserved, true)
    const probe1 = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,pix_fmt', '-of', 'json', outWebm], { encoding: 'utf8' }))
    const vStream = probe1.streams.find((s) => s.codec_type === 'video')
    const aStream = probe1.streams.find((s) => s.codec_type === 'audio')
    assert.equal(vStream?.codec_name, 'vp9')
    assert.equal(aStream?.codec_name, 'opus')

    for (const bg of ['green', 'color', 'blur', 'mask']) {
      const outMp4 = join(dir, `out-${bg}.mp4`)
      const r = await execute(
        { videoUrl: src, engine: 'chroma', background: bg, backgroundColor: '#1d4ed8', blurAmount: 8 },
        { dest: outMp4, tmpDir: dir, addFile() {}, materialize: async (p) => p, runFprobe: runRealFfprobe, runFfmpeg: runRealFfmpeg },
      )
      assert.equal(existsSync(outMp4), true)
      assert.equal(r.result.format, 'mp4')
      const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,pix_fmt', '-of', 'json', outMp4], { encoding: 'utf8' }))
      assert.equal(probe.streams.find((s) => s.codec_type === 'video')?.pix_fmt, 'yuv420p')
    }

    // Portrait composite live smoke with synthetic grayscale matte across all 5 backgrounds
    const matte = join(dir, 'matte.mp4')
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=black:s=160x120:r=10:d=0.6',
      '-vf', 'drawbox=x=50:y=30:w=60:h=60:color=white:t=fill',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      matte,
    ])
    const ptWebm = join(dir, 'pt.webm')
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      ...buildMattingCompositeArgs({
        videoPath: src,
        mattePath: matte,
        dest: ptWebm,
        input: { engine: 'portrait', background: 'transparent', edgeBlur: 1 },
        hasAudioStream: true,
      }),
    ])
    const ptProbe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name:stream_tags=alpha_mode', '-of', 'json', ptWebm], { encoding: 'utf8' }))
    assert.equal(ptProbe.streams.find((s) => s.codec_type === 'video')?.codec_name, 'vp9')
    assert.equal(ptProbe.streams.find((s) => s.codec_type === 'video')?.tags?.alpha_mode, '1')
    assert.equal(ptProbe.streams.find((s) => s.codec_type === 'audio')?.codec_name, 'opus')

    for (const bg of ['green', 'color', 'blur', 'mask']) {
      const ptMp4 = join(dir, `pt-${bg}.mp4`)
      execFileSync('ffmpeg', [
        '-y', '-v', 'error',
        ...buildMattingCompositeArgs({
          videoPath: src,
          mattePath: matte,
          dest: ptMp4,
          input: { engine: 'portrait', background: bg, backgroundColor: '#1d4ed8', blurAmount: 8 },
          hasAudioStream: true,
        }),
      ])
      assert.equal(existsSync(ptMp4), true)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
