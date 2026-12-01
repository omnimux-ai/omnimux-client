import { useCallback, useEffect, useState } from 'react'
import {
  Badge,
  Button,
  ConfirmModal,
  CopyButton,
  DropdownSelect,
  EmptyState,
  InputField,
  ModalDialog,
} from 'dsh-ui-kit'
import { requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import { api } from './api.js'

export function ExtensionsTeamPanel({ overview, t, onNotify, onOverviewChanged, onOpenEnv }) {
  const [extensions, setExtensions] = useState([])
  const [teamProjects, setTeamProjects] = useState([])
  const [teamProfiles, setTeamProfiles] = useState([])
  const [teamMembers, setTeamMembers] = useState([])
  const [auditEvents, setAuditEvents] = useState([])
  const [localProfiles, setLocalProfiles] = useState([])
  const [busyId, setBusyId] = useState(null)

  const [installExtOpen, setInstallExtOpen] = useState(false)
  const [extSource, setExtSource] = useState('')
  const [removeExtTarget, setRemoveExtTarget] = useState(null)

  const [loginOpen, setLoginOpen] = useState(false)
  const [signupOpen, setSignupOpen] = useState(false)
  const [unlockOpen, setUnlockOpen] = useState(false)
  const [handoverOpen, setHandoverOpen] = useState(false)
  const [projectOpen, setProjectOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [auditOpen, setAuditOpen] = useState(false)
  const [rotateConfirmOpen, setRotateConfirmOpen] = useState(false)
  const [disconnectConfirmOpen, setDisconnectConfirmOpen] = useState(false)

  const [serverUrl, setServerUrl] = useState(overview?.team?.configuredServerUrl || '')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [totp, setTotp] = useState('')
  const [rememberOrgKey, setRememberOrgKey] = useState(Boolean(overview?.team?.rememberOrgKey))
  const [inviteToken, setInviteToken] = useState('')
  const [signupName, setSignupName] = useState('')

  const [handoverMemberId, setHandoverMemberId] = useState('')
  const [handoverCodeInput, setHandoverCodeInput] = useState('')
  const [projectName, setProjectName] = useState('')
  const [shareProfileId, setShareProfileId] = useState('')
  const [shareProjectId, setShareProjectId] = useState('all')

  const team = overview?.team || {}
  const sidecarRunning = Boolean(overview?.sidecar?.running)

  useEffect(() => {
    if (overview?.team?.configuredServerUrl && !serverUrl) {
      setServerUrl(overview.team.configuredServerUrl)
    }
  }, [overview?.team?.configuredServerUrl, serverUrl])

  useEffect(() => {
    if (shareOpen && !shareProfileId && localProfiles.length > 0) {
      setShareProfileId(String(localProfiles[0].id))
    }
  }, [shareOpen, shareProfileId, localProfiles])

  const loadData = useCallback(async () => {
    if (sidecarRunning) {
      const [extRes, localRes] = await Promise.all([
        api.listExtensions().catch((err) => {
          onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
          return { extensions: [] }
        }),
        api.listProfiles({}).catch((err) => {
          onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
          return { profiles: [] }
        }),
      ])
      setExtensions(Array.isArray(extRes?.extensions) ? extRes.extensions : [])
      setLocalProfiles(Array.isArray(localRes?.profiles) ? localRes.profiles : [])
    } else {
      setExtensions([])
    }

    if (team.signedIn) {
      const [projRes, profRes, memRes] = await Promise.all([
        api.teamSync({ action: 'list_projects' }).catch((err) => {
          onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
          return { projects: [] }
        }),
        api.teamSync({ action: 'list_profiles' }).catch((err) => {
          onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
          return { profiles: [] }
        }),
        api.teamSync({ action: 'list_members' }).catch((err) => {
          onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
          return { members: [] }
        }),
      ])
      setTeamProjects(Array.isArray(projRes?.projects) ? projRes.projects : [])
      setTeamProfiles(Array.isArray(profRes?.profiles) ? profRes.profiles : [])
      setTeamMembers(Array.isArray(memRes?.members) ? memRes.members : [])
    } else {
      setTeamProjects([])
      setTeamProfiles([])
      setTeamMembers([])
    }
  }, [sidecarRunning, team.signedIn, onNotify, t])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const handlePickExtension = async () => {
    const picked = await requestFilePicker(
      { mode: 'file', title: t('pickExtTitle') },
      async () => ({ ok: false, status: 503, body: { path: null } }),
    )
    if (picked?.ok && picked.body?.path) {
      setExtSource(picked.body.path)
    }
    setInstallExtOpen(true)
  }

  const handleInstallExtension = async () => {
    if (!extSource.trim()) {
      onNotify(t('enterExtensionSource'), true)
      return
    }
    setBusyId('ext-install')
    try {
      await api.manageExtensions({ action: 'install_extension', source: extSource.trim() })
      setExtSource('')
      setInstallExtOpen(false)
      await Promise.all([loadData(), onOverviewChanged()])
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const handleTeamLogin = async () => {
    if (!serverUrl.trim() || !email.trim() || !password) return
    setBusyId('team-login')
    try {
      const res = await api.teamLogin({
        serverUrl: serverUrl.trim(),
        email: email.trim(),
        password,
        totp: totp.trim() || undefined,
        rememberOrgKey,
      })
      if (res?.totpRequired) {
        onNotify(t('totpRequiredMsg'), true)
        return
      }
      setPassword('')
      setTotp('')
      setLoginOpen(false)
      await Promise.all([onOverviewChanged(), loadData()])
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const handleTeamSignup = async () => {
    if (!serverUrl.trim() || !inviteToken.trim() || !email.trim() || !password) return
    setBusyId('team-signup')
    try {
      await api.teamSignup({
        serverUrl: serverUrl.trim(),
        inviteToken: inviteToken.trim(),
        email: email.trim(),
        password,
        name: signupName.trim() || undefined,
      })
      setPassword('')
      setSignupOpen(false)
      await Promise.all([onOverviewChanged(), loadData()])
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const handleTeamUnlock = async () => {
    if (!password) return
    setBusyId('team-unlock')
    try {
      await api.teamUnlock(password)
      setPassword('')
      setUnlockOpen(false)
      await Promise.all([onOverviewChanged(), loadData()])
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const handleHandover = async () => {
    const target = teamMembers.find((m) => String(m.id) === handoverMemberId)
    if (!target || !target.public_key) {
      onNotify(t('enterValidMember'), true)
      return
    }
    if (!handoverCodeInput.trim()) {
      onNotify(t('enterVerifyCode'), true)
      return
    }
    setBusyId('handover')
    try {
      await api.teamSync({
        action: 'handover_key',
        memberId: target.id,
        memberPublicKeyB64: target.public_key,
        expectedVerifyCode: handoverCodeInput.trim(),
      })
      setHandoverOpen(false)
      setHandoverCodeInput('')
      await loadData()
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const handleOpenAudit = async (profileId) => {
    setBusyId('audit')
    try {
      const res = await api.teamSync({ action: 'audit_logs', profileId, limit: 50 })
      setAuditEvents(Array.isArray(res?.events) ? res.events : [])
      setAuditOpen(true)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const handleStartSidecar = async () => {
    setBusyId('start-sidecar')
    try {
      await api.runtime({ action: 'start' })
      await Promise.all([onOverviewChanged(), loadData()])
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const selectedHandoverMember = teamMembers.find((m) => String(m.id) === handoverMemberId)

  return (
    <>
      <div className="omnimux-pibrowse-two-col">
        <div className="omnimux-pibrowse-card">
          <div className="omnimux-pibrowse-card-head">
            <h2 className="omnimux-pibrowse-card-title">{t('extensionsTitle')}</h2>
            <Button
              variant="secondary"
              size="sm"
              disabled={!sidecarRunning}
              onClick={handlePickExtension}
            >
              {t('installExtension')}
            </Button>
          </div>
          {!sidecarRunning ? (
            <EmptyState
              compact
              title={t('stoppedExtensionsTitle')}
              action={
                overview?.agent?.installed ? (
                  <Button variant="primary" size="sm" loading={busyId === 'start-sidecar'} onClick={handleStartSidecar}>
                    {t('startSidecar')}
                  </Button>
                ) : (
                  <Button variant="primary" size="sm" onClick={onOpenEnv}>
                    {t('goEnv')}
                  </Button>
                )
              }
            />
          ) : extensions.length === 0 ? (
            <EmptyState compact title={t('emptyExtensionsTitle')} />
          ) : (
            <div className="omnimux-pibrowse-kv-list">
              {extensions.map((ext) => (
                <div key={ext.id || ext.name} className="omnimux-pibrowse-kv">
                  <span>
                    <strong>{ext.name || ext.id}</strong>{' '}
                    <span className="omnimux-pibrowse-muted">{ext.version || ext.kind || ''}</span>
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setRemoveExtTarget(ext)}
                  >
                    {t('removeExtension')}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="omnimux-pibrowse-card">
          <div className="omnimux-pibrowse-card-head">
            <h2 className="omnimux-pibrowse-card-title">{t('teamTitle')}</h2>
            {team.hasOrgKey ? (
              <Badge variant="success">{t('teamSignedInUnlocked')}</Badge>
            ) : team.pendingHandover ? (
              <Badge variant="warning">{t('teamPendingHandover')}</Badge>
            ) : team.signedIn ? (
              <Badge variant="warning">{t('teamLocked')}</Badge>
            ) : (
              <Badge variant="neutral">{t('teamDisconnected')}</Badge>
            )}
          </div>

          <div className="omnimux-pibrowse-kv-list">
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">{t('teamServerLabel')}</span>
              <span className="omnimux-pibrowse-kv-v omnimux-pibrowse-mono">
                {team.configuredServerUrl || t('teamNotConfigured')}
              </span>
            </div>
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">{t('teamMemberLabel')}</span>
              <span className="omnimux-pibrowse-kv-v">
                {team.email ? `${team.email} (${team.role || 'member'})` : t('teamNotSignedIn')}
              </span>
            </div>
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">{t('teamVerifyCodeLabel')}</span>
              <span className="omnimux-pibrowse-row">
                <span className="omnimux-pibrowse-mono">{team.verifyCode || '—'}</span>
                {team.verifyCode && (
                  <CopyButton
                    text={team.verifyCode}
                    size="xs"
                    onCopy={() => onNotify(t('copied'), false)}
                  />
                )}
              </span>
            </div>
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">{t('teamKeyGenLabel')}</span>
              <span className="omnimux-pibrowse-kv-v omnimux-pibrowse-mono">
                {team.keyGeneration ? `v${team.keyGeneration}` : '—'}
              </span>
            </div>
          </div>

          <div className="omnimux-pibrowse-row">
            <Button variant="primary" size="sm" onClick={() => setLoginOpen(true)}>
              {t('teamLogin')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setSignupOpen(true)}>
              {t('teamSignup')}
            </Button>
            {team.signedIn && !team.hasOrgKey && !team.pendingHandover && (
              <Button variant="secondary" size="sm" onClick={() => setUnlockOpen(true)}>
                {t('teamUnlock')}
              </Button>
            )}
            {team.hasOrgKey && (
              <>
                <Button variant="outline" size="sm" onClick={() => setHandoverOpen(true)}>
                  {t('teamHandover')}
                </Button>
                <Button variant="outline" size="sm" onClick={() => setRotateConfirmOpen(true)}>
                  {t('teamRotateOrk')}
                </Button>
              </>
            )}
            {team.signedIn && (
              <Button variant="ghost" size="sm" onClick={() => setDisconnectConfirmOpen(true)}>
                {t('teamDisconnect')}
              </Button>
            )}
          </div>
        </div>
      </div>

      {team.signedIn && (
        <div className="omnimux-pibrowse-card">
          <div className="omnimux-pibrowse-card-head">
            <div className="omnimux-pibrowse-row">
              <h2 className="omnimux-pibrowse-card-title">{t('teamSyncedSection')}</h2>
              <Badge variant="neutral">{t('teamProjectsCount')} {teamProjects.length}</Badge>
              <Badge variant="neutral">{t('teamMembersCount')} {teamMembers.length}</Badge>
            </div>
            <div className="omnimux-pibrowse-row">
              <Button variant="outline" size="sm" onClick={() => setProjectOpen(true)}>
                {t('teamCreateProject')}
              </Button>
              {team.hasOrgKey && sidecarRunning && (
                <Button variant="outline" size="sm" onClick={() => setShareOpen(true)}>
                  {t('teamShareLocal')}
                </Button>
              )}
              <Button variant="ghost" size="sm" loading={busyId === 'audit'} onClick={() => handleOpenAudit(undefined)}>
                {t('teamAudit')}
              </Button>
            </div>
          </div>

          {teamProfiles.length === 0 ? (
            <EmptyState compact title={t('teamNoProfiles')} />
          ) : (
            <div className="omnimux-pibrowse-table-wrap">
              <table className="omnimux-pibrowse-table">
                <thead>
                  <tr>
                    <th>{t('colTeamProfile')}</th>
                    <th>{t('colProject')}</th>
                    <th>{t('colLockStatus')}</th>
                    <th>{t('colGeneration')}</th>
                    <th>{t('colActions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {teamProfiles.map((tp) => {
                    const locked = Boolean(tp.locked_by || tp.lock_holder)
                    return (
                      <tr key={tp.id}>
                        <td><strong>{tp.name || tp.id}</strong></td>
                        <td>{tp.project_name || tp.project_id || t('defaultProject')}</td>
                        <td>
                          {locked ? (
                            <Badge variant="warning">{`${t('lockTakenByPrefix')}${tp.locked_by || tp.lock_holder}`}</Badge>
                          ) : (
                            <Badge variant="success">{t('lockFree')}</Badge>
                          )}
                        </td>
                        <td className="omnimux-pibrowse-mono">v{tp.key_generation || team.keyGeneration || 1}</td>
                        <td>
                          <div className="omnimux-pibrowse-row-nowrap">
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={!team.hasOrgKey}
                              loading={busyId === `launch:${tp.id}`}
                              onClick={async () => {
                                setBusyId(`launch:${tp.id}`)
                                try {
                                  await api.teamSync({
                                    action: 'launch_profile',
                                    profileId: tp.id,
                                    force: locked,
                                  })
                                  await Promise.all([loadData(), onOverviewChanged()])
                                } catch (err) {
                                  onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
                                } finally {
                                  setBusyId(null)
                                }
                              }}
                            >
                              {locked ? t('teamForceTakeover') : t('teamLockLaunch')}
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleOpenAudit(tp.id)}
                            >
                              {t('teamAudit')}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <ModalDialog
        open={installExtOpen}
        onClose={() => setInstallExtOpen(false)}
        title={t('installExtension')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setInstallExtOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!extSource.trim()}
              loading={busyId === 'ext-install'}
              onClick={handleInstallExtension}
            >
              {t('installExtensionSubmit')}
            </Button>
          </div>
        }
      >
        <InputField
          label={t('extensionSourceLabel')}
          required
          value={extSource}
          onChange={(e) => setExtSource(e.target.value)}
        />
      </ModalDialog>

      <ModalDialog
        open={loginOpen}
        onClose={() => setLoginOpen(false)}
        title={t('teamLogin')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setLoginOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!serverUrl.trim() || !email.trim() || !password}
              loading={busyId === 'team-login'}
              onClick={handleTeamLogin}
            >
              {t('teamLogin')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-pibrowse-field">
          <InputField label={t('teamServerUrlLabel')} required value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} placeholder="https://team.example.com" />
          <InputField label={t('teamEmailLabel')} required type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <InputField label={t('teamMasterPasswordLabel')} required type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <InputField label={t('teamTotpLabel')} value={totp} onChange={(e) => setTotp(e.target.value)} />
          <label className="omnimux-pibrowse-check-row">
            <input type="checkbox" checked={rememberOrgKey} onChange={(e) => setRememberOrgKey(e.target.checked)} />
            <span>{t('teamRememberKeyLabel')}</span>
          </label>
        </div>
      </ModalDialog>

      <ModalDialog
        open={signupOpen}
        onClose={() => setSignupOpen(false)}
        title={t('teamSignup')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setSignupOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!serverUrl.trim() || !inviteToken.trim() || !email.trim() || !password}
              loading={busyId === 'team-signup'}
              onClick={handleTeamSignup}
            >
              {t('teamSignupSubmit')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-pibrowse-field">
          <InputField label={t('teamServerUrlLabel')} required value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} />
          <InputField label={t('teamInviteTokenLabel')} required value={inviteToken} onChange={(e) => setInviteToken(e.target.value)} />
          <InputField label={t('teamEmailLabel')} required type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <InputField label={t('teamNicknameLabel')} value={signupName} onChange={(e) => setSignupName(e.target.value)} />
          <InputField label={t('teamSetPasswordLabel')} required type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
      </ModalDialog>

      <ModalDialog
        open={unlockOpen}
        onClose={() => setUnlockOpen(false)}
        title={t('teamUnlock')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setUnlockOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!password}
              loading={busyId === 'team-unlock'}
              onClick={handleTeamUnlock}
            >
              {t('teamUnlockSubmit')}
            </Button>
          </div>
        }
      >
        <InputField label={t('teamUnlockPasswordLabel')} required type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </ModalDialog>

      <ModalDialog
        open={handoverOpen}
        onClose={() => setHandoverOpen(false)}
        title={t('teamHandoverTitle')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setHandoverOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!handoverMemberId || !handoverCodeInput.trim()}
              loading={busyId === 'handover'}
              onClick={handleHandover}
            >
              {t('teamHandoverSubmit')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-pibrowse-field">
          <span className="omnimux-pibrowse-label">{t('teamSelectMemberLabel')}</span>
          <DropdownSelect
            aria-label={t('teamSelectMemberLabel')}
            placeholder={t('selectMemberPlaceholder')}
            value={handoverMemberId || undefined}
            options={teamMembers.map((m) => ({ value: String(m.id), label: `${m.email || m.id} (${m.verifyCode || t('noPublicKey')})` }))}
            onChange={setHandoverMemberId}
          />
          {selectedHandoverMember?.verifyCode && (
            <div className="omnimux-pibrowse-verify-box">
              <span>{selectedHandoverMember.verifyCode}</span>
              <CopyButton
                text={selectedHandoverMember.verifyCode}
                size="sm"
                onCopy={() => onNotify(t('copied'), false)}
              />
            </div>
          )}
          <InputField
            label={t('teamVerifyCodeInputLabel')}
            required
            value={handoverCodeInput}
            onChange={(e) => setHandoverCodeInput(e.target.value)}
            placeholder="XXXX-XXXX"
          />
        </div>
      </ModalDialog>

      <ModalDialog
        open={projectOpen}
        onClose={() => setProjectOpen(false)}
        title={t('teamCreateProject')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setProjectOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!projectName.trim()}
              loading={busyId === 'create-proj'}
              onClick={async () => {
                setBusyId('create-proj')
                try {
                  await api.teamSync({ action: 'create_project', name: projectName.trim() })
                  setProjectName('')
                  setProjectOpen(false)
                  await loadData()
                } catch (err) {
                  onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
                } finally {
                  setBusyId(null)
                }
              }}
            >
              {t('createProjectSubmit')}
            </Button>
          </div>
        }
      >
        <InputField label={t('teamProjectNameLabel')} required value={projectName} onChange={(e) => setProjectName(e.target.value)} />
      </ModalDialog>

      <ModalDialog
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        title={t('teamShareLocal')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setShareOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!shareProfileId}
              loading={busyId === 'share-local'}
              onClick={async () => {
                setBusyId('share-local')
                try {
                  await api.teamSync({
                    action: 'share_local_profile',
                    localProfileId: shareProfileId,
                    projectId: shareProjectId !== 'all' ? shareProjectId : undefined,
                  })
                  setShareOpen(false)
                  await loadData()
                } catch (err) {
                  onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
                } finally {
                  setBusyId(null)
                }
              }}
            >
              {t('shareLocalSubmit')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-pibrowse-field">
          <span className="omnimux-pibrowse-label">{t('teamLocalProfileLabel')}</span>
          <DropdownSelect
            aria-label={t('teamLocalProfileLabel')}
            placeholder={t('selectLocalProfilePlaceholder')}
            value={shareProfileId || undefined}
            options={localProfiles.map((p) => ({ value: String(p.id), label: p.name || p.id }))}
            onChange={setShareProfileId}
          />
          <span className="omnimux-pibrowse-label">{t('teamTargetProjectLabel')}</span>
          <DropdownSelect
            aria-label={t('teamTargetProjectLabel')}
            placeholder={t('defaultProject')}
            value={shareProjectId === 'all' ? undefined : shareProjectId}
            options={[
              { value: 'all', label: t('defaultProject') },
              ...teamProjects.map((p) => ({ value: String(p.id), label: p.name || p.id })),
            ]}
            onChange={setShareProjectId}
          />
        </div>
      </ModalDialog>

      <ModalDialog
        open={auditOpen}
        onClose={() => setAuditOpen(false)}
        title={t('teamAudit')}
        size="lg"
        footer={<Button variant="primary" onClick={() => setAuditOpen(false)}>{t('close')}</Button>}
      >
        <div className="omnimux-pibrowse-modal-stack">
          {auditEvents.length === 0 ? (
            <EmptyState compact title={t('auditEmpty')} />
          ) : (
            <div className="omnimux-pibrowse-table-wrap">
              <table className="omnimux-pibrowse-table">
                <thead>
                  <tr>
                    <th>{t('auditColTime')}</th>
                    <th>{t('auditColActor')}</th>
                    <th>{t('auditColAction')}</th>
                    <th>{t('auditColTarget')}</th>
                    <th>{t('auditColDetail')}</th>
                  </tr>
                </thead>
                <tbody>
                  {auditEvents.map((ev, idx) => (
                    <tr key={ev.id || `${ev.created_at || ev.ts || idx}-${idx}`}>
                      <td className="omnimux-pibrowse-mono">
                        {ev.created_at || ev.timestamp || ev.ts || '—'}
                      </td>
                      <td>{ev.actor || ev.user_email || ev.member_id || '—'}</td>
                      <td><Badge variant="neutral">{ev.action || ev.event || '—'}</Badge></td>
                      <td className="omnimux-pibrowse-mono">{ev.target_id || ev.profile_id || ev.target || '—'}</td>
                      <td className="omnimux-pibrowse-muted">{ev.detail || ev.message || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <details className="omnimux-pibrowse-details">
            <summary>{t('rawDiagnostics')}</summary>
            <pre className="omnimux-pibrowse-log">{JSON.stringify(auditEvents, null, 2)}</pre>
          </details>
        </div>
      </ModalDialog>

      <ConfirmModal
        open={Boolean(removeExtTarget)}
        onClose={() => setRemoveExtTarget(null)}
        title={t('removeExtensionTitle')}
        message={`${t('removeExtensionMsgPrefix')}${removeExtTarget?.name || removeExtTarget?.id || ''}${t('removeExtensionMsgSuffix')}`}
        confirmLabel={t('removeExtension')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        confirmLoading={busyId === 'ext-remove'}
        onConfirm={async () => {
          const target = removeExtTarget
          if (!target) return
          setBusyId('ext-remove')
          try {
            await api.manageExtensions({ action: 'remove_extension', extensionId: target.id, confirm: true })
            setRemoveExtTarget(null)
            await Promise.all([loadData(), onOverviewChanged()])
          } catch (err) {
            onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
          } finally {
            setBusyId(null)
          }
        }}
      />

      <ConfirmModal
        open={rotateConfirmOpen}
        onClose={() => setRotateConfirmOpen(false)}
        title={t('rotateOrkTitle')}
        message={t('rotateOrkMsg')}
        confirmLabel={t('teamRotateOrk')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        confirmLoading={busyId === 'rotate-ork'}
        onConfirm={async () => {
          setBusyId('rotate-ork')
          try {
            await api.teamSync({ action: 'rotate_ork', confirm: true })
            setRotateConfirmOpen(false)
            await Promise.all([onOverviewChanged(), loadData()])
          } catch (err) {
            onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
          } finally {
            setBusyId(null)
          }
        }}
      />

      <ConfirmModal
        open={disconnectConfirmOpen}
        onClose={() => setDisconnectConfirmOpen(false)}
        title={t('disconnectTitle')}
        message={t('disconnectMsg')}
        confirmLabel={t('teamDisconnect')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        confirmLoading={busyId === 'team-disconnect'}
        onConfirm={async () => {
          setBusyId('team-disconnect')
          try {
            await api.teamSync({ action: 'disconnect', confirm: true })
            setDisconnectConfirmOpen(false)
            await Promise.all([onOverviewChanged(), loadData()])
          } catch (err) {
            onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
          } finally {
            setBusyId(null)
          }
        }}
      />
    </>
  )
}
