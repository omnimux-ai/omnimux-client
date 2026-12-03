import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { clampMotionParams } from '../domain/model-eligibility.js'
import { resolveSurfaceMediaContracts, validateMediaSelection } from '../domain/media-contract.js'
import { insertMentionToken, normalizeMentions } from '../domain/mention.js'

function createModeDraft(mode) {
  return {
    characterUrls: [],
    videoUrl: '',
    prompt: '',
    styleId: '',
    onlyText: false,
    aspectRatio: '9:16',
    durationSec: 5,
    resolution: '720p',
    sound: mode !== 'replace',
    selectedTemplateId: '',
  }
}

export function useMotion({ motionRole, roles, mediaContracts, assetMetaByUrl = {}, visualStyles = [], motionPresets = [] }) {
  const [mode, setMode] = useState('motion')
  const [drafts, setDrafts] = useState(() => ({
    motion: createModeDraft('motion'),
    replace: createModeDraft('replace'),
    recreate: createModeDraft('recreate'),
  }))
  const [recreateStage, setRecreateStage] = useState('idle') // idle | analyzing | redrawing | composing | ready
  const [activeRunId, setActiveRunId] = useState('')
  const recreateAbortRef = useRef(null)

  const current = drafts[mode]

  const updateCurrent = useCallback((patch) => {
    setDrafts((prev) => ({
      ...prev,
      [mode]: { ...prev[mode], ...patch },
    }))
  }, [mode])

  const applyModeDraft = useCallback((targetMode, patch) => {
    const safeMode = ['motion', 'replace', 'recreate'].includes(targetMode) ? targetMode : 'motion'
    setMode(safeMode)
    setDrafts((prev) => ({
      ...prev,
      [safeMode]: { ...prev[safeMode], ...patch },
    }))
  }, [])

  const activeMotionRole = roles?.motionVideo || motionRole
  const constraints = activeMotionRole?.constraints || {}

  const surfaceContract = useMemo(() => {
    const allContracts = mediaContracts || resolveSurfaceMediaContracts(
      roles || (activeMotionRole ? { motionVideo: activeMotionRole } : {}),
    )
    if (mode === 'recreate') {
      return current.onlyText ? allContracts.recreateOnlyText : allContracts.recreate
    }
    if (mode === 'replace') return allContracts.replace
    return allContracts.motion
  }, [mediaContracts, roles, activeMotionRole, mode, current.onlyText])

  const clamped = useMemo(
    () => clampMotionParams(
      {
        aspectRatio: current.aspectRatio,
        durationSec: current.durationSec,
        resolution: current.resolution,
        sound: current.sound,
      },
      constraints,
    ),
    [current.aspectRatio, current.durationSec, current.resolution, current.sound, constraints],
  )

  useEffect(() => {
    if (clamped.adjustments.length > 0) {
      updateCurrent(clamped.params)
    }
  }, [clamped, updateCurrent])

  const addCharacterUrl = useCallback((url) => {
    if (!url) return { added: false, code: 'invalid-input', params: {} }
    if (!surfaceContract?.image?.supported) {
      return { added: false, code: 'image-ref-unsupported', params: {} }
    }
    const currentList = drafts[mode]?.characterUrls || []
    if (currentList.includes(url)) {
      return { added: true, duplicate: true }
    }
    const cap = surfaceContract.image.max
    if (cap != null && currentList.length >= cap) {
      return { added: false, code: 'image-count-exceeded', params: { count: currentList.length, max: cap } }
    }
    setDrafts((prev) => {
      const list = prev[mode].characterUrls
      if (list.includes(url)) return prev
      if (cap != null && list.length >= cap) return prev
      return { ...prev, [mode]: { ...prev[mode], characterUrls: [...list, url] } }
    })
    return { added: true, duplicate: false }
  }, [drafts, mode, surfaceContract])

  const addCharacterUrls = useCallback((urls = []) => {
    const inputList = Array.isArray(urls) ? urls.filter(Boolean) : [urls].filter(Boolean)
    if (!inputList.length) {
      return {
        addedUrls: [],
        duplicateCount: 0,
        skippedCapCount: 0,
        errorResult: { added: false, code: 'invalid-input', params: {} },
      }
    }
    if (!surfaceContract?.image?.supported) {
      return {
        addedUrls: [],
        duplicateCount: 0,
        skippedCapCount: 0,
        errorResult: { added: false, code: 'image-ref-unsupported', params: {} },
      }
    }
    const existing = drafts[mode]?.characterUrls || []
    const cap = surfaceContract.image.max
    const seen = new Set(existing)
    const addedUrls = []
    let duplicateCount = 0
    let skippedCapCount = 0
    for (const url of inputList) {
      if (seen.has(url)) {
        duplicateCount += 1
        continue
      }
      if (cap != null && existing.length + addedUrls.length >= cap) {
        skippedCapCount += 1
        continue
      }
      seen.add(url)
      addedUrls.push(url)
    }
    if (addedUrls.length > 0) {
      setDrafts((prev) => {
        const currentList = prev[mode].characterUrls
        const prevSeen = new Set(currentList)
        const merged = [...currentList]
        for (const url of addedUrls) {
          if (prevSeen.has(url)) continue
          if (cap != null && merged.length >= cap) break
          prevSeen.add(url)
          merged.push(url)
        }
        if (merged.length === currentList.length) return prev
        return { ...prev, [mode]: { ...prev[mode], characterUrls: merged } }
      })
    }
    const errorResult = addedUrls.length === 0 && skippedCapCount > 0 && cap != null
      ? { added: false, code: 'image-count-exceeded', params: { count: existing.length + skippedCapCount, max: cap } }
      : null
    return { addedUrls, duplicateCount, skippedCapCount, errorResult }
  }, [drafts, mode, surfaceContract])

  const removeCharacterAt = useCallback((idx) => {
    setDrafts((prev) => {
      const next = prev[mode].characterUrls.filter((_, i) => i !== idx)
      return { ...prev, [mode]: { ...prev[mode], characterUrls: next } }
    })
  }, [mode])

  const applyMotionPreset = useCallback((preset) => {
    if (!preset) return
    const targetMode = preset.mode === 'replace' ? 'replace' : 'motion'
    setMode(targetMode)
    setDrafts((prev) => ({
      ...prev,
      [targetMode]: {
        ...prev[targetMode],
        videoUrl: preset.videoUrl || preset.thumbPath || prev[targetMode].videoUrl,
        prompt: preset.prompt || prev[targetMode].prompt,
        selectedTemplateId: preset.id || '',
      },
    }))
  }, [])

  const applyRecreatePreset = useCallback((preset) => {
    setMode('recreate')
    setDrafts((prev) => ({
      ...prev,
      recreate: {
        ...prev.recreate,
        videoUrl: preset?.videoUrl || '',
        prompt: preset?.prompt || prev.recreate.prompt,
        selectedTemplateId: preset?.id || '',
      },
    }))
  }, [])

  const selectedStyle = useMemo(
    () => visualStyles.find((s) => s.id === current.styleId) || null,
    [visualStyles, current.styleId],
  )

  const insertMention = useCallback((index, cursorPos, locale = 'zh') => {
    const res = insertMentionToken(current.prompt, cursorPos, index, locale)
    updateCurrent({ prompt: res.text })
    return res.cursorPos
  }, [current.prompt, updateCurrent])

  const mentionValidation = useMemo(
    () => normalizeMentions(current.prompt, Math.max(1, current.characterUrls.length)),
    [current.prompt, current.characterUrls.length],
  )

  const mediaValidation = useMemo(
    () => validateMediaSelection(
      {
        images: current.characterUrls,
        video: current.videoUrl,
        metaByUrl: assetMetaByUrl,
      },
      surfaceContract,
    ),
    [current.characterUrls, current.videoUrl, assetMetaByUrl, surfaceContract],
  )

  return {
    mode,
    setMode,
    draft: current,
    effectiveParams: clamped.params,
    constraints,
    surfaceContract,
    mediaValidation,
    updateCurrent,
    applyModeDraft,
    addCharacterUrl,
    addCharacterUrls,
    removeCharacterAt,
    applyMotionPreset,
    applyRecreatePreset,
    selectedStyle,
    allStyles: visualStyles,
    motionPresets,
    insertMention,
    mentionValidation,
    recreateStage,
    setRecreateStage,
    activeRunId,
    setActiveRunId,
    recreateAbortRef,
  }
}
