import { useEffect, useMemo, useState } from 'react'
import {
  Badge, Button, Divider, DropdownSelect, EmptyState,
  IconButton, IconEditOutline16, IconTrashOutline16, Tabs,
} from 'dsh-ui-kit'
import {
  IconChecklistOutlineRegular, IconLayersOutlineRegular, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { DEFAULT_BOT_COLORS, EFFORT_LEVELS, PERMISSION_PRESETS } from '../protocol.js'
import { BotFormModal, CommandError, CreateDialog, DeleteBotConfirmModal, useBotCommand } from './commands.jsx'
import { isMainBot, ownSession } from './store.js'
import { PART_ICON, SessionRow, taskStatus } from './tree.jsx'

export function BotInspector({ t, useTabInfo, useBots, useSessionStatus, openSession, run, readCatalogs }) {
  const { tab } = useTabInfo()
  const sessionId = tab.navigation.params?.sessionId
  const snapshot = useBots(state => state)
  const { bots = [], mainBotIds = [], sections = [] } = snapshot
  const match = ownSession(bots, sessionId)
  const statuses = useSessionStatus(state => state)
  const status = statuses?.get?.(sessionId)

  const [activeTab, setActiveTab] = useState('overview')
  const [newTask, setNewTask] = useState(false)
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [catalogs, setCatalogs] = useState({ models: [], agentPresets: [], permissions: { options: [] } })

  const { busy, error, dismissError, submit } = useBotCommand(run)
  const botId = match?.bot?.id
  const scopeKey = `${sessionId ?? ''}:${botId ?? ''}`
  const [lastScopeKey, setLastScopeKey] = useState(scopeKey)

  if (lastScopeKey !== scopeKey) {
    setLastScopeKey(scopeKey)
    setNewTask(false)
    setEditing(false)
    setDeleting(false)
  }

  useEffect(() => {
    if (activeTab !== 'settings' || typeof readCatalogs !== 'function') return
    let cancelled = false
    readCatalogs({ fresh: true, fit: true }).then(data => {
      if (!cancelled && data) setCatalogs(data)
    }).catch(err => {
      if (!cancelled) console.debug?.('omnimux-bots: inspector catalog load skipped', err?.code ?? err?.message)
    })
    return () => { cancelled = true }
  }, [activeTab, readCatalogs])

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
    if (match?.bot?.model && !seen.has(match.bot.model)) {
      opts.push({ value: match.bot.model, label: match.bot.model })
    }
    return opts
  }, [catalogs.models, match?.bot?.model, t])

  const selectedModelMeta = useMemo(
    () => (catalogs.models ?? []).find(item => item.ref === match?.bot?.model),
    [catalogs.models, match?.bot?.model],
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
    if (match?.bot?.effort && !seen.has(match.bot.effort)) {
      opts.push({ value: match.bot.effort, label: match.bot.effort })
    }
    return opts
  }, [selectedModelMeta, match?.bot?.effort, t])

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
    if (match?.bot?.agentPreset && !seen.has(match.bot.agentPreset)) {
      opts.push({ value: match.bot.agentPreset, label: match.bot.agentPreset })
    }
    return opts
  }, [catalogs.agentPresets, match?.bot?.agentPreset, t])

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
    if (match?.bot?.permission && !seen.has(match.bot.permission)) {
      opts.push({ value: match.bot.permission, label: match.bot.permission })
    }
    return opts
  }, [catalogs.permissions, match?.bot?.permission, t])

  const sectionOptions = useMemo(() => [
    { value: '', label: t('sectionNone') },
    ...[...sections].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(sec => ({
      value: sec.id,
      label: sec.name,
    })),
  ], [sections, t])

  if (!match) return <div className="omx-bot-inspector">{t('unavailable')}</div>

  const { bot, task, current } = match
  const thread = task ?? bot
  const isMain = isMainBot(snapshot, bot.id)
  const otherNonPrivate = bots.filter(entry => entry.id !== bot.id && entry.private !== true)
  const hasOtherMain = mainBotIds.some(id => id !== bot.id)
  const deleteBlocked = isMain && otherNonPrivate.length > 0
  const canChangeTask = task && current && task.status !== 'done' && !status?.running && !status?.pendingInteraction
  const visibleTasks = (bot.tasks ?? []).filter(item => item.sessionId)
  const partIds = [...(thread.segments ?? []).map(part => part.sessionId), thread.sessionId]
  const sectionObj = sections.find(sec => sec.id === bot.sectionId)

  function changeTask(action) {
    void submit({ action, botId: bot.id, taskId: task.id, expectedSessionId: sessionId }, result => {
      if (action === 'nextPart') openSession(result.sessionId, { details: true, from: sessionId })
    })
  }

  const tabItems = [
    { id: 'overview', label: t('tabOverview') },
    { id: 'tasks', label: t('tabTasks'), badge: visibleTasks.length || undefined },
    { id: 'memory', label: t('tabMemory') },
    { id: 'segments', label: t('tabSegments'), badge: partIds.length > 1 ? partIds.length : undefined },
    { id: 'settings', label: t('tabSettings') },
  ]

  const taskState = task ? (current ? taskStatus(task, status) : 'historical') : undefined

  return <div className="omx-bot-inspector">
    <div className="omx-bot-inspector-header">
      <div className="omx-bot-inspector-title-wrap">
        <div className="omx-bot-inspector-title-row">
          <h2>{task?.title ?? bot.name}</h2>
          {isMain && <Badge variant="brand" size="sm">{t('mainBotBadge')}</Badge>}
          {bot.role && <Badge variant="neutral" size="sm">{bot.role}</Badge>}
          {taskState && <Badge
            variant={taskState === 'done' ? 'success' : (taskState === 'waitingApproval' ? 'warning' : 'default')}
            size="sm"
          >{t(taskState)}</Badge>}
        </div>
      </div>
      <div className="omx-bot-section-actions">
        <IconButton
          size="xs"
          variant="ghost"
          aria-label={t('editBot')}
          title={t('editBot')}
          disabled={busy}
          onClick={() => setEditing(true)}
        >
          <IconEditOutline16 size={14} />
        </IconButton>
        <IconButton
          size="xs"
          variant="ghost"
          aria-label={t('deleteBot')}
          title={deleteBlocked ? t('deleteMainBlocked') : t('deleteBot')}
          disabled={busy || deleteBlocked}
          onClick={() => setDeleting(true)}
        >
          <IconTrashOutline16 size={14} />
        </IconButton>
      </div>
    </div>

    <Tabs
      className="omx-bot-tabs"
      size="default"
      variant="underline"
      items={tabItems}
      activeId={activeTab}
      onChange={setActiveTab}
    />

    <CommandError t={t} code={error} dismiss={dismissError} />

    {activeTab === 'overview' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabOverview')}>
      {task && <div className="omx-bot-card">
        {current && task.status !== 'done' && <div className="omx-bot-inspector-actions">
          <Button size="sm" disabled={!canChangeTask || busy} onClick={() => changeTask('nextPart')}>{t('nextPart')}</Button>
          <Button size="sm" variant="outline" disabled={!canChangeTask || busy} onClick={() => changeTask('finishTask')}>{t('finish')}</Button>
        </div>}
        <SessionRow
          sessionId={bot.sessionId}
          openSession={id => openSession(id, { details: true, from: sessionId })}
          icon={PART_ICON}
          label={t('main')}
          t={t}
        />
      </div>}

      <div className="omx-bot-card">
        <p className="omx-bot-instructions">{bot.instructions || t('noInstructions')}</p>
        <Divider />
        <dl className="omx-bot-kv-list">
          <div className="omx-bot-kv-row">
            <dt>{t('model')}</dt>
            <dd>{bot.model || t('modelDefault')}</dd>
          </div>
          <div className="omx-bot-kv-row">
            <dt>{t('effort')}</dt>
            <dd>{bot.effort || t('effortDefault')}</dd>
          </div>
          <div className="omx-bot-kv-row">
            <dt>{t('agentPreset')}</dt>
            <dd>{bot.agentPreset || t('agentPresetDefault')}</dd>
          </div>
          <div className="omx-bot-kv-row">
            <dt>{t('permission')}</dt>
            <dd>{bot.permission || t('permissionDefault')}</dd>
          </div>
          <div className="omx-bot-kv-row">
            <dt>{t('workspace')}</dt>
            <dd>{bot.workDir || bot.workspaceId || t('none')}</dd>
          </div>
          <div className="omx-bot-kv-row">
            <dt>{t('extraDirs')}</dt>
            <dd>{bot.extraDirs?.length ? bot.extraDirs.join(', ') : t('none')}</dd>
          </div>
          <div className="omx-bot-kv-row">
            <dt>{t('section')}</dt>
            <dd>{sectionObj?.name || t('sectionNone')}</dd>
          </div>
        </dl>
      </div>

      <div className="omx-bot-inspector-actions">
        <Button size="sm" variant="primary" onClick={() => setNewTask(true)}>{t('createTask')}</Button>
        <Button size="sm" variant="outline" onClick={() => setEditing(true)}>{t('editBot')}</Button>
      </div>
    </div>}

    {activeTab === 'tasks' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabTasks')}>
      <div className="omx-bot-inspector-actions">
        <Button size="sm" variant="primary" onClick={() => setNewTask(true)}>{t('createTask')}</Button>
      </div>
      {visibleTasks.length > 0 ? (
        <div className="omx-bot-card">
          {visibleTasks.map(item => <SessionRow
            key={item.id}
            sessionId={item.sessionId}
            openSession={id => openSession(id, { details: true, from: sessionId })}
            selected={sessionId}
            icon={IconChecklistOutlineRegular}
            label={item.title}
            state={taskStatus(item, statuses?.get?.(item.sessionId))}
            t={t}
          />)}
        </div>
      ) : (
        <EmptyState compact icon={<IconChecklistOutlineRegular size={20} />} title={t('noTasks')} />
      )}
      <div className="omx-bot-placeholder-note">
        <span className="omx-bot-placeholder-title">{t('m2TasksTitle')}</span>
        <p className="omx-bot-placeholder-desc">{t('m2TasksPlaceholder')}</p>
      </div>
    </div>}

    {activeTab === 'memory' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabMemory')}>
      <EmptyState
        compact
        icon={<IconLayersOutlineRegular size={22} />}
        title={t('m4MemoryTitle')}
        description={t('m4MemoryPlaceholder')}
      />
    </div>}

    {activeTab === 'segments' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabSegments')}>
      <div className="omx-bot-card">
        {partIds.map((id, index) => (
          <SessionRow
            key={id}
            sessionId={id}
            selected={sessionId}
            openSession={target => openSession(target, { details: true, from: sessionId })}
            icon={PART_ICON}
            label={t('part', { number: index + 1 })}
            t={t}
          />
        ))}
      </div>
      <div className="omx-bot-placeholder-note">
        <span className="omx-bot-placeholder-title">{t('history')}</span>
        <p className="omx-bot-placeholder-desc">{t('m4SegmentsPlaceholder')}</p>
      </div>
    </div>}

    {activeTab === 'settings' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabSettings')}>
      <div className="omx-bot-card">
        <div className="omx-bot-field">
          <span className="omx-bot-field-label">{t('model')}</span>
          <DropdownSelect
            aria-label={t('model')}
            value={bot.model ?? ''}
            options={modelOptions}
            disabled={busy}
            onChange={next => {
              const nextMeta = next ? (catalogs.models ?? []).find(item => item.ref === next) : undefined
              const allowedEfforts = nextMeta?.reasoning?.efforts
              const effortUnsupported = Boolean(
                bot.effort
                && Array.isArray(allowedEfforts)
                && allowedEfforts.length > 0
                && !allowedEfforts.some(e => e.id === bot.effort),
              )
              void submit({
                action: 'updateBot',
                botId: bot.id,
                model: next || null,
                ...(!next || effortUnsupported ? { effort: null } : {}),
              })
            }}
          />
        </div>
        <div className="omx-bot-field">
          <span className="omx-bot-field-label">{t('effort')}</span>
          <DropdownSelect
            aria-label={t('effort')}
            value={bot.effort ?? ''}
            options={effortOptions}
            disabled={busy || !bot.model}
            onChange={next => {
              void submit({ action: 'updateBot', botId: bot.id, effort: next || null })
            }}
          />
        </div>
        <div className="omx-bot-field">
          <span className="omx-bot-field-label">{t('agentPreset')}</span>
          <DropdownSelect
            aria-label={t('agentPreset')}
            value={bot.agentPreset ?? ''}
            options={presetOptions}
            disabled={busy}
            onChange={next => {
              void submit({ action: 'updateBot', botId: bot.id, agentPreset: next || null })
            }}
          />
        </div>
        <div className="omx-bot-field">
          <span className="omx-bot-field-label">{t('permission')}</span>
          <DropdownSelect
            aria-label={t('permission')}
            value={bot.permission ?? ''}
            options={permissionOptions}
            disabled={busy}
            onChange={next => {
              void submit({ action: 'updateBot', botId: bot.id, permission: next || null })
            }}
          />
        </div>
        <div className="omx-bot-field">
          <span className="omx-bot-field-label">{t('section')}</span>
          <DropdownSelect
            aria-label={t('section')}
            value={bot.sectionId ?? ''}
            options={sectionOptions}
            disabled={busy}
            onChange={next => {
              void submit({ action: 'updateBot', botId: bot.id, sectionId: next || null })
            }}
          />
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
                aria-pressed={(bot.color || 'green') === swatch}
                disabled={busy}
                onClick={() => {
                  void submit({ action: 'updateBot', botId: bot.id, color: swatch })
                }}
              />
            ))}
          </div>
        </div>
      </div>

      <div className="omx-bot-switch-row">
        <div className="omx-bot-switch-meta">
          <span className="omx-bot-switch-title">{t('mainBot')}</span>
          <span className="omx-bot-switch-hint">
            {isMain && !hasOtherMain ? t('mainBotSoleHint') : t('mainBotHint')}
          </span>
        </div>
        <Switch
          checked={isMain}
          label={t('mainBot')}
          disabled={busy || Boolean(bot.private) || (isMain && !hasOtherMain)}
          onChange={next => {
            void submit({ action: 'setMain', botId: bot.id, main: next })
          }}
        />
      </div>

      <div className="omx-bot-danger-zone">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(true)}>
          {t('editBot')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => { void submit({ action: 'stopBot', botId: bot.id }) }}
        >
          {t('stopBot')}
        </Button>
        <Button
          size="sm"
          variant="danger"
          disabled={busy || deleteBlocked}
          title={deleteBlocked ? t('deleteMainBlocked') : undefined}
          onClick={() => setDeleting(true)}
        >
          {t('deleteBot')}
        </Button>
      </div>

      <Divider />

      <div className="omx-bot-placeholder-note">
        <span className="omx-bot-placeholder-title">{t('m5PrivacyTitle')}</span>
        <p className="omx-bot-placeholder-desc">{t('m5PrivacyPlaceholder')}</p>
      </div>
      <div className="omx-bot-placeholder-note">
        <span className="omx-bot-placeholder-title">{t('m6CliTitle')}</span>
        <p className="omx-bot-placeholder-desc">{t('m6CliPlaceholder')}</p>
      </div>
    </div>}

    {newTask && <CreateDialog
      key={`task:${bot.id}:${sessionId ?? ''}`}
      target={{ botId: bot.id }}
      t={t}
      run={run}
      onClose={() => setNewTask(false)}
      onCreated={({ sessionId: id }) => {
        setNewTask(false)
        openSession(id, { details: true, from: sessionId })
      }}
    />}

    {editing && <BotFormModal
      key={`edit:${bot.id}`}
      open
      mode="edit"
      bot={bot}
      isMain={isMain}
      hasOtherMain={hasOtherMain}
      sections={sections}
      readCatalogs={readCatalogs}
      run={run}
      t={t}
      onClose={() => setEditing(false)}
      onSaved={() => setEditing(false)}
    />}

    <DeleteBotConfirmModal
      key={`delete:${bot.id}`}
      open={deleting}
      bot={bot}
      run={run}
      t={t}
      onClose={() => setDeleting(false)}
      onDeleted={() => setDeleting(false)}
    />
  </div>
}
