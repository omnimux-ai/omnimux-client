import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { apply } from '../index.js'
import { parseVideoConfig } from '../config.js'
import { VideoError } from '../errors.js'
import { assertLocalVideo } from './pack-video.js'
import { materializeInput } from '../engine/remote-media.js'

const UNDERSTAND = { ...parseVideoConfig(undefined).understand, defaultModel: 'gemini-3.8-flash' }

function tinyMp4(dir) {
  const dest = join(dir, 'clip.mp4')
  writeFileSync(dest, Buffer.from('ftypisomfake-mp4-bytes'))
  return dest
}

const ANALYZE_DATA = {
  summary: '红底短片讲产品卖点',
  goal: { primary_goal: '转化', core_style: 'UGC', emotional_tone: '松弛', evidence: '开场手持', virality_factors: ['强钩子'] },
  hook: { time_range: '0-2s', means: '直接展示结果', evidence: '画面出现成品', script: '看这个' },
  impact: { explicit_selling_points: ['省时'], implicit_value: { identity: '专业感' } },
  narrative: { vehicle: '演示', persona: '达人', performance_style: '自然', vocal_dna: {}, structure: { hook: '钩子', body: '展示', cta: '引导' } },
  visual: { environment: '室内', cinematography: '中近景', character_sheet: '成年达人' },
  replication: { formula: '钩子 + 演示', soul: ['真实感'], shell: [{ variable: '{Product}', meaning: '商品' }] },
  shots: [
    { index: 1, time_range: '0-2s', start_seconds: 0, end_seconds: 2, shot_type: '中近景', description: '手持展示', action: '举起产品', script: '看这个', prompt: 'adult creator, indoor, soft light, 9:16' },
  ],
}

const REVERSE_DATA = {
  prompt: '以参考图像锁定外观，生成5秒9:16；人物全程不说话、禁止口播对白。',
  appendix: '1) 节拍表',
  beats: [
    { index: 1, start_seconds: 0, end_seconds: 2.5, performance: '静持对镜头', emotion: '冷静', camera: '固定中近景' },
  ],
  counts: { main_shots: 1, hard_cuts: 0 },
}

function guardedCordisContext({ seats = {}, tools = {} } = {}) {
  return {
    tools,
    provide() {},
    inject() {},
    effect() {},
    on() {},
    get(name) {
      return seats[name]
    },
    get headlessSkill() {
      throw new Error('cannot get property "headlessSkill" without inject')
    },
    get inspirationLibrary() {
      throw new Error('cannot get property "inspirationLibrary" without inject')
    },
    get assetLibrary() {
      throw new Error('cannot get property "assetLibrary" without inject')
    },
    get videoGenerate() {
      throw new Error('cannot get property "videoGenerate" without inject')
    },
  }
}

describe('virtual reference resolution via domain Cordis seats', () => {
  it('resolves @inspiration/... and @asset/... via seats and fails closed when unavailable or unsupported', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-vref-'))
    const path = tinyMp4(dir)
    try {
      await assert.rejects(
        () => assertLocalVideo('@inspiration/insp_1.mp4'),
        (error) => error instanceof VideoError && error.code === 'video-invalid-input' && /inspirationLibrary/.test(error.message),
      )
      await assert.rejects(
        () => assertLocalVideo('@asset/ast_1'),
        (error) => error instanceof VideoError && error.code === 'video-invalid-input' && /assetLibrary/.test(error.message),
      )
      await assert.rejects(
        () => assertLocalVideo('@product/prod_1'),
        (error) => error instanceof VideoError && error.code === 'video-invalid-input' && /productsLibrary/.test(error.message),
      )
      await assert.rejects(
        () => assertLocalVideo('@unknown/item_1'),
        (error) => error instanceof VideoError && error.code === 'video-invalid-input' && /unsupported virtual reference/.test(error.message),
      )

      const inspPacked = await assertLocalVideo('@inspiration/insp_1.mp4', {
        inspirationLibrary: {
          resolveLocalVideo: (ref) => ({ ok: true, path, id: 'insp_1', ref }),
        },
      })
      assert.equal(inspPacked.kind, 'path')
      assert.equal(inspPacked.video, path)

      const assetPacked = await assertLocalVideo('@asset/ast_1', {
        assetLibrary: {
          resolveLocalVideo: (ref) => ({ ok: true, path, assetId: 'ast_1', ref }),
        },
      })
      assert.equal(assetPacked.kind, 'path')
      assert.equal(assetPacked.video, path)

      await assert.rejects(
        () => assertLocalVideo('@inspiration/insp_missing.mp4', {
          inspirationLibrary: {
            resolveLocalVideo: () => ({ ok: false, reason: 'not-found', message: 'inspiration missing' }),
          },
        }),
        (error) => error instanceof VideoError && error.code === 'video-invalid-input' && /inspiration missing/.test(error.message),
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('routes @inspiration/... and @asset/... through guarded Cordis context into headlessSkill', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-vref-e2e-'))
    const videoPath = tinyMp4(dir)
    const calls = []
    try {
      void UNDERSTAND
      const registered = {}
      const headlessSkill = {
        async run(request) {
          calls.push(request)
          return {
            mode: 'live',
            model: request.model,
            data: request.skillName === 'video-analyze' ? ANALYZE_DATA : REVERSE_DATA,
          }
        },
      }
      apply(guardedCordisContext({
        seats: {
          headlessSkill,
          inspirationLibrary: { resolveLocalVideo: () => ({ ok: true, path: videoPath, id: 'insp_1' }) },
          assetLibrary: { resolveLocalVideo: () => ({ ok: true, path: videoPath, assetId: 'ast_1' }) },
        },
        tools: {
          register(tool) {
            if (tool.name === 'video_analyze') registered.video_analyze = tool
            if (tool.name === 'video_reverse_prompt') registered.video_reverse_prompt = tool
          },
        },
      }))

      const analyzed = await registered.video_analyze.execute({ video: '@inspiration/insp_1.mp4' })
      assert.equal(analyzed.kind, 'analyze')
      assert.equal(calls[0].references[0].pathOrUrl, videoPath)

      const reversed = await registered.video_reverse_prompt.execute({ video: '@asset/ast_1' })
      assert.equal(reversed.kind, 'reverse_prompt')
      assert.equal(calls[1].references[0].pathOrUrl, videoPath)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('for supported local or virtual video references, either registered tool submits exactly the resolved local path (#547)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-ref-property-'))
    const videoPath = tinyMp4(dir)
    const registered = new Map()
    const seen = []
    const refs = []
    const resolver = (seat) => ({
      resolveLocalVideo(ref) {
        refs.push({ ref, seat })
        return { ok: true, path: videoPath }
      },
    })
    try {
      apply(guardedCordisContext({
        tools: { register(tool) { registered.set(tool.name, tool) } },
        seats: {
          inspirationLibrary: resolver('inspirationLibrary'),
          assetLibrary: resolver('assetLibrary'),
          headlessSkill: {
            async run(request) {
              seen.push(request.references)
              return { mode: 'live', data: request.skillName === 'video-analyze' ? ANALYZE_DATA : REVERSE_DATA }
            },
          },
        },
      }))
      const references = [
        ['@inspiration/insp_1.mp4', 'inspirationLibrary'],
        ['@inspiration/insp_29', 'inspirationLibrary'],
        ['@inspiration/videos/video_insp_29.mp4', 'inspirationLibrary'],
        ['@asset/ast_1', 'assetLibrary'],
        [videoPath, undefined],
      ]
      for (const toolName of ['video_analyze', 'video_reverse_prompt']) {
        for (const [video, seat] of references) {
          refs.length = 0
          seen.length = 0
          await registered.get(toolName).execute({ video })
          assert.deepEqual(refs, seat ? [{ ref: video, seat }] : [])
          assert.deepEqual(seen, [[{ type: 'video', pathOrUrl: videoPath }]])
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resolves @inspiration/... and @asset/... in video_process materializeInput and fails closed on missing seats or unknown prefixes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-proc-vref-'))
    const videoPath = tinyMp4(dir)
    try {
      const inspResolved = await materializeInput('@inspiration/insp_1.mp4', dir, 'src', {
        inspirationLibrary: { resolveLocalVideo: () => ({ ok: true, path: videoPath }) },
      })
      assert.equal(inspResolved, videoPath)

      const assetResolved = await materializeInput('@asset/ast_1', dir, 'src', {
        assetLibrary: { resolveLocalVideo: () => ({ ok: true, path: videoPath }) },
      })
      assert.equal(assetResolved, videoPath)

      await assert.rejects(
        () => materializeInput('@inspiration/insp_1.mp4', dir, 'src'),
        (error) => error instanceof VideoError && error.code === 'video-invalid-input' && /inspirationLibrary/.test(error.message),
      )
      await assert.rejects(
        () => materializeInput('@asset/ast_1', dir, 'src'),
        (error) => error instanceof VideoError && error.code === 'video-invalid-input' && /assetLibrary/.test(error.message),
      )
      await assert.rejects(
        () => materializeInput('@unknown/item.mp4', dir, 'src'),
        (error) => error instanceof VideoError && error.code === 'video-invalid-input' && /unsupported virtual reference/.test(error.message),
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('forwards inspirationLibrary and assetLibrary seats from apply(ctx) into video_process input resolution', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-proc-di-'))
    const fakeFfmpeg = join(dir, 'ffmpeg')
    const fakeFfprobe = join(dir, 'ffprobe')
    writeFileSync(fakeFfmpeg, '#!/bin/sh\necho "ffmpeg version 6.0"\n')
    writeFileSync(fakeFfprobe, '#!/bin/sh\necho "ffprobe version 6.0"\n')
    chmodSync(fakeFfmpeg, 0o755)
    chmodSync(fakeFfprobe, 0o755)
    const registered = new Map()
    const calls = []
    try {
      apply(guardedCordisContext({
        tools: { register(tool) { registered.set(tool.name, tool) } },
        seats: {
          ffmpegResolver: {
            async resolveAsync() {
              return { ffmpeg: fakeFfmpeg, ffprobe: fakeFfprobe, version: '6.0', missing: false }
            },
          },
          inspirationLibrary: {
            resolveLocalVideo(ref) {
              calls.push({ seat: 'inspirationLibrary', ref })
              return { ok: false, reason: 'no-local-video', message: 'stubbed missing video' }
            },
          },
          assetLibrary: {
            resolveLocalVideo(ref) {
              calls.push({ seat: 'assetLibrary', ref })
              return { ok: false, reason: 'no-local-video', message: 'stubbed missing video' }
            },
          },
        },
      }))
      const videoProcess = registered.get('video_process')
      assert.ok(videoProcess)
      await assert.rejects(
        () => videoProcess.execute({ capability: 'media_metadata', input: { mediaUrl: '@inspiration/insp_1.mp4' }, dest: join(dir, 'out') }),
        (error) => error instanceof VideoError && error.code === 'video-invalid-input' && /stubbed missing video/.test(error.message),
      )
      await assert.rejects(
        () => videoProcess.execute({ capability: 'media_metadata', input: { mediaUrl: '@asset/ast_1' }, dest: join(dir, 'out') }),
        (error) => error instanceof VideoError && error.code === 'video-invalid-input' && /stubbed missing video/.test(error.message),
      )
      assert.deepEqual(calls, [
        { seat: 'inspirationLibrary', ref: '@inspiration/insp_1.mp4' },
        { seat: 'assetLibrary', ref: '@asset/ast_1' },
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

})
