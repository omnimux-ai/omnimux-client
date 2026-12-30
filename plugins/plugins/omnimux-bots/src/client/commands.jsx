import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Badge, Button, ConfirmModal, DropdownSelect, IconButton, IconCloseOutline16, InputField, ModalDialog } from 'dsh-ui-kit/controls'
import { hasDesktopFilePicker, requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import {
  IconAgentPresetOutlineRegular, IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular, IconUsersOutlineRegular, Switch, Toast,
} from '@deepseek-ai/dsh-client-ui-primitives'
import {
  BOT_NAME_MAX,
  BOT_ROLE_MAX,
  DEFAULT_BOT_COLORS,
  EFFORT_LEVELS,
  MAX_EXTRA_DIRS,
  SECTION_COLORS,
  SECTION_NAME_MAX,
} from '../protocol.js'
import { encodeAvatarShape, parseAvatarShape, randomAvatarDna, resolveAvatarDna } from '../avatar.js'
import {
  applyReadOnlyBoundary,
  buildTemplateInstructions,
  dedupeBotName,
  localizeTemplate,
} from '../templates.js'
import { isImeComposing } from './a11y-helpers.js'
import { BotAvatar } from './avatar-art.jsx'
import { BotAgentPicker } from './BotAgentPicker.jsx'
import { BotAvatarPopover } from './BotAvatarPopover.jsx'
import { FolderLayersGlyph, FolderPlusGlyph } from './BotFolderCard.jsx'
import { BotProjectPopover } from './BotProjectPopover.jsx'
import { BotTemplatesDialog } from './BotTemplatesDialog.jsx'
import { PermissionPicker } from './PermissionPicker.jsx'
import { isNeverPermissionPreset } from './store.js'

const SECTION_COLOR_KEYS = Object.freeze({
  blue: 'colorBlue',
  orange: 'colorOrange',
  green: 'colorGreen',
  violet: 'colorViolet',
  rose: 'colorRose',
})

export function useBotCommand(run) {
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState()
  const [errorDetails, setErrorDetails] = useState()
  async function submit(input, onDone, onError) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(undefined)
    setErrorDetails(undefined)
    let result
    try {
      result = await run(input)
    } catch (cause) {
      if (typeof onError === 'function' && onError(cause) === true) {
        return
      }
      setError(cause?.code ?? 'internal')
      setErrorDetails(cause?.details)
      return
    } finally {
      inFlight.current = false
      setBusy(false)
    }
    onDone?.(result)
  }
  return {
    busy,
    error,
    errorDetails,
    dismissError: () => {
      setError(undefined)
      setErrorDetails(undefined)
    },
    submit,
  }
}

export function errorKey(code, details) {
  if (code === 'busy') {
    if (details?.reason === 'delegated-work-wait') return 'delegatedWorkWait'
    return 'busy'
  }
  if (code === 'workspace-not-found') return 'workspaceMissing'
  if (code === 'forbidden') return 'forbidden'
  if (code === 'readonly') return 'readonly'
  if (code === 'conflict') return 'conflict'
  if (code === 'limit') return 'limit'
  if (code === 'unavailable') {
    if (details?.reason === 'observation-aborted') return 'observationAborted'
    return 'unavailable'
  }
  if (code === 'memory/empty') return 'memoryEmpty'
  if (code === 'memory/refused') return 'memoryRefused'
  if (code === 'memory/denied') return 'memoryDenied'
  if (code === 'memory/bot-gone') return 'memoryGone'
  if (code === 'memory/no-match') return 'memoryNoMatch'
  if (code === 'memory/recent-removal') return 'memoryRecentRemoval'
  if (code === 'memory/pending') return 'memoryPending'
  if (code === 'memory/failed') return 'memoryFailed'
  if (code === 'memory/unreadable') return 'memoryUnreadable'
  if (code === 'stale' || code === 'not-found' || code === 'closed') return 'stale'
  if (code === 'invalid' || code === 'body-too-large' || code === 'local-agent/invalid') return 'invalid'
  if (code === 'local-agent/conflict') return 'conflict'
  if (code === 'local-agent/forbidden') return 'forbidden'
  if (code === 'local-agent/busy') return 'busy'
  if (code === 'local-agent/not-found') return 'stale'
  if (code === 'local-agent/unavailable' || code === 'timeout') return 'unavailable'
  if (code === 'network' || code === 'unknown-delivery' || code === 'creation-unknown') return 'unknown'
  return 'failedAction'
}

export function CommandError({ t, code, details, dismiss }) {
  return code ? <Toast text={t(errorKey(code, details))} onDone={dismiss} /> : null
}

function ModalInlineError({ t, code, details, dismiss }) {
  if (!code) return null
  return (
    <div className="omx-task-error omx-modal-inline-error" role="alert">
      <span className="omx-modal-inline-error-text">{t(errorKey(code, details))}</span>
      {typeof dismiss === 'function' && (
        <Button size="xs" variant="ghost" staticScale onClick={dismiss}>
          {t('dismiss')}
        </Button>
      )}
    </div>
  )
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

function suggestFreeBotName(baseName, bots = []) {
  const clean = String(baseName ?? '').trim()
  if (!clean) return ''
  const used = new Set((bots ?? []).map(b => String(b?.name ?? '').trim().toLowerCase()).filter(Boolean))
  if (!used.has(clean.toLowerCase())) return clean
  for (let i = 2; i < 200; i += 1) {
    const candidate = `${clean} ${i}`
    if (!used.has(candidate.toLowerCase())) return candidate
  }
  return clean
}

function submitShortcutLabel() {
  const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '')
  return isMac ? '⌘↵' : 'Ctrl↵'
}

export function BotFormModal({
  open = true,
  mode = 'create',
  bot,
  defaultSectionId = '',
  initialTemplate = null,
  onOpenTemplates,
  onClearTemplate,
  lang,
  isMain = false,
  hasOtherMain = false,
  hasAnyBot = false,
  bots = [],
  rooms = [],
  workspaces = [],
  sections = [],
  localAgents: localAgentsProp,
  readCatalogs,
  readLocalAgents,
  refreshLocalAgents,
  readLocalAgentModels,
  run,
  t,
  onClose,
  onSaved,
}) {
  const isEdit = mode === 'edit' && Boolean(bot)
  const activeLang = lang ?? (typeof document !== 'undefined' ? document.documentElement?.lang : 'zh')
  const [selectedTemplate, setSelectedTemplate] = useState(() => (!isEdit && initialTemplate ? initialTemplate : null))
  const [readOnlyStart, setReadOnlyStart] = useState(() => (!isEdit && Boolean(initialTemplate?.readOnlyDefault)))
  const initialTplLocalized = !isEdit && initialTemplate ? localizeTemplate(initialTemplate, activeLang) : null
  const formId = useId()
  const agentField = useId()
  const presetField = useId()
  const sectionField = useId()
  const instructionsField = useId()
  const briefField = useId()

  const normalizedWorkspaces = useMemo(() => normalizeWorkspaces(workspaces), [workspaces])
  const [isPrivate, setIsPrivate] = useState(Boolean(bot?.private))

  const initialWorkspace = !isEdit
    ? ''
    : (bot?.workspaceId ?? '')

  const [name, setName] = useState(
    isEdit ? (bot.name ?? '') : (initialTplLocalized ? dedupeBotName(initialTplLocalized.name, bots) : ''),
  )
  const [role, setRole] = useState(
    isEdit ? (bot.role ?? '') : (initialTplLocalized?.role ?? ''),
  )
  const [workspaceChoice, setWorkspaceChoice] = useState(initialWorkspace)
  const [workDir, setWorkDir] = useState(isEdit ? (bot.workDir ?? '') : '')
  const [extraDirs, setExtraDirs] = useState(isEdit ? [...(bot.extraDirs ?? [])] : [])
  const [extraDirInput, setExtraDirInput] = useState('')
  const [instructions, setInstructions] = useState(
    isEdit
      ? (bot.instructions ?? '')
      : (initialTemplate ? buildTemplateInstructions(initialTemplate, { readOnlyStart: initialTemplate.readOnlyDefault !== false, lang: activeLang }) : ''),
  )
  const [model, setModel] = useState(isEdit ? (bot.model ?? '') : '')
  const [effort, setEffort] = useState(isEdit ? (bot.effort ?? '') : '')
  const [agentPreset, setAgentPreset] = useState(isEdit ? (bot.agentPreset ?? '') : '')
  const [permission, setPermission] = useState(isEdit ? (bot.permission ?? '') : '')
  const [color, setColor] = useState(isEdit ? (bot.color ?? 'blue') : (initialTemplate?.color ?? 'blue'))
  const [avatarDna, setAvatarDna] = useState(() => (
    isEdit
      ? resolveAvatarDna(bot)
      : (initialTemplate ? (parseAvatarShape(initialTemplate.avatar) ?? randomAvatarDna()) : randomAvatarDna())
  ))
  // Compared at submit time so an avatar changed elsewhere while this dialog is open is never overwritten by a stale value.
  const initialAvatarShape = useRef(isEdit ? encodeAvatarShape(resolveAvatarDna(bot)) : undefined)
  const [sectionChoice, setSectionChoice] = useState(isEdit ? (bot.sectionId ?? '') : (defaultSectionId ?? ''))
  const [newSectionName, setNewSectionName] = useState('')
  const [main, setMain] = useState(isEdit ? Boolean(isMain) : !hasAnyBot)
  const [brief, setBrief] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(() => Boolean(
    isEdit || (!isEdit && Boolean(defaultSectionId)),
  ))
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const nameInputRef = useRef(null)
  const canPickNativeFolder = hasDesktopFilePicker()

  async function pickFolder(onPicked, prompt) {
    if (!canPickNativeFolder) return
    const res = await requestFilePicker(
      { kind: 'directory', multiple: false, prompt },
      async () => ({ ok: false, status: 503, body: { path: null } }),
    )
    if (res?.ok && res.body?.path) onPicked(res.body.path)
  }

  const [catalogs, setCatalogs] = useState({ models: [], agentPresets: [], permissions: { options: [] } })
  const [pickedModelMeta, setPickedModelMeta] = useState(null)
  const [localAgentsState, setLocalAgentsState] = useState(() => localAgentsProp ?? {})
  const [loadingCatalogs, setLoadingCatalogs] = useState(() => Boolean(open && typeof readCatalogs === 'function'))

  useEffect(() => {
    if (localAgentsProp && (Array.isArray(localAgentsProp.builtIn) || Array.isArray(localAgentsProp.custom) || Array.isArray(localAgentsProp.profiles))) {
      setLocalAgentsState(localAgentsProp)
    }
  }, [localAgentsProp])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    if (typeof readCatalogs === 'function') {
      setLoadingCatalogs(true)
      readCatalogs({ fresh: true, fit: true }).then(data => {
        if (!cancelled && data) setCatalogs(data)
      }).catch(err => {
        if (!cancelled) console.debug?.('omnimux-bots: catalog load skipped', err?.code ?? err?.message)
      }).finally(() => {
        if (!cancelled) setLoadingCatalogs(false)
      })
    }
    if (typeof readLocalAgents === 'function') {
      readLocalAgents().then(data => {
        if (!cancelled && data) setLocalAgentsState(data)
      }).catch(err => {
        if (!cancelled) console.debug?.('omnimux-bots: readLocalAgents skipped', err?.code ?? err?.message)
      })
    }
    return () => { cancelled = true }
  }, [open, readCatalogs, readLocalAgents])

  useEffect(() => {
    if (!open) return
    const timer = requestAnimationFrame(() => nameInputRef.current?.focus?.())
    return () => cancelAnimationFrame(timer)
  }, [open])

  const { busy, error, errorDetails, dismissError, submit } = useBotCommand(async payload => {
    const res = await run(payload.primary)
    if (payload.setMain) {
      await run(payload.setMain)
    }
    return res
  })

  const selectedModelMeta = useMemo(
    () => (pickedModelMeta && pickedModelMeta.ref === model
      ? pickedModelMeta
      : (catalogs.models ?? []).find(item => item.ref === model)),
    [pickedModelMeta, catalogs.models, model],
  )
  const isLocalModel = Boolean(model && (model.startsWith('local-') || selectedModelMeta?.isLocal === true))
  const hideEffort = isLocalModel && !(selectedModelMeta?.reasoning?.efforts?.length > 0)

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

  const sectionOptions = useMemo(() => [
    { value: '', label: t('sectionNone') },
    ...[...(sections ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(sec => ({
      value: sec.id,
      label: sec.name,
    })),
    { value: '__new__', label: t('sectionNewOption') },
  ], [sections, t])

  const trimmedName = name.trim()
  const nameTaken = useMemo(() => {
    if (!trimmedName) return false
    const lower = trimmedName.toLowerCase()
    return (bots ?? []).some(item => {
      if (isEdit && item?.id === bot?.id) return false
      return String(item?.name ?? '').trim().toLowerCase() === lower
    })
  }, [trimmedName, bots, isEdit, bot?.id])
  const suggestedName = useMemo(
    () => (nameTaken ? suggestFreeBotName(trimmedName, bots) : ''),
    [nameTaken, trimmedName, bots],
  )

  const isFirstCreate = !isEdit && !hasAnyBot && bots.length === 0
  const inGroup = isEdit && Boolean(bot?.id) && rooms.some(r => Array.isArray(r.members) && r.members.includes(bot.id))
  const editPrivateBlocker = isEdit && !isPrivate
    ? (main || isMain
        ? t('privacyMainBlocked')
        : (inGroup
            ? t('privacyGroupBlocked')
            : (extraDirs.length > 0
                ? t('privacyExtraDirsBlocked')
                : (workDir.trim() === '' ? t('privacyWorkDirRequired') : undefined))))
    : undefined
  const privateSwitchDisabled = busy || isFirstCreate || Boolean(editPrivateBlocker)
  const privateSwitchHint = isFirstCreate
    ? t('privacyFirstBotBlocked')
    : (editPrivateBlocker ?? t('privacyBoundaryHint'))

  const lastPropTemplateIdRef = useRef(!isEdit && initialTemplate ? initialTemplate.id : null)
  useEffect(() => {
    if (isEdit) return
    const nextId = initialTemplate?.id ?? null
    if (lastPropTemplateIdRef.current === nextId) return
    lastPropTemplateIdRef.current = nextId
    setSelectedTemplate(initialTemplate ?? null)
    if (initialTemplate) {
      const loc = localizeTemplate(initialTemplate, activeLang)
      const nextReadOnly = initialTemplate.readOnlyDefault !== false
      setName(dedupeBotName(loc.name, bots))
      setRole(loc.role)
      setColor(initialTemplate.color)
      setAvatarDna(parseAvatarShape(initialTemplate.avatar) ?? randomAvatarDna())
      setReadOnlyStart(nextReadOnly)
      setInstructions(buildTemplateInstructions(initialTemplate, { readOnlyStart: nextReadOnly, lang: activeLang }))
    }
  }, [isEdit, initialTemplate, activeLang, bots])

  function applyChosenTemplate(tpl) {
    if (!tpl) return
    const loc = localizeTemplate(tpl, activeLang)
    const nextReadOnly = tpl.readOnlyDefault !== false
    setSelectedTemplate(tpl)
    setName(dedupeBotName(loc.name, bots))
    setRole(loc.role)
    if (tpl.color) setColor(tpl.color)
    setAvatarDna(parseAvatarShape(tpl.avatar) ?? randomAvatarDna())
    setReadOnlyStart(nextReadOnly)
    setInstructions(buildTemplateInstructions(tpl, { readOnlyStart: nextReadOnly, lang: activeLang }))
    setTemplatesOpen(false)
    requestAnimationFrame(() => nameInputRef.current?.focus?.())
  }

  function handleReadOnlyStartToggle(next) {
    setReadOnlyStart(next)
    setInstructions(prev => applyReadOnlyBoundary(prev, next, { lang: activeLang }))
  }

  function handleClearSelectedTemplate() {
    setSelectedTemplate(null)
    setReadOnlyStart(false)
    setInstructions(prev => applyReadOnlyBoundary(prev, false, { lang: activeLang }))
    onClearTemplate?.()
  }

  const hasCustomDir = workDir.trim() !== ''
  const customDirMode = !isEdit && (isPrivate || workspaceChoice === '__custom__' || (!workspaceChoice && hasCustomDir))
  const hasDirForCreate = isPrivate ? hasCustomDir : true
  const hasDirForEdit = isPrivate ? hasCustomDir : true
  const validSection = sectionChoice !== '__new__' || newSectionName.trim() !== ''
  const canSave = trimmedName !== '' && !nameTaken && (isEdit ? hasDirForEdit : hasDirForCreate) && validSection
  const soleMainLocked = isEdit && isMain && !hasOtherMain
  const mainSwitchDisabled = busy || isPrivate || soleMainLocked

  const close = () => { if (!busy) onClose() }

  function handlePrivateToggle(next) {
    if (next && (isFirstCreate || editPrivateBlocker)) return
    setIsPrivate(next)
    if (next) {
      setMain(false)
      if (!isEdit) {
        setWorkspaceChoice('__custom__')
        setExtraDirs([])
        setExtraDirInput('')
      }
      const selectedOpt = (catalogs.permissions?.options ?? []).find(opt => opt?.value === permission)
      if (isNeverPermissionPreset(selectedOpt ?? permission)) {
        setPermission('')
      }
    } else if (!isEdit && workspaceChoice === '__custom__' && !workDir.trim()) {
      setWorkspaceChoice('')
    }
  }

  function addExtraDir() {
    const clean = extraDirInput.trim()
    if (!clean || extraDirs.includes(clean) || extraDirs.length >= MAX_EXTRA_DIRS) return
    setExtraDirs([...extraDirs, clean])
    setExtraDirInput('')
  }

  function handleAgentChange({ model: nextModel, effort: nextEffort, permission: nextPerm, modelMeta }) {
    const nextIsLocal = Boolean(nextModel && nextModel.startsWith('local-'))
    setModel(nextModel)
    if (modelMeta !== undefined) setPickedModelMeta(modelMeta ?? null)
    else if (!nextModel) setPickedModelMeta(null)
    setEffort(nextEffort)
    if (isPrivate && nextPerm && isNeverPermissionPreset(nextPerm)) {
      setPermission('')
    } else {
      setPermission(nextPerm)
    }
    if (nextIsLocal) {
      setAgentPreset('')
      setExtraDirs([])
      setExtraDirInput('')
    }
  }

  async function handleRefreshAllAgents() {
    const jobs = []
    if (typeof refreshLocalAgents === 'function') {
      jobs.push(refreshLocalAgents().then(data => { if (data) setLocalAgentsState(data) }).catch(() => {}))
    }
    if (typeof readCatalogs === 'function') {
      jobs.push(readCatalogs({ fresh: true, fit: true }).then(data => { if (data) setCatalogs(data) }).catch(() => {}))
    }
    await Promise.all(jobs)
  }

  function submitForm() {
    if (!canSave || busy) return
    const cleanName = trimmedName
    const cleanRole = role.trim()
    const cleanInstructions = instructions.trim()
    const sectionPayload = sectionChoice === '__new__'
      ? { section: newSectionName.trim() }
      : { sectionId: sectionChoice || null }

    if (!isEdit) {
      const selectedOpt = (catalogs.permissions?.options ?? []).find(opt => opt?.value === permission)
      const safePermission = permission && !(isPrivate && isNeverPermissionPreset(selectedOpt ?? permission))
        ? permission
        : ''
      const locationPayload = isPrivate || customDirMode
        ? { workDir: workDir.trim() }
        : (workspaceChoice && workspaceChoice !== '__custom__'
            ? { workspaceId: workspaceChoice }
            : { workDir: null })
      const primary = {
        action: 'createBot',
        name: cleanName,
        ...locationPayload,
        ...(cleanRole ? { role: cleanRole } : {}),
        ...(cleanInstructions ? { instructions: cleanInstructions } : {}),
        ...(color ? { color } : {}),
        avatar: { shape: encodeAvatarShape(avatarDna) },
        ...(model ? { model } : {}),
        ...(model && !hideEffort && effort ? { effort } : {}),
        ...(!isLocalModel && agentPreset ? { agentPreset } : {}),
        ...(safePermission ? { permission: safePermission } : {}),
        ...(!isPrivate && !isLocalModel && extraDirs.length > 0 ? { extraDirs } : {}),
        ...(sectionChoice === '__new__' ? { section: newSectionName.trim() } : (sectionChoice ? { sectionId: sectionChoice } : {})),
        ...(!isPrivate && main ? { main: true } : {}),
        ...(isPrivate ? { private: true } : {}),
        ...(brief.trim() ? { brief: brief.trim() } : {}),
        firstRun: brief.trim() === '',
        ...(selectedTemplate ? { templateId: selectedTemplate.id } : {}),
        ...(readOnlyStart ? { readOnlyStart: true } : {}),
      }
      void submit({ primary }, result => onSaved?.(result))
      return
    }

    const avatarShape = encodeAvatarShape(avatarDna)
    const avatarChanged = avatarShape !== initialAvatarShape.current
    const workDirTrimmed = workDir.trim()
    const prevWorkDir = bot.workDir ?? ''
    const workDirChanged = workDirTrimmed !== prevWorkDir
    const privateChanged = isPrivate !== Boolean(bot.private)
    const selectedOpt = (catalogs.permissions?.options ?? []).find(opt => opt?.value === permission)
    const safePermission = (isPrivate && isNeverPermissionPreset(selectedOpt ?? permission))
      ? null
      : (permission || null)
    const primary = {
      action: 'updateBot',
      botId: bot.id,
      name: cleanName,
      role: cleanRole,
      instructions: cleanInstructions,
      color: color || null,
      ...(avatarChanged ? { avatar: { shape: avatarShape } } : {}),
      model: model || null,
      effort: model && !hideEffort ? (effort || null) : null,
      agentPreset: isLocalModel ? null : (agentPreset || null),
      permission: safePermission,
      ...(workDirChanged ? { workDir: workDirTrimmed || null } : {}),
      extraDirs: (isPrivate || isLocalModel) ? [] : extraDirs,
      ...sectionPayload,
      ...(privateChanged ? { private: isPrivate } : {}),
    }
    const setMainPayload = !isPrivate && main !== Boolean(isMain)
      ? { action: 'setMain', botId: bot.id, main }
      : undefined
    void submit({ primary, setMain: setMainPayload }, result => onSaved?.(result))
  }

  function handleSubmit(event) {
    event.preventDefault()
    submitForm()
  }

  function handleFormKeyDown(event) {
    if (isImeComposing(event)) return
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      submitForm()
    }
  }

  const showTemplatesLink = !isEdit && !trimmedName && !instructions.trim()

  return <>
    <ModalDialog
      open={open}
      size="md"
      className="omx-bot-form-dialog omx-bot-form-converged"
      title={t(isEdit ? 'editBot' : 'createBot')}
      onClose={close}
      closeLabel={t('close')}
      footer={<div className="omx-bot-form-actions omx-bot-form-footer-row">
        {isEdit ? (
          <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
        ) : showTemplatesLink ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="omx-bot-templates-btn"
            disabled={busy}
            leadingIcon={(
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect x="2" y="2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
                <rect x="9" y="2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
                <rect x="2" y="9" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
                <rect x="9" y="9" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
              </svg>
            )}
            onClick={() => {
              if (typeof onOpenTemplates === 'function') onOpenTemplates()
              else setTemplatesOpen(true)
            }}
          >
            {t('templatesButton')}
          </Button>
        ) : null}
        <Button type="submit" form={formId} variant="primary" disabled={!canSave} loading={busy}>
          <span className="omx-bot-create-btn-text">{t(isEdit ? 'save' : 'createActionShort')}</span>
          {!isEdit && <kbd className="omx-bot-kbd-hint">{submitShortcutLabel()}</kbd>}
        </Button>
      </div>}
    >
      <div className="omx-bot-form-band" data-color={color || 'blue'} aria-hidden="true" />
      <form id={formId} className="omx-bot-form omx-bot-form-hero-layout" onSubmit={handleSubmit} onKeyDown={handleFormKeyDown}>
        {!isEdit && selectedTemplate && (() => {
          const loc = localizeTemplate(selectedTemplate, activeLang)
          return (
            <div className="omx-bot-template-banner" data-has-template="true">
              <div className="omx-bot-template-banner-info">
                <span className="omx-bot-avatar-tile omx-bot-template-banner-avatar" data-color={selectedTemplate.color}>
                  <BotAvatar bot={{ id: `tpl:${selectedTemplate.id}`, color: selectedTemplate.color }} dna={parseAvatarShape(selectedTemplate.avatar) ?? undefined} size={20} />
                </span>
                <span className="omx-bot-template-banner-text">
                  <span className="omx-bot-template-banner-label">{t('appliedTemplateLabel')}</span>
                  <span className="omx-bot-template-banner-name">{loc.name}</span>
                </span>
              </div>
              <div className="omx-bot-template-banner-actions">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    if (typeof onOpenTemplates === 'function') onOpenTemplates()
                    else setTemplatesOpen(true)
                  }}
                >
                  {t('switchTemplate')}
                </Button>
                <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={handleClearSelectedTemplate}>
                  {t('clearTemplate')}
                </Button>
              </div>
            </div>
          )
        })()}
        <div className="omx-bot-hero-row">
          <BotAvatarPopover
            value={avatarDna}
            color={color}
            onChange={setAvatarDna}
            onColorChange={setColor}
            disabled={busy}
            t={t}
          />
          <div className="omx-bot-hero-name-col">
            <input
              ref={nameInputRef}
              type="text"
              className="omx-bot-hero-name"
              aria-label={t('name')}
              aria-invalid={nameTaken || undefined}
              placeholder={t('namePlaceholder')}
              required
              maxLength={BOT_NAME_MAX}
              value={name}
              disabled={busy}
              onChange={event => setName(event.target.value)}
            />
            {nameTaken && (
              <div className="omx-bot-name-conflict omx-bot-inline-warn" role="alert">
                <span>{t('duplicateBotNameHint', { name: trimmedName })}</span>
                {suggestedName && suggestedName !== trimmedName && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setName(suggestedName)}
                  >
                    {t('useSuggestedName', { name: suggestedName })}
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="omx-bot-field">
          <textarea
            id={instructionsField}
            className="omx-bot-purpose-box"
            rows={5}
            aria-label={t('instructions')}
            value={instructions}
            maxLength={32000}
            placeholder={t('purposePlaceholder')}
            disabled={busy}
            onChange={event => setInstructions(event.target.value)}
          />
        </div>

        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={agentField}>{t('agentFieldLabel')}</label>
          <BotAgentPicker
            id={agentField}
            value={model}
            effort={effort}
            permission={permission}
            models={catalogs.models}
            localAgents={localAgentsState}
            permissionsCatalog={catalogs.permissions}
            isPrivate={isPrivate}
            loadingCatalogs={loadingCatalogs}
            disabled={busy}
            onChange={handleAgentChange}
            onRefreshAll={handleRefreshAllAgents}
            onProbeAgentModels={readLocalAgentModels}
            t={t}
          />
        </div>

        {!isEdit && selectedTemplate && (
          <div className="omx-bot-switch-row omx-bot-readonly-start-row">
            <div className="omx-bot-switch-meta">
              <span className="omx-bot-switch-title">{t('readOnlyStartTitle')}</span>
              <span className="omx-bot-switch-hint">{t('readOnlyStartHint')}</span>
            </div>
            <Switch
              checked={readOnlyStart}
              onChange={handleReadOnlyStartToggle}
              label={t('readOnlyStartTitle')}
              disabled={busy}
            />
          </div>
        )}

        {isPrivate && isLocalModel && (
          <p className="omx-local-cli-disclosure" role="note">{t('privateLocalCliDisclosure')}</p>
        )}

        <div className="omx-bot-meta-bar">
          <BotProjectPopover
            workspaceId={workspaceChoice === '__custom__' ? '' : workspaceChoice}
            workDir={workDir}
            workspaces={normalizedWorkspaces}
            isPrivate={isPrivate}
            disabled={busy}
            onSelectStandalone={() => {
              setWorkspaceChoice('')
              setWorkDir('')
            }}
            onSelectWorkspace={wsId => {
              setWorkspaceChoice(wsId)
              setWorkDir('')
            }}
            onSelectCustomDir={dir => {
              setWorkspaceChoice('__custom__')
              setWorkDir(dir)
            }}
            t={t}
          />

          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="omx-bot-advanced-toggle"
            leadingIcon={advancedOpen ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronRightOutlineRegular size={12} />}
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen(v => !v)}
          >
            {t('moreOptions')}
          </Button>
        </div>

        {isPrivate && (
          <div className="omx-bot-field">
            <div className="omx-bot-dir-add">
              <div className="omx-bot-dir-input">
                <InputField
                  label={t('workDir')}
                  placeholder={t('workDirPlaceholder')}
                  value={workDir}
                  disabled={busy}
                  required
                  onChange={event => {
                    setWorkspaceChoice('__custom__')
                    setWorkDir(event.target.value)
                  }}
                />
              </div>
              {canPickNativeFolder && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void pickFolder(picked => {
                    setWorkspaceChoice('__custom__')
                    setWorkDir(picked)
                  }, t('workDir'))}
                >
                  {t('browseFolder')}
                </Button>
              )}
            </div>
            {!hasCustomDir && <span className="omx-bot-caption">{t('privacyWorkspaceDisabledHint')}</span>}
          </div>
        )}

        <div className="omx-bot-advanced-panel" hidden={!advancedOpen}>
          <InputField
            label={t('role')}
            placeholder={t('rolePlaceholder')}
            maxLength={BOT_ROLE_MAX}
            value={role}
            disabled={busy}
            onChange={event => setRole(event.target.value)}
          />

          <div className="omx-bot-switch-row">
            <div className="omx-bot-switch-meta">
              <span className="omx-bot-switch-title">{t('mainBot')}</span>
              <span className="omx-bot-switch-hint">
                {isPrivate
                  ? t('privacyMainDisabledHint')
                  : (soleMainLocked ? t('mainBotSoleHint') : t('mainBotHint'))}
              </span>
            </div>
            <Switch
              checked={main}
              onChange={setMain}
              label={t('mainBot')}
              disabled={mainSwitchDisabled}
            />
          </div>

          {!isEdit && !selectedTemplate && (
            <div className="omx-bot-switch-row omx-bot-readonly-start-row">
              <div className="omx-bot-switch-meta">
                <span className="omx-bot-switch-title">{t('readOnlyStartTitle')}</span>
                <span className="omx-bot-switch-hint">{t('readOnlyStartHint')}</span>
              </div>
              <Switch
                checked={readOnlyStart}
                onChange={handleReadOnlyStartToggle}
                label={t('readOnlyStartTitle')}
                disabled={busy}
              />
            </div>
          )}

          <div className="omx-bot-switch-row">
            <div className="omx-bot-switch-meta">
              <span className="omx-bot-switch-title">{t('privacyMode')}</span>
              <span className="omx-bot-switch-hint">{privateSwitchHint}</span>
            </div>
            <Switch
              checked={isPrivate}
              onChange={handlePrivateToggle}
              label={t('privacyMode')}
              disabled={privateSwitchDisabled}
            />
          </div>

          <div className="omx-bot-form-grid">
            <div className="omx-bot-field">
              <label className="omx-bot-field-label" htmlFor={presetField}>{t('agentPreset')}</label>
              <DropdownSelect
                id={presetField}
                aria-label={t('agentPreset')}
                value={isLocalModel ? '' : agentPreset}
                options={presetOptions}
                onChange={setAgentPreset}
                disabled={busy || isLocalModel}
              />
              {isLocalModel && <span className="omx-bot-caption">{t('localCliPresetDisabledHint')}</span>}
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
          </div>

          <div className="omx-bot-field">
            <span className="omx-bot-field-label">{t('extraDirs')}</span>
            {extraDirs.length > 0 && <div className="omx-bot-dir-list">
              {extraDirs.map(dir => <div key={dir} className="omx-bot-dir-chip">
                <span className="omx-bot-dir-path" title={dir}>{dir}</span>
                <IconButton
                  size="xs"
                  variant="ghost"
                  aria-label={t('removeDir', { path: dir })}
                  disabled={busy || isPrivate || isLocalModel}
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
                  hint={isPrivate ? t('privacyExtraDirsDisabledHint') : (isLocalModel ? t('localCliExtraDirsDisabledHint') : t('extraDirsHint', { max: MAX_EXTRA_DIRS }))}
                  value={extraDirInput}
                  disabled={busy || isPrivate || isLocalModel || extraDirs.length >= MAX_EXTRA_DIRS}
                  onChange={event => setExtraDirInput(event.target.value)}
                />
              </div>
              {canPickNativeFolder && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || isPrivate || isLocalModel || extraDirs.length >= MAX_EXTRA_DIRS}
                  onClick={() => void pickFolder(picked => {
                    if (!picked) return
                    setExtraDirs(prev => (prev.includes(picked) || prev.length >= MAX_EXTRA_DIRS ? prev : [...prev, picked]))
                  }, t('extraDirs'))}
                >
                  {t('browseFolder')}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={busy || isPrivate || isLocalModel || !extraDirInput.trim() || extraDirs.length >= MAX_EXTRA_DIRS}
                onClick={addExtraDir}
              >
                {t('addDir')}
              </Button>
            </div>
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
        </div>

        <ModalInlineError t={t} code={error} details={errorDetails} dismiss={dismissError} />
      </form>
    </ModalDialog>

    {templatesOpen && (
      <BotTemplatesDialog
        open={templatesOpen}
        lang={activeLang}
        t={t}
        onSelectTemplate={applyChosenTemplate}
        onCreateBlank={() => setTemplatesOpen(false)}
        onClose={() => setTemplatesOpen(false)}
      />
    )}
  </>
}

export function DeleteBotConfirmModal({ open, bot, run, t, onClose, onDeleted }) {
  const { busy, error, errorDetails, dismissError, submit } = useBotCommand(run)
  if (!bot) return null
  return (
    <ConfirmModal
      open={open}
      onClose={onClose}
      title={t('deleteBotTitle', { name: bot.name })}
      confirmLabel={t('deleteBot')}
      cancelLabel={t('cancel')}
      confirmVariant="danger"
      confirmLoading={busy}
      onConfirm={() => {
        void submit({ action: 'deleteBot', botId: bot.id }, result => onDeleted?.(result))
      }}
    >
      <p className="omx-confirm-message">{bot.private ? t('deletePrivateBotConfirm') : t('deleteBotConfirm')}</p>
      <ModalInlineError t={t} code={error} details={errorDetails} dismiss={dismissError} />
    </ConfirmModal>
  )
}

export function SectionFormModal({ open = true, mode = 'create', section, initialItems = [], run, t, onClose, onSaved }) {
  const isRename = mode === 'rename' && Boolean(section)
  const formId = useId()
  const [name, setName] = useState(isRename ? (section.name ?? '') : '')
  const [color, setColor] = useState(isRename ? (section.color ?? '') : '')
  const { busy, error, errorDetails, dismissError, submit } = useBotCommand(run)
  const canSave = name.trim() !== ''
  const close = () => { if (!busy) onClose() }
  const activeColorLabel = color ? t(SECTION_COLOR_KEYS[color] ?? color) : t('colorNone')

  return <ModalDialog
    open={open}
    size="sm"
    className="omx-bot-section-dialog"
    title={t(isRename ? 'renameSection' : 'createSection')}
    titleIcon={isRename ? <FolderLayersGlyph size={16} /> : <FolderPlusGlyph size={16} />}
    onClose={close}
    closeLabel={t('close')}
    footer={<div className="omx-bot-form-actions">
      <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
      <Button type="submit" form={formId} variant="primary" disabled={!canSave} loading={busy}>
        {t(isRename ? 'save' : 'createSection')}
      </Button>
    </div>}
  >
    <form id={formId} className="omx-bot-form" onSubmit={event => {
      event.preventDefault()
      if (!canSave) return
      const payload = {
        action: 'saveSection',
        ...(isRename ? { id: section.id } : {}),
        name: name.trim(),
        color: color || null,
      }
      if (!isRename && Array.isArray(initialItems) && initialItems.length > 0) {
        payload.items = initialItems
      }
      void submit(payload, result => onSaved?.(result))
    }}>
      <InputField
        label={t('sectionName')}
        placeholder={t('sectionNamePlaceholder')}
        data-modal-autofocus=""
        required
        maxLength={SECTION_NAME_MAX}
        value={name}
        disabled={busy}
        onChange={event => setName(event.target.value)}
      />
      <div className="omx-bot-field">
        <div className="omx-bot-section-color-head">
          <span className="omx-bot-field-label">{t('color')}</span>
          <span className="omx-bot-section-color-value">{activeColorLabel}</span>
        </div>
        <div className="omx-bot-swatches" role="group" aria-label={t('color')}>
          {['', ...SECTION_COLORS].map(swatch => {
            const swatchLabel = swatch ? t(SECTION_COLOR_KEYS[swatch] ?? swatch) : t('colorNone')
            return (
              <Button
                key={swatch || 'none'}
                size="xs"
                variant="ghost"
                className="omx-bot-swatch"
                data-color={swatch || 'none'}
                aria-label={swatchLabel}
                title={swatchLabel}
                aria-pressed={color === swatch}
                disabled={busy}
                onClick={() => setColor(swatch)}
              />
            )
          })}
        </div>
      </div>
      <ModalInlineError t={t} code={error} details={errorDetails} dismiss={dismissError} />
    </form>
  </ModalDialog>
}

export function SectionMembersModal({ open = true, section, bots = [], rooms = [], run, t, onClose, onSaved }) {
  const formId = useId()
  const candidates = useMemo(() => {
    const visibleBots = (Array.isArray(bots) ? bots : [])
      .filter(bot => bot?.id && bot.sessionId && !bot.hidden)
      .map(bot => ({ kind: 'bot', id: bot.id, name: bot.name, sectionId: bot.sectionId ?? null }))
    const visibleRooms = (Array.isArray(rooms) ? rooms : [])
      .filter(room => room?.id)
      .map(room => ({ kind: 'group', id: room.id, name: room.name, sectionId: room.sectionId ?? null }))
    return [...visibleBots, ...visibleRooms]
  }, [bots, rooms])

  const [baselineIds, setBaselineIds] = useState(() => (
    new Set(candidates.filter(item => item.sectionId === section?.id).map(item => item.id))
  ))
  const [selectedIds, setSelectedIds] = useState(() => new Set(baselineIds))
  const { busy, error, errorDetails, dismissError, submit } = useBotCommand(run)
  const close = () => { if (!busy) onClose?.() }

  useEffect(() => {
    if (!open || !section?.id) return
    const nextBaseline = new Set(candidates.filter(item => item.sectionId === section.id).map(item => item.id))
    setBaselineIds(nextBaseline)
    setSelectedIds(new Set(nextBaseline))
  }, [open, section?.id])

  if (!section) return null

  const toggleItem = itemId => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(itemId)) next.delete(itemId)
      else next.add(itemId)
      return next
    })
  }

  return <ModalDialog
    open={open}
    size="sm"
    title={t('sectionMembersTitle', { name: section.name })}
    onClose={close}
    closeLabel={t('close')}
    footer={<div className="omx-bot-form-actions">
      <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
      <Button type="submit" form={formId} variant="primary" loading={busy}>{t('save')}</Button>
    </div>}
  >
    <form id={formId} className="omx-bot-form" onSubmit={event => {
      event.preventDefault()
      const add = [...selectedIds].filter(id => !baselineIds.has(id))
      const remove = [...baselineIds].filter(id => !selectedIds.has(id))
      if (add.length === 0 && remove.length === 0) {
        onSaved?.()
        return
      }
      void submit({
        action: 'saveSection',
        id: section.id,
        ...(add.length > 0 ? { add } : {}),
        ...(remove.length > 0 ? { remove } : {}),
      }, result => onSaved?.(result))
    }}>
      {candidates.length === 0 ? (
        <p className="omx-bot-caption">{t('sectionMembersEmpty')}</p>
      ) : (
        <div className="omx-bot-members-list">
          {candidates.map(item => (
            <label key={`${item.kind}:${item.id}`} className="omx-bot-member-check-row">
              <input
                type="checkbox"
                checked={selectedIds.has(item.id)}
                disabled={busy}
                onChange={() => toggleItem(item.id)}
              />
              <span className="omx-bot-row-name">{item.name}</span>
              {item.kind === 'group' && (
                <Badge size="sm" variant="neutral">{t('toolScopeGroup')}</Badge>
              )}
            </label>
          ))}
        </div>
      )}
      <ModalInlineError t={t} code={error} details={errorDetails} dismiss={dismissError} />
    </form>
  </ModalDialog>
}

export function CreateDialog({ target, t, hasAnyBot = false, bots = [], rooms = [], workspaces = [], sections = [], readCatalogs, run, onClose, onCreated }) {
  const formId = useId()
  const [name, setName] = useState('')
  const [brief, setBrief] = useState('')
  const { busy, error, errorDetails, dismissError, submit } = useBotCommand(run)

  if (target?.botId === undefined) {
    return <BotFormModal
      open
      mode="create"
      hasAnyBot={hasAnyBot}
      bots={bots}
      rooms={rooms}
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
  return <ModalDialog
    open
    size="sm"
    title={t('createTask')}
    onClose={close}
    closeLabel={t('close')}
    footer={<div className="omx-bot-form-actions">
      <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
      <Button type="submit" form={formId} variant="primary" disabled={!canCreate} loading={busy}>{t('createTask')}</Button>
    </div>}
  >
    <form id={formId} className="omx-bot-form" onSubmit={event => {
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
      <ModalInlineError t={t} code={error} details={errorDetails} dismiss={dismissError} />
    </form>
  </ModalDialog>
}

export function TaskReportModal({ open, task, botId, readTaskReport, t, onClose }) {
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [errorCode, setErrorCode] = useState()
  const [errorDetails, setErrorDetails] = useState()
  const [content, setContent] = useState('')
  const [totalLength, setTotalLength] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [status, setStatus] = useState(task?.status)
  const [reloadTick, setReloadTick] = useState(0)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (task?.status) setStatus(task.status)
  }, [task?.status])

  useEffect(() => {
    if (!open || !task?.id || typeof readTaskReport !== 'function') return
    let cancelled = false
    setLoading(true)
    setErrorCode(undefined)
    setErrorDetails(undefined)
    setContent('')
    setTotalLength(0)
    setHasMore(false)
    setCopied(false)
    readTaskReport(task.id, { botId, offset: 0, limit: 8000 }).then(page => {
      if (cancelled || !page) return
      setContent(String(page.content ?? ''))
      setTotalLength(Number(page.totalLength ?? 0))
      setHasMore(Boolean(page.hasMore))
      if (page.status) setStatus(page.status)
    }).catch(cause => {
      if (!cancelled) {
        setErrorCode(cause?.code ?? 'internal')
        setErrorDetails(cause?.details)
      }
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [open, task?.id, botId, readTaskReport, reloadTick])

  async function handleCopyReport() {
    if (!content || typeof navigator === 'undefined' || !navigator?.clipboard?.writeText) return
    try {
      await navigator.clipboard.writeText(content)
      if (!mountedRef.current) return
      setCopied(true)
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setCopied(false)
      }, 1500)
    } catch (err) {
      console.debug?.('omnimux-bots: report copy failed', err?.message)
    }
  }

  async function handleLoadMore() {
    if (!task?.id || typeof readTaskReport !== 'function' || loadingMore) return
    setLoadingMore(true)
    setErrorCode(undefined)
    setErrorDetails(undefined)
    try {
      const page = await readTaskReport(task.id, { botId, offset: content.length, limit: 8000 })
      if (!page) return
      setContent(prev => prev + String(page.content ?? ''))
      setTotalLength(Number(page.totalLength ?? 0))
      setHasMore(Boolean(page.hasMore))
    } catch (cause) {
      setErrorCode(cause?.code ?? 'internal')
      setErrorDetails(cause?.details)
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
      <Button size="sm" variant="outline" onClick={onClose}>{t('close')}</Button>
    </div>}
  >
    <div className="omx-report-body">
      <div className="omx-task-meta omx-report-meta">
        {statusKey && <Badge size="sm" variant={badgeVariant}>{t(statusKey)}</Badge>}
        {totalLength > 0 && <span className="omx-bot-caption">
          {t('reportTruncatedHint', { loaded: content.length, total: totalLength })}
        </span>}
        {!loading && !errorCode && content && (
          <Button size="xs" variant="ghost" staticScale onClick={() => void handleCopyReport()}>
            {t(copied ? 'copied' : 'copy')}
          </Button>
        )}
      </div>
      {loading && <p className="omx-bot-caption" role="status">{t('reportLoading')}</p>}
      {errorCode && (
        <div className="omx-task-error omx-modal-inline-error" role="alert">
          <span className="omx-modal-inline-error-text">{t(errorKey(errorCode, errorDetails))}</span>
          <Button size="xs" variant="ghost" staticScale onClick={() => setReloadTick(n => n + 1)}>
            {t('retry')}
          </Button>
        </div>
      )}
      {!loading && !errorCode && <pre className="omx-report-pre">{content}</pre>}
    </div>
  </ModalDialog>
}

export function GroupFormModal({
  open = true,
  mode = 'create',
  room,
  bots = [],
  workspaces = [],
  sections = [],
  readCatalogs,
  createGroup,
  updateGroup,
  t,
  onClose,
  onSaved,
}) {
  const isEdit = mode === 'edit' && Boolean(room)
  const formId = useId()
  const adminField = useId()
  const replyModeField = useId()
  const permissionField = useId()
  const workspaceField = useId()
  const sectionField = useId()
  const noticeField = useId()

  const eligibleBots = useMemo(
    () => bots.filter(bot => bot.private !== true),
    [bots],
  )
  const workspaceOptions = useMemo(() => {
    const base = normalizeWorkspaces(workspaces)
    return [...base, { value: '__custom__', label: t('workspaceCustom') }]
  }, [workspaces, t])

  const defaultSelected = useMemo(() => {
    if (isEdit && Array.isArray(room?.members)) return [...room.members]
    return eligibleBots.slice(0, Math.min(3, eligibleBots.length)).map(b => b.id)
  }, [isEdit, room, eligibleBots])

  const [name, setName] = useState(isEdit ? (room.name ?? '') : '')
  const [members, setMembers] = useState(defaultSelected)
  const [admin, setAdmin] = useState(isEdit ? (room.admin ?? '') : (defaultSelected[0] ?? ''))
  const [replyMode, setReplyMode] = useState(isEdit ? (room.mode ?? 'everyone') : 'everyone')
  const [permission, setPermission] = useState(isEdit && room.permission && room.permission !== 'default' ? room.permission : '')
  const [workspaceChoice, setWorkspaceChoice] = useState(
    !isEdit ? (normalizeWorkspaces(workspaces)[0]?.value ?? '__custom__') : '__custom__',
  )
  const [workDir, setWorkDir] = useState(isEdit ? (room.workDir ?? '') : '')
  const [extraDirs, setExtraDirs] = useState(isEdit ? [...(room.extraDirs ?? [])] : [])
  const [extraDirInput, setExtraDirInput] = useState('')
  const [sectionId, setSectionId] = useState(isEdit ? (room.sectionId ?? '') : '')
  const [notice, setNotice] = useState(isEdit ? (room.notice ?? '') : '')
  const [catalogs, setCatalogs] = useState({ permissions: { options: [] } })

  useEffect(() => {
    if (!open || typeof readCatalogs !== 'function') return
    let cancelled = false
    readCatalogs({ fresh: false, fit: false }).then(data => {
      if (!cancelled && data) setCatalogs(data)
    }).catch(err => {
      if (!cancelled) console.debug?.('omnimux-bots: group catalog load skipped', err?.code ?? err?.message)
    })
    return () => { cancelled = true }
  }, [open, readCatalogs])

  const { busy, error, errorDetails, dismissError, submit } = useBotCommand(async payload => {
    if (isEdit) return updateGroup(room.id, payload)
    return createGroup(payload)
  })

  const memberOptions = useMemo(() => {
    const selectedSet = new Set(members)
    return [
      { value: '', label: t('groupAdminNone') },
      ...eligibleBots.filter(b => selectedSet.has(b.id)).map(b => ({ value: b.id, label: b.name })),
    ]
  }, [eligibleBots, members, t])

  const replyModeOptions = useMemo(() => [
    { value: 'everyone', label: t('replyModeEveryone') },
    { value: 'admin', label: t('replyModeAdmin') },
  ], [t])

  const sectionOptions = useMemo(() => [
    { value: '', label: t('sectionNone') },
    ...[...(sections ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(sec => ({
      value: sec.id,
      label: sec.name,
    })),
  ], [sections, t])

  function toggleMember(botId) {
    setMembers(prev => {
      const exists = prev.includes(botId)
      const next = exists ? prev.filter(id => id !== botId) : [...prev, botId]
      if (exists && admin === botId) setAdmin(next[0] ?? '')
      return next
    })
  }

  function addExtraDir() {
    const clean = extraDirInput.trim()
    if (!clean || extraDirs.includes(clean) || extraDirs.length >= MAX_EXTRA_DIRS) return
    setExtraDirs([...extraDirs, clean])
    setExtraDirInput('')
  }

  const validMembers = members.length >= 2 && members.length <= 12
  const validName = !isEdit || name.trim() !== ''
  const canSave = validMembers && validName && !busy
  const close = () => { if (!busy) onClose() }

  function handleSubmit(event) {
    event.preventDefault()
    if (!canSave) return
    const selectedWorkspace = !isEdit && workspaceChoice !== '__custom__'
      ? workspaces.find(w => (w.value ?? w.workspaceId) === workspaceChoice)
      : undefined
    const resolvedWorkDir = workDir.trim() || selectedWorkspace?.path || undefined
    const payload = {
      ...(name.trim() ? { name: name.trim() } : {}),
      members,
      admin: admin || null,
      reply_mode: replyMode,
      ...(permission ? { permission } : (isEdit ? { permission: null } : {})),
      ...(resolvedWorkDir ? { work_dir: resolvedWorkDir } : (isEdit ? { work_dir: null } : {})),
      extra_dirs: extraDirs,
      sectionId: sectionId || null,
      notice: notice.trim(),
    }
    void submit(payload, result => onSaved?.(result))
  }

  return <ModalDialog
    open={open}
    size="md"
    className="omx-bot-form-dialog"
    title={t(isEdit ? 'editGroup' : 'createGroup')}
    titleIcon={<IconUsersOutlineRegular size={16} />}
    onClose={close}
    closeLabel={t('close')}
    footer={<div className="omx-bot-form-actions">
      <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
      <Button type="submit" form={formId} variant="primary" disabled={!canSave} loading={busy}>
        {t(isEdit ? 'save' : 'createGroup')}
      </Button>
    </div>}
  >
    <form id={formId} className="omx-bot-form" onSubmit={handleSubmit}>
      <InputField
        label={t('groupName')}
        placeholder={t('groupNamePlaceholder')}
        required={isEdit}
        maxLength={60}
        value={name}
        disabled={busy}
        onChange={event => setName(event.target.value)}
      />

      <div className="omx-bot-field">
        <span className="omx-bot-field-label">{t('groupMembers')}</span>
        <div className="omx-group-member-grid" role="group" aria-label={t('groupMembers')}>
          {eligibleBots.map(bot => {
            const checked = members.includes(bot.id)
            return <label key={bot.id} className="omx-group-member-option" data-checked={checked || undefined}>
              <input
                type="checkbox"
                checked={checked}
                disabled={busy}
                onChange={() => toggleMember(bot.id)}
              />
              <span className="omx-bot-row-name">{bot.name}</span>
              {bot.role && <span className="omx-bot-caption">{bot.role}</span>}
            </label>
          })}
        </div>
        <span className="omx-bot-caption">{t('groupMembersHint', { count: members.length })}</span>
      </div>

      <div className="omx-bot-form-grid">
        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={replyModeField}>{t('replyMode')}</label>
          <DropdownSelect
            id={replyModeField}
            aria-label={t('replyMode')}
            value={replyMode}
            options={replyModeOptions}
            onChange={setReplyMode}
            disabled={busy}
          />
        </div>
        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={adminField}>{t('groupAdmin')}</label>
          <DropdownSelect
            id={adminField}
            aria-label={t('groupAdmin')}
            value={admin}
            options={memberOptions}
            onChange={setAdmin}
            disabled={busy}
          />
        </div>
        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={permissionField}>{t('permission')}</label>
          <PermissionPicker
            id={permissionField}
            aria-label={t('permission')}
            value={permission}
            permissionsCatalog={catalogs.permissions}
            includeDefault
            showResolvedDefault={false}
            disabled={busy}
            t={t}
            onChange={setPermission}
          />
        </div>
        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={sectionField}>{t('section')}</label>
          <DropdownSelect
            id={sectionField}
            aria-label={t('section')}
            value={sectionId}
            options={sectionOptions}
            onChange={setSectionId}
            disabled={busy}
          />
        </div>
      </div>

      {!isEdit && workspaces.length > 0 && <div className="omx-bot-field">
        <label className="omx-bot-field-label" htmlFor={workspaceField}>{t('groupDir')}</label>
        <DropdownSelect
          id={workspaceField}
          aria-label={t('groupDir')}
          value={workspaceChoice}
          options={workspaceOptions}
          onChange={setWorkspaceChoice}
          disabled={busy}
        />
      </div>}

      {(isEdit || workspaceChoice === '__custom__') && <InputField
        label={t('workDir')}
        placeholder={t('workDirPlaceholder')}
        value={workDir}
        disabled={busy}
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
        <label className="omx-bot-field-label" htmlFor={noticeField}>{t('groupNotice')}</label>
        <textarea
          id={noticeField}
          value={notice}
          maxLength={2000}
          placeholder={t('groupNoticePlaceholder')}
          disabled={busy}
          onChange={event => setNotice(event.target.value)}
        />
      </div>

      <ModalInlineError t={t} code={error} details={errorDetails} dismiss={dismissError} />
    </form>
  </ModalDialog>
}

export function DeleteGroupConfirmModal({ open, room, deleteGroup, t, onClose, onDeleted }) {
  const { busy, error, errorDetails, dismissError, submit } = useBotCommand(() => deleteGroup(room.id))
  if (!room) return null
  return (
    <ConfirmModal
      open={open}
      onClose={onClose}
      title={t('deleteGroupTitle', { name: room.name })}
      confirmLabel={t('deleteGroup')}
      cancelLabel={t('cancel')}
      confirmVariant="danger"
      confirmLoading={busy}
      onConfirm={() => {
        void submit(undefined, result => onDeleted?.(result))
      }}
    >
      <p className="omx-confirm-message">{t('deleteGroupConfirm')}</p>
      <ModalInlineError t={t} code={error} details={errorDetails} dismiss={dismissError} />
    </ConfirmModal>
  )
}
