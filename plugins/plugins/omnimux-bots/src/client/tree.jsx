import { useEffect, useId, useState } from 'react'
import { Button, IconButton } from 'dsh-ui-kit'
import {
  IconAgentPresetOutlineRegular, IconChecklistOutlineRegular,
  IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconInfoOutlineRegular, IconNewChatOutlineRegular, IconPlusOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { CreateDialog } from './commands.jsx'

export function taskStatus(task, native) {
  if (task.status === 'done') return 'done'
  if (native?.pendingInteraction) return 'waitingApproval'
  if (native?.running) return 'running'
  if (native?.completionFailed) return 'failed'
  return 'waiting'
}

export function SessionRow({ sessionId, selected, openSession, label, icon: Icon, state, t }) {
  return <button /* exempt-ui01: sidebar tree row matches native workspace row geometry with dsw tokens */ type="button" className="omx-bot-session" title={label}
    aria-current={sessionId === selected ? 'page' : undefined} onClick={() => openSession(sessionId)}>
    <Icon size={14} aria-hidden="true" />
    <span>{label}</span>
    {state && state !== 'waiting' && <span className="omx-bot-status-dot" data-state={state} role="img" aria-label={t(state)} title={t(state)} />}
  </button>
}

function BotRow({ bot, selected, t, createTask, openSession, statuses }) {
  const ownsSelection = bot.sessionId === selected || bot.tasks.some(task => task.sessionId === selected
    || task.segments.some(part => part.sessionId === selected))
  const [expanded, setExpanded] = useState()
  const open = expanded ?? ownsSelection
  const childrenId = useId()
  const Chevron = open ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  return <div>
    <div className="omx-bot-line">
      <IconButton size="xs" variant="ghost" title={t(open ? 'collapse' : 'expand', { name: bot.name })}
        aria-label={t(open ? 'collapse' : 'expand', { name: bot.name })}
        aria-expanded={open} aria-controls={childrenId} onClick={() => setExpanded(!open)}><Chevron size={12} /></IconButton>
      <SessionRow sessionId={bot.sessionId} selected={selected} openSession={openSession}
        icon={IconAgentPresetOutlineRegular} label={bot.name} t={t} />
      <IconButton size="xs" variant="ghost" title={t('createTask')} aria-label={t('createTask')}
        onClick={() => createTask(() => setExpanded(true))}><IconPlusOutlineRegular size={14} /></IconButton>
    </div>
    <div id={childrenId} hidden={!open}>
      <div className="omx-bot-children">
        {bot.tasks.filter(task => task.sessionId).map(task => <SessionRow key={task.id} sessionId={task.sessionId} selected={selected}
          openSession={openSession} icon={IconChecklistOutlineRegular} label={task.title} state={taskStatus(task, statuses.get(task.sessionId))} t={t} />)}
      </div>
    </div>
  </div>
}

export function BotTree({ t, wide, expandSidebar, useBots, useSessions, useWorkspaces, useSessionStatus, run, refresh, openSession }) {
  const { phase, bots } = useBots(state => state)
  const selected = useSessions(state => state.ids.find(id => state.byId[id]?.retainedBy.mainView > 0))
  const workspaces = useWorkspaces(state => state.items)
  const statuses = useSessionStatus(state => state)
  const [expanded, setExpanded] = useState(true)
  const [form, setForm] = useState()
  const contentId = useId()
  if (!wide) return <div className="omx-bot-rail">
    <IconButton size="sm" variant="ghost" aria-label={t('bots')} title={t('bots')} onClick={() => { setExpanded(true); expandSidebar() }}>
      <IconAgentPresetOutlineRegular size={16} />
    </IconButton>
  </div>
  const Chevron = expanded ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  const ready = phase === 'ready'
  return <section className="omx-bots-tree" aria-label={t('bots')}>
    <div className="omx-bot-line">
      <button /* exempt-ui01: sidebar section header matches native workspace row geometry with dsw tokens */ type="button" className="omx-bot-group" aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded(!expanded)}>
        <Chevron size={12} aria-hidden="true" /><span>{t('bots')}</span>
      </button>
      <IconButton variant="ghost" size="xs" title={t('createBot')} aria-label={t('createBot')} disabled={!ready}
        onClick={() => { setExpanded(true); setForm({}) }}><IconPlusOutlineRegular size={14} /></IconButton>
    </div>
    <div id={contentId} hidden={!expanded}>
      {phase === 'loading' && <p className="omx-bot-caption" role="status">{t('loading')}</p>}
      {phase === 'error' && <div className="omx-bot-line"><p className="omx-bot-caption" role="status">{t('unavailable')}</p>
        <Button size="xs" variant="ghost" onClick={refresh}>{t('retry')}</Button></div>}
      {ready && !bots.length && <p className="omx-bot-caption">{t('empty')}</p>}
      {bots.filter(bot => bot.sessionId).map(bot => <BotRow key={bot.id} bot={bot} selected={selected} t={t} statuses={statuses}
        openSession={openSession} createTask={onCreated => setForm({ botId: bot.id, onCreated })} />)}
    </div>
    {form && <CreateDialog target={form} t={t} run={run} onClose={() => setForm(undefined)}
      workspaces={workspaces.map(workspace => ({ value: workspace.workspaceId, label: workspace.title }))}
      onCreated={({ sessionId }) => {
        form.onCreated?.()
        setForm(undefined)
        openSession(sessionId)
      }} />}
  </section>
}

export function BotDetailsAction({ t, sessionId, useBots, openDetails, revealPendingDetails }) {
  const owned = useBots(state => state.ownedSessionIds.includes(sessionId))
  useEffect(() => {
    if (owned) revealPendingDetails(sessionId)
  }, [owned, revealPendingDetails, sessionId])
  if (!owned) return null
  return <IconButton variant="ghost" size="sm" title={t('details')} aria-label={t('details')} onClick={openDetails}>
    <IconInfoOutlineRegular size={16} />
  </IconButton>
}

export const PART_ICON = IconNewChatOutlineRegular
