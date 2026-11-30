import { useId, useRef, useState } from 'react'
import { Button, DropdownSelect, InputField, ModalDialog } from 'dsh-ui-kit'
import { Toast } from '@deepseek-ai/dsh-client-ui-primitives'

export function useBotCommand(run) {
  const retry = useRef()
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState()
  async function submit(input, onDone) {
    if (inFlight.current) return
    const key = JSON.stringify(input)
    if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() }
    inFlight.current = true
    setBusy(true)
    setError(undefined)
    let result
    try {
      result = await run({ ...input, requestId: retry.current.id })
      retry.current = undefined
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

function errorKey(code) {
  if (code === 'busy') return 'busy'
  if (code === 'workspace-not-found') return 'workspaceMissing'
  if (code === 'stale' || code === 'not-found' || code === 'closed') return 'stale'
  if (code === 'invalid' || code === 'body-too-large') return 'invalid'
  if (code === 'network' || code === 'unknown-delivery' || code === 'creation-unknown') return 'unknown'
  return 'failedAction'
}

export function CommandError({ t, code, dismiss }) {
  return code ? <Toast text={t(errorKey(code))} onDone={dismiss} /> : null
}

export function CreateDialog({ target, t, workspaces, run, onClose, onCreated }) {
  const workspaceField = useId()
  const [name, setName] = useState('')
  const [workspace, setWorkspace] = useState('')
  const [brief, setBrief] = useState('')
  const { busy, error, dismissError, submit } = useBotCommand(run)
  const task = target.botId !== undefined
  const title = t(task ? 'createTask' : 'createBot')
  const workspaceId = workspaces.some(item => item.value === workspace) ? workspace : undefined
  const canCreate = name.trim() !== '' && (task || workspaceId !== undefined)
  const close = () => { if (!busy) onClose() }
  return <ModalDialog open size="sm" title={title} onClose={close} closeLabel={t('close')}>
    <form className="omx-bot-form" onSubmit={event => {
      event.preventDefault()
      if (!canCreate) return
      const value = name.trim()
      void submit(task
        ? { action: 'createTask', botId: target.botId, title: value, ...(brief.trim() ? { brief: brief.trim() } : {}) }
        : { action: 'createBot', name: value, workspaceId }, onCreated)
    }}>
      <InputField label={t(task ? 'taskName' : 'name')} required maxLength={100}
        value={name} disabled={busy} onChange={event => setName(event.target.value)} />
      {task ? <label className="omx-bot-field">
        {t('brief')}
        <textarea value={brief} maxLength={6000} disabled={busy} onChange={event => setBrief(event.target.value)} />
      </label> : <div className="omx-bot-field">
        <label htmlFor={workspaceField}>{t('workspace')}</label>
        <DropdownSelect id={workspaceField} value={workspaceId} options={workspaces} onChange={setWorkspace}
          placeholder={t(workspaces.length ? 'chooseWorkspace' : 'needWorkspace')} disabled={busy || !workspaces.length} />
      </div>}
      <CommandError t={t} code={error} dismiss={dismissError} />
      <div className="omx-bot-form-actions">
        <Button disabled={busy} onClick={close}>{t('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!canCreate} loading={busy}>{title}</Button>
      </div>
    </form>
  </ModalDialog>
}
