import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { apply } from '../index.js'
import { parseVideoConfig } from '../config.js'
import { VideoError } from '../errors.js'
import { executeVideoAnalyze } from './analyze.js'
import { mapHubError } from './hub-errors.js'
import { assertLocalVideo } from './pack-video.js'
import { executeVideoReversePrompt, resolveIdentityMode } from './reverse.js'
import { renderAnalyzeMarkdown } from './schemas.js'
import { isLosslessJson } from '../../lib/host-kit.js'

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

function fakeHeadless(run) {
  return { run }
}

describe('understand pack + seams', () => {
  it('rejects relative video paths', async () => {
    await assert.rejects(
      () => assertLocalVideo('rel/clip.mp4'),
      (error) => error instanceof VideoError && error.code === 'video-invalid-input',
    )
  })

  it('accepts an absolute mp4 and leaves transport sizing to Hub', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-u-'))
    try {
      const path = tinyMp4(dir)
      const packed = await assertLocalVideo(path)
      assert.equal(packed.kind, 'path')
      assert.equal(packed.video, path)
      assert.equal(packed.bytes, Buffer.byteLength('ftypisomfake-mp4-bytes'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects https URLs instead of downloading them locally', async () => {
    await assert.rejects(
      () => assertLocalVideo('https://example.com/a.mp4'),
      (error) => error instanceof VideoError && error.code === 'video-invalid-input',
    )
  })
})

describe('video_analyze', () => {
  it('routes through headlessSkill and writes the legacy markdown dest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-a-'))
    const video = tinyMp4(dir)
    const dest = join(dir, 'out.md')
    const seen = []
    try {
      const result = await executeVideoAnalyze({
        video,
        dest,
        understand: UNDERSTAND,
        headlessSkill: fakeHeadless(async (request) => {
          seen.push(request)
          return { mode: 'live', model: 'gemini-3.8-flash', jobId: 'job-1', repaired: false, data: ANALYZE_DATA }
        }),
      })
      assert.equal(result.kind, 'analyze')
      assert.equal(result.dest, dest)
      assert.equal(result.data, ANALYZE_DATA)
      assert.equal(result.jobId, 'job-1')
      assert.match(result.text, /一句话视频描述/)
      assert.match(result.text, /核心目标/)
      assert.match(result.text, /逐帧拆解/)
      assert.match(readFileSync(dest, 'utf8'), /核心目标/)
      assert.equal(seen.length, 1)
      assert.equal(seen[0].references[0].pathOrUrl, video)
      assert.equal(seen[0].model, 'gemini-3.8-flash')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('maps a missing headlessSkill seam to needs-provider', async () => {
    await assert.rejects(
      () => executeVideoAnalyze({ video: '/tmp/x.mp4', understand: UNDERSTAND }),
      (error) => error instanceof VideoError && error.code === 'needs-provider',
    )
  })

  it('preserves headless-skill-timeout code, upstreamCode, and stage/model remediation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-timeout-'))
    try {
      const video = tinyMp4(dir)
      const timeoutMessage = 'Headless skill "video-analyze" timed out after 300000ms during executing (model: gemini-4-carbon). Try a faster model, shorter clip, or video_forensics or video_survey.'
      await assert.rejects(
        () => executeVideoAnalyze({
          video,
          model: 'gemini-4-carbon',
          understand: UNDERSTAND,
          headlessSkill: fakeHeadless(async () => {
            throw Object.assign(new Error(timeoutMessage), {
              code: 'headless-skill-timeout',
              details: { skillName: 'video-analyze', modality: 'video', stage: 'executing', model: 'gemini-4-carbon', timeoutMs: 300_000 },
            })
          }),
        }),
        (error) => error instanceof VideoError
          && error.code === 'headless-skill-timeout'
          && error.upstreamCode === 'headless-skill-timeout'
          && error.message === timeoutMessage,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('maps hub video-unsupported to video-understand-unsupported', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-a2-'))
    try {
      const video = tinyMp4(dir)
      await assert.rejects(
        () => executeVideoAnalyze({
          video,
          understand: UNDERSTAND,
          headlessSkill: fakeHeadless(async () => {
            const err = new Error("model 'grok-4.6' does not accept video input")
            err.code = 'omnimux-invalid-request'
            throw err
          }),
        }),
        (error) => error instanceof VideoError && error.code === 'video-understand-unsupported',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a live result without structured data instead of faking markdown', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-a3-'))
    try {
      const video = tinyMp4(dir)
      await assert.rejects(
        () => executeVideoAnalyze({
          video,
          understand: UNDERSTAND,
          headlessSkill: fakeHeadless(async () => ({ mode: 'live', text: 'legacy markdown only' })),
        }),
        (error) => error instanceof VideoError && error.code === 'video-analyze-failed',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('video_reverse_prompt', () => {
  it('resolves identity modes A/B/C', () => {
    assert.equal(resolveIdentityMode('A'), 'character_lock_upload_image')
    assert.equal(resolveIdentityMode('B'), 'describe_anonymous')
    assert.equal(resolveIdentityMode('C'), 'structure_only')
  })

  it('routes through headlessSkill and writes prompt plus appendix dests', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-r-'))
    const video = tinyMp4(dir)
    const dest = join(dir, 'prompt.txt')
    const appendixDest = join(dir, 'appendix.txt')
    try {
      const result = await executeVideoReversePrompt({
        video,
        dest,
        appendixDest,
        identityMode: 'A',
        understand: UNDERSTAND,
        headlessSkill: fakeHeadless(async () => ({
          mode: 'live',
          model: 'gemini-3.8-flash',
          jobId: 'job-2',
          data: REVERSE_DATA,
        })),
      })
      assert.equal(result.parsed, true)
      assert.equal(result.identityMode, 'character_lock_upload_image')
      assert.match(result.prompt, /禁止口播对白/)
      assert.equal(result.jobId, 'job-2')
      assert.match(readFileSync(dest, 'utf8'), /禁止口播对白/)
      assert.match(readFileSync(appendixDest, 'utf8'), /节拍表/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('surfaces an upstream schema failure instead of swallowing it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-r2-'))
    try {
      const video = tinyMp4(dir)
      await assert.rejects(
        () => executeVideoReversePrompt({
          video,
          understand: UNDERSTAND,
          headlessSkill: fakeHeadless(async () => {
            const err = new Error('schema invalid after repair')
            err.code = 'headless-skill-schema-invalid'
            throw err
          }),
        }),
        (error) => error instanceof VideoError && error.code === 'headless-skill-schema-invalid',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('tool registration', () => {
  it('registers process + understand + depth tools and drops retired prompt overrides', () => {
    const tools = {}
    apply({
      tools: { register(tool) { tools[tool.name] = tool } },
      provide() {},
      get() { return undefined },
    })
    assert.ok(tools.video_process)
    assert.ok(tools.video_analyze)
    assert.ok(tools.video_reverse_prompt)
    assert.ok(tools.video_depth)
    assert.ok(tools.video_matting)
    assert.equal(tools.video_process.parameters.properties.capability.enum.includes('video_analyze'), false)
    assert.ok(tools.video_process.parameters.properties.capability.enum.includes('video_depth'))
    assert.ok(tools.video_process.parameters.properties.capability.enum.includes('video_matting'))
    assert.ok(tools.video_reverse_prompt.parameters.properties.identity_mode.enum.includes('A'))
    assert.equal(tools.video_analyze.parameters.properties.prompt_path, undefined)
    assert.equal(tools.video_reverse_prompt.parameters.properties.prompt_path, undefined)
    assert.doesNotMatch(tools.video_analyze.parameters.properties.model.description, /\(default\s*\)/)
    assert.doesNotMatch(tools.video_reverse_prompt.parameters.properties.model.description, /\(default\s*\)/)
  })

  it('forwards sessionId from tool exec into headlessSkill.run for video_analyze and video_reverse_prompt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-sid-'))
    const video = tinyMp4(dir)
    const calls = []
    try {
      const headlessSkill = {
        async run(request) {
          calls.push(request)
          return {
            mode: 'live',
            data: request.skillName === 'video-analyze' ? ANALYZE_DATA : REVERSE_DATA,
          }
        },
      }
      const tools = new Map()
      apply({
        tools: { register(tool) { tools.set(tool.name, tool) } },
        provide() {},
        get(name) { return name === 'headlessSkill' ? headlessSkill : undefined },
      })
      await tools.get('video_analyze').execute({ video }, { agent: { session: { id: 'sess-video-1' } } })
      await tools.get('video_reverse_prompt').execute({ video }, { agent: { session: { id: 'sess-video-2' } } })
      assert.deepEqual(calls.map((c) => c.sessionId), ['sess-video-1', 'sess-video-2'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('produces strictly lossless JSON when optional dest/jobId/appendix fields are omitted (#507)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-lossless-'))
    const video = tinyMp4(dir)
    const analyzeWithDirtyNested = { ...ANALYZE_DATA, extra: undefined, drift: -0 }
    const reverseWithoutAppendix = { ...REVERSE_DATA, appendix: '', extra: undefined }
    try {
      const headlessSkill = {
        async run(request) {
          return {
            mode: 'live',
            data: request.skillName === 'video-analyze' ? analyzeWithDirtyNested : reverseWithoutAppendix,
          }
        },
      }
      const tools = new Map()
      apply({
        tools: { register(tool) { tools.set(tool.name, tool) } },
        provide() {},
        get(name) { return name === 'headlessSkill' ? headlessSkill : undefined },
      })

      const analyzed = await tools.get('video_analyze').execute({ video })
      assert.equal(isLosslessJson(analyzed), true, 'video_analyze output must be lossless JSON')
      assert.equal('dest' in analyzed, false)
      assert.equal('jobId' in analyzed, false)
      assert.equal('extra' in analyzed.data, false)
      assert.equal(Object.is(analyzed.data.drift, 0), true)

      const reversed = await tools.get('video_reverse_prompt').execute({ video })
      assert.equal(isLosslessJson(reversed), true, 'video_reverse_prompt output must be lossless JSON')
      assert.equal('dest' in reversed, false)
      assert.equal('appendixDest' in reversed, false)
      assert.equal('appendix' in reversed, false)
      assert.equal('jobId' in reversed, false)
      assert.equal('extra' in reversed.data, false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('for modeled analysis and reverse results, registered tools round-trip through JSON and preserve present optional values (#507)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-json-property-'))
    const video = tinyMp4(dir)
    try {
      for (const shotCount of [1, 2, 5]) {
        for (const jobId of [undefined, 'job-507']) {
          for (const hasDest of [false, true]) {
            for (const appendix of ['', REVERSE_DATA.appendix]) {
              const shots = Array.from({ length: shotCount }, (_, index) => ({
                ...ANALYZE_DATA.shots[0],
                index: index + 1,
                time_range: `${2 * index}-${2 * index + 2}s`,
                start_seconds: 2 * index,
                end_seconds: 2 * index + 2,
              }))
              const analysis = { ...ANALYZE_DATA, shots }
              const reverse = { ...REVERSE_DATA, appendix }
              const tools = new Map()
              apply({
                tools: { register(tool) { tools.set(tool.name, tool) } },
                provide() {},
                get(name) {
                  if (name !== 'headlessSkill') return undefined
                  return fakeHeadless(async ({ skillName }) => ({
                    mode: 'live',
                    jobId,
                    data: skillName === 'video-analyze'
                      ? { ...analysis, extra: undefined, drift: -0 }
                      : { ...reverse, extra: undefined },
                  }))
                },
              })
              const dest = hasDest ? join(dir, 'report.txt') : undefined
              const appendixDest = hasDest && appendix ? join(dir, 'appendix.txt') : undefined
              const analyzed = await tools.get('video_analyze').execute({ video, dest })
              const reversed = await tools.get('video_reverse_prompt').execute({ video, dest, appendix_dest: appendixDest })
              assert.deepEqual(JSON.parse(JSON.stringify(analyzed)), analyzed, 'registered analysis result must round-trip')
              assert.deepEqual(JSON.parse(JSON.stringify(reversed)), reversed, 'registered reverse result must round-trip')
              assert.deepEqual(analyzed.data, { ...analysis, drift: 0 })
              assert.deepEqual(reversed.data, reverse)
              for (const result of [analyzed, reversed]) {
                assert.equal(Object.hasOwn(result, 'jobId'), jobId !== undefined)
                assert.equal(result.jobId, jobId)
                assert.equal(Object.hasOwn(result, 'dest'), hasDest)
                assert.equal(result.dest, dest)
              }
              assert.equal(reversed.appendix, appendix || undefined)
              assert.equal(reversed.appendixDest, appendixDest)
              if (appendixDest) assert.equal(readFileSync(appendixDest, 'utf8'), reversed.appendix)
            }
          }
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('declares tools injection (not textComplete) and executes through ctx.get("headlessSkill")', async () => {
    const { inject } = await import('../index.js')
    assert.ok(Array.isArray(inject))
    assert.ok(inject.includes('tools'))
    assert.equal(inject.includes('textComplete'), false, 'understanding now runs through headlessSkill')

    let calledWith = null
    const headlessSkill = {
      async run(request) {
        calledWith = request
        return { mode: 'live', model: request.model, data: ANALYZE_DATA }
      },
    }

    const tools = {}
    const { apply } = await import('../index.js')
    apply({
      tools: { register(tool) { tools[tool.name] = tool } },
      provide() {},
      get(name) { return name === 'headlessSkill' ? headlessSkill : undefined },
    })

    assert.ok(tools.video_analyze)
    const result = await tools.video_analyze.execute({
      video: 'data:video/mp4;base64,AAAAHGZ0eXBpc29t',
      model: 'gemini-3.8-flash',
    })
    assert.equal(result.kind, 'analyze')
    assert.equal(result.data, ANALYZE_DATA)
    assert.equal(calledWith.model, 'gemini-3.8-flash')
    assert.equal(calledWith.skillName, 'video-analyze')
  })
})

/**
 * A Cordis-like context: reading any service that is neither provided nor listed
 * in `inject` throws, exactly like `@deepseek-ai/cordis`. This is the shape that
 * turns `ctx.headlessSkill ?? ctx.get('headlessSkill')` into a hard crash, since
 * the `??` right-hand side is unreachable once the left side throws.
 */
function guardedCordisContext({ seats = {}, tools = {} } = {}) {
  return {
    tools,
    provide() {},
    inject() {},
    effect() {},
    on() {},
    get(name) {
      return name === 'headlessSkill' ? seats.headlessSkill : undefined
    },
    get headlessSkill() {
      throw new Error('cannot get property "headlessSkill" without inject')
    },
    get videoGenerate() {
      throw new Error('cannot get property "videoGenerate" without inject')
    },
  }
}

describe('host seat resolution under Cordis inject guards', () => {
  const VIDEO = 'data:video/mp4;base64,AAAAHGZ0eXBpc29t'

  it('routes both tools through the headlessSkill seat on a guarded context', async () => {
    const registered = {}
    const calls = []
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
      seats: { headlessSkill },
      tools: {
        register(tool) {
          if (tool.name === 'video_analyze') registered.video_analyze = tool
          if (tool.name === 'video_reverse_prompt') registered.video_reverse_prompt = tool
        },
      },
    }))

    const analyzed = await registered.video_analyze.execute({ video: VIDEO })
    assert.equal(analyzed.kind, 'analyze')
    assert.equal(analyzed.data, ANALYZE_DATA)

    const reversed = await registered.video_reverse_prompt.execute({ video: VIDEO })
    assert.equal(reversed.kind, 'reverse_prompt')
    assert.equal(reversed.data, REVERSE_DATA)

    assert.deepEqual(calls.map((call) => call.skillName), ['video-analyze', 'video-reverse-prompt'])
  })

  it('reports needs-provider instead of leaking the cordis without-inject error', async () => {
    const registered = {}
    apply(guardedCordisContext({
      tools: {
        register(tool) {
          if (tool.name === 'video_analyze') registered.video_analyze = tool
          if (tool.name === 'video_reverse_prompt') registered.video_reverse_prompt = tool
        },
      },
    }))

    await assert.rejects(
      () => registered.video_analyze.execute({ video: VIDEO }),
      (error) => error instanceof VideoError && error.code === 'needs-provider',
      'video_analyze must map a missing headlessSkill seat to needs-provider',
    )
    await assert.rejects(
      () => registered.video_reverse_prompt.execute({ video: VIDEO }),
      (error) => error instanceof VideoError && error.code === 'needs-provider',
      'video_reverse_prompt must map a missing headlessSkill seat to needs-provider',
    )
  })
})

describe('renderAnalyzeMarkdown hook projection', () => {
  it('keeps data.hook readable by the legacy breakdown parser', () => {
    const markdown = renderAnalyzeMarkdown(ANALYZE_DATA)
    assert.match(markdown, /## 黄金 3 秒钩子/)
    assert.match(markdown, /\[0-3秒\] 黄金钩子 \(Hook\)/)
    assert.match(markdown, /- \*\*钩子手段\*\*: 直接展示结果/)
    assert.match(markdown, /- \*\*证据点\*\*: 画面出现成品/)
    assert.match(markdown, /- \*\*口播脚本\*\*: 看这个/)

    // Same alternatives as the legacy parser in the inspiration plugin; inlined
    // so this unit never imports another plugin's internals.
    const match = markdown.match(/\*?\*?\[0-3秒\]\s*黄金钩子[^\n]*\n+([\s\S]*?)(?=\n\s*\*?\*?\[中段\]|\n##|$)/i)
      || markdown.match(/##\s*III\.\s*叙事分析[\s\S]*?(?:Hook|黄金钩子)[^\n]*\n+([\s\S]*?)(?=\n###|\n##|$)/i)
      || markdown.match(/⚡\s*黄金\s*3\s*秒\s*HOOK[^\n]*\n+([\s\S]*?)(?=\n##|$)/i)
    assert.ok(match, 'legacy hook regex must match the projected report')
    assert.match(match[1], /直接展示结果/)
    assert.match(match[1], /画面出现成品/)
  })
})

describe('mapHubError model modality classification', () => {
  it('classifies Chinese, mixed-language, and structured hub modality rejections as video-understand-unsupported without misclassifying invalid files or non-video modalities', () => {
    const zhSamples = [
      '当前模型（omnimux:deepseek-v4-flash）不支持视频输入，请切换支持多模态的模型或在插件设置中指定工具模型',
      '当前模型（omnimux:demo）不支持图片、视频输入，不会自动切换模型',
      '当前模型（omnimux:demo）不支持图片 / 视频输入，不会自动切换模型',
      '当前可用默认模型均不支持视频（video）输入，不会自动切换模型',
      '当前可用默认模型均不支持视频、音频（video）输入，不会自动切换模型',
      '当前可用默认模型均不支持视频、图片（video）输入，不会自动切换模型',
      '当前可用默认模型均不支持图片、视频、音频、文档（video）输入，不会自动切换模型',
      '当前模型不支持文本和视频输入',
      '模型不支持视频或音频输入',
    ]
    for (const msg of zhSamples) {
      const mapped = mapHubError(Object.assign(new Error(msg), { code: 'omnimux-invalid-request' }))
      assert.equal(mapped.code, 'video-understand-unsupported', msg)
      assert.equal(mapped.upstreamCode, 'omnimux-invalid-request', msg)
      assert.equal(mapped.message, msg)
    }

    const enSamples = [
      "model 'grok-4.6' does not accept video input",
      "model 'text-only' does not support video input",
      "model 'foo' does not support image or video input",
      'video input is not supported by text-only-model',
    ]
    for (const msg of enSamples) {
      const mapped = mapHubError(Object.assign(new Error(msg), { code: 'omnimux-invalid-request' }))
      assert.equal(mapped.code, 'video-understand-unsupported', msg)
      assert.equal(mapped.upstreamCode, 'omnimux-invalid-request', msg)
    }

    const structured = Object.assign(new Error('upstream rejected request'), {
      code: 'omnimux-invalid-request',
      details: {
        reason: 'model-modality-unsupported',
        model: 'omnimux:deepseek-v4-flash',
        unsupportedModalities: ['video'],
      },
      remediation: '请先调用 omnimux_models_list 查看支持视频的模型后显式传入 model 参数',
    })
    const mappedStructured = mapHubError(structured)
    assert.equal(mappedStructured.code, 'video-understand-unsupported')
    assert.equal(mappedStructured.upstreamCode, 'omnimux-invalid-request')
    assert.equal(mappedStructured.hint, structured.remediation)

    const structuredImageOnly = Object.assign(new Error('image unsupported'), {
      code: 'omnimux-invalid-request',
      details: {
        reason: 'model-modality-unsupported',
        unsupportedModalities: ['image'],
      },
    })
    assert.equal(mapHubError(structuredImageOnly).code, 'video-invalid-input')

    const directImageOnly = Object.assign(new Error('image unsupported'), {
      code: 'model-modality-unsupported',
      details: {
        reason: 'model-modality-unsupported',
        unsupportedModalities: ['image'],
      },
    })
    assert.equal(mapHubError(directImageOnly).code, 'video-invalid-input')

    const directNoDetailsImage = Object.assign(new Error('image unsupported'), {
      code: 'model-modality-unsupported',
    })
    assert.equal(mapHubError(directNoDetailsImage).code, 'video-invalid-input')

    const fileErrors = [
      '视频文件格式不支持输入',
      '不支持该视频编码格式输入',
      '当前模型拒绝请求：视频文件损坏，不支持视频输入',
      '当前模型参数错误：该文件格式不支持视频输入',
      'tool model only accepts text and image input',
      'video exceeds 20971520 bytes',
    ]
    for (const msg of fileErrors) {
      const mapped = mapHubError(Object.assign(new Error(msg), { code: 'omnimux-invalid-request' }))
      assert.equal(mapped.code, 'video-invalid-input', msg)
      assert.equal(mapped.upstreamCode, 'omnimux-invalid-request', msg)
    }
  })

  it('maps Chinese session-model rejection to video-understand-unsupported across analyze and reverse entrypoints', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-zh-'))
    try {
      const video = tinyMp4(dir)
      const zhMsg = '当前模型（omnimux:deepseek-v4-flash）不支持视频输入，不会自动切换模型；请先调用 omnimux_models_list 查看支持视频的模型后显式传入 model 参数，或在插件设置中指定工具模型（toolModel）后重试，请勿退回命令行拼帧绕行。'
      const remediation = '请先调用 omnimux_models_list 查看支持视频的模型后显式传入 model 参数'
      const failingHeadless = fakeHeadless(async () => {
        throw Object.assign(new Error(zhMsg), {
          code: 'omnimux-invalid-request',
          details: { reason: 'model-modality-unsupported', unsupportedModalities: ['video'] },
          remediation,
        })
      })

      await assert.rejects(
        () => executeVideoAnalyze({ video, understand: UNDERSTAND, headlessSkill: failingHeadless }),
        (error) => error instanceof VideoError
          && error.code === 'video-understand-unsupported'
          && error.upstreamCode === 'omnimux-invalid-request'
          && error.hint === remediation
          && error.message === zhMsg,
      )
      await assert.rejects(
        () => executeVideoReversePrompt({ video, understand: UNDERSTAND, headlessSkill: failingHeadless }),
        (error) => error instanceof VideoError
          && error.code === 'video-understand-unsupported'
          && error.upstreamCode === 'omnimux-invalid-request'
          && error.hint === remediation
          && error.message === zhMsg,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
