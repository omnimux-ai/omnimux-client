import { ClipDomainError } from '../errors.js'
import { assertProjectId } from '../paths.js'
import { aspectRatioOf, finite, items, nativeClipsByTrack, safeText } from '../timeline/nativeProjectFields.js'
import { DURATION_TOLERANCE_SEC, RECIPE_NAME_MAX, RECIPE_SCHEMA, validateRecipe } from './schema.js'
import { RECIPE_TAG } from './store.js'

const MAX_RECIPE_SEGMENTS = 64
const MIN_GAP_WARN_SEC = 0.05
const MIN_SEGMENT_SEC = 0.05

function roundSec(value) {
  return Number(Math.max(0, value).toFixed(3))
}

function clampName(raw, fallback = '导出复刻配方') {
  const cleaned = (safeText(raw, RECIPE_NAME_MAX * 2) || '').replace(/\s+/g, ' ').trim()
  if (!cleaned) return fallback
  let out = ''
  for (const ch of cleaned) {
    if (out.length + ch.length > RECIPE_NAME_MAX) break
    out += ch
  }
  return out.trim() || fallback
}

function normalizeTagList(input, fallback) {
  const list = Array.isArray(input)
    ? input.map((v) => safeText(String(v ?? ''), 64)).filter(Boolean)
    : []
  return list.length > 0 ? [...new Set(list)].slice(0, 16) : fallback
}

function slotKindFor(entry, track, media) {
  if (entry.kind === 'text') return 'text'
  const source = media.get(entry.clip.mediaId)
  if (source?.type === 'audio' || track.type === 'audio') return 'audio'
  if (source?.type === 'image' || track.type === 'image') return 'image'
  if (source?.type === 'video' || track.type === 'video') return 'video'
  return 'media'
}

function defaultFallbackForKind(kind, label) {
  if (kind === 'image') return `使用当前商品的高清主图或细节特写替代「${label}」`
  if (kind === 'video') return `若缺少实拍动态视频，可用商品实拍图或 Ken Burns 镜头图卡替代「${label}」`
  if (kind === 'audio') return `使用匹配当前节奏 BPM 的授权音乐或干净人声配音替换「${label}」`
  if (kind === 'text') return `保持排版位置与字号约束，将「${label}」文案替换为当前商品卖点`
  return `按当前商品真实可用素材替换「${label}」并保留安全区留白`
}

function transitionMapFor(project) {
  const map = new Map()
  const allTransitions = [
    ...items(project?.timeline?.transitions),
    ...items(project?.timeline?.tracks).flatMap((track) => items(track?.transitions)),
  ]
  for (const tr of allTransitions) {
    if (!tr || !tr.clipAId || tr.edge === 'in') continue
    const type = safeText(tr.type, 64) || 'cut'
    const durationSec = finite(tr.duration)
    map.set(tr.clipAId, {
      type,
      ...(durationSec !== undefined && durationSec > 0 ? { durationSec: roundSec(durationSec) } : {}),
    })
  }
  return map
}

function graphicInstancesForSegment(project, clipsByTrack, startSec, endSec) {
  const byId = new Map()
  const instList = items(project?.graphicInstances)
  for (const inst of instList) {
    if (inst?.id) byId.set(inst.id, inst)
  }
  const matched = []
  const seenInst = new Set()
  const pushInstance = (instId, fallbackTemplateId) => {
    if (!instId || seenInst.has(instId)) return
    const inst = byId.get(instId)
    const templateId = safeText(inst?.template?.id ?? inst?.templateId ?? fallbackTemplateId, 128)
    if (!templateId) return
    seenInst.add(instId)
    const params = inst?.values && typeof inst.values === 'object' && !Array.isArray(inst.values)
      ? inst.values
      : undefined
    matched.push({ templateId, ...(params && Object.keys(params).length > 0 ? { params } : {}) })
  }

  // Canonical OpenReel GraphicInstance entries live on project.graphicInstances with startTime/duration and template.id.
  for (const inst of instList) {
    if (!inst?.id) continue
    const iStart = finite(inst.startTime)
    const iDur = finite(inst.duration)
    if (iStart === undefined || iDur === undefined || iDur <= 0) continue
    const iEnd = iStart + iDur
    if (iEnd <= startSec + 1e-4 || iStart >= endSec - 1e-4) continue
    pushInstance(inst.id)
  }

  // Also scan expanded overlay clips (textClips/shapeClips/svgClips) and track clips carrying metadata.graphicInstanceId.
  for (const entries of clipsByTrack.values()) {
    for (const { clip } of entries) {
      const instId = clip?.metadata?.graphicInstanceId
      if (!instId || seenInst.has(instId)) continue
      const cStart = finite(clip.startTime, 0)
      const cDur = finite(clip.duration, 0)
      const cEnd = cStart + cDur
      if (cEnd <= startSec + 1e-4 || cStart >= endSec - 1e-4) continue
      pushInstance(instId, clip?.metadata?.templateId)
    }
  }
  return matched
}

function textCopyForRange(allTextEntries, subtitles, startSec, endSec) {
  const overlappingSubs = subtitles.filter((cue) => {
    const cs = finite(cue?.startTime, 0)
    const ce = finite(cue?.endTime, cs)
    return ce > startSec + 1e-4 && cs < endSec - 1e-4 && safeText(cue?.text, 500)
  })
  const overlappingTextClips = allTextEntries.filter(({ clip }) => {
    const cs = finite(clip?.startTime, 0)
    const ce = cs + finite(clip?.duration, 0)
    return ce > startSec + 1e-4 && cs < endSec - 1e-4 && safeText(clip?.text ?? clip?.name, 500)
  })
  const sampleTexts = [
    ...overlappingTextClips.map(({ clip }) => safeText(clip.text ?? clip.name, 500)),
    ...overlappingSubs.map((cue) => safeText(cue.text, 500)),
  ].filter(Boolean)
  const template = sampleTexts[0] || ''
  const maxChars = template ? Math.max(12, Math.min(200, Math.ceil(template.length * 1.35))) : 36
  return { template, maxChars }
}

function buildVisualBlocks(project, warnings) {
  const clipsByTrack = nativeClipsByTrack(project)
  const primaryTracks = items(project?.timeline?.tracks).filter((t) => t.type === 'video' || t.type === 'image')
  let candidates = []
  for (const track of primaryTracks) {
    for (const entry of clipsByTrack.get(track.id) ?? []) {
      const dur = finite(entry.clip?.duration, 0)
      const start = finite(entry.clip?.startTime, 0)
      if (dur >= MIN_SEGMENT_SEC) candidates.push({ ...entry, track, start, end: start + dur })
    }
  }
  if (candidates.length === 0) {
    for (const track of items(project?.timeline?.tracks)) {
      if (track.type === 'audio') continue
      for (const entry of clipsByTrack.get(track.id) ?? []) {
        const dur = finite(entry.clip?.duration, 0)
        const start = finite(entry.clip?.startTime, 0)
        if (dur >= MIN_SEGMENT_SEC) candidates.push({ ...entry, track, start, end: start + dur })
      }
    }
    if (candidates.length > 0) {
      warnings.push('主视频与图像轨道无可用片段，已从文字或图文轨道抽取分段结构。')
    }
  }
  if (candidates.length === 0) return []

  // Sort chronologically and keep non-overlapping primary span progression.
  candidates.sort((a, b) => a.start - b.start || a.end - b.end || String(a.clip.id).localeCompare(String(b.clip.id)))

  const blocks = []
  let cursor = 0
  let gapCount = 0
  let overlapCount = 0
  for (const item of candidates) {
    if (item.start > cursor + MIN_GAP_WARN_SEC) {
      gapCount += 1
      if (blocks.length > 0) {
        blocks[blocks.length - 1].end = item.start
      } else {
        // Leading gap absorbed into first segment start so segment durations match total timeline span.
        cursor = 0
        blocks.push({ ...item, start: 0, entries: [item] })
        cursor = item.end
        continue
      }
    }
    if (item.start < cursor - 0.05 && item.end <= cursor + MIN_SEGMENT_SEC) {
      // Secondary overlay/parallel clip wholly covered by an earlier active segment.
      overlapCount += 1
      if (blocks.length > 0) blocks[blocks.length - 1].entries.push(item)
      continue
    }
    const segStart = Math.max(cursor, item.start)
    if (item.end - segStart < MIN_SEGMENT_SEC) {
      if (blocks.length > 0) blocks[blocks.length - 1].entries.push(item)
      continue
    }
    blocks.push({ ...item, start: segStart, end: item.end, entries: [item] })
    cursor = item.end
  }
  if (gapCount > 0) {
    warnings.push(`检测到 ${gapCount} 处时间轴间隙（>${MIN_GAP_WARN_SEC}s），已合并到相邻分段时长中。`)
  }
  if (overlapCount > 0) {
    warnings.push(`检测到 ${overlapCount} 个同时间重叠视觉片段，已归并到对应分段槽位中。`)
  }

  // Clamp total segments to schema limit (64) by folding trailing blocks if needed.
  if (blocks.length > MAX_RECIPE_SEGMENTS) {
    warnings.push(`分段数超出上限 ${MAX_RECIPE_SEGMENTS}，已将尾部分段合并以符合配方结构契约。`)
    const head = blocks.slice(0, MAX_RECIPE_SEGMENTS - 1)
    const tail = blocks.slice(MAX_RECIPE_SEGMENTS - 1)
    head.push({
      ...tail[0],
      end: tail[tail.length - 1].end,
      entries: tail.flatMap((b) => b.entries),
    })
    return head
  }
  return blocks
}

function buildChecks(segments, totalDurationSec) {
  const checks = []
  let cursor = 0
  const indices = new Set([0])
  if (segments.length > 2) indices.add(Math.floor(segments.length / 2))
  if (segments.length > 1) indices.add(segments.length - 1)
  segments.forEach((seg, idx) => {
    const mid = roundSec(cursor + seg.durationSec * 0.5)
    if (indices.has(idx) && checks.length < 8) {
      checks.push({
        atSec: Math.min(totalDurationSec, mid),
        expect: idx === 0
          ? `检查开场段落「${seg.role}」画面清晰，字幕或卖点文字不遮挡主体`
          : idx === segments.length - 1
            ? `检查收尾段落「${seg.role}」行动号召或优惠信息完整可见且不与主体重叠`
            : `检查中段「${seg.role}」镜头切换与字幕安全区对齐`,
      })
    }
    cursor += seg.durationSec
  })
  if (checks.length === 0) {
    checks.push({ atSec: roundSec(Math.min(totalDurationSec, 0.5)), expect: '检查画面构图与字幕安全区无遮挡' })
  }
  return checks
}

/**
 * Extract a validated `omnimux.replication-recipe/v0.1` recipe from an OpenReel project/envelope.
 * Pure domain transformation: fails explicitly on empty timelines without fabricating fake URLs/media.
 *
 * @param {object} envelopeOrProject
 * @param {{
 *   projectId?: string,
 *   name?: string,
 *   summary?: string,
 *   categories?: string[],
 *   platforms?: string[],
 *   knownTemplateIds?: Iterable<string>,
 * }} [options]
 */
export function extractRecipeFromProject(envelopeOrProject, options = {}) {
  const project = envelopeOrProject?.project ?? envelopeOrProject
  const projectId = options.projectId ?? envelopeOrProject?.projectId ?? envelopeOrProject?.id
  if (!project || typeof project !== 'object' || !project.timeline || !project.settings) {
    throw new ClipDomainError('recipe-extract-empty', 'The project is missing timeline data.')
  }

  const warnings = []
  const tracks = items(project.timeline.tracks)
  const clipsByTrack = nativeClipsByTrack(project)
  const media = new Map(items(project.mediaLibrary?.items).map((item) => [item.id, item]))
  const totalClipCount = tracks.reduce((sum, track) => sum + (clipsByTrack.get(track.id)?.length ?? 0), 0)
  const rawDuration = finite(project.timeline.duration, 0)
  if (totalClipCount === 0 || rawDuration <= 0) {
    throw new ClipDomainError('recipe-extract-empty', 'The project timeline has no clips to export as a recipe.')
  }

  const blocks = buildVisualBlocks(project, warnings)
  if (blocks.length === 0) {
    throw new ClipDomainError('recipe-extract-empty', 'The project timeline has no usable visual or text clips to extract segments.')
  }

  const subtitles = items(project.timeline.subtitles)
  const markers = items(project.timeline.markers)
  const transitions = transitionMapFor(project)

  const allTextEntries = []
  const audioClips = []
  for (const track of tracks) {
    for (const entry of clipsByTrack.get(track.id) ?? []) {
      if (entry.kind === 'text') allTextEntries.push(entry)
      if (track.type === 'audio' || media.get(entry.clip?.mediaId)?.type === 'audio') {
        audioClips.push(entry.clip)
      }
    }
  }

  const slotList = []
  const slotKeyToId = new Map()
  const ensureSlot = (entry, track, fallbackRole) => {
    const kind = slotKindFor(entry, track, media)
    const label = clampName(entry.clip?.name ?? media.get(entry.clip?.mediaId)?.name ?? fallbackRole, kind)
    const key = `${kind}:${entry.clip?.mediaId || entry.clip?.id || fallbackRole}`
    if (slotKeyToId.has(key)) return slotKeyToId.get(key)
    const id = `slot_${slotList.length + 1}_${kind}`
    slotKeyToId.set(key, id)
    slotList.push({
      id,
      kind,
      required: kind !== 'audio',
      from: [kind === 'audio' ? 'media-library' : 'product'],
      fallback: defaultFallbackForKind(kind, label),
    })
    return id
  }

  const segmentRoles = ['开场钩子', '痛点铺垫', '产品揭示', '细节展示', '核心卖点', '优惠收尾']
  const segments = blocks.map((block, index) => {
    const startSec = roundSec(block.start)
    const endSec = roundSec(block.end)
    const durationSec = roundSec(Math.max(MIN_SEGMENT_SEC, endSec - startSec))
    const nearMarker = markers.find((m) => {
      const mt = finite(m?.time, finite(m?.timeSec, -1))
      return mt >= startSec - 0.3 && mt <= endSec - 0.1
    })
    const role = clampName(
      nearMarker?.label ?? block.clip?.name ?? (index === 0 ? segmentRoles[0] : index === blocks.length - 1 ? segmentRoles[segmentRoles.length - 1] : `片段_${index + 1}`),
      `片段_${index + 1}`,
    )
    const slotIds = []
    for (const entry of block.entries) {
      slotIds.push(ensureSlot(entry, entry.track ?? block.track, role))
    }
    const copy = textCopyForRange(allTextEntries, subtitles, startSec, endSec)
    const graphics = graphicInstancesForSegment(project, clipsByTrack, startSec, endSec)
    const lastClipId = block.entries[block.entries.length - 1]?.clip?.id ?? block.clip?.id
    const tr = transitions.get(lastClipId) ?? { type: 'cut' }
    return {
      id: `seg_${index + 1}`,
      role,
      durationSec,
      ...(nearMarker?.label ? { beatAnchor: clampName(nearMarker.label, `beat_${index + 1}`) } : {}),
      shot: { kind: slotKindFor(block, block.track, media) },
      copy,
      graphics,
      transitionOut: tr,
      slots: [...new Set(slotIds)],
    }
  })

  for (const ac of audioClips) {
    ensureSlot({ clip: ac, kind: 'media' }, { type: 'audio' }, ac.name || '背景音轨')
  }
  if (slotList.length === 0) {
    slotList.push({
      id: 'slot_1_media',
      kind: 'media',
      required: true,
      from: ['product'],
      fallback: defaultFallbackForKind('media', '主素材'),
    })
  }

  const segTotalSec = roundSec(segments.reduce((s, seg) => s + seg.durationSec, 0))
  const minDur = roundSec(Math.max(0.5, segTotalSec - Math.min(2, segTotalSec * 0.15)))
  const maxDur = roundSec(Math.max(segTotalSec + 0.5, segTotalSec * 1.15))

  const readDucking = (clip) => {
    const cfg = clip?.metadata?.liveDucking ?? clip?.metadata?.audioDucking
    return cfg && typeof cfg.enabled === 'boolean' ? cfg : undefined
  }
  const duckConfig = audioClips.map(readDucking).find((cfg) => cfg?.enabled === true)
    ?? audioClips.map(readDucking).find(Boolean)
  const firstSubStyle = subtitles.find((s) => s?.style)?.style || allTextEntries.find((e) => e.clip?.style)?.clip?.style
  const captionStyle = safeText(
    firstSubStyle?.animationStyle || firstSubStyle?.position || (subtitles.length > 0 ? 'segment-bottom' : 'clean-title'),
    64,
  ) || 'clean-title'

  const aspect = aspectRatioOf(project.settings)
  const name = clampName(options.name ?? project.name, '时间轴复刻配方')
  const categories = normalizeTagList(options.categories, ['电商短视频'])
  const platforms = normalizeTagList(options.platforms, ['tiktok'])
  const summaryText = safeText(options.summary, 2000)
    || `从剪辑工程「${name}」反向抽取：${aspect}，约 ${segTotalSec} 秒，共 ${segments.length} 个节奏分段与 ${slotList.length} 个可替换槽位。`

  const recipe = {
    schema: RECIPE_SCHEMA,
    name,
    summary: summaryText,
    source: {
      kind: 'clip-project',
      rights: 'user-owned',
      ...(safeText(projectId, 128) ? { projectId: safeText(projectId, 128) } : {}),
    },
    scope: {
      categories,
      platforms,
      aspect,
      durationSec: { min: minDur, max: maxDur },
    },
    audio: {
      ...(audioClips.length > 0 ? { music: { mood: 'rhythm' } } : {}),
      ducking: duckConfig
        ? { enabled: duckConfig.enabled, ...(finite(duckConfig.amountDb) !== undefined ? { amountDb: duckConfig.amountDb } : {}) }
        : { enabled: audioClips.length > 1, ...(audioClips.length > 1 ? { amountDb: 6 } : {}) },
    },
    captions: {
      style: captionStyle,
      maxCharsPerLine: subtitles.length > 0 ? 28 : 20,
    },
    slots: slotList,
    segments,
    keep: [
      `保持 ${aspect} 画幅与 ${segments.length} 段叙事节奏`,
      '确保字幕和卖点文案位于安全区内且不遮挡商品主体',
    ],
    checks: buildChecks(segments, segTotalSec),
  }

  const checked = validateRecipe(recipe, options.knownTemplateIds ? { knownTemplateIds: options.knownTemplateIds } : {})
  if (!checked.ok) {
    throw new ClipDomainError('recipe-invalid', `Extracted recipe failed validation: ${checked.errors.slice(0, 5).join('; ')}`, {
      errors: checked.errors,
      warnings: [...warnings, ...checked.warnings],
    })
  }

  const combinedWarnings = [...new Set([...warnings, ...checked.warnings])]
  return {
    recipe: checked.recipe,
    warnings: combinedWarnings,
    stats: {
      segmentCount: segments.length,
      slotCount: slotList.length,
      checkCount: recipe.checks.length,
      durationSec: checked.totalDurationSec,
      aspect,
      hasAudio: audioClips.length > 0,
      hasCaptions: subtitles.length > 0 || allTextEntries.length > 0,
      tags: [RECIPE_TAG],
    },
  }
}

/**
 * Shared domain entry behind HTTP `POST /projects/:id/export-recipe` and Agent tool `clip_recipe_export`.
 */
export async function runRecipeExportFromProject({ store, recipeStore, getKnownTemplateIds }, input = {}) {
  const projectId = assertProjectId(input.projectId)
  const envelope = store.load(projectId)
  const knownTemplateIds = getKnownTemplateIds ? await getKnownTemplateIds() : undefined
  const extracted = extractRecipeFromProject(envelope, {
    projectId,
    name: input.name,
    summary: input.summary,
    categories: input.categories,
    platforms: input.platforms,
    knownTemplateIds,
  })

  if (input.dryRun === true) {
    return {
      dryRun: true,
      projectId,
      projectRevision: envelope.revision,
      recipe: extracted.recipe,
      stats: extracted.stats,
      warnings: extracted.warnings,
    }
  }

  const saved = await recipeStore.save({
    recipe: extracted.recipe,
    assetId: input.assetId,
    expectedEtag: input.expectedEtag,
    validateOnly: input.validateOnly === true,
  })

  return {
    ...saved,
    projectId,
    projectRevision: envelope.revision,
    stats: extracted.stats,
    warnings: [...new Set([...extracted.warnings, ...(saved.warnings ?? [])])],
  }
}
