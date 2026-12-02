import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { clampMotionParams } from '../domain/model-eligibility.js'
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

export function useMotion({ motionRole, visualStyles = [], motionPresets = [] }) {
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

  const constraints = motionRole?.constraints || {}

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
    if (!url) return
    const cap = mode === 'recreate' ? 4 : Math.max(1, constraints.maxReferenceImages || 10)
    setDrafts((prev) => {
      const list = prev[mode].characterUrls
      if (list.includes(url)) return prev
      const nextList = [...list, url].slice(0, cap)
      return { ...prev, [mode]: { ...prev[mode], characterUrls: nextList } }
    })
  }, [mode, constraints.maxReferenceImages])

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

  return {
    mode,
    setMode,
    draft: current,
    effectiveParams: clamped.params,
    constraints,
    updateCurrent,
    applyModeDraft,
    addCharacterUrl,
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
