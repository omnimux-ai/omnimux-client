import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, IconButton, Tabs } from 'dsh-ui-kit'
import { api, normalizeApiErrorMessage } from './api.js'
import { injectInfluencerStyles } from './styles.js'
import { useBuilder } from './hooks/useBuilder.js'
import { useMotion } from './hooks/useMotion.js'
import { BuilderPanel } from './components/BuilderPanel.jsx'
import { MotionPanel } from './components/MotionPanel.jsx'
import { ExplorePanel } from './components/ExplorePanel.jsx'
import { HistoryPanel } from './components/HistoryPanel.jsx'
import { ModelConfigPanel } from './components/ModelConfigPanel.jsx'
import {
  DeleteConfirmDialog,
  FullscreenPreviewDialog,
  HistoryPreviewDialog,
  MotionPresetDialog,
  MotionStyleDialog,
  MultiViewDialog,
  PresetPreviewDialog,
  ReferencePickerModal,
} from './components/Dialogs.jsx'
import { isTerminalStatus, parseTaskMeta, partitionTasks } from './domain/history-helpers.js'
import {
  formatContractErrorMessage,
  resolveSurfaceMediaContracts,
  validateMediaAsset,
  validateMediaSelection,
} from './domain/media-contract.js'
import { IconAlert, IconClose } from './icons.jsx'

const EMPTY_TAXONOMY = { tier_group: { options: [] }, categories: [], prompt_map: {} }

function formatT(t, key, vars = {}) {
  let out = String(t(key) || key)
  for (const [k, v] of Object.entries(vars)) {
    out = out.replaceAll(`{{${k}}}`, String(v))
  }
  return out
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error || new Error('File read failed'))
    reader.readAsDataURL(file)
  })
}

export function formatTaskError(t, err, fallbackKey = 'Request failed') {
  if (!err || err?.code === 'cancelled' || err?.handledByGate === true) return ''
  const normalized = normalizeApiErrorMessage(err?.code, err?.message)
  if (normalized === 'Please sign in to OmniMux and try again.' || normalized === 'Insufficient user quota') {
    return t(normalized)
  }
  return normalized || t(fallbackKey)
}

export function InfluencerStage({ t, store, visible = true }) {
  useEffect(() => {
    injectInfluencerStyles()
  }, [])

  useEffect(() => {
    const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (!wb || typeof wb.attachStore !== 'function' || !store) return undefined
    wb.attachStore(store)
    return () => {
      wb.detachStore?.(store)
    }
  }, [store])

  const [surface, setSurface] = useState('design') // design | motion
  const [rightTab, setRightTab] = useState('explore') // explore | history | models
  const [mobilePane, setMobilePane] = useState('sidebar') // sidebar | main
  const [overview, setOverview] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busySheet, setBusySheet] = useState(false)
  const [busyMotion, setBusyMotion] = useState(false)
  const [busyMultiView, setBusyMultiView] = useState(false)
  const [busyPlan, setBusyPlan] = useState(false)
  const [busyModelSave, setBusyModelSave] = useState(false)
  const [busyDelete, setBusyDelete] = useState(false)

  const overviewSeqRef = useRef(0)
  const overviewActiveCountRef = useRef(0)
  const submittingMvRef = useRef(new Set())
  const retryingTaskIdsRef = useRef(new Set())

  const [pickerState, setPickerState] = useState(null) // { kind: 'image' | 'video', target: 'builderRef' | 'motionChar' | 'motionVideo' }
  const pickerSessionRef = useRef(0)
  const updatePickerState = useCallback((nextState) => {
    pickerSessionRef.current += 1
    setPickerState(nextState)
  }, [])
  const [previewTarget, setPreviewTarget] = useState(null)
  const [mvTarget, setMvTarget] = useState(null)
  const [presetModal, setPresetModal] = useState(null)
  const [motionPresetModal, setMotionPresetModal] = useState(null)
  const [styleModalOpen, setStyleModalOpen] = useState(false)
  const [deleteTargetId, setDeleteTargetId] = useState('')
  const [fullscreenMedia, setFullscreenMedia] = useState(null)
  const [uploadedMetaMap, setUploadedMetaMap] = useState({})
  const [toast, setToast] = useState(null)
  const toastTimerRef = useRef(null)

  const [everOpened, setEverOpened] = useState(visible)
  useEffect(() => {
    if (visible) setEverOpened(true)
  }, [visible])

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
  }, [])

  const notify = useCallback((message, isError = false) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToast({ message, isError })
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null
      setToast((cur) => (cur?.message === message ? null : cur))
    }, 3500)
  }, [])

  const notifyError = useCallback((err, fallbackKey = 'Request failed') => {
    const message = formatTaskError(t, err, fallbackKey)
    if (message) notify(message, true)
  }, [notify, t])

  const loadOverview = useCallback(async ({ silent = false, coalesce = false } = {}) => {
    if (coalesce && overviewActiveCountRef.current > 0) return
    const reqSeq = ++overviewSeqRef.current
    overviewActiveCountRef.current += 1
    try {
      const data = await api.getOverview()
      if (reqSeq === overviewSeqRef.current) {
        setOverview(data)
      }
    } catch (err) {
      if (!silent) notifyError(err, 'Request failed')
    } finally {
      overviewActiveCountRef.current = Math.max(0, overviewActiveCountRef.current - 1)
      setLoading(false)
    }
  }, [notifyError])

  useEffect(() => {
    if (visible) loadOverview()
  }, [visible, loadOverview])

  const ensureHistoryTab = useCallback(() => {
    setRightTab('history')
    setMobilePane('main')
  }, [])

  const canSwitchHistoryImmediately = useCallback(
    () => typeof window === 'undefined' || window.__omnimuxAuth?.isLoggedIn?.() !== false,
    [],
  )

  const mergeCreatedTask = useCallback((task) => {
    if (!task?.task_id) return
    overviewSeqRef.current += 1
    setOverview((prev) => (prev ? { ...prev, tasks: [task, ...(prev.tasks || []).filter((x) => x.task_id !== task.task_id)] } : prev))
  }, [])

  const taxonomy = overview?.taxonomy || EMPTY_TAXONOMY
  const handleTierTrimmed = useCallback((count) => {
    notify(formatT(t, '{{n}} picks not visible in this tier were removed', { n: count }), false)
  }, [notify, t])
  const mediaContracts = useMemo(
    () => overview?.modelConfig?.mediaContracts || overview?.mediaContracts || resolveSurfaceMediaContracts(overview?.modelConfig?.roles),
    [overview],
  )
  const assetMetaByUrl = useMemo(() => {
    const map = { ...uploadedMetaMap }
    for (const group of [overview?.references?.uploaded, overview?.references?.library]) {
      for (const ref of group || []) {
        if (ref?.url && (ref.mime || ref.sizeBytes != null)) {
          map[ref.url] = { mime: ref.mime || '', sizeBytes: ref.sizeBytes ?? undefined }
        }
      }
    }
    return map
  }, [overview?.references?.uploaded, overview?.references?.library, uploadedMetaMap])

  const builder = useBuilder({ taxonomy, onTierTrimmed: handleTierTrimmed })
  const designImageContract = mediaContracts.design?.image
  const designMediaValidation = useMemo(
    () => validateMediaSelection(
      { images: builder.referenceImage ? [builder.referenceImage] : [], metaByUrl: assetMetaByUrl },
      mediaContracts.design,
    ),
    [builder.referenceImage, assetMetaByUrl, mediaContracts.design],
  )

  const motion = useMotion({
    motionRole: overview?.modelConfig?.roles?.motionVideo,
    roles: overview?.modelConfig?.roles,
    mediaContracts,
    assetMetaByUrl,
    visualStyles: overview?.visualStyles || [],
    motionPresets: overview?.motionExplore?.presets || [],
  })
  const { setRecreateStage } = motion

  useEffect(() => {
    const events = typeof window !== 'undefined' ? window.__omnimuxHubEvents : undefined
    if (!events || typeof events.subscribe !== 'function') return undefined
    const unsubs = [
      events.subscribe('influencer:task-updated', () => {
        loadOverview({ silent: true })
      }),
      events.subscribe('omnimux:assets:changed', () => {
        loadOverview({ silent: true })
      }),
      events.subscribe('influencer:recreate-progress', (payload) => {
        const nextStage = payload?.stage ?? payload?.payload?.stage
        if (nextStage) setRecreateStage(nextStage)
      }),
      events.subscribe('omnimux:model-catalog-updated', () => {
        loadOverview({ silent: true })
      }),
      events.subscribe('omnimux:connected', () => {
        loadOverview({ silent: true })
      }),
    ]
    return () => {
      for (const unsub of unsubs) {
        if (typeof unsub === 'function') unsub()
      }
    }
  }, [loadOverview, setRecreateStage])

  const tasks = useMemo(() => overview?.tasks || [], [overview])
  const { childByParent } = useMemo(() => partitionTasks(tasks), [tasks])
  const hasActiveTasks = useMemo(
    () => tasks.some((item) => !isTerminalStatus(item?.status)),
    [tasks],
  )

  useEffect(() => {
    if (!visible || !hasActiveTasks) return undefined
    const timer = setInterval(() => {
      void loadOverview({ silent: true, coalesce: true })
    }, 2500)
    return () => clearInterval(timer)
  }, [visible, hasActiveTasks, loadOverview])

  const livePreviewTarget = useMemo(() => {
    if (!previewTarget?.task?.task_id) return null
    const liveTask = tasks.find((item) => item.task_id === previewTarget.task.task_id) || previewTarget.task
    const liveChild = childByParent.get(previewTarget.task.task_id) ?? previewTarget.child ?? null
    return { task: liveTask, child: liveChild }
  }, [previewTarget, tasks, childByParent])

  const liveMvTarget = useMemo(() => {
    if (!mvTarget?.parent?.task_id) return null
    const liveParent = tasks.find((item) => item.task_id === mvTarget.parent.task_id) || mvTarget.parent
    const liveChild = childByParent.get(mvTarget.parent.task_id) ?? mvTarget.child ?? null
    return { parent: liveParent, child: liveChild }
  }, [mvTarget, tasks, childByParent])

  const handleGenerateCharacter = async () => {
    if (!designMediaValidation.valid || busySheet) return
    if (canSwitchHistoryImmediately()) ensureHistoryTab()
    setBusySheet(true)
    try {
      const res = await api.generateCharacter({
        tier: builder.tier,
        selection: builder.selection,
        brief: builder.brief,
        referenceImage: builder.referenceImage,
      })
      builder.markSubmitted()
      mergeCreatedTask(res.task)
      ensureHistoryTab()
      void loadOverview({ silent: true })
    } catch (err) {
      notifyError(err, 'Could not submit the task. Please try again.')
    } finally {
      setBusySheet(false)
    }
  }

  const handleGenerateMultiView = async (parentTaskId) => {
    if (!parentTaskId || submittingMvRef.current.has(parentTaskId)) return
    submittingMvRef.current.add(parentTaskId)
    if (canSwitchHistoryImmediately()) ensureHistoryTab()
    setBusyMultiView(true)
    try {
      const res = await api.generateMultiView({ parentTaskId })
      mergeCreatedTask(res.task)
      ensureHistoryTab()
      setMvTarget((prev) => (prev ? { ...prev, child: res.task } : prev))
      void loadOverview({ silent: true })
    } catch (err) {
      notifyError(err, 'Could not submit the multi-view task. Please try again.')
    } finally {
      submittingMvRef.current.delete(parentTaskId)
      setBusyMultiView(submittingMvRef.current.size > 0)
    }
  }

  const handlePlanMotion = async (action) => {
    setBusyPlan(true)
    try {
      const res = await api.planMotion({
        mode: motion.mode === 'replace' ? 'replace' : 'motion',
        action,
        userPrompt: motion.draft.prompt,
        stylePrompt: motion.selectedStyle?.prompt || '',
        characterUrls: motion.draft.characterUrls,
        videoUrl: motion.draft.videoUrl,
        animalTier: ['cats', 'dogs'].includes(builder.tier) ? builder.tier : '',
      })
      if (res?.prompt) {
        motion.updateCurrent({ prompt: res.prompt })
      }
    } catch (err) {
      notifyError(err, 'Request failed')
    } finally {
      setBusyPlan(false)
    }
  }

  const handlePlanRecreate = async () => {
    if (!motion.mediaValidation.valid) return
    setBusyPlan(true)
    setRecreateStage('analyzing')
    const ctrl = new AbortController()
    motion.recreateAbortRef.current = ctrl
    const runId = `rec-${Date.now()}`
    motion.setActiveRunId(runId)
    try {
      const res = await api.planRecreate({
        runId,
        videoUrl: motion.draft.videoUrl,
        characterUrls: motion.draft.characterUrls,
        userPrompt: motion.draft.prompt,
        onlyText: motion.draft.onlyText,
        aspectRatio: motion.effectiveParams.aspectRatio,
      }, ctrl.signal)
      motion.updateCurrent({
        prompt: res.prompt || motion.draft.prompt,
        characterUrls: Array.isArray(res.redrawnImages) && res.redrawnImages.length ? res.redrawnImages : motion.draft.characterUrls,
      })
      setRecreateStage('ready')
    } catch (err) {
      notifyError(err, 'Could not analyze the reference video. Please try again.')
      setRecreateStage('idle')
    } finally {
      setBusyPlan(false)
      motion.setActiveRunId('')
    }
  }

  const handleCancelRecreate = async () => {
    motion.recreateAbortRef.current?.abort()
    if (motion.activeRunId) {
      try {
        await api.cancelRecreate(motion.activeRunId)
      } catch (err) {
        notifyError(err, 'Request failed')
      }
    }
    setBusyPlan(false)
    setRecreateStage('idle')
  }

  const handleGenerateMotion = async () => {
    if (!motion.mediaValidation.valid || busyMotion) return
    if (canSwitchHistoryImmediately()) ensureHistoryTab()
    setBusyMotion(true)
    try {
      const res = await api.generateMotion({
        mode: motion.mode,
        onlyText: motion.mode === 'recreate' ? Boolean(motion.draft.onlyText) : false,
        characterUrls: motion.draft.characterUrls,
        videoUrl: motion.mode === 'recreate' ? '' : motion.draft.videoUrl,
        prompt: motion.draft.prompt,
        stylePrompt: motion.mode !== 'recreate' ? (motion.selectedStyle?.prompt || '') : '',
        aspectRatio: motion.effectiveParams.aspectRatio,
        durationSec: motion.effectiveParams.durationSec,
        resolution: motion.effectiveParams.resolution,
        sound: motion.effectiveParams.sound,
      })
      mergeCreatedTask(res.task)
      ensureHistoryTab()
      void loadOverview({ silent: true })
    } catch (err) {
      notifyError(err, 'Could not submit the video task. Please try again.')
    } finally {
      setBusyMotion(false)
    }
  }

  const handleRegenerateVideo = async (task) => {
    const meta = parseTaskMeta(task)
    const targetMode = ['motion', 'replace', 'recreate'].includes(task.kind) ? task.kind : 'motion'
    const rawDuration = meta.duration_sec ?? meta.duration
    const durationNum = rawDuration === undefined || rawDuration === null || rawDuration === '' ? NaN : Number(rawDuration)
    motion.applyModeDraft(targetMode, {
      prompt: task.prompt || meta.prompt || '',
      aspectRatio: meta.aspect_ratio || motion.effectiveParams.aspectRatio,
      resolution: meta.resolution || motion.effectiveParams.resolution,
      ...(Number.isFinite(durationNum) ? { durationSec: durationNum } : {}),
      ...(typeof meta.sound === 'boolean' ? { sound: meta.sound } : {}),
      ...(Array.isArray(meta.subject_image_urls) ? { characterUrls: meta.subject_image_urls } : {}),
      ...(targetMode !== 'recreate' && typeof meta.video_url === 'string' ? { videoUrl: meta.video_url } : {}),
    })
    setSurface('motion')
    setMobilePane('sidebar')
  }

  const handleModelUpdate = async (role, modelId, groupId) => {
    setBusyModelSave(true)
    try {
      const updated = await api.updateModelConfig({ roles: { [role]: { model: modelId, group: groupId } } })
      setOverview((prev) => (prev
        ? { ...prev, modelConfig: updated, ...(updated.mediaContracts ? { mediaContracts: updated.mediaContracts } : {}) }
        : prev))
    } catch (err) {
      notifyError(err, 'Request failed')
    } finally {
      setBusyModelSave(false)
    }
  }

  const handleModelReset = async (roles) => {
    setBusyModelSave(true)
    try {
      const updated = await api.resetModelConfig(roles)
      setOverview((prev) => (prev
        ? { ...prev, modelConfig: updated, ...(updated.mediaContracts ? { mediaContracts: updated.mediaContracts } : {}) }
        : prev))
    } catch (err) {
      notifyError(err, 'Request failed')
    } finally {
      setBusyModelSave(false)
    }
  }

  const activePickerContext = useMemo(() => {
    if (!pickerState) return null
    if (pickerState.target === 'builderRef') {
      return {
        target: 'design',
        onlyText: false,
        slotContract: designImageContract,
      }
    }
    return {
      target: motion.mode,
      onlyText: motion.mode === 'recreate' ? Boolean(motion.draft.onlyText) : false,
      slotContract: pickerState.kind === 'video' ? motion.surfaceContract?.video : motion.surfaceContract?.image,
    }
  }, [pickerState, designImageContract, motion.mode, motion.draft.onlyText, motion.surfaceContract])

  const applyPickedItemsForTarget = (target, items = []) => {
    const list = Array.isArray(items) ? items.filter((item) => item?.url) : []
    if (!target || !list.length) return
    const metaEntries = list.filter((item) => item.mime || item.sizeBytes != null || item.size != null)
    if (metaEntries.length > 0) {
      setUploadedMetaMap((prev) => {
        const next = { ...prev }
        for (const item of metaEntries) {
          next[item.url] = {
            mime: item.mime || '',
            sizeBytes: item.sizeBytes ?? item.size ?? undefined,
          }
        }
        return next
      })
    }
    if (target === 'builderRef') {
      builder.setReferenceImage(list[0].url)
    } else if (target === 'motionVideo') {
      motion.updateCurrent({ videoUrl: list[0].url })
    } else if (target === 'motionChar') {
      const batchRes = motion.addCharacterUrls(list.map((item) => item.url))
      if (batchRes?.errorResult?.code) {
        notify(formatContractErrorMessage(t, batchRes.errorResult), true)
      }
    }
  }

  const handlePickResult = (url, itemMeta = null) => {
    if (!url) return
    applyPickedItemsForTarget(pickerState?.target, [{ ...(itemMeta || {}), url }])
  }

  const handlePickItems = (items = []) => {
    applyPickedItemsForTarget(pickerState?.target, items)
  }

  const handleUseInMotion = (url) => {
    const res = motion.addCharacterUrl(url)
    setSurface('motion')
    setMobilePane('sidebar')
    if (res?.added === false && res.code) {
      notify(formatContractErrorMessage(t, res), true)
    }
  }

  const handleNativeFilePick = async (kind, fallbackOpenInput = null) => {
    const sessionId = pickerSessionRef.current
    const targetAtStart = pickerState?.target
    const pickerContextAtStart = activePickerContext
    try {
      const res = await api.pickFile(kind, pickerContextAtStart ? {
        target: pickerContextAtStart.target,
        onlyText: pickerContextAtStart.onlyText,
      } : {})
      if (pickerSessionRef.current !== sessionId) return
      if (!res?.cancelled && res?.item?.url) {
        applyPickedItemsForTarget(targetAtStart, [res.item])
        updatePickerState(null)
        loadOverview()
      }
    } catch (err) {
      if (pickerSessionRef.current !== sessionId) return
      const shouldFallbackBrowser = err?.status === 503 || [
        'hub-unavailable',
        'picker-unavailable',
        'picker-update-required',
      ].includes(err?.code)
      if (shouldFallbackBrowser && typeof fallbackOpenInput === 'function') {
        fallbackOpenInput()
        return
      }
      notifyError(err, 'File upload failed. Please try again.')
    }
  }

  const handleDirectUpload = async (filesOrFile, kind) => {
    const rawFiles = Array.isArray(filesOrFile) ? filesOrFile : [filesOrFile]
    const files = rawFiles.filter(Boolean)
    if (!files.length) return
    const sessionId = pickerSessionRef.current
    const targetAtStart = pickerState?.target
    const pickerContextAtStart = activePickerContext
    const isMultiTarget = targetAtStart === 'motionChar'
    const cap = isMultiTarget ? pickerContextAtStart?.slotContract?.max : 1
    const occupiedAtStart = isMultiTarget ? (motion.draft.characterUrls || []).length : 0
    const remaining = cap == null ? files.length : Math.max(0, cap - occupiedAtStart)

    let lastErrorMsg = ''
    const validFiles = []
    for (const file of files) {
      if (pickerContextAtStart?.slotContract) {
        const preCheck = validateMediaAsset(
          { mime: file.type, name: file.name, sizeBytes: file.size },
          pickerContextAtStart.slotContract,
          { kind, viaBrowserUpload: true },
        )
        if (!preCheck.valid) {
          if (!lastErrorMsg) lastErrorMsg = formatContractErrorMessage(t, preCheck)
          continue
        }
      }
      validFiles.push(file)
    }

    if (isMultiTarget && remaining <= 0) {
      notify(formatContractErrorMessage(t, {
        code: 'image-count-exceeded',
        params: { count: occupiedAtStart + Math.max(1, validFiles.length), max: cap },
      }), true)
      return
    }

    if (isMultiTarget && cap != null && validFiles.length > remaining && !lastErrorMsg) {
      lastErrorMsg = formatContractErrorMessage(t, {
        code: 'image-count-exceeded',
        params: { count: occupiedAtStart + validFiles.length, max: cap },
      })
    }

    const queuedFiles = isMultiTarget ? validFiles.slice(0, remaining) : validFiles.slice(0, 1)
    const uploadedItems = []
    for (const file of queuedFiles) {
      if (pickerSessionRef.current !== sessionId) return
      try {
        const dataUrlOrBase64 = await readFileAsDataUrl(file)
        if (pickerSessionRef.current !== sessionId) return
        const res = await api.uploadFile({
          dataUrlOrBase64,
          mimeType: file.type,
          filename: file.name,
          kind,
          ...(pickerContextAtStart ? {
            target: pickerContextAtStart.target,
            onlyText: pickerContextAtStart.onlyText,
          } : {}),
        })
        if (pickerSessionRef.current !== sessionId) return
        if (res?.item?.url) {
          uploadedItems.push(res.item)
        }
      } catch (err) {
        if (pickerSessionRef.current !== sessionId) return
        lastErrorMsg = err?.message || t('Upload failed. Please try again.')
      }
    }
    if (pickerSessionRef.current !== sessionId) return
    if (uploadedItems.length > 0) {
      applyPickedItemsForTarget(targetAtStart, uploadedItems)
      updatePickerState(null)
      loadOverview()
    }
    if (lastErrorMsg) {
      notify(lastErrorMsg, true)
    }
  }

  const handleSaveToAssetLibrary = async (task) => {
    try {
      await api.saveToAssetLibrary({ taskId: task.task_id })
      void loadOverview()
      notify(t('Saved to asset library'), false)
    } catch (err) {
      notifyError(err, 'Request failed')
    }
  }

  const handleSaveLocalPreset = async (task) => {
    try {
      const meta = parseTaskMeta(task)
      const res = await api.saveLocalPreset({
        name: meta.brief || task.prompt?.slice(0, 32) || task.task_id,
        tier: meta.tier || 'normal',
        selection: meta.selection || {},
        brief: meta.brief || '',
        previewUrl: task.outputUrl || '',
        outputPath: task.outputPath || '',
      })
      if (res?.preset) {
        setOverview((prev) => (prev ? { ...prev, localPresets: [res.preset, ...(prev.localPresets || [])] } : prev))
        notify(t('Saved as local preset'), false)
      }
    } catch (err) {
      notifyError(err, 'Request failed')
    }
  }

  const handleDeleteLocalPreset = async (id) => {
    try {
      await api.deleteLocalPreset(id)
      setOverview((prev) => (prev ? { ...prev, localPresets: (prev.localPresets || []).filter((p) => p.id !== id) } : prev))
      notify(t('Local preset removed'), false)
    } catch (err) {
      notifyError(err, 'Request failed')
    }
  }

  const handleDeleteConfirm = async (taskId) => {
    setBusyDelete(true)
    try {
      await api.deleteTask(taskId)
      setDeleteTargetId('')
      if (previewTarget?.task?.task_id === taskId) setPreviewTarget(null)
      if (mvTarget?.parent?.task_id === taskId) setMvTarget(null)
      overviewSeqRef.current += 1
      setOverview((prev) => (prev ? { ...prev, tasks: (prev.tasks || []).filter((x) => x.task_id !== taskId && x.parent_task_id !== taskId) } : prev))
    } catch (err) {
      notifyError(err, 'Request failed')
    } finally {
      setBusyDelete(false)
    }
  }

  const handleRetryTask = async (taskId) => {
    if (!taskId || retryingTaskIdsRef.current.has(taskId)) return
    retryingTaskIdsRef.current.add(taskId)
    if (canSwitchHistoryImmediately()) ensureHistoryTab()
    try {
      const res = await api.retryTask(taskId)
      mergeCreatedTask(res.task)
      ensureHistoryTab()
      void loadOverview({ silent: true })
    } catch (err) {
      notifyError(err, 'Request failed')
    } finally {
      retryingTaskIdsRef.current.delete(taskId)
    }
  }

  if (!everOpened && !visible) return null

  const delistedCount = Object.values(overview?.modelConfig?.roles || {}).filter((r) => r.status === 'delisted').length
  const auth = overview?.auth
  const authSignedIn = Boolean(auth?.logged_in ?? auth?.authenticated)

  const tabItems = [
    { id: 'explore', label: t('Explore') },
    { id: 'history', label: t('History'), badge: tasks.filter((x) => !x.parent_task_id).length || undefined },
    { id: 'models', label: t('Model settings'), badge: delistedCount > 0 ? '!' : undefined },
  ]

  return (
    <div
      className="omnimux-influencer-stage"
      data-visible={visible ? 'true' : 'false'}
      style={everOpened && !visible ? { display: 'none' } : undefined}
    >
      <div className="omnimux-influencer-stage-body" data-mobile-pane={mobilePane}>
        {/* Left Sidebar Shell */}
        <aside className="inf-sidebar" aria-label={t('title')}>
          <div className="inf-side-head">
            <span className="inf-side-eyebrow">{t('Create your own character')}</span>
            <div className="inf-side-heading-row">
              <h2 className="inf-side-heading">{t('Character studio')}</h2>
              {auth && !authSignedIn ? (
                <Badge variant="warning" size="sm">{t('Hub not signed in')}</Badge>
              ) : null}
            </div>
            <div className="inf-seg" role="radiogroup" aria-label={t('Creation mode')}>
              <Button
                variant="ghost"
                size="sm"
                className="inf-seg-btn"
                data-active={surface === 'design' ? 'true' : 'false'}
                role="radio"
                aria-checked={surface === 'design'}
                onClick={() => setSurface('design')}
              >
                {t('Character design')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="inf-seg-btn"
                data-active={surface === 'motion' ? 'true' : 'false'}
                role="radio"
                aria-checked={surface === 'motion'}
                onClick={() => setSurface('motion')}
              >
                {t('Motion video')}
              </Button>
            </div>
          </div>

          {surface === 'design' ? (
            <BuilderPanel
              t={t}
              builder={builder}
              taxonomy={taxonomy}
              busy={busySheet || loading}
              designImageContract={designImageContract}
              designMediaValidation={designMediaValidation}
              onPickReference={() => updatePickerState({ kind: 'image', target: 'builderRef' })}
              onGenerate={handleGenerateCharacter}
            />
          ) : (
            <MotionPanel
              t={t}
              motion={motion}
              busy={busyMotion || loading}
              planningBusy={busyPlan}
              onOpenCharPicker={() => updatePickerState({ kind: 'image', target: 'motionChar' })}
              onOpenVideoPicker={() => updatePickerState({ kind: 'video', target: 'motionVideo' })}
              onOpenStyleModal={() => setStyleModalOpen(true)}
              onPlanMotion={handlePlanMotion}
              onPlanRecreate={handlePlanRecreate}
              onCancelRecreate={handleCancelRecreate}
              onGenerateMotion={handleGenerateMotion}
            />
          )}
        </aside>

        {/* Right Main Stage */}
        <main className="inf-main">
          <div className="inf-tabs-bar omx-stage-sticky">
            <Tabs
              variant="pill"
              size="sm"
              items={tabItems}
              activeId={rightTab}
              onChange={(id) => setRightTab(id)}
            />
          </div>

          <div className="inf-main-scroll">
            {rightTab === 'explore' ? (
              <ExplorePanel
                t={t}
                presets={overview?.presets}
                motionExplore={overview?.motionExplore}
                localPresets={overview?.localPresets || []}
                onSelectPreset={(preset) => setPresetModal(preset)}
                onSelectMotionExplore={(item) => setMotionPresetModal(item)}
              />
            ) : null}

            {rightTab === 'history' ? (
              <HistoryPanel
                t={t}
                tasks={tasks}
                taxonomy={taxonomy}
                onOpenPreview={(task, child) => setPreviewTarget({ task, child })}
                onOpenMultiView={(task, child) => setMvTarget({ parent: task, child })}
                onGenerateMultiView={handleGenerateMultiView}
                onUseInMotion={handleUseInMotion}
                onDeleteTask={(id) => setDeleteTargetId(id)}
                onRetryTask={handleRetryTask}
              />
            ) : null}

            {rightTab === 'models' ? (
              <ModelConfigPanel
                t={t}
                auth={overview?.auth}
                modelConfig={overview?.modelConfig}
                saving={busyModelSave}
                onSelectRoleModel={handleModelUpdate}
                onSelectRoleGroup={handleModelUpdate}
                onResetDefaults={handleModelReset}
              />
            ) : null}
          </div>
        </main>

        {/* Responsive 4-Tab Mobile Bottom Nav (<768px) */}
        <nav className="inf-mobile-nav" aria-label={t('Navigation')}>
          <Button
            size="sm"
            variant="ghost"
            className="inf-mobile-btn"
            data-active={mobilePane === 'sidebar' ? 'true' : 'false'}
            onClick={() => setMobilePane('sidebar')}
          >
            {t('Create')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="inf-mobile-btn"
            data-active={mobilePane === 'main' && rightTab === 'explore' ? 'true' : 'false'}
            onClick={() => { setRightTab('explore'); setMobilePane('main') }}
          >
            {t('Explore')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="inf-mobile-btn"
            data-active={mobilePane === 'main' && rightTab === 'history' ? 'true' : 'false'}
            onClick={() => { setRightTab('history'); setMobilePane('main') }}
          >
            {t('History')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="inf-mobile-btn"
            data-active={mobilePane === 'main' && rightTab === 'models' ? 'true' : 'false'}
            onClick={() => { setRightTab('models'); setMobilePane('main') }}
          >
            {t('Model settings')}
          </Button>
        </nav>
      </div>

      {/* Dialogs & Pickers */}
      <ReferencePickerModal
        t={t}
        open={Boolean(pickerState)}
        kind={pickerState?.kind || 'image'}
        slotContract={activePickerContext?.slotContract}
        references={overview?.references}
        multiple={pickerState?.target === 'motionChar'}
        maxSelect={pickerState?.target === 'motionChar' ? (activePickerContext?.slotContract?.max ?? undefined) : 1}
        alreadySelectedUrls={pickerState?.target === 'motionChar' ? (motion.draft.characterUrls || []) : []}
        onClose={() => updatePickerState(null)}
        onPickUrl={handlePickResult}
        onConfirmItems={handlePickItems}
        onTriggerNativePick={handleNativeFilePick}
        onDirectUpload={handleDirectUpload}
      />

      <HistoryPreviewDialog
        t={t}
        open={Boolean(livePreviewTarget)}
        task={livePreviewTarget?.task}
        multiViewChild={livePreviewTarget?.child}
        onClose={() => setPreviewTarget(null)}
        onGenerateMultiView={handleGenerateMultiView}
        onUseInMotion={handleUseInMotion}
        onRegenerate={handleRegenerateVideo}
        onSaveToAssetLibrary={handleSaveToAssetLibrary}
        onSaveLocalPreset={handleSaveLocalPreset}
        onDeleteTask={(id) => setDeleteTargetId(id)}
        onFullscreen={(url, video) => setFullscreenMedia({ url, video })}
      />

      <PresetPreviewDialog
        t={t}
        taxonomy={taxonomy}
        open={Boolean(presetModal)}
        preset={presetModal}
        onClose={() => setPresetModal(null)}
        onApply={(preset) => {
          builder.applyPreset(preset)
          setSurface('design')
          setMobilePane('sidebar')
        }}
        onRemoveLocal={handleDeleteLocalPreset}
      />

      <MotionPresetDialog
        t={t}
        open={Boolean(motionPresetModal)}
        item={motionPresetModal}
        onClose={() => setMotionPresetModal(null)}
        onApplyMotion={(item) => {
          motion.applyMotionPreset(item)
          setSurface('motion')
          setMobilePane('sidebar')
        }}
        onApplyRecreate={(item) => {
          motion.applyRecreatePreset(item)
          setSurface('motion')
          setMobilePane('sidebar')
        }}
      />

      <MotionStyleDialog
        t={t}
        open={styleModalOpen}
        styles={overview?.visualStyles || []}
        selectedId={motion.draft.styleId}
        onClose={() => setStyleModalOpen(false)}
        onSelect={(id) => motion.updateCurrent({ styleId: id })}
      />

      <MultiViewDialog
        t={t}
        open={Boolean(liveMvTarget)}
        parentTask={liveMvTarget?.parent}
        childTask={liveMvTarget?.child}
        busy={busyMultiView}
        onClose={() => setMvTarget(null)}
        onGenerate={handleGenerateMultiView}
        onUseInMotion={handleUseInMotion}
        onSaveToAssetLibrary={handleSaveToAssetLibrary}
      />

      <DeleteConfirmDialog
        t={t}
        taskId={deleteTargetId}
        busy={busyDelete}
        onClose={() => setDeleteTargetId('')}
        onConfirm={handleDeleteConfirm}
      />

      <FullscreenPreviewDialog
        t={t}
        open={Boolean(fullscreenMedia)}
        media={fullscreenMedia}
        onClose={() => setFullscreenMedia(null)}
      />

      {toast ? (
        <div className="inf-toast" role="status" data-error={toast.isError ? 'true' : 'false'}>
          <IconAlert size={14} />
          <span>{toast.message}</span>
          <IconButton size="xs" variant="ghost" aria-label={t('Close')} onClick={() => setToast(null)}>
            <IconClose size={11} />
          </IconButton>
        </div>
      ) : null}
    </div>
  )
}
