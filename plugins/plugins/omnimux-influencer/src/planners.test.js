import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { describe, it } from 'node:test'
import { loadBundledInfluencerSkills } from './skills-registry.js'
import {
  guardInfluencerMotionPrompt,
  planMotionPrompt,
  planRecreatePipeline,
  validateRecreatePromptGate,
} from './planners.js'

describe('omnimux-influencer bundled skills & planners', () => {
  it('loads all 6 SKILL.md entries with disable-model-invocation: true (0 global token cost)', () => {
    const skills = loadBundledInfluencerSkills()
    assert.equal(skills.length, 6)
    for (const s of skills) {
      assert.equal(s.invocation.modelInvocable, false, `${s.name} must set disable-model-invocation: true`)
      assert.ok(s.content.length > 50)
    }
  })

  it('rejects forbidden video/caption phrases in recreate prompt gate and appends clean-frame clause', () => {
    const badVideo = validateRecreatePromptGate('Copy @image 1 from the original clip moving left', { imageCount: 1 })
    assert.equal(badVideo.valid, false)
    assert.match(badVideo.reasons.join(' '), /video\/footage/)

    const badMention = validateRecreatePromptGate('@image 3 enters frame smoothly', { imageCount: 2 })
    assert.equal(badMention.valid, false)

    const badCaption = validateRecreatePromptGate('Make @image 1 dance and add captions on screen', { imageCount: 1 })
    assert.equal(badCaption.valid, false)

    const good = validateRecreatePromptGate('@图 1 smoothly walks across neon plaza in warm evening light', { imageCount: 1 })
    assert.equal(good.valid, true)
    assert.match(good.prompt, /Clean borderless full-frame cinematography/)
  })

  it('omits minimal reasoning when headlessSkill receives multimodal references and serializes input as string', async () => {
    const calls = []
    const res = await planMotionPrompt({
      getService: (name) => name === 'headlessSkill' ? {
        run: async (args) => {
          calls.push(args)
          return { data: { prompt: 'Dynamic whip pan around @image 1 under studio rim light.' }, model: 'gemini-3.8-flash' }
        },
      } : undefined,
      model: 'gemini-3.8-flash',
      mode: 'motion',
      action: 'reverse',
      videoRef: '/tmp/sample.mp4',
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].skillName, 'influencer-motion-reverse')
    assert.equal(typeof calls[0].input, 'string')
    assert.ok(calls[0].input.trim().length > 0)
    assert.equal('group' in calls[0], false)
    assert.equal('reasoning' in calls[0], false, 'reasoning must not be set when references are attached')
    assert.match(res.prompt, /Dynamic whip pan/)
    assert.doesNotThrow(() => guardInfluencerMotionPrompt(res.prompt))
  })

  it('passes valid reasoning "minimal" for text-only planMotionPrompt without references', async () => {
    const calls = []
    const res = await planMotionPrompt({
      getService: (name) => name === 'headlessSkill' ? {
        run: async (args) => {
          calls.push(args)
          return { data: { prompt: 'Subject glides effortlessly across neon crosswalk.' }, model: 'gemini-3.8-flash' }
        },
      } : undefined,
      model: 'gemini-3.8-flash',
      mode: 'motion',
      action: 'rewrite',
      userPrompt: 'walk fast in neon crosswalk',
    })
    assert.equal(calls.length, 1)
    assert.equal(typeof calls[0].input, 'string')
    assert.ok(calls[0].input.trim().length > 0)
    assert.equal(calls[0].reasoning, 'minimal')
    assert.equal('group' in calls[0], false)
    assert.match(res.prompt, /neon crosswalk/)
  })

  it('executes 3-stage recreate pipeline, redraws slot, repairs failed gate, and respects abort', async () => {
    const dir = mkdtempSync(`${tmpdir()}/inf-planners-`)
    const events = []
    const runCalls = []
    let composeCount = 0
    try {
      const getService = (name) => {
        if (name === 'hubEvents') return { emit: (e) => events.push(e) }
        if (name === 'imageGenerate') {
          return {
            execute: async ({ dest }) => ({ mode: 'live', dest }),
          }
        }
        if (name === 'headlessSkill') {
          return {
            run: async (req) => {
              runCalls.push(req)
              assert.equal(typeof req.input, 'string', `input for ${req.skillName} must be non-empty string`)
              assert.ok(req.input.trim().length > 0)
              assert.ok(req.reasoning === undefined || req.reasoning === 'inherit' || req.reasoning === 'minimal')
              assert.equal('group' in req, false)
              const { skillName } = req
              if (skillName === 'influencer-recreate-analysis') {
                return {
                  model: 'gemini-3.8-flash',
                  data: {
                    environment: 'Neon plaza',
                    lighting: 'Wet cyberpunk reflections',
                    cameraPlan: 'Low-angle dolly forward',
                    choreography: 'Character turns toward lens',
                    redrawSlots: [{ slotIndex: 1, imagePrompt: 'Portrait in neon rain', reason: 'pose alignment' }],
                  },
                }
              }
              if (skillName === 'influencer-recreate-compose') {
                composeCount += 1
                if (composeCount === 1) {
                  return { data: { prompt: 'Match the reference video exactly for @image 1' } }
                }
                return { data: { prompt: '@image 1 turns smoothly under wet neon reflections in clean borderless full-frame composition.' } }
              }
              throw new Error(`Unexpected skill ${skillName}`)
            },
          }
        }
        return undefined
      }

      const out = await planRecreatePipeline({
        getService,
        emitter: getService('hubEvents'),
        model: 'gemini-3.8-flash',
        imageModel: 'gpt-image-2.5',
        videoRef: '/tmp/clip.mp4',
        characterImages: ['/tmp/cast1.png'],
        outputDir: dir,
      })

      assert.equal(composeCount, 2, 'must retry once when first compose violated prompt gate')
      assert.equal(runCalls.length, 3)
      assert.equal(out.redrawOutputs.length, 1)
      assert.match(out.prompt, /@image 1/)
      assert.deepEqual(
        events.map((e) => e.payload.stage),
        ['analyzing', 'redrawing', 'composing', 'ready'],
      )

      const ctrl = new AbortController()
      ctrl.abort()
      await assert.rejects(
        () => planRecreatePipeline({ getService, characterImages: ['/tmp/cast1.png'], signal: ctrl.signal }),
        { code: 'cancelled' },
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('passes all 10 character images through recreate pipeline under max=10 contract without slicing to 4 and rejects 11 images', async () => {
    const dir = mkdtempSync(`${tmpdir()}/inf-planners-10-`)
    const imageExecs = []
    let capturedAnalysisRefs = []
    let capturedComposeCast = []
    try {
      const getService = (name) => {
        if (name === 'imageGenerate') {
          return {
            execute: async (req) => {
              imageExecs.push(req)
              return { mode: 'live', dest: req.dest }
            },
          }
        }
        if (name === 'headlessSkill') {
          return {
            run: async (req) => {
              if (req.skillName === 'influencer-recreate-analysis') {
                capturedAnalysisRefs = req.references
                return {
                  data: {
                    environment: 'Studio',
                    lighting: 'Softbox',
                    cameraPlan: 'Static',
                    choreography: 'All ten cast members pose',
                    redrawSlots: [{ slotIndex: 10, imagePrompt: 'Cast 10 close portrait' }],
                  },
                }
              }
              capturedComposeCast = JSON.parse(req.input).castLabels || []
              return {
                data: {
                  prompt: '@image 10 leads cleanly in clean borderless full-frame shot',
                },
              }
            },
          }
        }
        return undefined
      }

      const tenChars = Array.from({ length: 10 }, (_, i) => `/tmp/cast-${i + 1}.png`)
      const tenContract = {
        image: { supported: true, max: 10, allowedMimes: ['image/png'], maxSizeMb: 20 },
        video: { supported: true, max: 1, allowedMimes: ['video/mp4'], maxSizeMb: 50 },
      }

      const res = await planRecreatePipeline({
        getService,
        model: 'gemini-3.8-flash',
        imageModel: 'gpt-image-2.5',
        imageOperations: ['text_to_image', 'multi_reference'],
        videoRef: '/tmp/ref.mp4',
        characterImages: tenChars,
        outputDir: dir,
        mediaContract: tenContract,
      })

      assert.equal(capturedAnalysisRefs.filter((r) => r.type === 'image').length, 10)
      assert.equal(capturedComposeCast.length, 10)
      assert.equal(res.redrawnImages.length, 10)
      assert.equal(imageExecs[0].operation, 'multi_reference')

      const elevenChars = [...tenChars, '/tmp/cast-11.png']
      await assert.rejects(
        () => planRecreatePipeline({
          getService,
          characterImages: elevenChars,
          outputDir: dir,
          mediaContract: tenContract,
        }),
        { code: 'invalid-input', status: 400 },
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
