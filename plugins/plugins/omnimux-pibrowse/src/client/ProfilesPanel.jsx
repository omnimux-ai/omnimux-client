import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Badge,
  Button,
  ConfirmModal,
  DropdownSelect,
  EmptyState,
  FilterBar,
  InputField,
  ModalDialog,
  SearchField,
  StatBar,
} from 'dsh-ui-kit'
import { api } from './api.js'

export function ProfilesPanel({ overview, t, onNotify, onOverviewChanged, onOpenEnv }) {
  const [profiles, setProfiles] = useState([])
  const [trash, setTrash] = useState([])
  const [groups, setGroups] = useState([])
  const [personas, setPersonas] = useState([])
  const [proxies, setProxies] = useState([])
  const [loading, setLoading] = useState(false)
  const [groupFilter, setGroupFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [trashView, setTrashView] = useState(false)
  const [busyId, setBusyId] = useState(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [batchOpen, setBatchOpen] = useState(false)
  const [mirrorOpen, setMirrorOpen] = useState(false)
  const [trashTarget, setTrashTarget] = useState(null)
  const [rerandomizeTarget, setRerandomizeTarget] = useState(null)
  const [purgeTarget, setPurgeTarget] = useState(null)
  const [emptyTrashOpen, setEmptyTrashOpen] = useState(false)

  const [formName, setFormName] = useState('')
  const [formPersona, setFormPersona] = useState('all')
  const [formProxyId, setFormProxyId] = useState('all')
  const [formStartUrl, setFormStartUrl] = useState('')

  const [batchPrefix, setBatchPrefix] = useState('Profile')
  const [batchCount, setBatchCount] = useState('3')
  const [mirrorSource, setMirrorSource] = useState('')
  const [mirrorTargets, setMirrorTargets] = useState([])

  const sidecarRunning = Boolean(overview?.sidecar?.running)
  const mirrorActive = Boolean(overview?.stats?.mirrorActive)

  const loadData = useCallback(async () => {
    if (!overview?.sidecar?.running) {
      setProfiles([])
      setTrash([])
      setGroups([])
      return
    }
    setLoading(true)
    try {
      const [pRes, personaRes, proxyRes] = await Promise.all([
        api.listProfiles({}),
        api.listPersonas().catch((err) => {
          onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
          return { personas: [] }
        }),
        api.listProxies().catch((err) => {
          onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
          return { proxies: [] }
        }),
      ])
      setProfiles(Array.isArray(pRes?.profiles) ? pRes.profiles : [])
      setTrash(Array.isArray(pRes?.trash) ? pRes.trash : [])
      setGroups(Array.isArray(pRes?.groups) ? pRes.groups : [])
      setPersonas(Array.isArray(personaRes?.personas) ? personaRes.personas : [])
      setProxies(Array.isArray(proxyRes?.proxies) ? proxyRes.proxies : [])
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setLoading(false)
    }
  }, [overview?.sidecar?.running, onNotify, t])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const groupOptions = useMemo(() => {
    const items = [{ value: 'all', label: t('filterGroupPlaceholder') }]
    for (const g of groups) {
      const id = String(g?.id ?? g?.name ?? '')
      if (!id) continue
      items.push({ value: id, label: String(g?.name || id) })
    }
    return items
  }, [groups, t])

  const statusOptions = useMemo(
    () => [
      { value: 'all', label: t('filterStatusPlaceholder') },
      { value: 'running', label: t('statusRunningOpt') },
      { value: 'stopped', label: t('statusStoppedOpt') },
    ],
    [t],
  )

  const personaOptions = useMemo(() => {
    const items = [{ value: 'all', label: t('randomFingerprint') }]
    for (const p of personas) {
      const id = String(p?.id ?? p?.name ?? '')
      if (!id) continue
      const detail = p?.os && p?.screen ? `${p.id} (${p.os} ${p.screen})` : String(p?.label || p?.name || id)
      items.push({ value: id, label: detail })
    }
    return items
  }, [personas, t])

  const proxyOptions = useMemo(() => {
    const items = [{ value: 'all', label: t('directConnection') }]
    for (const px of proxies) {
      const id = String(px?.id ?? '')
      if (!id) continue
      items.push({ value: id, label: String(px?.name || px?.host || id) })
    }
    return items
  }, [proxies, t])

  const hasActiveFilters = trashView ? Boolean(search.trim()) : groupFilter !== 'all' || statusFilter !== 'all' || Boolean(search.trim())

  const handleResetFilters = () => {
    setGroupFilter('all')
    setStatusFilter('all')
    setSearch('')
  }

  const visibleRows = useMemo(() => {
    const base = trashView ? trash : profiles
    return base.filter((row) => {
      if (
        !trashView &&
        groupFilter !== 'all' &&
        row.project_id !== groupFilter &&
        row.group_id !== groupFilter &&
        row.group !== groupFilter
      ) {
        return false
      }
      if (!trashView && statusFilter === 'running' && !row.running) return false
      if (!trashView && statusFilter === 'stopped' && row.running) return false
      if (search.trim()) {
        const needle = search.trim().toLowerCase()
        const hay = `${row.name || ''} ${row.id || ''} ${row.persona_id || row.persona || ''}`.toLowerCase()
        if (!hay.includes(needle)) return false
      }
      return true
    })
  }, [profiles, trash, trashView, groupFilter, statusFilter, search])

  const runAction = async (id, fn) => {
    setBusyId(id)
    try {
      await fn()
      await Promise.all([loadData(), onOverviewChanged()])
      return true
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
      return false
    } finally {
      setBusyId(null)
    }
  }

  const handleCreateProfile = async () => {
    if (!formName.trim()) {
      onNotify(t('enterProfileName'), true)
      return
    }
    await runAction('create', async () => {
      const startUrl = formStartUrl.trim()
      await api.upsertProfile({
        name: formName.trim(),
        ...(formPersona !== 'all' ? { persona_id: formPersona } : {}),
        ...(formProxyId !== 'all' ? { proxy_id: formProxyId, allow_no_proxy: false } : { allow_no_proxy: true }),
        ...(startUrl ? { start_urls: [startUrl] } : {}),
      })
      setCreateOpen(false)
      setFormName('')
      setFormStartUrl('')
    })
  }

  const numericBatchCount = Number(batchCount)
  const batchValid = Boolean(
    batchPrefix.trim() && Number.isInteger(numericBatchCount) && numericBatchCount >= 1 && numericBatchCount <= 50,
  )

  const handleBatchCreate = async () => {
    if (!batchValid) return
    await runAction('batch', async () => {
      await api.batchCreateProfiles({
        prefix: batchPrefix.trim() || 'Profile',
        count: numericBatchCount,
        ...(formPersona !== 'all' ? { persona: formPersona } : {}),
        ...(formProxyId !== 'all' ? { proxyId: formProxyId } : {}),
      })
      setBatchOpen(false)
    })
  }

  const handleMirrorToggle = async () => {
    if (mirrorActive) {
      await runAction('mirror', () => api.manageExtensions({ action: 'mirror_stop' }))
      return
    }
    const running = profiles.filter((p) => p.running)
    if (running.length < 2) {
      onNotify(t('needTwoRunningProfiles'), true)
      return
    }
    setMirrorSource(running[0].id)
    setMirrorTargets(running.slice(1).map((p) => p.id))
    setMirrorOpen(true)
  }

  const handleConfirmMirror = async () => {
    if (!mirrorSource || mirrorTargets.length === 0) return
    await runAction('mirror', async () => {
      await api.manageExtensions({
        action: 'mirror_start',
        sourceProfileId: mirrorSource,
        targetProfileIds: mirrorTargets,
      })
      setMirrorOpen(false)
    })
  }

  const handleEmptyTrash = async () => {
    const items = [...trash]
    if (items.length === 0) {
      setEmptyTrashOpen(false)
      return
    }
    const ok = await runAction('empty-trash', async () => {
      for (const item of items) {
        await api.manageProfiles({ action: 'purge', profileId: item.id, confirm: true })
      }
    })
    if (ok) setEmptyTrashOpen(false)
  }

  const statItems = [
    {
      key: 'profiles',
      label: t('statProfiles'),
      value: String(overview?.stats?.profilesTotal ?? profiles.length),
      extra: `${t('trashToggle')} ${overview?.stats?.trashedProfiles ?? trash.length}`,
    },
    {
      key: 'running',
      label: t('statRunning'),
      value: String(overview?.stats?.runningProfiles ?? profiles.filter((p) => p.running).length),
      extra: mirrorActive ? t('statMirrorActive') : t('statMirrorIdle'),
    },
    {
      key: 'proxies',
      label: t('statProxies'),
      value: String(overview?.stats?.proxiesTotal ?? proxies.length),
      extra: overview?.config?.geoipPath ? t('statGeoipReady') : t('statGeoipOnline'),
    },
    {
      key: 'tools',
      label: t('statTools'),
      value: String((overview?.mcp?.mountedToolsCount || 0) + 8),
      extra: `${t('statToolsMcpPrefix')}${overview?.mcp?.mountedToolsCount || 0} / ${t('statToolsExtraPrefix')}`,
    },
  ]

  if (!sidecarRunning) {
    return (
      <>
        <StatBar items={statItems} />
        <EmptyState
          title={overview?.agent?.installed ? t('engineStoppedTitle') : t('engineInitTitle')}
          action={
            overview?.agent?.installed ? (
              <div className="omnimux-pibrowse-row">
                <Button
                  variant="primary"
                  loading={busyId === 'start-sidecar'}
                  onClick={() => runAction('start-sidecar', () => api.runtime({ action: 'start' }))}
                >
                  {t('startSidecar')}
                </Button>
                <Button variant="secondary" onClick={onOpenEnv}>
                  {t('goEnv')}
                </Button>
              </div>
            ) : (
              <Button variant="primary" onClick={onOpenEnv}>
                {t('goEnv')}
              </Button>
            )
          }
        />
      </>
    )
  }

  return (
    <>
      <StatBar items={statItems} />

      <FilterBar
        filters={
          <>
            {!trashView && (
              <>
                <DropdownSelect
                  aria-label={t('filterGroupAria')}
                  placeholder={t('filterGroupPlaceholder')}
                  value={groupFilter === 'all' ? undefined : groupFilter}
                  options={groupOptions}
                  onChange={setGroupFilter}
                />
                <DropdownSelect
                  aria-label={t('filterStatusAria')}
                  placeholder={t('filterStatusPlaceholder')}
                  value={statusFilter === 'all' ? undefined : statusFilter}
                  options={statusOptions}
                  onChange={setStatusFilter}
                />
              </>
            )}
            <SearchField
              value={search}
              onValueChange={setSearch}
              placeholder={t('searchProfiles')}
              aria-label={t('searchProfiles')}
            />
          </>
        }
        actions={
          <div className="omnimux-pibrowse-row">
            {!trashView && (
              <Button
                variant={mirrorActive ? 'primary' : 'outline'}
                size="sm"
                loading={busyId === 'mirror'}
                onClick={handleMirrorToggle}
              >
                {mirrorActive ? t('mirrorStop') : t('mirrorStart')}
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => setTrashView((v) => !v)}>
              {trashView ? t('backToProfiles') : `${t('trashToggle')} (${trash.length})`}
            </Button>
            {trashView ? (
              trash.length > 0 && (
                <Button
                  variant="danger"
                  size="sm"
                  loading={busyId === 'empty-trash'}
                  onClick={() => setEmptyTrashOpen(true)}
                >
                  {t('emptyTrash')}
                </Button>
              )
            ) : (
              <>
                <Button variant="secondary" size="sm" onClick={() => setBatchOpen(true)}>
                  {t('batchCreate')}
                </Button>
                <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                  {t('newProfile')}
                </Button>
              </>
            )}
          </div>
        }
      />

      {visibleRows.length === 0 ? (
        <EmptyState
          compact
          title={
            loading
              ? t('loadingProfiles')
              : trashView
                ? t('emptyTrashState')
                : hasActiveFilters
                  ? t('emptyFilteredState')
                  : t('emptyProfilesState')
          }
          action={
            !loading && hasActiveFilters ? (
              <Button variant="outline" size="sm" onClick={handleResetFilters}>
                {t('resetFilters')}
              </Button>
            ) : !loading && !trashView ? (
              <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                {t('newProfile')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="omnimux-pibrowse-table-wrap">
          <table className="omnimux-pibrowse-table">
            <thead>
              <tr>
                <th>{t('colName')}</th>
                <th>{t('colPersona')}</th>
                <th>{t('colProxy')}</th>
                <th>{t('colStatus')}</th>
                <th>{t('colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <div><strong>{row.name || row.id}</strong></div>
                    <div className="omnimux-pibrowse-muted">
                      {row.project_id || row.group_id || row.group || t('defaultGroup')}
                    </div>
                  </td>
                  <td className="omnimux-pibrowse-mono">
                    {row.persona_id || row.persona || t('randomFingerprint')}
                  </td>
                  <td>{row.proxy?.name || row.proxy?.host || row.proxy_id || t('directLabel')}</td>
                  <td>
                    {row.running ? (
                      <Badge variant="success">{t('statusRunningOpt')}</Badge>
                    ) : (
                      <Badge variant="neutral">{t('statusStoppedOpt')}</Badge>
                    )}
                  </td>
                  <td>
                    <div className="omnimux-pibrowse-row-nowrap">
                      {trashView ? (
                        <>
                          <Button
                            variant="secondary"
                            size="sm"
                            loading={busyId === row.id}
                            onClick={() =>
                              runAction(row.id, () =>
                                api.manageProfiles({ action: 'restore', profileId: row.id }),
                              )
                            }
                          >
                            {t('restore')}
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            onClick={() => setPurgeTarget(row)}
                          >
                            {t('purge')}
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button
                            variant={row.running ? 'outline' : 'primary'}
                            size="sm"
                            loading={busyId === row.id}
                            onClick={() =>
                              runAction(row.id, () =>
                                row.running ? api.stopProfile(row.id) : api.launchProfile(row.id),
                              )
                            }
                          >
                            {row.running ? t('stop') : t('launch')}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              runAction(row.id, () =>
                                api.manageProfiles({ action: 'detect_suite', profileId: row.id }),
                              )
                            }
                          >
                            {t('detectSuite')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              runAction(row.id, () =>
                                api.manageProfiles({ action: 'clone', profileId: row.id }),
                              )
                            }
                          >
                            {t('clone')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setRerandomizeTarget(row)}
                          >
                            {t('rerandomize')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setTrashTarget(row)}
                          >
                            {t('moveToTrash')}
                          </Button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ModalDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={t('newProfile')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setCreateOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!formName.trim()}
              loading={busyId === 'create'}
              onClick={handleCreateProfile}
            >
              {t('createProfileSubmit')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-pibrowse-field">
          <InputField
            label={t('fieldProfileName')}
            required
            value={formName}
            onChange={(e) => setFormName(e.target.value)}
            placeholder={t('placeholderProfileName')}
          />
          <div className="omnimux-pibrowse-field">
            <span className="omnimux-pibrowse-label">{t('fieldPersona')}</span>
            <DropdownSelect
              aria-label={t('ariaSelectPersona')}
              placeholder={t('randomFingerprint')}
              value={formPersona === 'all' ? undefined : formPersona}
              options={personaOptions}
              onChange={setFormPersona}
            />
          </div>
          <div className="omnimux-pibrowse-field">
            <span className="omnimux-pibrowse-label">{t('fieldProxy')}</span>
            <DropdownSelect
              aria-label={t('ariaSelectProxy')}
              placeholder={t('directConnection')}
              value={formProxyId === 'all' ? undefined : formProxyId}
              options={proxyOptions}
              onChange={setFormProxyId}
            />
          </div>
          <InputField
            label={t('fieldStartUrl')}
            value={formStartUrl}
            onChange={(e) => setFormStartUrl(e.target.value)}
            placeholder="https://example.com"
          />
        </div>
      </ModalDialog>

      <ModalDialog
        open={batchOpen}
        onClose={() => setBatchOpen(false)}
        title={t('batchCreate')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setBatchOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!batchValid}
              loading={busyId === 'batch'}
              onClick={handleBatchCreate}
            >
              {t('batchCreateSubmit')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-pibrowse-field">
          <InputField
            label={t('fieldBatchPrefix')}
            required
            value={batchPrefix}
            onChange={(e) => setBatchPrefix(e.target.value)}
          />
          <InputField
            label={t('fieldBatchCount')}
            type="number"
            min="1"
            max="50"
            value={batchCount}
            onChange={(e) => setBatchCount(e.target.value)}
          />
          <div className="omnimux-pibrowse-field">
            <span className="omnimux-pibrowse-label">{t('fieldPersona')}</span>
            <DropdownSelect
              aria-label={t('ariaBatchPersona')}
              placeholder={t('randomFingerprint')}
              value={formPersona === 'all' ? undefined : formPersona}
              options={personaOptions}
              onChange={setFormPersona}
            />
          </div>
        </div>
      </ModalDialog>

      <ModalDialog
        open={mirrorOpen}
        onClose={() => setMirrorOpen(false)}
        title={t('mirrorStart')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setMirrorOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!mirrorSource || mirrorTargets.length === 0}
              loading={busyId === 'mirror'}
              onClick={handleConfirmMirror}
            >
              {t('mirrorStartSubmit')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-pibrowse-field">
          <span className="omnimux-pibrowse-label">{t('fieldMasterWindow')}</span>
          <DropdownSelect
            aria-label={t('fieldMasterWindow')}
            value={mirrorSource}
            options={profiles.filter((p) => p.running).map((p) => ({ value: p.id, label: p.name || p.id }))}
            onChange={(val) => {
              setMirrorSource(val)
              setMirrorTargets(profiles.filter((p) => p.running && p.id !== val).map((p) => p.id))
            }}
          />
          <div className="omnimux-pibrowse-muted">
            {t('followersCountPrefix')}{mirrorTargets.length}
          </div>
        </div>
      </ModalDialog>

      <ConfirmModal
        open={Boolean(rerandomizeTarget)}
        onClose={() => setRerandomizeTarget(null)}
        title={t('rerandomizeTitle')}
        message={`${t('rerandomizeMsgPrefix')}${rerandomizeTarget?.name || rerandomizeTarget?.id || ''}${t('rerandomizeMsgSuffix')}`}
        confirmLabel={t('rerandomize')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        confirmLoading={busyId === rerandomizeTarget?.id}
        onConfirm={() => {
          const target = rerandomizeTarget
          if (!target) return
          void runAction(target.id, async () => {
            await api.manageProfiles({ action: 'rerandomize', profileId: target.id })
            setRerandomizeTarget(null)
          })
        }}
      />

      <ConfirmModal
        open={Boolean(trashTarget)}
        onClose={() => setTrashTarget(null)}
        title={t('trashConfirmTitle')}
        message={`${t('trashConfirmMsgPrefix')}${trashTarget?.name || trashTarget?.id || ''}${t('trashConfirmMsgSuffix')}`}
        confirmLabel={t('moveToTrash')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        confirmLoading={busyId === trashTarget?.id}
        onConfirm={() => {
          const target = trashTarget
          if (!target) return
          void runAction(target.id, async () => {
            await api.manageProfiles({ action: 'trash', profileId: target.id })
            setTrashTarget(null)
          })
        }}
      />

      <ConfirmModal
        open={Boolean(purgeTarget)}
        onClose={() => setPurgeTarget(null)}
        title={t('purgeTitle')}
        message={`${t('purgeMsgPrefix')}${purgeTarget?.name || purgeTarget?.id || ''}${t('purgeMsgSuffix')}`}
        confirmLabel={t('purge')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        confirmLoading={busyId === purgeTarget?.id}
        onConfirm={() => {
          const target = purgeTarget
          if (!target) return
          void runAction(target.id, async () => {
            await api.manageProfiles({ action: 'purge', profileId: target.id, confirm: true })
            setPurgeTarget(null)
          })
        }}
      />

      <ConfirmModal
        open={emptyTrashOpen}
        onClose={() => setEmptyTrashOpen(false)}
        title={t('emptyTrashTitle')}
        message={t('emptyTrashMsg')}
        confirmLabel={t('emptyTrash')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        confirmLoading={busyId === 'empty-trash'}
        onConfirm={handleEmptyTrash}
      />
    </>
  )
}
