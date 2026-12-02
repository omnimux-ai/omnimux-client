import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Badge, Button, ConfirmModal, DropdownSelect, IconButton, IconCloseOutline16, InputField, ModalDialog } from 'dsh-ui-kit'
import { IconAgentPresetOutlineRegular, Switch, Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  BOT_NAME_MAX,
  BOT_ROLE_MAX,
  DEFAULT_BOT_COLORS,
  EFFORT_LEVELS,
  MAX_EXTRA_DIRS,
  PERMISSION_PRESETS,
  SECTION_COLORS,
  SECTION_NAME_MAX,
} from '../protocol.js'

export function useBotCommand(run) {
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState()
  async function submit(input, onDone) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(undefined)
    let result
    try {
      result = await run(input)
    } catch (cause) {
      setError(cause.code ?? 'internal')
      return
    } finally {
      inFlight.current = false
      setBusy(false)
    }
    onDone?.(result)
  }
  return { busy, error, dismissError: () => setError(undefined), submit }
}

export function errorKey(code) {
  if (code === 'busy') return 'busy'
  if (code === 'workspace-not-found') return 'workspaceMissing'
  if (code === 'forbidden') return 'forbidden'
  if (code === 'readonly') return 'readonly'
  if (code === 'conflict') return 'conflict'
  if (code === 'limit') return 'limit'
  if (code === 'stale' || code === 'not-found' || code === 'closed') return 'stale'
  if (code === 'invalid' || code === 'body-too-large') return 'invalid'
  if (code === 'network' || code === 'unknown-delivery' || code === 'creation-unknown') return 'unknown'
  return 'failedAction'
}

export function CommandError({ t, code, dismiss }) {
  return code ? <Toast text={t(errorKey(code))} onDone={dismiss} /> : null
}

function normalizeWorkspaces(workspaces = []) {
  return workspaces
    .map(item => {
      const value = item?.value ?? item?.workspaceId
      const label = item?.label ?? item?.title ?? value
      return value ? { value, label } : null
    })
    .filter(Boolean)
}

export function BotFormModal({
  open = true,
  mode = 'create',
  bot,
  isMain = false,
  hasOtherMain = false,
  hasAnyBot = false,
  workspaces = [],
  sections = [],
  readCatalogs,
  run,
  t,
  onClose,
  onSaved,
}) {
  const isEdit = mode === 'edit' && Boolean(bot)
  const formId = useId()
  const workspaceField = useId()
  const modelField = useId()
  const effortField = useId()
  const presetField = useId()
  const permissionField = useId()
  const sectionField = useId()
  const instructionsField = useId()
  const briefField = useId()

  const workspaceOptions = useMemo(() => {
    const base = normalizeWorkspaces(workspaces)
    return [...base, { value: '__custom__', label: t('workspaceCustom') }]
  }, [workspaces, t])

  const initialWorkspace = !isEdit
    ? (normalizeWorkspaces(workspaces)[0]?.value ?? '__custom__')
    : (bot?.workspaceId ?? '__custom__')

  const [name, setName] = useState(isEdit ? (bot.name ?? '') : '')
  const [role, setRole] = useState(isEdit ? (bot.role ?? '') : '')
  const [workspaceChoice, setWorkspaceChoice] = useState(initialWorkspace)
  const [workDir, setWorkDir] = useState(isEdit ? (bot.workDir ?? '') : '')
  const [extraDirs, setExtraDirs] = useState(isEdit ? [...(bot.extraDirs ?? [])] : [])
  const [extraDirInput, setExtraDirInput] = useState('')
  const [instructions, setInstructions] = useState(isEdit ? (bot.instructions ?? '') : '')
  const [model, setModel] = useState(isEdit ? (bot.model ?? '') : '')
  const [effort, setEffort] = useState(isEdit ? (bot.effort ?? '') : '')
  const [agentPreset, setAgentPreset] = useState(isEdit ? (bot.agentPreset ?? '') : '')
  const [permission, setPermission] = useState(isEdit ? (bot.permission ?? '') : '')
  const [color, setColor] = useState(isEdit ? (bot.color ?? 'green') : 'green')
  const [sectionChoice, setSectionChoice] = useState(isEdit ? (bot.sectionId ?? '') : '')
  const [newSectionName, setNewSectionName] = useState('')
  const [main, setMain] = useState(isEdit ? Boolean(isMain) : !hasAnyBot)
  const [brief, setBrief] = useState('')

  const [catalogs, setCatalogs] = useState({ models: [], agentPresets: [], permissions: { options: [] } })
  const [loadingCatalogs, setLoadingCatalogs] = useState(false)

  useEffect(() => {
    if (!open || typeof readCatalogs !== 'function') return
    let cancelled = false
    setLoadingCatalogs(true)
    readCatalogs({ fresh: true, fit: true }).then(data => {
      if (!cancelled && data) setCatalogs(data)
    }).catch(err => {
      if (!cancelled) console.debug?.('omnimux-bots: catalog load skipped', err?.code ?? err?.message)
    }).finally(() => {
      if (!cancelled) setLoadingCatalogs(false)
    })
    return () => { cancelled = true }
  }, [open, readCatalogs])

  const { busy, error, dismissError, submit } = useBotCommand(async payload => {
    const res = await run(payload.primary)
    if (payload.setMain) {
      await run(payload.setMain)
    }
    return res
  })

  const modelOptions = useMemo(() => {
    const opts = [{ value: '', label: t('modelDefault') }]
    const seen = new Set([''])
    for (const item of catalogs.models ?? []) {
      if (!item?.ref || seen.has(item.ref)) continue
      seen.add(item.ref)
      const baseLabel = item.label || item.name || item.id || item.ref
      opts.push({
        value: item.ref,
        label: item.selectable === false && item.needsKey ? `${baseLabel} (${t('modelNeedsKey')})` : baseLabel,
        disabled: item.selectable === false,
      })
    }
    if (model && !seen.has(model)) {
      opts.push({ value: model, label: model })
    }
    return opts
  }, [catalogs.models, model, t])

  const selectedModelMeta = useMemo(
    () => (catalogs.models ?? []).find(item => item.ref === model),
    [catalogs.models, model],
  )

  const effortOptions = useMemo(() => {
    const raw = selectedModelMeta?.reasoning?.efforts?.length
      ? selectedModelMeta.reasoning.efforts
      : EFFORT_LEVELS.map(id => ({ id, name: id }))
    const opts = [{ value: '', label: t('effortDefault') }]
    const seen = new Set([''])
    for (const item of raw) {
      if (!item?.id || seen.has(item.id)) continue
      seen.add(item.id)
      opts.push({ value: item.id, label: item.name || item.id })
    }
    if (effort && !seen.has(effort)) {
      opts.push({ value: effort, label: effort })
    }
    return opts
  }, [selectedModelMeta, effort, t])

  const presetOptions = useMemo(() => {
    const opts = [{ value: '', label: t('agentPresetDefault') }]
    const seen = new Set([''])
    for (const item of catalogs.agentPresets ?? []) {
      if (!item?.id || seen.has(item.id)) continue
      seen.add(item.id)
      const baseLabel = item.name || item.id
      opts.push({
        value: item.id,
        label: item.broken ? `${baseLabel} (${t('presetBroken')})` : baseLabel,
        disabled: Boolean(item.broken),
      })
    }
    if (agentPreset && !seen.has(agentPreset)) {
      opts.push({ value: agentPreset, label: agentPreset })
    }
    return opts
  }, [catalogs.agentPresets, agentPreset, t])

  const permissionOptions = useMemo(() => {
    const raw = catalogs.permissions?.options?.length
      ? catalogs.permissions.options
      : PERMISSION_PRESETS.map(value => ({ value, name: value }))
    const opts = [{ value: '', label: t('permissionDefault') }]
    const seen = new Set([''])
    for (const item of raw) {
      if (!item?.value || seen.has(item.value)) continue
      seen.add(item.value)
      opts.push({ value: item.value, label: item.name || item.value })
    }
    if (permission && !seen.has(permission)) {
      opts.push({ value: permission, label: permission })
    }
    return opts
  }, [catalogs.permissions, permission, t])

  const sectionOptions = useMemo(() => [
    { value: '', label: t('sectionNone') },
    ...[...(sections ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(sec => ({
      value: sec.id,
      label: sec.name,
    })),
    { value: '__new__', label: t('sectionNewOption') },
  ], [sections, t])

  const customDirMode = !isEdit && workspaceChoice === '__custom__'
  const hasDirForCreate = customDirMode ? workDir.trim() !== '' : Boolean(workspaceChoice)
  const hasDirForEdit = workDir.trim() !== '' || Boolean(bot?.workspaceId)
  const validSection = sectionChoice !== '__new__' || newSectionName.trim() !== ''
  const canSave = name.trim() !== '' && (isEdit ? hasDirForEdit : hasDirForCreate) && validSection
  const soleMainLocked = isEdit && isMain && !hasOtherMain
  const mainSwitchDisabled = busy || Boolean(bot?.private) || soleMainLocked

  const close = () => { if (!busy) onClose() }

  function addExtraDir() {
    const clean = extraDirInput.trim()
    if (!clean || extraDirs.includes(clean) || extraDirs.length >= MAX_EXTRA_DIRS) return
    setExtraDirs([...extraDirs, clean])
    setExtraDirInput('')
  }

  function handleModelChange(nextModel) {
    setModel(nextModel)
    if (!nextModel) {
      setEffort('')
      return
    }
    const nextMeta = (catalogs.models ?? []).find(item => item.ref === nextModel)
    const allowedEfforts = nextMeta?.reasoning?.efforts
    if (effort && Array.isArray(allowedEfforts) && allowedEfforts.length > 0 && !allowedEfforts.some(e => e.id === effort)) {
      setEffort('')
    }
  }

  function handleSubmit(event) {
    event.preventDefault()
    if (!canSave) return
    const cleanName = name.trim()
    const cleanRole = role.trim()
    const cleanInstructions = instructions.trim()
    const sectionPayload = sectionChoice === '__new__'
      ? { section: newSectionName.trim() }
      : { sectionId: sectionChoice || null }

    if (!isEdit) {
      const primary = {
        action: 'createBot',
        name: cleanName,
        ...(customDirMode ? { workDir: workDir.trim() } : { workspaceId: workspaceChoice }),
        ...(cleanRole ? { role: cleanRole } : {}),
        ...(cleanInstructions ? { instructions: cleanInstructions } : {}),
        ...(color ? { color } : {}),
        ...(model ? { model } : {}),
        ...(model && effort ? { effort } : {}),
        ...(agentPreset ? { agentPreset } : {}),
        ...(permission ? { permission } : {}),
        ...(extraDirs.length > 0 ? { extraDirs } : {}),
        ...(sectionChoice === '__new__' ? { section: newSectionName.trim() } : (sectionChoice ? { sectionId: sectionChoice } : {})),
        ...(main ? { main: true } : {}),
        ...(brief.trim() ? { brief: brief.trim() } : {}),
      }
      void submit({ primary }, result => onSaved?.(result))
      return
    }

    const workDirTrimmed = workDir.trim()
    const prevWorkDir = bot.workDir ?? ''
    const workDirChanged = workDirTrimmed !== prevWorkDir
    const primary = {
      action: 'updateBot',
      botId: bot.id,
      name: cleanName,
      role: cleanRole,
      instructions: cleanInstructions,
      color: color || null,
      model: model || null,
      effort: model ? (effort || null) : null,
      agentPreset: agentPreset || null,
      permission: permission || null,
      ...(workDirChanged ? { workDir: workDirTrimmed || null } : {}),
      extraDirs,
      ...sectionPayload,
    }
    const setMainPayload = main !== Boolean(isMain)
      ? { action: 'setMain', botId: bot.id, main }
      : undefined
    void submit({ primary, setMain: setMainPayload }, result => onSaved?.(result))
  }

  return <ModalDialog
    open={open}
    size="md"
    title={t(isEdit ? 'editBot' : 'createBot')}
    titleIcon={<IconAgentPresetOutlineRegular size={16} />}
    onClose={close}
    closeLabel={t('close')}
    footer={<div className="omx-bot-form-actions">
      <Button disabled={busy} onClick={close}>{t('cancel')}</Button>
      <Button type="submit" form={formId} variant="primary" disabled={!canSave} loading={busy}>
        {t(isEdit ? 'save' : 'createBot')}
      </Button>
    </div>}
  >
    <form id={formId} className="omx-bot-form" onSubmit={handleSubmit}>
      <div className="omx-bot-form-grid">
        <InputField
          label={t('name')}
          placeholder={t('namePlaceholder')}
          required
          maxLength={BOT_NAME_MAX}
          value={name}
          disabled={busy}
          onChange={event => setName(event.target.value)}
        />
        <InputField
          label={t('role')}
          placeholder={t('rolePlaceholder')}
          maxLength={BOT_ROLE_MAX}
          value={role}
          disabled={busy}
          onChange={event => setRole(event.target.value)}
        />
      </div>

      {!isEdit && <div className="omx-bot-field">
        <label className="omx-bot-field-label" htmlFor={workspaceField}>{t('workspace')}</label>
        <DropdownSelect
          id={workspaceField}
          aria-label={t('workspace')}
          value={workspaceChoice}
          options={workspaceOptions}
          onChange={setWorkspaceChoice}
          placeholder={t('chooseWorkspace')}
          disabled={busy}
        />
      </div>}

      {(isEdit || customDirMode) && <InputField
        label={t('workDir')}
        placeholder={t('workDirPlaceholder')}
        value={workDir}
        disabled={busy}
        required={customDirMode}
        onChange={event => setWorkDir(event.target.value)}
      />}

      <div className="omx-bot-field">
        <span className="omx-bot-field-label">{t('extraDirs')}</span>
        {extraDirs.length > 0 && <div className="omx-bot-dir-list">
          {extraDirs.map(dir => <div key={dir} className="omx-bot-dir-chip">
            <span className="omx-bot-dir-path" title={dir}>{dir}</span>
            <IconButton
              size="xs"
              variant="ghost"
              aria-label={t('removeDir', { path: dir })}
              disabled={busy}
              onClick={() => setExtraDirs(extraDirs.filter(item => item !== dir))}
            >
              <IconCloseOutline16 size={12} />
            </IconButton>
          </div>)}
        </div>}
        <div className="omx-bot-dir-add">
          <div className="omx-bot-dir-input">
            <InputField
              aria-label={t('extraDirs')}
              placeholder={t('extraDirsPlaceholder')}
              hint={t('extraDirsHint', { max: MAX_EXTRA_DIRS })}
              value={extraDirInput}
              disabled={busy || extraDirs.length >= MAX_EXTRA_DIRS}
              onChange={event => setExtraDirInput(event.target.value)}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !extraDirInput.trim() || extraDirs.length >= MAX_EXTRA_DIRS}
            onClick={addExtraDir}
          >
            {t('addDir')}
          </Button>
        </div>
      </div>

      <div className="omx-bot-field">
        <label className="omx-bot-field-label" htmlFor={instructionsField}>{t('instructions')}</label>
        <textarea
          id={instructionsField}
          value={instructions}
          maxLength={32000}
          placeholder={t('instructionsPlaceholder')}
          disabled={busy}
          onChange={event => setInstructions(event.target.value)}
        />
      </div>

      {loadingCatalogs && <p className="omx-bot-caption" role="status">{t('catalogsLoading')}</p>}

      <div className="omx-bot-form-grid">
        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={modelField}>{t('model')}</label>
          <DropdownSelect
            id={modelField}
            aria-label={t('model')}
            value={model}
            options={modelOptions}
            onChange={handleModelChange}
            disabled={busy}
          />
        </div>
        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={effortField}>{t('effort')}</label>
          <DropdownSelect
            id={effortField}
            aria-label={t('effort')}
            value={effort}
            options={effortOptions}
            onChange={setEffort}
            disabled={busy || !model}
          />
        </div>
        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={presetField}>{t('agentPreset')}</label>
          <DropdownSelect
            id={presetField}
            aria-label={t('agentPreset')}
            value={agentPreset}
            options={presetOptions}
            onChange={setAgentPreset}
            disabled={busy}
          />
        </div>
        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={permissionField}>{t('permission')}</label>
          <DropdownSelect
            id={permissionField}
            aria-label={t('permission')}
            value={permission}
            options={permissionOptions}
            onChange={setPermission}
            disabled={busy}
          />
        </div>
      </div>

      <div className="omx-bot-field">
        <label className="omx-bot-field-label" htmlFor={sectionField}>{t('section')}</label>
        <DropdownSelect
          id={sectionField}
          aria-label={t('section')}
          value={sectionChoice}
          options={sectionOptions}
          onChange={setSectionChoice}
          disabled={busy}
        />
        {sectionChoice === '__new__' && <InputField
          aria-label={t('sectionName')}
          placeholder={t('sectionNewPlaceholder')}
          maxLength={SECTION_NAME_MAX}
          value={newSectionName}
          disabled={busy}
          onChange={event => setNewSectionName(event.target.value)}
        />}
      </div>

      <div className="omx-bot-field">
        <span className="omx-bot-field-label">{t('color')}</span>
        <div className="omx-bot-swatches" role="group" aria-label={t('color')}>
          {DEFAULT_BOT_COLORS.map(swatch => (
            <Button
              key={swatch}
              size="xs"
              variant="ghost"
              className="omx-bot-swatch"
              data-color={swatch}
              aria-label={t('colorLabel', { color: swatch })}
              aria-pressed={color === swatch}
              disabled={busy}
              onClick={() => setColor(swatch)}
            />
          ))}
        </div>
      </div>

      <div className="omx-bot-switch-row">
        <div className="omx-bot-switch-meta">
          <span className="omx-bot-switch-title">{t('mainBot')}</span>
          <span className="omx-bot-switch-hint">{soleMainLocked ? t('mainBotSoleHint') : t('mainBotHint')}</span>
        </div>
        <Switch
          checked={main}
          onChange={setMain}
          label={t('mainBot')}
          disabled={mainSwitchDisabled}
        />
      </div>

      {!isEdit && <div className="omx-bot-field">
        <label className="omx-bot-field-label" htmlFor={briefField}>{t('briefCreate')}</label>
        <textarea
          id={briefField}
          value={brief}
          maxLength={16000}
          placeholder={t('briefCreatePlaceholder')}
          disabled={busy}
          onChange={event => setBrief(event.target.value)}
        />
      </div>}

      <CommandError t={t} code={error} dismiss={dismissError} />
    </form>
  </ModalDialog>
}

export function DeleteBotConfirmModal({ open, bot, run, t, onClose, onDeleted }) {
  const { busy, error, dismissError, submit } = useBotCommand(run)
  if (!bot) return null
  return <>
    <ConfirmModal
      open={open}
      onClose={onClose}
      title={t('deleteBotTitle', { name: bot.name })}
      message={t('deleteBotConfirm')}
      confirmLabel={t('deleteBot')}
      cancelLabel={t('cancel')}
      confirmVariant="danger"
      confirmLoading={busy}
      onConfirm={() => {
        void submit({ action: 'deleteBot', botId: bot.id }, result => onDeleted?.(result))
      }}
    />
    <CommandError t={t} code={error} dismiss={dismissError} />
  </>
}

export function SectionFormModal({ open = true, mode = 'create', section, run, t, onClose, onSaved }) {
  const isRename = mode === 'rename' && Boolean(section)
  const [name, setName] = useState(isRename ? (section.name ?? '') : '')
  const [color, setColor] = useState(isRename ? (section.color ?? 'blue') : 'blue')
  const { busy, error, dismissError, submit } = useBotCommand(run)
  const canSave = name.trim() !== ''
  const close = () => { if (!busy) onClose() }

  return <ModalDialog open={open} size="sm" title={t(isRename ? 'renameSection' : 'createSection')} onClose={close} closeLabel={t('close')}>
    <form className="omx-bot-form" onSubmit={event => {
      event.preventDefault()
      if (!canSave) return
      void submit({
        action: 'saveSection',
        ...(isRename ? { id: section.id } : {}),
        name: name.trim(),
        color,
      }, result => onSaved?.(result))
    }}>
      <InputField
        label={t('sectionName')}
        placeholder={t('sectionNamePlaceholder')}
        required
        maxLength={SECTION_NAME_MAX}
        value={name}
        disabled={busy}
        onChange={event => setName(event.target.value)}
      />
      <div className="omx-bot-field">
        <span className="omx-bot-field-label">{t('color')}</span>
        <div className="omx-bot-swatches" role="group" aria-label={t('color')}>
          {SECTION_COLORS.map(swatch => (
            <Button
              key={swatch}
              size="xs"
              variant="ghost"
              className="omx-bot-swatch"
              data-color={swatch}
              aria-label={t('colorLabel', { color: swatch })}
              aria-pressed={color === swatch}
              disabled={busy}
              onClick={() => setColor(swatch)}
            />
          ))}
        </div>
      </div>
      <CommandError t={t} code={error} dismiss={dismissError} />
      <div className="omx-bot-form-actions">
        <Button disabled={busy} onClick={close}>{t('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!canSave} loading={busy}>
          {t(isRename ? 'save' : 'createSection')}
        </Button>
      </div>
    </form>
  </ModalDialog>
}

export function CreateDialog({ target, t, workspaces = [], sections = [], readCatalogs, run, onClose, onCreated }) {
  const [name, setName] = useState('')
  const [brief, setBrief] = useState('')
  const { busy, error, dismissError, submit } = useBotCommand(run)

  if (target?.botId === undefined) {
    return <BotFormModal
      open
      mode="create"
      workspaces={workspaces}
      sections={sections}
      readCatalogs={readCatalogs}
      run={run}
      t={t}
      onClose={onClose}
      onSaved={result => onCreated?.({ sessionId: result?.bot?.sessionId ?? result?.sessionId, result })}
    />
  }

  const canCreate = name.trim() !== ''
  const close = () => { if (!busy) onClose() }
  return <ModalDialog open size="sm" title={t('createTask')} onClose={close} closeLabel={t('close')}>
    <form className="omx-bot-form" onSubmit={event => {
      event.preventDefault()
      if (!canCreate) return
      const value = name.trim()
      void submit(
        { action: 'createTask', botId: target.botId, title: value, ...(brief.trim() ? { brief: brief.trim() } : {}) },
        onCreated,
      )
    }}>
      <InputField label={t('taskName')} required maxLength={100}
        value={name} disabled={busy} onChange={event => setName(event.target.value)} />
      <label className="omx-bot-field">
        <span className="omx-bot-field-label">{t('brief')}</span>
        <textarea value={brief} maxLength={6000} disabled={busy} onChange={event => setBrief(event.target.value)} />
      </label>
      <CommandError t={t} code={error} dismiss={dismissError} />
      <div className="omx-bot-form-actions">
        <Button disabled={busy} onClick={close}>{t('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!canCreate} loading={busy}>{t('createTask')}</Button>
      </div>
    </form>
  </ModalDialog>
}

export function TaskReportModal({ open, task, botId, readTaskReport, t, onClose }) {
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [errorCode, setErrorCode] = useState()
  const [content, setContent] = useState('')
  const [totalLength, setTotalLength] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [status, setStatus] = useState(task?.status)

  useEffect(() => {
    if (!open || !task?.id || typeof readTaskReport !== 'function') return
    let cancelled = false
    setLoading(true)
    setErrorCode(undefined)
    setContent('')
    setTotalLength(0)
    setHasMore(false)
    setStatus(task.status)
    readTaskReport(task.id, { botId, offset: 0, limit: 8000 }).then(page => {
      if (cancelled || !page) return
      setContent(String(page.content ?? ''))
      setTotalLength(Number(page.totalLength ?? 0))
      setHasMore(Boolean(page.hasMore))
      if (page.status) setStatus(page.status)
    }).catch(cause => {
      if (!cancelled) setErrorCode(cause?.code ?? 'internal')
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [open, task?.id, task?.status, botId, readTaskReport])

  async function handleLoadMore() {
    if (!task?.id || typeof readTaskReport !== 'function' || loadingMore) return
    setLoadingMore(true)
    setErrorCode(undefined)
    try {
      const page = await readTaskReport(task.id, { botId, offset: content.length, limit: 8000 })
      if (!page) return
      setContent(prev => prev + String(page.content ?? ''))
      setTotalLength(Number(page.totalLength ?? 0))
      setHasMore(Boolean(page.hasMore))
    } catch (cause) {
      setErrorCode(cause?.code ?? 'internal')
    } finally {
      setLoadingMore(false)
    }
  }

  if (!open || !task) return null
  const badgeVariant = status === 'done'
    ? 'success'
    : (status === 'failed' ? 'error' : (status === 'waiting_approval' ? 'warning' : 'default'))
  const statusKey = status === 'waiting_approval' ? 'waitingApproval' : (status === 'waiting_work' ? 'waiting' : status)

  return <ModalDialog
    open={open}
    size="lg"
    title={task.title || t('taskReportTitle')}
    onClose={onClose}
    closeLabel={t('close')}
    footer={<div className="omx-bot-form-actions">
      {hasMore && <Button size="sm" variant="outline" loading={loadingMore} onClick={handleLoadMore}>
        {t('loadMoreReport')}
      </Button>}
      <Button size="sm" variant="primary" onClick={onClose}>{t('close')}</Button>
    </div>}
  >
    <div className="omx-report-body">
      <div className="omx-task-meta">
        {statusKey && <Badge size="sm" variant={badgeVariant}>{t(statusKey)}</Badge>}
        {totalLength > 0 && <span className="omx-bot-caption">
          {t('reportTruncatedHint', { loaded: content.length, total: totalLength })}
        </span>}
      </div>
      {loading && <p className="omx-bot-caption" role="status">{t('reportLoading')}</p>}
      {errorCode && <p className="omx-task-error" role="alert">{t(errorKey(errorCode))}</p>}
      {!loading && !errorCode && <pre className="omx-report-pre">{content}</pre>}
    </div>
  </ModalDialog>
}
