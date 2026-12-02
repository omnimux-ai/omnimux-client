import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Tabs } from 'dsh-ui-kit'
import { api } from './api.js'
import { injectInfluencerStyles } from './styles.js'
import { INFLUENCER_TAB_ID } from './sidebar-entry.js'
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
import { parseTaskMeta } from './domain/history-helpers.js'

const EMPTY_TAXONOMY = { tier_group: { options: [] }, categories: [], prompt_map: {} }

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error || new Error('File read failed'))
    reader.readAsDataURL(file)
  })
}

export function InfluencerStage({ t, stage, store, visible = true }) {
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
  const [busyPlan, setBusyPlan] = useState(false)
  const [busyModelSave, setBusyModelSave] = useState(false)
  const [busyDelete, setBusyDelete] = useState(false)

  const [pickerState, setPickerState] = useState(null) // { kind: 'image' | 'video', target: 'builderRef' | 'motionChar' | 'motionVideo' }
  const [previewTarget, setPreviewTarget] = useState(null)
  const [mvTarget, setMvTarget] = useState(null)
  const [presetModal, setPresetModal] = useState(null)
  const [motionPresetModal, setMotionPresetModal] = useState(null)
  const [styleModalOpen, setStyleModalOpen] = useState(false)
  const [deleteTargetId, setDeleteTargetId] = useState('')
  const [fullscreenMedia, setFullscreenMedia] = useState(null)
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

  const loadOverview = useCallback(async () => {
    try {
      const data = await api.getOverview()
      setOverview(data)
    } catch (err) {
      notify(err?.message || t('Request failed'), true)
    } finally {
      setLoading(false)
    }
  }, [notify, t])

  useEffect(() => {
    if (visible) loadOverview()
  }, [visible, loadOverview])

  const taxonomy = overview?.taxonomy || EMPTY_TAXONOMY
  const builder = useBuilder({ taxonomy })
  const motion = useMotion({
    motionRole: overview?.modelConfig?.roles?.motionVideo,
    visualStyles: overview?.visualStyles || [],
    motionPresets: overview?.motionExplore?.presets || [],
  })
  const { setRecreateStage } = motion

  useEffect(() => {
    const events = typeof window !== 'undefined' ? window.__omnimuxHubEvents : undefined
    if (!events || typeof events.subscribe !== 'function') return undefined
    const unsubs = [
      events.subscribe('influencer:task-updated', () => {
        loadOverview()
      }),
      events.subscribe('influencer:recreate-progress', (payload) => {
        const stage = payload?.stage ?? payload?.payload?.stage
        if (stage) setRecreateStage(stage)
      }),
      events.subscribe('omnimux:model-catalog-updated', () => {
        loadOverview()
      }),
      events.subscribe('omnimux:connected', () => {
        loadOverview()
      }),
    ]
    return () => {
      for (const unsub of unsubs) {
        if (typeof unsub === 'function') unsub()
      }
    }
  }, [loadOverview, setRecreateStage])

  const tasks = useMemo(() => overview?.tasks || [], [overview])

  const handleGenerateCharacter = async () => {
    setBusySheet(true)
    try {
      const res = await api.generateCharacter({
        tier: builder.tier,
        selection: builder.selection,
        brief: builder.brief,
        referenceImage: builder.referenceImage,
      })
      builder.markSubmitted()
      setOverview((prev) => (prev ? { ...prev, tasks: [res.task, ...(prev.tasks || []).filter((x) => x.task_id !== res.task.task_id)] } : prev))
      setRightTab('history')
      setMobilePane('main')
    } catch (err) {
      notify(err?.message || t('Could not submit the task. Please try again.'), true)
    } finally {
      setBusySheet(false)
    }
  }

  const handleGenerateMultiView = async (parentTaskId) => {
    try {
      const res = await api.generateMultiView({ parentTaskId })
      setOverview((prev) => (prev ? { ...prev, tasks: [res.task, ...(prev.tasks || []).filter((x) => x.task_id !== res.task.task_id)] } : prev))
      setMvTarget((prev) => (prev ? { ...prev, child: res.task } : prev))
    } catch (err) {
      notify(err?.message || t('Could not submit the multi-view task. Please try again.'), true)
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
      notify(err?.message || t('Request failed'), true)
    } finally {
      setBusyPlan(false)
    }
  }

  const handlePlanRecreate = async () => {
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
      if (err?.code !== 'cancelled') {
        notify(err?.message || t('Could not analyze the reference video. Please try again.'), true)
      }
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
        notify(err?.message || t('Request failed'), true)
      }
    }
    setBusyPlan(false)
    setRecreateStage('idle')
  }

  const handleGenerateMotion = async () => {
    setBusyMotion(true)
    try {
      const res = await api.generateMotion({
        mode: motion.mode,
        characterUrls: motion.draft.characterUrls,
        videoUrl: motion.mode === 'recreate' ? '' : motion.draft.videoUrl,
        prompt: motion.draft.prompt,
        stylePrompt: motion.mode !== 'recreate' ? (motion.selectedStyle?.prompt || '') : '',
        aspectRatio: motion.effectiveParams.aspectRatio,
        durationSec: motion.effectiveParams.durationSec,
        resolution: motion.effectiveParams.resolution,
        sound: motion.effectiveParams.sound,
      })
      setOverview((prev) => (prev ? { ...prev, tasks: [res.task, ...(prev.tasks || []).filter((x) => x.task_id !== res.task.task_id)] } : prev))
      setRightTab('history')
      setMobilePane('main')
    } catch (err) {
      notify(err?.message || t('Could not submit the video task. Please try again.'), true)
    } finally {
      setBusyMotion(false)
    }
  }

  const handleModelUpdate = async (role, modelId, groupId) => {
    setBusyModelSave(true)
    try {
      const updated = await api.updateModelConfig({ roles: { [role]: { model: modelId, group: groupId } } })
      setOverview((prev) => (prev ? { ...prev, modelConfig: updated } : prev))
    } catch (err) {
      notify(err?.message || t('Request failed'), true)
    } finally {
      setBusyModelSave(false)
    }
  }

  const handleModelReset = async (roles) => {
    setBusyModelSave(true)
    try {
      const updated = await api.resetModelConfig(roles)
      setOverview((prev) => (prev ? { ...prev, modelConfig: updated } : prev))
    } catch (err) {
      notify(err?.message || t('Request failed'), true)
    } finally {
      setBusyModelSave(false)
    }
  }

  const handlePickResult = (url) => {
    if (!pickerState || !url) return
    if (pickerState.target === 'builderRef') builder.setReferenceImage(url)
    else if (pickerState.target === 'motionChar') motion.addCharacterUrl(url)
    else if (pickerState.target === 'motionVideo') motion.updateCurrent({ videoUrl: url })
  }

  const handleNativeFilePick = async (kind) => {
    try {
      const res = await api.pickFile(kind)
      if (!res?.cancelled && res?.item?.url) {
        handlePickResult(res.item.url)
        setPickerState(null)
        loadOverview()
      }
    } catch (err) {
      notify(err?.message || t('File upload failed. Please try again.'), true)
    }
  }

  const handleDirectUpload = async (file, kind) => {
    try {
      const dataUrlOrBase64 = await readFileAsDataUrl(file)
      const res = await api.uploadFile({ dataUrlOrBase64, mimeType: file.type, filename: file.name, kind })
      if (res?.item?.url) {
        handlePickResult(res.item.url)
        setPickerState(null)
        loadOverview()
      }
    } catch (err) {
      notify(err?.message || t('Upload failed. Please try again.'), true)
    }
  }

  const handleSaveToAssetLibrary = async (task) => {
    try {
      await api.saveToAssetLibrary({ taskId: task.task_id })
    } catch (err) {
      notify(err?.message || t('Request failed'), true)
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
      }
    } catch (err) {
      notify(err?.message || t('Request failed'), true)
    }
  }

  const handleDeleteLocalPreset = async (id) => {
    try {
      await api.deleteLocalPreset(id)
      setOverview((prev) => (prev ? { ...prev, localPresets: (prev.localPresets || []).filter((p) => p.id !== id) } : prev))
    } catch (err) {
      notify(err?.message || t('Request failed'), true)
    }
  }

  const handleDeleteConfirm = async (taskId) => {
    setBusyDelete(true)
    try {
      await api.deleteTask(taskId)
      setDeleteTargetId('')
      if (previewTarget?.task?.task_id === taskId) setPreviewTarget(null)
      setOverview((prev) => (prev ? { ...prev, tasks: (prev.tasks || []).filter((x) => x.task_id !== taskId && x.parent_task_id !== taskId) } : prev))
    } catch (err) {
      notify(err?.message || t('Request failed'), true)
    } finally {
      setBusyDelete(false)
    }
  }

  const handleRetryTask = async (taskId) => {
    try {
      const res = await api.retryTask(taskId)
      setOverview((prev) => (prev ? { ...prev, tasks: [res.task, ...(prev.tasks || [])] } : prev))
    } catch (err) {
      notify(err?.message || t('Request failed'), true)
    }
  }

  const handleCloseStage = () => {
    const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (wb && typeof wb.closeTab === 'function') wb.closeTab(INFLUENCER_TAB_ID)
    else stage?.set?.(false)
  }

  if (!everOpened && !visible) return null

  const delistedCount = Object.values(overview?.modelConfig?.roles || {}).filter((r) => r.status === 'delisted').length

  const tabItems = [
    { id: 'explore', label: t('Explore') },
    { id: 'history', label: t('History'), badge: tasks.filter((x) => !x.parent_task_id).length || undefined },
    { id: 'models', label: t('Model settings'), badge: delistedCount > 0 ? '!' : undefined },
  ]

  if (!everOpened) return null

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
              <Badge variant={Boolean(overview?.auth?.logged_in ?? overview?.auth?.authenticated) ? 'success' : 'warning'} size="sm">
                {Boolean(overview?.auth?.logged_in ?? overview?.auth?.authenticated) ? t('Hub signed in') : t('Hub not signed in')}
              </Badge>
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
              onPickReference={() => setPickerState({ kind: 'image', target: 'builderRef' })}
              onGenerate={handleGenerateCharacter}
            />
          ) : (
            <MotionPanel
              t={t}
              motion={motion}
              busy={busyMotion || loading}
              planningBusy={busyPlan}
              onOpenCharPicker={() => setPickerState({ kind: 'image', target: 'motionChar' })}
              onOpenVideoPicker={() => setPickerState({ kind: 'video', target: 'motionVideo' })}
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
              variant="underline"
              items={tabItems}
              activeId={rightTab}
              onChange={(id) => setRightTab(id)}
            />
            <div className="inf-tabs-status">
              <Button size="sm" variant="ghost" onClick={handleCloseStage}>{t('Close')}</Button>
            </div>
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
                onApplyLocalPreset={(lp) => {
                  builder.applyPreset(lp)
                  setSurface('design')
                }}
                onDeleteLocalPreset={handleDeleteLocalPreset}
                onSwitchToMotion={() => setSurface('motion')}
              />
            ) : null}

            {rightTab === 'history' ? (
              <HistoryPanel
                t={t}
                tasks={tasks}
                onOpenPreview={(task, child) => setPreviewTarget({ task, child })}
                onOpenMultiView={(task, child) => setMvTarget({ parent: task, child })}
                onGenerateMultiView={handleGenerateMultiView}
                onUseInMotion={(url) => {
                  motion.addCharacterUrl(url)
                  setSurface('motion')
                  setMobilePane('sidebar')
                }}
                onSaveToAssetLibrary={handleSaveToAssetLibrary}
                onSaveLocalPreset={handleSaveLocalPreset}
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

        {/* Responsive Mobile Bottom Nav (<768px) */}
        <nav className="inf-mobile-nav" aria-label={t('Navigation')}>
          <Button
            size="sm"
            variant="ghost"
            className="inf-mobile-btn"
            data-active={mobilePane === 'sidebar' && surface === 'design' ? 'true' : 'false'}
            onClick={() => { setSurface('design'); setMobilePane('sidebar') }}
          >
            {t('Character design')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="inf-mobile-btn"
            data-active={mobilePane === 'sidebar' && surface === 'motion' ? 'true' : 'false'}
            onClick={() => { setSurface('motion'); setMobilePane('sidebar') }}
          >
            {t('Motion video')}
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
        references={overview?.references}
        onClose={() => setPickerState(null)}
        onPickUrl={handlePickResult}
        onTriggerNativePick={handleNativeFilePick}
        onDirectUpload={handleDirectUpload}
      />

      <HistoryPreviewDialog
        t={t}
        open={Boolean(previewTarget)}
        task={previewTarget?.task}
        multiViewChild={previewTarget?.child}
        onClose={() => setPreviewTarget(null)}
        onGenerateMultiView={handleGenerateMultiView}
        onUseInMotion={(url) => {
          motion.addCharacterUrl(url)
          setSurface('motion')
        }}
        onSaveToAssetLibrary={handleSaveToAssetLibrary}
        onSaveLocalPreset={handleSaveLocalPreset}
        onDeleteTask={(id) => setDeleteTargetId(id)}
        onFullscreen={(url, video) => setFullscreenMedia({ url, video })}
      />

      <PresetPreviewDialog
        t={t}
        open={Boolean(presetModal)}
        preset={presetModal}
        onClose={() => setPresetModal(null)}
        onApply={(preset) => {
          builder.applyPreset(preset)
          setSurface('design')
        }}
      />

      <MotionPresetDialog
        t={t}
        open={Boolean(motionPresetModal)}
        item={motionPresetModal}
        onClose={() => setMotionPresetModal(null)}
        onApplyMotion={(item) => {
          motion.applyMotionPreset(item)
          setSurface('motion')
        }}
        onApplyRecreate={(item) => {
          motion.applyRecreatePreset(item)
          setSurface('motion')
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
        open={Boolean(mvTarget)}
        parentTask={mvTarget?.parent}
        childTask={mvTarget?.child}
        busy={busySheet}
        onClose={() => setMvTarget(null)}
        onGenerate={handleGenerateMultiView}
        onUseInMotion={(url) => {
          motion.addCharacterUrl(url)
          setSurface('motion')
        }}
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
          {toast.message}
        </div>
      ) : null}
    </div>
  )
}
