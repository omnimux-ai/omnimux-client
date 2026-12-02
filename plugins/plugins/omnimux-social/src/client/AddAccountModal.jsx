import { useEffect, useState } from 'react'
import { Button, DropdownSelect, InputField, ModalDialog } from 'dsh-ui-kit'
import { SOCIAL_PLATFORMS } from './platforms.js'

export function AddAccountModal({
  open,
  onClose,
  onSubmit,
  profiles,
  proxies,
  t,
  submitting,
}) {
  const [platform, setPlatform] = useState('tiktok')
  const [handle, setHandle] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [group, setGroup] = useState('default')
  const [profileId, setProfileId] = useState('none')
  const [proxyId, setProxyId] = useState('none')

  useEffect(() => {
    if (open) {
      setPlatform('tiktok')
      setHandle('')
      setDisplayName('')
      setGroup('default')
      setProfileId('none')
      setProxyId('none')
    }
  }, [open])

  const platformOptions = SOCIAL_PLATFORMS.map((p) => ({ value: p.id, label: p.label }))
  const profileOptions = [
    { value: 'none', label: t('unassigned') },
    ...profiles.map((p) => ({ value: p.id, label: p.name || p.id })),
  ]
  const proxyOptions = [
    { value: 'none', label: t('unassigned') },
    ...proxies.map((px) => ({ value: px.id, label: `${px.name || px.host}:${px.port}` })),
  ]

  const canSubmit = handle.trim().length > 0 && !submitting

  const handleSave = () => {
    if (!canSubmit) return
    onSubmit({
      platform,
      handle: handle.trim(),
      displayName: displayName.trim() || handle.trim(),
      group: group.trim() || 'default',
      profileId: profileId !== 'none' ? profileId : null,
      proxyId: proxyId !== 'none' ? proxyId : null,
    })
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={t('modalAddAccountTitle')}
      footer={
        <div className="omnimux-social-row">
          <Button variant="secondary" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" loading={submitting} disabled={!canSubmit} onClick={handleSave}>
            {t('submitAdd')}
          </Button>
        </div>
      }
    >
      <div className="omnimux-social-kv-list">
        <div className="omnimux-social-field-group">
          <label className="omnimux-social-field-label">{t('fieldPlatform')}</label>
          <DropdownSelect
            value={platform}
            options={platformOptions}
            onChange={setPlatform}
            aria-label={t('fieldPlatform')}
          />
        </div>
        <div className="omnimux-social-field-group">
          <label className="omnimux-social-field-label">{t('fieldHandle')}</label>
          <InputField
            value={handle}
            placeholder="@brand_account"
            onChange={(e) => setHandle(e.target.value)}
            aria-label={t('fieldHandle')}
          />
        </div>
        <div className="omnimux-social-field-group">
          <label className="omnimux-social-field-label">{t('fieldDisplayName')}</label>
          <InputField
            value={displayName}
            placeholder="@brand_account"
            onChange={(e) => setDisplayName(e.target.value)}
            aria-label={t('fieldDisplayName')}
          />
        </div>
        <div className="omnimux-social-field-group">
          <label className="omnimux-social-field-label">{t('fieldGroup')}</label>
          <InputField
            value={group}
            placeholder="default"
            onChange={(e) => setGroup(e.target.value)}
            aria-label={t('fieldGroup')}
          />
        </div>
        <div className="omnimux-social-field-group">
          <label className="omnimux-social-field-label">{t('fieldProfile')}</label>
          <DropdownSelect
            value={profileId}
            options={profileOptions}
            onChange={setProfileId}
            aria-label={t('fieldProfile')}
          />
        </div>
        <div className="omnimux-social-field-group">
          <label className="omnimux-social-field-label">{t('fieldProxy')}</label>
          <DropdownSelect
            value={proxyId}
            options={proxyOptions}
            onChange={setProxyId}
            aria-label={t('fieldProxy')}
          />
        </div>
      </div>
    </ModalDialog>
  )
}
