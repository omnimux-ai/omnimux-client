import { useCallback, useMemo, useState } from 'react'
import { isAnimalTier, normalizeSelection, validateSelection } from '../domain/taxonomy.js'
import { randomizeSelection } from '../domain/randomize.js'

export function useBuilder({ taxonomy, initialTier = 'normal' }) {
  const [tier, setTierState] = useState(initialTier)
  const [selection, setSelection] = useState({})
  const [lockedCategories, setLockedCategories] = useState([])
  const [brief, setBrief] = useState('')
  const [referenceImage, setReferenceImage] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [lastSubmittedKey, setLastSubmittedKey] = useState('')

  const normalizedSelection = useMemo(
    () => normalizeSelection(taxonomy, tier, selection),
    [taxonomy, tier, selection],
  )

  const validation = useMemo(
    () => validateSelection(taxonomy, tier, normalizedSelection),
    [taxonomy, tier, normalizedSelection],
  )

  const setTier = useCallback((nextTier) => {
    setTierState(nextTier)
    setSelection((prev) => normalizeSelection(taxonomy, nextTier, prev))
    setLockedCategories((prev) => prev.filter((id) => (
      isAnimalTier(nextTier)
        ? ['animal_breed', 'coat_color', 'coat_pattern'].includes(id)
        : !['animal_breed', 'coat_color', 'coat_pattern'].includes(id)
    )))
  }, [taxonomy])

  const toggleOption = useCallback((category, optionId) => {
    const catId = category.id
    const max = Number.isInteger(category.max) && category.max > 0 ? category.max : 1
    setSelection((prev) => {
      const current = Array.isArray(prev[catId]) ? prev[catId] : []
      let nextList
      if (current.includes(optionId)) {
        nextList = current.filter((id) => id !== optionId)
      } else if (max === 1) {
        nextList = [optionId]
      } else {
        nextList = [...current, optionId].slice(-max)
      }
      const draft = { ...prev }
      if (nextList.length > 0) draft[catId] = nextList
      else delete draft[catId]
      return normalizeSelection(taxonomy, tier, draft)
    })
  }, [taxonomy, tier])

  const toggleLock = useCallback((categoryId) => {
    setLockedCategories((prev) => (
      prev.includes(categoryId) ? prev.filter((id) => id !== categoryId) : [...prev, categoryId]
    ))
  }, [])

  const randomize = useCallback(() => {
    setSelection((prev) => randomizeSelection(taxonomy, tier, lockedCategories, prev))
  }, [taxonomy, tier, lockedCategories])

  const resetTraits = useCallback(() => {
    setSelection({})
    setLockedCategories([])
    setBrief('')
  }, [])

  const applyPreset = useCallback((preset) => {
    const nextTier = preset?.tier || 'normal'
    setTierState(nextTier)
    setSelection(normalizeSelection(taxonomy, nextTier, preset?.selection || {}))
    setBrief(preset?.brief || '')
    setReferenceImage('')
  }, [taxonomy])

  const selectedLabels = useMemo(() => {
    const labels = []
    for (const cat of taxonomy?.categories || []) {
      const ids = normalizedSelection[cat.id]
      if (!Array.isArray(ids) || !ids.length) continue
      for (const id of ids) {
        if (id === 'acc_none' || id === 'fh_none') continue
        const opt = (cat.options || []).find((o) => o.id === id)
        if (opt?.label_en) {
          const labelKey = cat.id === 'skin_tone' && (opt.label_en === 'Fair' || opt.label_en === 'Light')
            ? `${opt.label_en} skin`
            : opt.label_en
          labels.push({ categoryId: cat.id, optionId: id, labelEn: labelKey })
        }
      }
    }
    return labels
  }, [taxonomy, normalizedSelection])

  const lookFingerprint = useMemo(
    () => JSON.stringify({ tier, selection: normalizedSelection, brief, referenceImage }),
    [tier, normalizedSelection, brief, referenceImage],
  )

  const markSubmitted = useCallback(() => {
    setLastSubmittedKey(lookFingerprint)
  }, [lookFingerprint])

  return {
    tier,
    setTier,
    selection: normalizedSelection,
    lockedCategories,
    toggleLock,
    toggleOption,
    brief,
    setBrief,
    referenceImage,
    setReferenceImage,
    expanded,
    setExpanded,
    validation,
    selectedLabels,
    randomize,
    resetTraits,
    applyPreset,
    lookDirty: Boolean(lastSubmittedKey && lastSubmittedKey !== lookFingerprint),
    markSubmitted,
  }
}
