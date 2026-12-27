import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Button,
  Drawer,
  DropdownSelect,
  EmptyState,
  InputField,
  Tabs,
} from 'dsh-ui-kit'
import { api } from '../api.js'
import {
  findNonEnglishKeywords,
  parseKeywordLines,
  resolveLocalTimeZone,
  shiftHHMM,
} from './auto-utils.js'

const MODE_WEIGHT_PRESETS = Object.freeze({
  mixed: { browseFeed: 45, searchVideo: 35, searchProfile: 20 },
  browse_feed: { browseFeed: 100, searchVideo: 0, searchProfile: 0 },
  search_video: { browseFeed: 0, searchVideo: 100, searchProfile: 0 },
  search_profile: { browseFeed: 0, searchVideo: 0, searchProfile: 100 },
})

function buildDefaultRunAtIso() {
  const target = new Date(Date.now() + 60 * 60_000)
  const pad = (n) => String(n).padStart(2, '0')
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:${pad(target.getMinutes())}`
}

export function WarmupConfigDrawer({
  open,
  onClose,
  accounts = [],
  devices = [],
  dicts = [],
  onOpenAccounts,
  onSubmitted,
  onDeviceUpdated,
  notify,
  t,
}) {
  const baseId = useId()
  const eligibleAccounts = useMemo(
    () => accounts.filter((acc) => acc?.platform === 'tiktok' && acc?.runtimeKind === 'device' && acc?.deviceId),
    [accounts],
  )

  const [selectedAccountIds, setSelectedAccountIds] = useState([])
  const [mode, setMode] = useState('mixed')
  const [dictId, setDictId] = useState('none')
  const [inlineKwText, setInlineKwText] = useState('')
  const [browseMin, setBrowseMin] = useState(15)
  const [browseMax, setBrowseMax] = useState(25)
  const [watchMin, setWatchMin] = useState(6)
  const [watchMax, setWatchMax] = useState(16)
  const [probTab, setProbTab] = useState('hasKey')
  const [hasKeyProbs, setHasKeyProbs] = useState({ likePct: 55, collectPct: 25, followPct: 12, commentBrowsePct: 35 })
  const [noKeyProbs, setNoKeyProbs] = useState({ likePct: 35, collectPct: 10, followPct: 5, commentBrowsePct: 20 })
  const [runMode, setRunMode] = useState('scheduled')
  const [planName, setPlanName] = useState('')
  const [freq, setFreq] = useState('daily')
  const [timeHHMM, setTimeHHMM] = useState('09:30')
  const [runAtLocal, setRunAtLocal] = useState(buildDefaultRunAtIso)
  const [daysOfWeek, setDaysOfWeek] = useState([1, 2, 3, 4, 5])
  const [timezone, setTimezone] = useState(resolveLocalTimeZone)
  const [staggerMode, setStaggerMode] = useState('none')
  const [staggerFixed, setStaggerFixed] = useState(60)
  const [staggerMin, setStaggerMin] = useState(30)
  const [staggerMax, setStaggerMax] = useState(120)
  const [maxAutoRetries, setMaxAutoRetries] = useState(1)
  const [breakerThreshold, setBreakerThreshold] = useState(3)
  const [checking, setChecking] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const submitInFlightRef = useRef(false)
  const [connectingDeviceId, setConnectingDeviceId] = useState(null)
  const [errorMsg, setErrorMsg] = useState('')
  const [preflightState, setPreflightState] = useState(null)
  const [conflicts, setConflicts] = useState([])

  useEffect(() => {
    if (!open) return
    setErrorMsg('')
    setPreflightState(null)
    setConflicts([])
    if (selectedAccountIds.length === 0 && eligibleAccounts.length > 0) {
      setSelectedAccountIds([eligibleAccounts[0].id])
    }
  }, [open, eligibleAccounts])

  const inlineKeywords = parseKeywordLines(inlineKwText)
  const selectedDict = dicts.find((d) => d.id === dictId) || null
  const nonEnglishInline = findNonEnglishKeywords(inlineKeywords)
  const nonEnglishDict = selectedDict ? findNonEnglishKeywords(selectedDict.keywords || []) : []
  const hasNonEnglish = nonEnglishInline.length > 0 || nonEnglishDict.length > 0

  const toggleAccount = (accId) => {
    setSelectedAccountIds((prev) =>
      prev.includes(accId) ? prev.filter((id) => id !== accId) : [...prev, accId],
    )
    setPreflightState(null)
  }

  const toggleWeekday = (dayIdx) => {
    setDaysOfWeek((prev) => {
      if (prev.includes(dayIdx)) {
        return prev.length > 1 ? prev.filter((d) => d !== dayIdx) : prev
      }
      return [...prev, dayIdx].sort((a, b) => a - b)
    })
  }

  const buildPayload = ({ requireSchedule = runMode === 'scheduled' } = {}) => {
    const params = {
      browseDurationMinutes: {
        min: Math.min(Number(browseMin) || 1, Number(browseMax) || 1),
        max: Math.max(Number(browseMin) || 1, Number(browseMax) || 1),
      },
      watchSecondsPerVideo: {
        min: Math.min(Number(watchMin) || 1, Number(watchMax) || 1),
        max: Math.max(Number(watchMin) || 1, Number(watchMax) || 1),
      },
      actionWeights: MODE_WEIGHT_PRESETS[mode] || MODE_WEIGHT_PRESETS.mixed,
      hasKeyProbabilities: hasKeyProbs,
      noKeyProbabilities: noKeyProbs,
      ...(dictId !== 'none' ? { dictId } : {}),
      keywords: inlineKeywords,
    }
    const stagger =
      staggerMode === 'fixed'
        ? { mode: 'fixed', fixedSeconds: Math.max(0, Number(staggerFixed) || 0) }
        : staggerMode === 'random'
          ? {
              mode: 'random',
              minSeconds: Math.min(Number(staggerMin) || 0, Number(staggerMax) || 0),
              maxSeconds: Math.max(Number(staggerMin) || 0, Number(staggerMax) || 0),
            }
          : { mode: 'none' }

    let schedule = null
    if (requireSchedule) {
      let onceIso = ''
      if (freq === 'once') {
        const parsedMs = Date.parse(runAtLocal)
        if (!Number.isFinite(parsedMs)) {
          throw new Error(t('autoWarmupInvalidRunAt') || '请填写有效的执行时间')
        }
        onceIso = new Date(parsedMs).toISOString()
      }
      schedule =
        freq === 'once'
          ? { type: 'once', runAt: onceIso, timezone: timezone.trim() || 'UTC' }
          : freq === 'weekly'
            ? { type: 'weekly', daysOfWeek, time: timeHHMM, timezone: timezone.trim() || 'UTC' }
            : { type: 'daily', time: timeHHMM, timezone: timezone.trim() || 'UTC' }
    }

    return {
      params,
      stagger,
      schedule,
      retryPolicy: {
        maxAutoRetries: Math.min(3, Math.max(0, Number(maxAutoRetries) || 0)),
        backoffMs: 5000,
      },
    }
  }

  const handleConnectDevice = async (deviceId) => {
    setConnectingDeviceId(deviceId)
    try {
      await api.connectDevice(deviceId)
      await onDeviceUpdated?.()
    } catch (err) {
      notify?.(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setConnectingDeviceId(null)
    }
  }

  const runPreflightCheck = async (overrideSchedule = null) => {
    if (selectedAccountIds.length === 0) {
      setErrorMsg(t('autoWarmupNeedAccountError'))
      return
    }
    setChecking(true)
    setErrorMsg('')
    try {
      const payload = buildPayload({ requireSchedule: runMode === 'scheduled' && !overrideSchedule })
      const dry = await api.runAutoBatch({
        scriptId: 'tiktok.warmup',
        accountIds: selectedAccountIds,
        params: payload.params,
        stagger: payload.stagger,
        retryPolicy: payload.retryPolicy,
        dryRun: true,
      })
      setPreflightState(dry)

      if (runMode === 'scheduled') {
        const conflictRes = await api.detectAutoPlanConflicts({
          accountIds: selectedAccountIds,
          schedule: overrideSchedule || payload.schedule,
        })
        setConflicts(Array.isArray(conflictRes?.conflicts) ? conflictRes.conflicts : [])
      } else {
        setConflicts([])
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setErrorMsg(msg)
      notify?.(msg, true)
    } finally {
      setChecking(false)
    }
  }

  const handleShift15Min = async () => {
    if (freq === 'once') {
      const shiftedMs = Date.parse(runAtLocal) + 15 * 60_000
      const target = new Date(Number.isFinite(shiftedMs) ? shiftedMs : Date.now() + 75 * 60_000)
      const pad = (n) => String(n).padStart(2, '0')
      const nextLocal = `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:${pad(target.getMinutes())}`
      setRunAtLocal(nextLocal)
      await runPreflightCheck({
        type: 'once',
        runAt: target.toISOString(),
        timezone: timezone.trim() || 'UTC',
      })
      return
    }
    const nextTime = shiftHHMM(timeHHMM, 15)
    setTimeHHMM(nextTime)
    await runPreflightCheck({
      ...(freq === 'weekly' ? { type: 'weekly', daysOfWeek } : { type: 'daily' }),
      time: nextTime,
      timezone: timezone.trim() || 'UTC',
    })
  }

  const handleSubmit = async () => {
    if (submitInFlightRef.current) return
    if (selectedAccountIds.length === 0) {
      setErrorMsg(t('autoWarmupNeedAccountError'))
      return
    }
    if (hasNonEnglish) {
      setErrorMsg(t('autoWarmupNonEnglishWarn'))
      return
    }
    if (runMode === 'scheduled' && !planName.trim()) {
      setErrorMsg(t('autoWarmupNeedPlanNameError'))
      return
    }
    submitInFlightRef.current = true
    setSubmitting(true)
    setErrorMsg('')
    try {
      const payload = buildPayload()
      if (runMode === 'scheduled') {
        await api.createAutoPlan({
          name: planName.trim(),
          scriptId: 'tiktok.warmup',
          targetType: 'mobile',
          accountIds: selectedAccountIds,
          params: payload.params,
          dictIds: dictId !== 'none' ? [dictId] : [],
          schedule: payload.schedule,
          stagger: payload.stagger,
          retryPolicy: payload.retryPolicy,
          circuitBreakerThreshold: Math.min(20, Math.max(1, Number(breakerThreshold) || 3)),
        })
        await onSubmitted?.('plans')
      } else {
        await api.runAutoBatch({
          scriptId: 'tiktok.warmup',
          accountIds: selectedAccountIds,
          params: payload.params,
          stagger: payload.stagger,
          retryPolicy: payload.retryPolicy,
          confirm: true,
        })
        await onSubmitted?.('runs')
      }
      onClose?.()
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setErrorMsg(msg)
      notify?.(msg, true)
    } finally {
      submitInFlightRef.current = false
      setSubmitting(false)
    }
  }

  const modeOptions = [
    { value: 'mixed', label: t('autoWarmupModeMixed') },
    { value: 'browse_feed', label: t('autoWarmupModeFeed') },
    { value: 'search_video', label: t('autoWarmupModeSearchVideo') },
    { value: 'search_profile', label: t('autoWarmupModeSearchProfile') },
  ]

  const dictOptions = [
    { value: 'none', label: t('autoWarmupDictNone') },
    ...dicts.map((d) => ({ value: d.id, label: d.name })),
  ]

  const freqOptions = [
    { value: 'daily', label: t('autoWarmupFreqDaily') },
    { value: 'weekly', label: t('autoWarmupFreqWeekly') },
    { value: 'once', label: t('autoWarmupFreqOnce') },
  ]

  const staggerOptions = [
    { value: 'none', label: t('autoWarmupStaggerNone') },
    { value: 'fixed', label: t('autoWarmupStaggerFixed') },
    { value: 'random', label: t('autoWarmupStaggerRandom') },
  ]

  const weekdayLabels = [
    t('autoWeekdaySun'),
    t('autoWeekdayMon'),
    t('autoWeekdayTue'),
    t('autoWeekdayWed'),
    t('autoWeekdayThu'),
    t('autoWeekdayFri'),
    t('autoWeekdaySat'),
  ]

  const activeProbs = probTab === 'hasKey' ? hasKeyProbs : noKeyProbs
  const setActiveProbField = (field, val) => {
    const num = Number(val)
    if (probTab === 'hasKey') {
      setHasKeyProbs((prev) => ({ ...prev, [field]: num }))
    } else {
      setNoKeyProbs((prev) => ({ ...prev, [field]: num }))
    }
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t('autoWarmupDrawerTitle')}
      size="md"
      footer={
        <div className="omnimux-social-auto-actions-row">
          <Button
            variant="secondary"
            size="sm"
            loading={checking}
            disabled={submitting || eligibleAccounts.length === 0}
            onClick={() => void runPreflightCheck()}
          >
            {t('autoWarmupPreflightBtn')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={submitting}
            disabled={checking || eligibleAccounts.length === 0}
            onClick={() => void handleSubmit()}
          >
            {runMode === 'scheduled' ? t('autoWarmupSubmitPlan') : t('autoWarmupSubmitRun')}
          </Button>
          <Button variant="ghost" size="sm" disabled={submitting} onClick={onClose}>
            {t('cancel')}
          </Button>
        </div>
      }
    >
      <div className="omnimux-social-auto-wrap">
        {errorMsg && (
          <div className="omnimux-social-auto-callout" data-tone="error" role="alert">
            {errorMsg}
          </div>
        )}

        <div className="omnimux-social-field-group">
          <label className="omnimux-social-field-label">{t('autoWarmupTargetLabel')}</label>
          {eligibleAccounts.length === 0 ? (
            <EmptyState
              title={t('autoWarmupNoAccountsTitle')}
              description={t('autoWarmupNoAccountsDesc')}
              action={
                <Button variant="secondary" size="sm" onClick={() => { onClose?.(); onOpenAccounts?.() }}>
                  {t('autoWarmupGoAccounts')}
                </Button>
              }
            />
          ) : (
            <div className="omnimux-social-auto-acc-list">
              {eligibleAccounts.map((acc) => {
                const dev = devices.find((d) => d.id === acc.deviceId)
                const ready = Boolean(dev?.status === 'ready' && dev?.wdaReady)
                const selected = selectedAccountIds.includes(acc.id)
                return (
                  <div
                    key={acc.id}
                    className="omnimux-social-auto-acc-item"
                    data-selected={selected ? 'true' : 'false'}
                    data-warmup-account-id={acc.id}
                    onClick={() => toggleAccount(acc.id)}
                    role="checkbox"
                    aria-checked={selected}
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === ' ' || e.key === 'Enter') {
                        e.preventDefault()
                        toggleAccount(acc.id)
                      }
                    }}
                  >
                    <div className="omnimux-social-auto-acc-left">
                      <input type="checkbox" checked={selected} readOnly tabIndex={-1} />
                      <span>{acc.handle}</span>
                      <span className="omnimux-social-auto-mono">{dev?.name || acc.deviceId}</span>
                    </div>
                    <div className="omnimux-social-auto-row-actions">
                      <Badge variant={ready ? 'success' : 'warning'}>
                        {ready
                          ? t('autoDeviceReady')
                          : dev?.status === 'locked'
                            ? t('autoDeviceLocked')
                            : t('autoDeviceOffline')}
                      </Badge>
                      {!ready && dev?.id && (
                        <Button
                          variant="secondary"
                          size="xs"
                          loading={connectingDeviceId === dev.id}
                          onClick={(e) => {
                            e.stopPropagation()
                            void handleConnectDevice(dev.id)
                          }}
                        >
                          {t('autoWarmupConnectDevice')}
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div className="omnimux-social-auto-form-grid">
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('autoWarmupModeLabel')}</label>
            <DropdownSelect
              aria-label={t('autoWarmupModeLabel')}
              value={mode}
              options={modeOptions}
              onChange={setMode}
            />
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('autoWarmupDictLabel')}</label>
            <DropdownSelect
              aria-label={t('autoWarmupDictLabel')}
              value={dictId}
              options={dictOptions}
              onChange={setDictId}
            />
          </div>
        </div>

        {mode !== 'browse_feed' && (
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-inline-kw`}>
              {t('autoWarmupInlineKwLabel')}
            </label>
            <textarea
              id={`${baseId}-inline-kw`}
              className="omnimux-social-auto-textarea"
              value={inlineKwText}
              placeholder={t('autoWarmupInlineKwPlaceholder')}
              onChange={(e) => setInlineKwText(e.target.value)}
            />
          </div>
        )}

        {hasNonEnglish && (
          <div className="omnimux-social-auto-callout" data-tone="warn" role="status">
            {t('autoWarmupNonEnglishWarn')}
          </div>
        )}

        <div className="omnimux-social-auto-form-grid">
          <div className="omnimux-social-auto-slider-row">
            <div className="omnimux-social-auto-slider-head">
              <span>{t('autoWarmupBrowseMinLabel')}</span>
              <span>{`${browseMin} - ${browseMax}`}</span>
            </div>
            <input
              type="range"
              className="omnimux-social-auto-slider"
              aria-label={`${t('autoWarmupBrowseMinLabel')} ${t('autoWarmupMinShort')}`}
              min={1}
              max={60}
              value={browseMin}
              onChange={(e) => setBrowseMin(Number(e.target.value))}
            />
            <input
              type="range"
              className="omnimux-social-auto-slider"
              aria-label={`${t('autoWarmupBrowseMinLabel')} ${t('autoWarmupMaxShort')}`}
              min={1}
              max={90}
              value={browseMax}
              onChange={(e) => setBrowseMax(Number(e.target.value))}
            />
          </div>

          <div className="omnimux-social-auto-slider-row">
            <div className="omnimux-social-auto-slider-head">
              <span>{t('autoWarmupWatchSecLabel')}</span>
              <span>{`${watchMin} - ${watchMax}`}</span>
            </div>
            <input
              type="range"
              className="omnimux-social-auto-slider"
              aria-label={`${t('autoWarmupWatchSecLabel')} ${t('autoWarmupMinShort')}`}
              min={2}
              max={60}
              value={watchMin}
              onChange={(e) => setWatchMin(Number(e.target.value))}
            />
            <input
              type="range"
              className="omnimux-social-auto-slider"
              aria-label={`${t('autoWarmupWatchSecLabel')} ${t('autoWarmupMaxShort')}`}
              min={2}
              max={90}
              value={watchMax}
              onChange={(e) => setWatchMax(Number(e.target.value))}
            />
          </div>
        </div>

        <div className="omnimux-social-field-group">
          <div className="omnimux-social-auto-slider-head">
            <span className="omnimux-social-field-label">{t('autoWarmupProbTitle')}</span>
            <Tabs
              size="sm"
              items={[
                { id: 'hasKey', label: t('autoWarmupProbHasKey') },
                { id: 'noKey', label: t('autoWarmupProbNoKey') },
              ]}
              activeId={probTab}
              onChange={setProbTab}
            />
          </div>
          <div className="omnimux-social-auto-form-grid">
            {[
              ['likePct', t('autoWarmupProbLike')],
              ['collectPct', t('autoWarmupProbCollect')],
              ['followPct', t('autoWarmupProbFollow')],
              ['commentBrowsePct', t('autoWarmupProbComment')],
            ].map(([key, label]) => (
              <div key={key} className="omnimux-social-auto-slider-row">
                <div className="omnimux-social-auto-slider-head">
                  <span>{label}</span>
                  <span>{`${activeProbs[key]}%`}</span>
                </div>
                <input
                  type="range"
                  className="omnimux-social-auto-slider"
                  aria-label={`${probTab === 'hasKey' ? t('autoWarmupProbHasKey') : t('autoWarmupProbNoKey')} ${label}`}
                  min={0}
                  max={100}
                  value={activeProbs[key]}
                  onChange={(e) => setActiveProbField(key, e.target.value)}
                />
              </div>
            ))}
          </div>
        </div>

        <div className="omnimux-social-field-group">
          <label className="omnimux-social-field-label">{t('autoWarmupRunModeLabel')}</label>
          <Tabs
            size="sm"
            items={[
              { id: 'once', label: t('autoWarmupRunOnce') },
              { id: 'scheduled', label: t('autoWarmupRunScheduled') },
            ]}
            activeId={runMode}
            onChange={setRunMode}
          />
        </div>

        {runMode === 'scheduled' && (
          <>
            <div className="omnimux-social-auto-form-grid">
              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-plan-name`}>
                  {t('autoWarmupPlanNameLabel')}
                </label>
                <InputField
                  id={`${baseId}-plan-name`}
                  value={planName}
                  placeholder={t('autoWarmupPlanNamePlaceholder')}
                  onChange={(e) => setPlanName(e.target.value)}
                  aria-label={t('autoWarmupPlanNameLabel')}
                />
              </div>
              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label">{t('autoWarmupFreqLabel')}</label>
                <DropdownSelect
                  aria-label={t('autoWarmupFreqLabel')}
                  value={freq}
                  options={freqOptions}
                  onChange={setFreq}
                />
              </div>
            </div>

            {freq === 'weekly' && (
              <div className="omnimux-social-auto-days">
                {weekdayLabels.map((label, idx) => (
                  <Button
                    key={label}
                    variant={daysOfWeek.includes(idx) ? 'primary' : 'secondary'}
                    size="sm"
                    className="omnimux-social-auto-day-btn"
                    data-active={daysOfWeek.includes(idx) ? 'true' : 'false'}
                    aria-pressed={daysOfWeek.includes(idx)}
                    onClick={() => toggleWeekday(idx)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            )}

            <div className="omnimux-social-auto-form-grid">
              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-time`}>
                  {freq === 'once' ? t('autoWarmupDateTimeLabel') : t('autoWarmupTimeLabel')}
                </label>
                <InputField
                  id={`${baseId}-time`}
                  type={freq === 'once' ? 'datetime-local' : 'time'}
                  value={freq === 'once' ? runAtLocal : timeHHMM}
                  onChange={(e) => (freq === 'once' ? setRunAtLocal(e.target.value) : setTimeHHMM(e.target.value))}
                  aria-label={freq === 'once' ? t('autoWarmupDateTimeLabel') : t('autoWarmupTimeLabel')}
                />
              </div>
              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-tz`}>
                  {t('autoWarmupTimezoneLabel')}
                </label>
                <InputField
                  id={`${baseId}-tz`}
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  aria-label={t('autoWarmupTimezoneLabel')}
                />
              </div>
            </div>
          </>
        )}

        <div className="omnimux-social-auto-form-grid">
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('autoWarmupStaggerLabel')}</label>
            <DropdownSelect
              aria-label={t('autoWarmupStaggerLabel')}
              value={staggerMode}
              options={staggerOptions}
              onChange={setStaggerMode}
            />
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-retry`}>
              {t('autoWarmupRetryLabel')}
            </label>
            <InputField
              id={`${baseId}-retry`}
              type="number"
              min={0}
              max={3}
              value={String(maxAutoRetries)}
              onChange={(e) => setMaxAutoRetries(Number(e.target.value))}
              aria-label={t('autoWarmupRetryLabel')}
            />
          </div>
        </div>

        {staggerMode === 'fixed' && (
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-stagger-fixed`}>
              {t('autoWarmupStaggerFixed')}
            </label>
            <InputField
              id={`${baseId}-stagger-fixed`}
              type="number"
              min={0}
              max={3600}
              value={String(staggerFixed)}
              onChange={(e) => setStaggerFixed(Number(e.target.value))}
            />
          </div>
        )}

        {staggerMode === 'random' && (
          <div className="omnimux-social-auto-form-grid">
            <InputField
              type="number"
              min={0}
              max={3600}
              value={String(staggerMin)}
              aria-label={t('autoWarmupMinShort')}
              onChange={(e) => setStaggerMin(Number(e.target.value))}
            />
            <InputField
              type="number"
              min={0}
              max={3600}
              value={String(staggerMax)}
              aria-label={t('autoWarmupMaxShort')}
              onChange={(e) => setStaggerMax(Number(e.target.value))}
            />
          </div>
        )}

        {runMode === 'scheduled' && (
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-breaker`}>
              {t('autoWarmupBreakerLabel')}
            </label>
            <InputField
              id={`${baseId}-breaker`}
              type="number"
              min={1}
              max={20}
              value={String(breakerThreshold)}
              onChange={(e) => setBreakerThreshold(Number(e.target.value))}
              aria-label={t('autoWarmupBreakerLabel')}
            />
          </div>
        )}

        {conflicts.length > 0 && (
          <div className="omnimux-social-auto-callout" data-tone="warn" role="status" data-auto-conflict="true">
            <div className="omnimux-social-auto-slider-head">
              <strong>{t('autoWarmupConflictTitle')}</strong>
              <Button variant="secondary" size="xs" onClick={() => void handleShift15Min()}>
                {t('autoWarmupShift15Btn')}
              </Button>
            </div>
            {conflicts.map((item) => (
              <span key={item.planId}>{item.reason}</span>
            ))}
          </div>
        )}

        {preflightState && (
          <div
            className="omnimux-social-auto-callout"
            data-tone={preflightState.ready ? undefined : 'warn'}
            role="status"
          >
            <strong>{preflightState.ready ? t('autoWarmupPreflightOk') : t('autoWarmupPreflightFail')}</strong>
            {(preflightState.preflightResults || []).map((res) => (
              <div key={res.accountId}>
                {(res.checks || [])
                  .filter((c) => !c.ok)
                  .map((c) => `${res.accountId}: ${c.message}`)
                  .join(' / ')}
              </div>
            ))}
          </div>
        )}
      </div>
    </Drawer>
  )
}
