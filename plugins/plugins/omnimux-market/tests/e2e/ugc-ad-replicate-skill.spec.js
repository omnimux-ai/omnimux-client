import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const marketRoot = join(here, '../..')
const pluginsRoot = join(marketRoot, '..')

describe('ugc-ad-replicate native skill & clip-recreate alignment (#551)', () => {
  const skillPath = join(marketRoot, 'catalog/skills/ugc-ad-replicate/SKILL.md')
  const clipRecreatePath = join(pluginsRoot, 'omnimux-clip/skills/clip-recreate/SKILL.md')
  const catalogPath = join(marketRoot, 'catalog/index.json')
  const recsPath = join(marketRoot, 'catalog/skill-recommendations.json')
  const snapshotPath = join(pluginsRoot, 'omnimux/src/client/session-guide/skills/featured-skills.json')

  it('ships non-empty ugc-ad-replicate SKILL.md covering 3-round gates, unified voiceover, routed gen, QC retakes, and Clip assembly', () => {
    const body = readFileSync(skillPath, 'utf8')
    assert.match(body, /^---\s*\n[\s\S]*?\bname:\s*ugc-ad-replicate\b[\s\S]*?\n---/u)
    assert.equal(body.includes('·'), false, 'must not contain middle dot separator')

    for (const token of [
      '第一轮门控',
      '第二轮门控',
      '第三轮执行',
      'video_analyze',
      'video_reverse_prompt',
      'video_process',
      'audio_extract',
      'startSeconds',
      'durationSeconds',
      'omnimux_audio_voices',
      'omnimux_audio_submit',
      'voice_clone',
      'audioTrack',
      'omnimux_speech_to_text',
      'omnimux_image_submit',
      'omnimux_video_submit',
      'minimax-h3-video',
      'assets_create',
      'clip_create',
      'clip_edit',
      'clip_snapshot',
      'clip_diagnostics',
      'clip_export',
      '最多自动重拍 2 次',
      '双帧对照',
    ]) {
      assert.ok(body.includes(token), `ugc-ad-replicate/SKILL.md must include ${token}`)
    }
    assert.equal(body.includes('seed-tts-3.0'), false, 'must not reference uncataloged model ID seed-tts-3.0')
    assert.equal(body.includes('prompt_simple'), false, 'must not instruct nonexistent tool parameter prompt_simple')
  })

  it('aligns clip-recreate SKILL.md with ugc-ad-replicate and excludes dead breakdown tool names', () => {
    const clipDoc = readFileSync(clipRecreatePath, 'utf8')
    assert.ok(clipDoc.includes('ugc-ad-replicate'))
    assert.ok(clipDoc.includes('minimax-h3-video'))
    assert.ok(clipDoc.includes('video_reverse_prompt'))
    assert.ok(clipDoc.includes('omnimux_speech_to_text'))
    assert.equal(/\bvideo_breakdown_analyze\b/.test(clipDoc), false)
    assert.equal(clipDoc.includes('·'), false, 'clip-recreate/SKILL.md must not use middle dot')
  })

  it('registers sk-omx-ugc-ad-replicate cleanly across catalog/index.json, skill-recommendations.json, and featured-skills.json', () => {
    const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
    const recs = JSON.parse(readFileSync(recsPath, 'utf8'))
    const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'))

    const entry = catalog.items.find((item) => item.id === 'sk-omx-ugc-ad-replicate')
    assert.ok(entry, 'catalog/index.json must contain sk-omx-ugc-ad-replicate')
    assert.equal(entry.skill, 'ugc-ad-replicate')
    assert.equal(entry.recommended, true)
    assert.equal(entry.isHot, false)
    assert.equal(entry.isNew, false)
    assert.equal(entry.origin, 'first-party')
    assert.equal(entry.license, 'MIT')
    assert.equal(entry.owner, 'omnimux-market')
    assert.equal(entry.scenario, 'scene-replicate')
    assert.ok(entry.titleZh && entry.titleEn && entry.summaryZh && entry.summaryEn)
    assert.equal([entry.title, entry.summary, entry.titleZh, entry.titleEn, entry.summaryZh, entry.summaryEn].some((v) => v.includes('·')), false)

    assert.ok(recs.featuredSkills.includes('sk-omx-ugc-ad-replicate'))
    const snapEntry = snapshot.skills.find((item) => item.id === 'sk-omx-ugc-ad-replicate')
    assert.ok(snapEntry, 'featured-skills.json must contain sk-omx-ugc-ad-replicate')
    assert.equal(snapEntry.scenario, 'scene-replicate')
  })
})
