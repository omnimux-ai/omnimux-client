import { useState } from 'react'
import { Button } from 'dsh-ui-kit'
import { IconChecklistOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { CommandError, CreateDialog, useBotCommand } from './commands.jsx'
import { ownSession } from './store.js'
import { PART_ICON, SessionRow, taskStatus } from './tree.jsx'

export function BotInspector({ t, useTabInfo, useBots, useSessionStatus, openSession, run }) {
  const { tab } = useTabInfo()
  const sessionId = tab.navigation.params?.sessionId
  const bots = useBots(state => state.bots)
  const match = ownSession(bots, sessionId)
  const status = useSessionStatus(state => state.get(sessionId))
  const [newTask, setNewTask] = useState(false)
  const { busy, error, dismissError, submit } = useBotCommand(run)
  if (!match) return <div className="omx-bot-inspector">{t('unavailable')}</div>
  const { bot, task, current } = match
  const thread = task ?? bot
  const canChangeTask = task && current && task.status !== 'done' && !status?.running && !status?.pendingInteraction
  function changeTask(action) {
    void submit({ action, botId: bot.id, taskId: task.id, expectedSessionId: sessionId }, result => {
      if (action === 'nextPart') openSession(result.sessionId, { details: true, from: sessionId })
    })
  }
  return <div className="omx-bot-inspector">
    <h2>{task?.title ?? bot.name}</h2>
    {task && <p className="omx-bot-caption">{t(current ? taskStatus(task, status) : 'historical')}</p>}
    {task && current && task.status !== 'done' && <div className="omx-bot-inspector-actions">
      <Button size="sm" disabled={!canChangeTask || busy} onClick={() => changeTask('nextPart')}>{t('nextPart')}</Button>
      <Button size="sm" variant="outline" disabled={!canChangeTask || busy} onClick={() => changeTask('finishTask')}>{t('finish')}</Button>
    </div>}
    <CommandError t={t} code={error} dismiss={dismissError} />
    {!task && <>
      <div className="omx-bot-inspector-actions"><Button size="sm" onClick={() => setNewTask(true)}>{t('createTask')}</Button></div>
      <h3>{t('tasks')}</h3>
      {bot.tasks.filter(item => item.sessionId).map(item => <SessionRow key={item.id} sessionId={item.sessionId}
        openSession={id => openSession(id, { details: true, from: sessionId })} selected={sessionId}
        icon={IconChecklistOutlineRegular} label={item.title} t={t} />)}
    </>}
    {task && <SessionRow sessionId={bot.sessionId} openSession={id => openSession(id, { details: true, from: sessionId })}
      icon={PART_ICON} label={t('main')} t={t} />}
    {thread.segments.length > 0 && <>
      <h3>{t('history')}</h3>
      {[...thread.segments.map(part => part.sessionId), thread.sessionId].map((id, index) => (
        <SessionRow key={id} sessionId={id} selected={sessionId} openSession={target => {
          openSession(target, { details: true, from: sessionId })
        }} icon={PART_ICON} label={t('part', { number: index + 1 })} t={t} />
      ))}
    </>}
    {newTask && <CreateDialog target={{ botId: bot.id }} t={t} run={run} workspaces={[]}
      onClose={() => setNewTask(false)} onCreated={({ sessionId: id }) => {
        setNewTask(false)
        openSession(id, { details: true, from: sessionId })
      }} />}
  </div>
}
