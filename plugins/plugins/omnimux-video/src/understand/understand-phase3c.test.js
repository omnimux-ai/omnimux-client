import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { apply } from '../index.js'
import { parseVideoConfig } from '../config.js'
import {
  buildAnalyzeUserInput,
  executeVideoAnalyze,
  formatForensicsContext,
  fuseForensicsWithAnalysis,
} from './analyze.js'
import { renderAnalyzeMarkdown, VIDEO_ANALYZE_SCHEMA } from './schemas.js'

const UNDERSTAND = { ...parseVideoConfig(undefined).understand, defaultModel: 'gemini-3.8-flash' }

function tinyMp4(dir) {
  const dest = join(dir, 'clip.mp4')
  writeFileSync(dest, Buffer.from('ftypisomfake-mp4-bytes'))
  return dest
}

function baseAnalyzeData(overrides = {}) {
  return {
    summary: '测试短片',
    goal: { primary_goal: '转化', core_style: 'UGC', emotional_tone: '自然', evidence: '开场手持', virality_factors: ['强钩子'] },
    hook: { time_range: '0-2s', means: '直接展示结果', evidence: '画面出现成品', script: '看这个' },
    impact: { explicit_selling_points: ['省时'], implicit_value: { identity: '专业感' } },
    narrative: { vehicle: '演示', persona: '达人', performance_style: '自然', vocal_dna: {}, structure: { hook: '钩子', body: '展示', cta: '引导' } },
    visual: { environment: '室内', cinematography: '中近景', character_sheet: '成年达人' },
    replication: { formula: '钩子 + 演示', soul: ['真实感'], shell: [] },
    shots: [
      { index: 1, time_range: '0-2s', start_seconds: 0, end_seconds: 2, shot_type: '中近景', description: '手持展示产品', action: '举起产品', script: '看这个', prompt: 'adult creator, indoor' },
    ],
    ...overrides,
  }
}

describe('Phase 3C video_analyze forensics fusion', () => {
  it('schema exposes optional fusion fields while keeping strict root/shot contracts', () => {
    assert.equal(VIDEO_ANALYZE_SCHEMA.additionalProperties, false)
    assert.ok(VIDEO_ANALYZE_SCHEMA.properties.forensics_fusion)
    assert.equal(VIDEO_ANALYZE_SCHEMA.properties.forensics_fusion.additionalProperties, false)
    assert.ok(VIDEO_ANALYZE_SCHEMA.properties.uncertainties)
    const shotProps = VIDEO_ANALYZE_SCHEMA.properties.shots.items.properties
    for (const key of [
      'production_class',
      'production_confidence',
      'unconfirmed',
      'counter_evidence',
      'transition_in',
      'same_clip_as',
      'lighting',
      'color_grade',
      'performance_emotion',
    ]) {
      assert.ok(shotProps[key], `missing optional shot field ${key}`)
    }
    assert.equal(shotProps.production_class.enum.length, 11)
  })

  it('returns the original object reference untouched when no forensics/audio/mode is passed', () => {
    const data = baseAnalyzeData()
    const out = fuseForensicsWithAnalysis(data, undefined, {})
    assert.equal(out, data)
    const md = renderAnalyzeMarkdown(data)
    assert.doesNotMatch(md, /取证融合与不确定项/)
  })

  it('formats compact forensics and audio context without throwing on sparse input', () => {
    const ctx = formatForensicsContext(
      {
        container: { forensic_tags: { transcoded: true, aigc_declared: false } },
        cadence: { is24To30Cadence: false },
        shots: [
          {
            index: 1,
            start: 0,
            end: 2.5,
            transitionIn: 'dissolve',
            sameClipAs: 0,
            prediction: { label: 'ai-video', confidence: 0.62, unconfirmed: true },
            spatial: { lightingSetupHint: 'front_soft', colorGradeStyle: 'warm' },
          },
        ],
      },
      {
        music: { present: true, bpm: 120, key: 'C major' },
        voice: { present: true, reliability: 'medium', caveat: 'Run audio_stems first' },
        soundSources: { music: { unconfirmed: true }, summary: 'voice=speech, music=unconfirmed_leaning_stock' },
      },
    )
    assert.match(ctx, /transcoded=true/)
    assert.match(ctx, /pred=ai-video/)
    assert.match(ctx, /in=dissolve/)
    assert.match(ctx, /sameClipAs=#0/)
    assert.match(ctx, /light=front_soft/)
    assert.match(ctx, /grade=warm/)
    assert.match(ctx, /bpm=120/)
    assert.match(ctx, /Run audio_stems first/)
    assert.match(buildAnalyzeUserInput({ videoName: 'demo.mp4', forensics: { summary: { transcoded: true } } }), /确定性取证上下文/)
  })

  it('caps confidence <= 0.7 and marks unconfirmed on transcoded clips without hard evidence (non-mutating)', () => {
    const data = baseAnalyzeData({
      shots: [
        {
          index: 1,
          time_range: '0-2s',
          start_seconds: 0,
          end_seconds: 2,
          description: '街头手持拍摄',
          production_class: 'live-action',
          production_confidence: 0.94,
        },
        {
          index: 2,
          time_range: '2-4s',
          start_seconds: 2,
          end_seconds: 4,
          description: '产品特写',
          production_class: 'ai-video',
          production_confidence: 0.91,
        },
      ],
    })
    const snapshot = JSON.stringify(data)
    const fused = fuseForensicsWithAnalysis(data, {
      container: { forensic_tags: { transcoded: true, aigc_declared: false } },
      cadence: { is24To30Cadence: false },
      shots: [
        { index: 1, start: 0, end: 2, transitionIn: 'cut', spatial: { lightingSetupHint: 'natural_balanced', colorGradeStyle: 'natural' }, prediction: { label: 'live-action', confidence: 0.85, unconfirmed: true } },
        { index: 2, start: 2, end: 4, transitionIn: 'dissolve', sameClipAs: 1, spatial: { lightingSetupHint: 'key_fill', colorGradeStyle: 'warm' }, prediction: { label: 'ai-video', confidence: 0.8, unconfirmed: true } },
      ],
    })
    assert.equal(JSON.stringify(data), snapshot, 'input object must not be mutated')
    assert.equal(fused.forensics_fusion.transcoded, true)
    assert.equal(fused.shots[0].production_confidence <= 0.7, true)
    assert.equal(fused.shots[0].unconfirmed, true)
    assert.match(fused.shots[0].counter_evidence, /平台转码/)
    assert.equal(fused.shots[1].production_confidence <= 0.7, true)
    assert.equal(fused.shots[1].unconfirmed, true)
    assert.equal(fused.shots[1].transition_in, 'dissolve')
    assert.equal(fused.shots[1].same_clip_as, 1)
    assert.equal(fused.shots[1].lighting, 'key_fill')
    assert.equal(fused.shots[1].color_grade, 'warm')
    assert.ok(Array.isArray(fused.uncertainties) && fused.uncertainties.length > 0)
    const md = renderAnalyzeMarkdown(fused)
    assert.match(md, /## 取证融合与不确定项/)
    assert.match(md, /复用镜头=#1/)
    assert.match(md, /平台转码/)
  })

  it('caps single-shot ai-video without hard evidence or concrete artifacts <= 0.7 with counter-evidence', () => {
    const data = baseAnalyzeData({
      shots: [
        { index: 1, time_range: '0-5s', start_seconds: 0, end_seconds: 5, description: '微缩手作厨房定格感画面', production_class: 'ai-video', production_confidence: 0.92 },
      ],
    })
    const fused = fuseForensicsWithAnalysis(data, {
      container: { forensic_tags: { transcoded: false, aigc_declared: false } },
      cadence: { is24To30Cadence: false },
      shots: [{ index: 1, start: 0, end: 5, prediction: { label: 'ai-video', confidence: 0.88, unconfirmed: false } }],
    })
    assert.equal(fused.shots[0].production_confidence, 0.7)
    assert.equal(fused.shots[0].unconfirmed, true)
    assert.match(fused.shots[0].counter_evidence, /单镜头/)

    const withArtifact = baseAnalyzeData({
      shots: [
        { index: 1, time_range: '0-5s', start_seconds: 0, end_seconds: 5, description: '手部出现明显形变与文字乱码', production_class: 'ai-video', production_confidence: 0.89 },
      ],
    })
    const fusedArtifact = fuseForensicsWithAnalysis(withArtifact, {
      container: { forensic_tags: { transcoded: false, aigc_declared: false } },
      cadence: { is24To30Cadence: false },
      shots: [{ index: 1, start: 0, end: 5, prediction: { label: 'ai-video', confidence: 0.88, unconfirmed: false } }],
    })
    assert.equal(fusedArtifact.shots[0].production_confidence, 0.89)
  })

  it('enforces hard evidence precedence and no_visual_model disclaimer/lock', () => {
    const data = baseAnalyzeData({
      shots: [
        { index: 1, time_range: '0-3s', start_seconds: 0, end_seconds: 3, description: '写实街道', production_class: 'live-action', production_confidence: 0.95 },
      ],
    })
    const hardFused = fuseForensicsWithAnalysis(data, {
      container: { forensic_tags: { transcoded: false, aigc_declared: true } },
      cadence: { is24To30Cadence: true },
      shots: [{ index: 1, start: 0, end: 3, prediction: { label: 'ai-video', confidence: 0.86, unconfirmed: false } }],
    })
    assert.equal(hardFused.shots[0].production_confidence <= 0.7, true)
    assert.equal(hardFused.shots[0].unconfirmed, true)
    assert.match(hardFused.shots[0].counter_evidence, /硬证据/)

    const noVisFused = fuseForensicsWithAnalysis(data, {
      container: { forensic_tags: { transcoded: false, aigc_declared: false } },
      cadence: { is24To30Cadence: false },
      shots: [{ index: 1, start: 0, end: 3, prediction: { label: 'cg-3d', confidence: 0.64, unconfirmed: false } }],
    }, { visualReviewMode: 'no_visual_model' })
    assert.equal(noVisFused.forensics_fusion.visual_review_mode, 'no_visual_model')
    assert.equal(noVisFused.shots[0].production_class, 'cg-3d')
    assert.equal(noVisFused.shots[0].unconfirmed, true)
    assert.match(noVisFused.uncertainties[0], /未接入看图模型/)
  })

  it('wires optional forensics and audio_analysis tool params end-to-end through executeVideoAnalyze', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-3c-'))
    const video = tinyMp4(dir)
    const dest = join(dir, 'fused.md')
    const seen = []
    try {
      const tools = {}
      apply({
        tools: { register(tool) { tools[tool.name] = tool } },
        provide() {},
        get(name) {
          if (name !== 'headlessSkill') return undefined
          return {
            async run(req) {
              seen.push(req)
              return { mode: 'live', model: 'gemini-3.8-flash', data: baseAnalyzeData() }
            },
          }
        },
      })
      assert.ok(tools.video_analyze.parameters.properties.forensics)
      assert.ok(tools.video_analyze.parameters.properties.audio_analysis)

      const res = await tools.video_analyze.execute({
        video,
        dest,
        forensics: {
          container: { forensic_tags: { transcoded: true, aigc_declared: false } },
          cadence: { is24To30Cadence: false },
          shots: [{ index: 1, start: 0, end: 2, transitionIn: 'fade', prediction: { label: 'live-action', confidence: 0.72, unconfirmed: true } }],
        },
        audio_analysis: {
          music: { present: true, bpm: 128, key: 'A minor' },
          voice: { present: true, reliability: 'medium', caveat: '混音启发式建议分轨复核' },
          soundSources: { music: { unconfirmed: true }, summary: 'voice=speech, music=unconfirmed' },
        },
      })
      assert.match(seen[0].input, /确定性取证上下文/)
      assert.equal(res.data.forensics_fusion.transcoded, true)
      assert.match(res.data.forensics_fusion.audio_summary, /bpm=128/)
      assert.equal(res.data.shots[0].transition_in, 'fade')
      assert.match(readFileSync(dest, 'utf8'), /取证融合与不确定项/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps executeVideoAnalyze data reference identical without optional inputs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-3c-ref-'))
    const video = tinyMp4(dir)
    const raw = baseAnalyzeData()
    try {
      const res = await executeVideoAnalyze({
        video,
        understand: UNDERSTAND,
        headlessSkill: { async run() { return { mode: 'live', data: raw } } },
      })
      assert.equal(res.data, raw)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('handles negated artifact phrases, disjoint timestamps, audio-only fusion, no_visual_model without predLabel, and hard-evidence non-live overrides', () => {
    // P1-3: negated artifact claims must NOT bypass single-shot AI cap; positive second clause MUST pass
    const negatedZh = fuseForensicsWithAnalysis(
      baseAnalyzeData({
        shots: [{ index: 1, time_range: '0-5s', start_seconds: 0, end_seconds: 5, description: '画面稳定，无形变、无闪烁、无物理错误', production_class: 'ai-video', production_confidence: 0.95 }],
      }),
      { container: { forensic_tags: { transcoded: false, aigc_declared: false } }, cadence: { is24To30Cadence: false }, shots: [] },
    )
    assert.equal(negatedZh.shots[0].production_confidence, 0.7)
    assert.equal(negatedZh.shots[0].unconfirmed, true)

    const negatedEn = fuseForensicsWithAnalysis(
      baseAnalyzeData({
        shots: [{ index: 1, time_range: '0-5s', start_seconds: 0, end_seconds: 5, description: 'clean table', counter_evidence: 'no distortion observed', production_class: 'ai-video', production_confidence: 0.95 }],
      }),
      { container: { forensic_tags: { transcoded: false, aigc_declared: false } }, cadence: { is24To30Cadence: false }, shots: [] },
    )
    assert.equal(negatedEn.shots[0].production_confidence, 0.7)
    assert.equal(negatedEn.shots[0].unconfirmed, true)

    const mixedClause = fuseForensicsWithAnalysis(
      baseAnalyzeData({
        shots: [{ index: 1, time_range: '0-5s', start_seconds: 0, end_seconds: 5, description: '手部无形变但文字乱码明显', production_class: 'ai-video', production_confidence: 0.88 }],
      }),
      { container: { forensic_tags: { transcoded: false, aigc_declared: false } }, cadence: { is24To30Cadence: false }, shots: [] },
    )
    assert.equal(mixedClause.shots[0].production_confidence, 0.88)

    // P1-4: disjoint timestamps must NOT fall back to matching by index or position
    const disjoint = fuseForensicsWithAnalysis(
      baseAnalyzeData({
        shots: [
          { index: 1, time_range: '0-1s', start_seconds: 0, end_seconds: 1, description: '开场' },
          { index: 2, time_range: '1-2s', start_seconds: 1, end_seconds: 2, description: '特写' },
        ],
      }),
      {
        shots: [
          { index: 1, start: 0, end: 1, transitionIn: 'start', spatial: { lightingSetupHint: 'high_key' }, prediction: { label: 'live-action', confidence: 0.8 } },
          { index: 2, start: 5, end: 10, transitionIn: 'dissolve', sameClipAs: 1, spatial: { lightingSetupHint: 'night_ambient' }, prediction: { label: 'ai-video', confidence: 0.8 } },
        ],
      },
    )
    assert.equal(disjoint.shots[0].lighting, 'high_key')
    assert.equal(disjoint.shots[1].lighting, undefined)
    assert.equal(disjoint.shots[1].transition_in, undefined)
    assert.equal(disjoint.shots[1].same_clip_as, undefined)

    // P2-5: audio-only fusion must omit transcoded/aigc_declared/cadence_24_to_30
    const audioOnly = fuseForensicsWithAnalysis(baseAnalyzeData(), undefined, { audioAnalysis: { silent: true } })
    assert.equal('transcoded' in audioOnly.forensics_fusion, false)
    assert.equal('aigc_declared' in audioOnly.forensics_fusion, false)
    assert.equal('cadence_24_to_30' in audioOnly.forensics_fusion, false)
    assert.equal(audioOnly.forensics_fusion.audio_summary, 'silent')
    const audioMd = renderAnalyzeMarkdown(audioOnly)
    assert.doesNotMatch(audioMd, /平台转码/)
    assert.doesNotMatch(audioMd, /AIGC 声明标识/)

    // P2-6a: no_visual_model without predLabel still caps and marks unconfirmed
    const noVisNoPred = fuseForensicsWithAnalysis(
      baseAnalyzeData({
        shots: [{ index: 1, time_range: '0-3s', start_seconds: 0, end_seconds: 3, description: '街景', production_class: 'live-action', production_confidence: 0.96 }],
      }),
      undefined,
      { visualReviewMode: 'no_visual_model' },
    )
    assert.equal(noVisNoPred.shots[0].production_confidence, 0.7)
    assert.equal(noVisNoPred.shots[0].unconfirmed, true)

    // P2-6b: hard-evidence conflict against cg-3d caps confidence and writes counter_evidence
    const hardConflict = fuseForensicsWithAnalysis(
      baseAnalyzeData({
        shots: [{ index: 1, time_range: '0-3s', start_seconds: 0, end_seconds: 3, description: '写实金属质感', production_class: 'cg-3d', production_confidence: 0.95 }],
      }),
      {
        container: { forensic_tags: { transcoded: false, aigc_declared: true } },
        cadence: { is24To30Cadence: false },
        shots: [{ index: 1, start: 0, end: 3, prediction: { label: 'ai-video', confidence: 0.85, unconfirmed: false } }],
      },
    )
    assert.equal(hardConflict.shots[0].production_confidence, 0.7)
    assert.equal(hardConflict.shots[0].unconfirmed, true)
    assert.match(hardConflict.shots[0].counter_evidence, /cg-3d/)
  })
})
