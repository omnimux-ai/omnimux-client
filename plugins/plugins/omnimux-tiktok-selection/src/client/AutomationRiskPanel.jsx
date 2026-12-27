import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Button,
  ConfirmModal,
  DropdownSelect,
  EmptyState,
  InputField,
  ModalDialog,
  Tabs,
} from 'dsh-ui-kit'
import { api } from './api.js'

function formatFreqLabel(frequency, t) {
  switch (frequency) {
    case 'daily':
      return t('freqDaily')
    case 'weekly':
      return t('freqWeekly')
    case 'hourly':
      return t('freqHourly')
    default:
      return frequency || '—'
  }
}

function formatSourceLabel(source, t) {
  switch (source) {
    case 'rank':
      return t('sourceRankOption')
    case 'search':
      return t('sourceSearchOption')
    case 'snapshot':
      return t('sourceSnapshotOption')
    default:
      return source || '—'
  }
}

export function AutomationRiskPanel({
  active = true,
  section = 'automation',
  overview,
  activeScheduleIds,
  t,
  onNotify,
  onOverviewChanged,
  onJobsChanged,
}) {
  const [subTab, setSubTab] = useState(section === 'automation' ? 'schedules' : 'brand')
  const [schedules, setSchedules] = useState([])
  const [runs, setRuns] = useState([])
  const [words, setWords] = useState([])

  const [schModalOpen, setSchModalOpen] = useState(false)
  const [schName, setSchName] = useState('')
  const [schRegion, setSchRegion] = useState('US')
  const [schSource, setSchSource] = useState('rank')
  const [schFreq, setSchFreq] = useState('daily')
  const [schTime, setSchTime] = useState('09:00')
  const [schPages, setSchPages] = useState('3')
  const [schIngest, setSchIngest] = useState('30')
  const [schAutoAssets, setSchAutoAssets] = useState(false)
  const [pendingScheduleIds, setPendingScheduleIds] = useState(() => new Set())
  const [deleteScheduleTarget, setDeleteScheduleTarget] = useState(null)

  const [wordModalOpen, setWordModalOpen] = useState(false)
  const [wordTerm, setWordTerm] = useState('')
  const [wordZh, setWordZh] = useState('')
  const [wordSource, setWordSource] = useState('')
  const [deleteWordTarget, setDeleteWordTarget] = useState(null)

  const [concurrency, setConcurrency] = useState(String(overview?.settings?.concurrency ?? 3))
  const [dailyAssetCap, setDailyAssetCap] = useState(String(overview?.settings?.dailyAssetCap ?? 2000))
  const [excludedText, setExcludedText] = useState((overview?.settings?.excludedCategories || []).join('、'))
  const [defaultImagePrompt, setDefaultImagePrompt] = useState(overview?.settings?.defaultImagePrompt || '')
  const [defaultVideoPrompt, setDefaultVideoPrompt] = useState(overview?.settings?.defaultVideoPrompt || '')
  const [resetDefaultsOpen, setResetDefaultsOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const settingsDirtyRef = useRef(false)
  const wasActiveRef = useRef(active)
  const isEn = t('allOption') === 'All'

  useEffect(() => {
    setSubTab(section === 'automation' ? 'schedules' : 'brand')
  }, [section])

  const effectiveActiveScheduleIds = useMemo(() => {
    const next = new Set(pendingScheduleIds)
    if (activeScheduleIds) {
      for (const id of activeScheduleIds) {
        if (id) next.add(id)
      }
    }
    for (const run of runs) {
      if (run?.status === 'running' && run.scheduleId) {
        next.add(run.scheduleId)
      }
    }
    return next
  }, [activeScheduleIds, pendingScheduleIds, runs])

  const refresh = useCallback(async ({ forceSettings = false } = {}) => {
    try {
      if (section === 'automation') {
        const [sRes, rRes] = await Promise.all([api.listSchedules(), api.listRuns()])
        setSchedules(sRes.schedules || [])
        setRuns(rRes.runs || [])
      } else {
        const [wRes, stRes] = await Promise.all([
          api.listRiskWords({ type: subTab === 'sensitive' ? 'sensitive' : 'brand' }),
          api.getSettings(),
        ])
        setWords(wRes.words || [])
        if (forceSettings || !settingsDirtyRef.current) {
          setConcurrency(String(stRes.settings?.concurrency ?? 3))
          setDailyAssetCap(String(stRes.settings?.dailyAssetCap ?? 2000))
          setExcludedText((stRes.settings?.excludedCategories || []).join('、'))
          setDefaultImagePrompt(stRes.settings?.defaultImagePrompt || '')
          setDefaultVideoPrompt(stRes.settings?.defaultVideoPrompt || '')
          if (forceSettings) settingsDirtyRef.current = false
        }
      }
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    }
  }, [section, subTab, onNotify, t])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (active && !wasActiveRef.current) {
      void refresh()
    }
    wasActiveRef.current = active
  }, [active, refresh])

  async function handleCreateSchedule() {
    if (!schName.trim()) return
    setBusy(true)
    try {
      await api.manageSchedule({
        action: 'create',
        name: schName.trim(),
        region: schRegion,
        source: schSource,
        frequency: schFreq,
        timeOfDay: schTime,
        maxPages: Number(schPages) || 3,
        maxIngest: Number(schIngest) || 30,
        autoGenerateAssets: schAutoAssets,
        enabled: true,
      })
      setSchModalOpen(false)
      setSchName('')
      await refresh()
      onOverviewChanged?.()
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    } finally {
      setBusy(false)
    }
  }

  async function handleRunScheduleNow(id) {
    setPendingScheduleIds((prev) => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
    try {
      await api.manageSchedule({ action: 'run_now', id, awaitCompletion: false })
      await onJobsChanged?.()
      await refresh()
      onOverviewChanged?.()
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    } finally {
      setPendingScheduleIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  async function handleToggleSchedule(s) {
    try {
      await api.manageSchedule({ action: 'update', id: s.id, patch: { enabled: !s.enabled } })
      await refresh()
      onOverviewChanged?.()
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    }
  }

  async function handleConfirmDeleteSchedule() {
    const target = deleteScheduleTarget
    if (!target) return
    setBusy(true)
    try {
      await api.manageSchedule({ action: 'delete', id: target.id, confirm: true })
      setDeleteScheduleTarget(null)
      await refresh()
      onOverviewChanged?.()
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    } finally {
      setBusy(false)
    }
  }

  async function handleAddWord() {
    if (!wordTerm.trim()) return
    setBusy(true)
    try {
      await api.manageRiskWords({
        action: 'add',
        type: subTab === 'sensitive' ? 'sensitive' : 'brand',
        term: wordTerm.trim(),
        zhName: wordZh.trim(),
        source: wordSource.trim() || t('manualSourceDefault'),
        enabled: true,
      })
      setWordModalOpen(false)
      setWordTerm('')
      setWordZh('')
      setWordSource('')
      await refresh()
      onOverviewChanged?.()
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    } finally {
      setBusy(false)
    }
  }

  async function handleConfirmDeleteWord() {
    const target = deleteWordTarget
    if (!target) return
    setBusy(true)
    try {
      await api.manageRiskWords({ action: 'delete', id: target.id, confirm: true })
      setDeleteWordTarget(null)
      await refresh()
      onOverviewChanged?.()
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveSettings(reset = false) {
    setBusy(true)
    try {
      await api.manageSettings(
        reset
          ? { action: 'reset' }
          : {
              action: 'update',
              concurrency: Number(concurrency) || 3,
              dailyAssetCap: Number(dailyAssetCap) || 2000,
              excludedCategories: excludedText.split(/[、,，\n]+/).map((s) => s.trim()).filter(Boolean),
              defaultImagePrompt,
              defaultVideoPrompt,
            },
      )
      if (reset) setResetDefaultsOpen(false)
      await refresh({ forceSettings: true })
      onOverviewChanged?.()
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    } finally {
      setBusy(false)
    }
  }

  if (section === 'automation') {
    return (
      <div className="omnimux-ttsel-stack-16">
        <div className="omnimux-ttsel-row">
          <Tabs
            items={[
              { id: 'schedules', label: `${t('schedulesTab')} (${schedules.length})` },
              { id: 'runs', label: `${t('runsTab')} (${runs.length})` },
            ]}
            activeId={subTab}
            onChange={setSubTab}
            size="sm"
          />
          <div className="omnimux-ttsel-row-end">
            {subTab === 'schedules' && (
              <Button size="sm" variant="primary" onClick={() => setSchModalOpen(true)}>
                {t('newSchedule')}
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={refresh}>
              {t('refresh')}
            </Button>
          </div>
        </div>

        {subTab === 'schedules' ? (
          schedules.length === 0 ? (
            <div className="omnimux-ttsel-card">
              <EmptyState
                title={t('noSchedulesTitle')}
                action={
                  <Button variant="primary" onClick={() => setSchModalOpen(true)}>
                    {t('newSchedule')}
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="omnimux-ttsel-table-wrap">
              <table className="omnimux-ttsel-table">
                <thead>
                  <tr>
                    <th>{t('colTaskName')}</th>
                    <th>{t('colStatus')}</th>
                    <th>{t('colCadence')}</th>
                    <th>{t('dataSourceLabel')}</th>
                    <th>{t('colScale')}</th>
                    <th>{t('colCumulIngest')}</th>
                    <th>{t('colActions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {schedules.map((s) => (
                    <tr key={s.id}>
                      <td><strong>{s.name}</strong></td>
                      <td>
                        <span className={s.enabled ? 'omnimux-ttsel-status-ok' : 'omnimux-ttsel-status-text'}>
                          {s.enabled ? t('statusEnabled') : t('statusDisabled')}
                        </span>
                      </td>
                      <td className="omnimux-ttsel-num">{formatFreqLabel(s.frequency, t)} {s.timeOfDay} ({s.timezone})</td>
                      <td>{s.region} {formatSourceLabel(s.source, t)}</td>
                      <td className="omnimux-ttsel-num">
                        {s.maxPages} {t('unitPages')} / {s.maxIngest}
                      </td>
                      <td className="omnimux-ttsel-num">
                        {s.totalIngested} ({s.totalRuns}{t('runsCountUnit')})
                      </td>
                      <td>
                        <div className="omnimux-ttsel-row">
                          <Button
                            size="sm"
                            variant="primary"
                            loading={effectiveActiveScheduleIds.has(s.id)}
                            disabled={effectiveActiveScheduleIds.has(s.id)}
                            onClick={() => handleRunScheduleNow(s.id)}
                          >
                            {t('runNow')}
                          </Button>
                          <Button size="sm" variant="secondary" onClick={() => handleToggleSchedule(s)}>
                            {s.enabled ? t('disableAction') : t('enableAction')}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setDeleteScheduleTarget(s)}>
                            {t('deleteScheduleAction')}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : runs.length === 0 ? (
          <div className="omnimux-ttsel-card">
            <EmptyState title={t('noRunsTitle')} />
          </div>
        ) : (
          <div className="omnimux-ttsel-table-wrap">
            <table className="omnimux-ttsel-table">
              <thead>
                <tr>
                  <th>{t('colTaskName')}</th>
                  <th>{t('colStatus')}</th>
                  <th>{t('colTrigger')}</th>
                  <th>{t('dataSourceLabel')}</th>
                  <th>{t('colPulled')}</th>
                  <th>{t('colAdded')}</th>
                  <th>{t('colDuplicated')}</th>
                  <th>{t('colBlocked')}</th>
                  <th>{t('colStartTime')}</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td>{r.scheduleName}</td>
                    <td>
                      {r.status === 'completed' ? (
                        <span className="omnimux-ttsel-status-ok">{t('gateCompleted')}</span>
                      ) : r.status === 'failed' ? (
                        <Badge variant="error">{t('gateFailed')}</Badge>
                      ) : r.status === 'running' ? (
                        <Badge variant="info">{t('jobRunning')}</Badge>
                      ) : (
                        <Badge variant="info">{r.status}</Badge>
                      )}
                    </td>
                    <td>{r.trigger === 'manual' ? t('triggerManual') : t('triggerScheduled')}</td>
                    <td>{r.sourceSummary}</td>
                    <td className="omnimux-ttsel-num">{r.pulledCount}</td>
                    <td className="omnimux-ttsel-num">{r.addedCount}</td>
                    <td className="omnimux-ttsel-num">{r.duplicatedCount}</td>
                    <td className="omnimux-ttsel-num">{r.blockedCount}</td>
                    <td className="omnimux-ttsel-num">
                      {new Date(r.startedAt).toLocaleString(isEn ? 'en-US' : 'zh-CN')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <ModalDialog
          open={Boolean(active && schModalOpen)}
          onClose={() => setSchModalOpen(false)}
          title={t('newSchedule')}
          footer={
            <div className="omnimux-ttsel-row">
              <Button variant="secondary" onClick={() => setSchModalOpen(false)}>
                {t('cancel')}
              </Button>
              <Button variant="primary" disabled={!schName.trim()} loading={busy} onClick={handleCreateSchedule}>
                {t('createScheduleSubmit')}
              </Button>
            </div>
          }
        >
          <div className="omnimux-ttsel-grid">
            <InputField
              label={t('scheduleNameLabel')}
              value={schName}
              onChange={(e) => setSchName(e.target.value)}
              placeholder={t('scheduleNamePlaceholder')}
            />
            <div className="omnimux-ttsel-field">
              <span className="omnimux-ttsel-label">{t('dataSourceLabel')}</span>
              <DropdownSelect
                aria-label={t('dataSourceLabel')}
                value={schSource}
                options={[
                  { value: 'rank', label: t('sourceRankOption') },
                  { value: 'search', label: t('sourceSearchOption') },
                  { value: 'snapshot', label: t('sourceSnapshotOption') },
                ]}
                onChange={setSchSource}
              />
            </div>
            <InputField label={t('regionLabel')} value={schRegion} onChange={(e) => setSchRegion(e.target.value)} />
            <div className="omnimux-ttsel-field">
              <span className="omnimux-ttsel-label">{t('freqLabel')}</span>
              <DropdownSelect
                aria-label={t('freqLabel')}
                value={schFreq}
                options={[
                  { value: 'daily', label: t('freqDaily') },
                  { value: 'weekly', label: t('freqWeekly') },
                  { value: 'hourly', label: t('freqHourly') },
                ]}
                onChange={setSchFreq}
              />
            </div>
            <InputField label={t('timeOfDayLabel')} value={schTime} onChange={(e) => setSchTime(e.target.value)} placeholder="09:00" />
            <InputField label={t('schPagesLabel')} value={schPages} onChange={(e) => setSchPages(e.target.value)} />
            <InputField label={t('schIngestLabel')} value={schIngest} onChange={(e) => setSchIngest(e.target.value)} />
            <label className="omnimux-ttsel-check-row omnimux-ttsel-check-end">
              <input type="checkbox" checked={schAutoAssets} onChange={(e) => setSchAutoAssets(e.target.checked)} />
              <span>{t('autoGenAssetsCheck')}</span>
            </label>
          </div>
        </ModalDialog>

        <ConfirmModal
          open={Boolean(active && deleteScheduleTarget)}
          onClose={() => setDeleteScheduleTarget(null)}
          onConfirm={handleConfirmDeleteSchedule}
          title={t('deleteScheduleTitle')}
          message={`${t('deleteScheduleMsgPrefix')}${deleteScheduleTarget?.name || ''}${t('deleteScheduleMsgSuffix')}`}
          confirmLabel={t('confirmDeleteSchedule')}
          cancelLabel={t('cancel')}
          confirmVariant="danger"
          confirmLoading={busy}
        />
      </div>
    )
  }

  return (
    <div className="omnimux-ttsel-stack-16">
      <div className="omnimux-ttsel-row">
        <Tabs
          items={[
            { id: 'brand', label: t('brandWords') },
            { id: 'sensitive', label: t('sensitiveWords') },
            { id: 'settings', label: t('systemSettings') },
          ]}
          activeId={subTab}
          onChange={setSubTab}
          size="sm"
        />
        {subTab !== 'settings' && (
          <div className="omnimux-ttsel-row-end">
            <Button size="sm" variant="primary" onClick={() => setWordModalOpen(true)}>
              {t('addWord')}
            </Button>
          </div>
        )}
      </div>

      {subTab === 'settings' ? (
        <div className="omnimux-ttsel-card">
          <div className="omnimux-ttsel-grid">
            <InputField
              label={t('schConcurrencyLabel')}
              value={concurrency}
              onChange={(e) => {
                settingsDirtyRef.current = true
                setConcurrency(e.target.value)
              }}
            />
            <InputField
              label={t('dailyCapLabel')}
              value={dailyAssetCap}
              onChange={(e) => {
                settingsDirtyRef.current = true
                setDailyAssetCap(e.target.value)
              }}
            />
            <InputField
              label={t('excludedCatLabel')}
              value={excludedText}
              onChange={(e) => {
                settingsDirtyRef.current = true
                setExcludedText(e.target.value)
              }}
            />
          </div>
          <div className="omnimux-ttsel-field">
            <label className="omnimux-ttsel-label" htmlFor="ttsel-img-prompt">{t('defaultImgPromptLabel')}</label>
            <textarea
              id="ttsel-img-prompt"
              className="omnimux-ttsel-textarea"
              value={defaultImagePrompt}
              onChange={(e) => {
                settingsDirtyRef.current = true
                setDefaultImagePrompt(e.target.value)
              }}
            />
          </div>
          <div className="omnimux-ttsel-field">
            <label className="omnimux-ttsel-label" htmlFor="ttsel-vid-prompt">{t('defaultVidPromptLabel')}</label>
            <textarea
              id="ttsel-vid-prompt"
              className="omnimux-ttsel-textarea"
              value={defaultVideoPrompt}
              onChange={(e) => {
                settingsDirtyRef.current = true
                setDefaultVideoPrompt(e.target.value)
              }}
            />
          </div>
          <div className="omnimux-ttsel-row">
            <Button variant="primary" loading={busy} onClick={() => handleSaveSettings(false)}>
              {t('saveSettings')}
            </Button>
            <Button variant="secondary" loading={busy} onClick={() => setResetDefaultsOpen(true)}>
              {t('resetDefaults')}
            </Button>
          </div>
        </div>
      ) : words.length === 0 ? (
        <div className="omnimux-ttsel-card">
          <EmptyState
            title={subTab === 'brand' ? t('noBrandWords') : t('noSensitiveWords')}
            action={
              <Button variant="primary" onClick={() => setWordModalOpen(true)}>
                {t('addWord')}
              </Button>
            }
          />
        </div>
      ) : (
        <div className="omnimux-ttsel-table-wrap">
          <table className="omnimux-ttsel-table">
            <thead>
              <tr>
                <th>{t('colTerm')}</th>
                <th>{t('colZhName')}</th>
                <th>{t('colStatus')}</th>
                <th>{t('colSource')}</th>
                <th>{t('colCreatedAt')}</th>
                <th>{t('colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {words.map((w) => (
                <tr key={w.id}>
                  <td><strong>{w.term}</strong></td>
                  <td>{w.zhName || '—'}</td>
                  <td>
                    <span className={w.enabled ? 'omnimux-ttsel-status-ok' : 'omnimux-ttsel-status-text'}>
                      {w.enabled ? t('statusEnabled') : t('statusDisabled')}
                    </span>
                  </td>
                  <td>{w.source}</td>
                  <td className="omnimux-ttsel-num">
                    {new Date(w.createdAt).toLocaleString(isEn ? 'en-US' : 'zh-CN')}
                  </td>
                  <td>
                    <Button size="sm" variant="danger" onClick={() => setDeleteWordTarget(w)}>
                      {t('deleteScheduleAction')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ModalDialog
        open={Boolean(active && wordModalOpen)}
        onClose={() => setWordModalOpen(false)}
        title={subTab === 'brand' ? t('wordModalBrandTitle') : t('wordModalSensitiveTitle')}
        footer={
          <div className="omnimux-ttsel-row">
            <Button variant="secondary" onClick={() => setWordModalOpen(false)}>
              {t('cancel')}
            </Button>
            <Button variant="primary" disabled={!wordTerm.trim()} loading={busy} onClick={handleAddWord}>
              {t('saveWord')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-ttsel-stack-12">
          <InputField label={t('termLabel')} value={wordTerm} onChange={(e) => setWordTerm(e.target.value)} placeholder={t('termPlaceholder')} />
          <InputField label={t('colZhName')} value={wordZh} onChange={(e) => setWordZh(e.target.value)} placeholder={t('zhNamePlaceholder')} />
          <InputField label={t('colSource')} value={wordSource} onChange={(e) => setWordSource(e.target.value)} placeholder={t('manualSourceDefault')} />
        </div>
      </ModalDialog>

      <ConfirmModal
        open={Boolean(active && deleteWordTarget)}
        onClose={() => setDeleteWordTarget(null)}
        onConfirm={handleConfirmDeleteWord}
        title={t('deleteWordTitle')}
        message={`${t('deleteWordMsgPrefix')}${deleteWordTarget?.term || ''}${t('deleteWordMsgSuffix')}`}
        confirmLabel={t('confirmDeleteWord')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        confirmLoading={busy}
      />

      <ConfirmModal
        open={Boolean(active && resetDefaultsOpen)}
        onClose={() => setResetDefaultsOpen(false)}
        onConfirm={() => handleSaveSettings(true)}
        title={t('resetSettingsTitle')}
        message={t('resetSettingsMsg')}
        confirmLabel={t('confirmResetDefaults')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        confirmLoading={busy}
      />
    </div>
  )
}
