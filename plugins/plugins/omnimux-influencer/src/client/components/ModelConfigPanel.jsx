import { Badge, Button, DropdownSelect } from 'dsh-ui-kit'
import { IconAlert } from '../icons.jsx'

const ROLE_META = [
  {
    key: 'sheetImage',
    titleKey: 'Role sheet image',
    descKey: 'Role sheet image desc',
    badgeKey: 'Image model',
  },
  {
    key: 'motionVideo',
    titleKey: 'Role motion video',
    descKey: 'Role motion video desc',
    badgeKey: 'Video model',
  },
  {
    key: 'recreateImage',
    titleKey: 'Role recreate image',
    descKey: 'Role recreate image desc',
    badgeKey: 'Image model',
  },
  {
    key: 'motionPlanner',
    titleKey: 'Role motion planner',
    descKey: 'Role motion planner desc',
    badgeKey: 'Multimodal model',
  },
  {
    key: 'recreatePlanner',
    titleKey: 'Role recreate planner',
    descKey: 'Role recreate planner desc',
    badgeKey: 'Vision model',
  },
]

function formatOperationLabel(op, t) {
  const key = `cap.${String(op || '').trim()}`
  const localized = t(key)
  return localized && localized !== key ? localized : String(op || '')
}

function formatDurationValue(dur, t) {
  const num = Number(dur)
  if (num === -1) return t('param.autoDuration')
  return `${dur}s`
}

function formatAspectRatioValue(ar, t) {
  if (ar === 'adaptive') return t('param.adaptive')
  return String(ar || '')
}

function capabilityBadges(t, roleKey, roleState) {
  const c = roleState?.constraints || {}
  const pills = []
  if (roleKey === 'motionVideo') {
    pills.push(c.supportsReferenceVideo ? t('Supports reference video') : t('Image/Text to video only'))
    if (c.durations?.length) {
      pills.push(`${t('Duration')}: ${c.durations.map((d) => formatDurationValue(d, t)).join('/')}`)
    }
    if (c.resolutions?.length) pills.push(`${t('Resolution')}: ${c.resolutions.join('/')}`)
    if (c.aspectRatios?.length) {
      pills.push(`${t('Aspect ratio')}: ${c.aspectRatios.map((ar) => formatAspectRatioValue(ar, t)).join('/')}`)
    }
    if (c.maxReferenceImages) pills.push(`${t('Max images')}: ${c.maxReferenceImages}`)
    if (c.supportsSound) pills.push(t('Audio toggle supported'))
  } else if (roleKey === 'sheetImage' || roleKey === 'recreateImage') {
    if (c.operations?.length) {
      for (const op of c.operations) pills.push(formatOperationLabel(op, t))
    }
    if (c.maxReferenceImages) pills.push(`${t('Max images')}: ${c.maxReferenceImages}`)
    if (c.resolutions?.length) pills.push(c.resolutions.join('/'))
  } else {
    pills.push(c.modalities?.includes('video') || c.modalities?.includes('image') ? t('Multimodal vision') : t('Text reasoning'))
  }
  return pills
}

export function ModelConfigPanel({
  t,
  auth,
  modelConfig,
  saving,
  onSelectRoleModel,
  onSelectRoleGroup,
  onResetDefaults,
}) {
  const roles = modelConfig?.roles || {}
  const eligible = modelConfig?.eligible || {}

  const delistedRoles = ROLE_META.filter((r) => roles[r.key]?.status === 'delisted')
  const unavailableRoles = ROLE_META.filter((r) => roles[r.key]?.status === 'group_unavailable')
  const isSignedIn = Boolean(auth?.logged_in ?? auth?.authenticated)

  return (
    <div className="inf-stack-md">
      <div className="inf-models-head">
        <div>
          <h2 className="inf-models-title">{t('Models configuration')}</h2>
          <p className="inf-models-subtitle">{t('Models subtitle')}</p>
        </div>
        <div className="inf-row-wrap">
          <Badge variant={isSignedIn ? 'success' : 'warning'} size="sm">
            {isSignedIn ? t('Hub signed in') : t('Hub not signed in')}
          </Badge>
          <Button size="sm" variant="secondary" disabled={saving} onClick={() => onResetDefaults()}>
            {t('Reset defaults')}
          </Button>
        </div>
      </div>

      {delistedRoles.length > 0 ? (
        <div className="inf-warn-banner" role="alert">
          <span className="inf-row-wrap">
            <IconAlert size={15} />
            <span>
              {t('Model delisted warning')} (
              {delistedRoles.map((r) => `${t(r.titleKey)}: ${roles[r.key].configuredModel}`).join(', ')}
              )
            </span>
          </span>
          <Button
            size="sm"
            variant="primary"
            disabled={saving}
            onClick={() => onResetDefaults(delistedRoles.map((r) => r.key))}
          >
            {t('Use recommended model')}
          </Button>
        </div>
      ) : null}

      {unavailableRoles.length > 0 ? (
        <div className="inf-warn-banner" role="status">
          <span>
            {t('Selected channel group is no longer enabled; switched execution to default group for')}{' '}
            {unavailableRoles.map((r) => t(r.titleKey)).join(', ')}
          </span>
        </div>
      ) : null}

      <div className="inf-role-list">
        {ROLE_META.map((meta) => {
          const state = roles[meta.key] || {}
          const list = eligible[meta.key] || []
          const isWarn = state.status === 'delisted' || state.status === 'group_unavailable'
          const modelOptions = list.map((m) => ({
            value: m.id,
            label: m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id,
          }))
          const groups = state.constraints?.groups || []
          const groupOptions = groups.map((g) => ({
            value: g.wireGroup || g.id,
            label: g.badge ? `${g.label} (${g.badge})` : g.label,
          }))
          const pills = capabilityBadges(t, meta.key, state)

          return (
            <section key={meta.key} className="inf-role-card" data-warn={isWarn ? 'true' : 'false'}>
              <div className="inf-role-top">
                <div>
                  <div className="inf-role-title">{t(meta.titleKey)}</div>
                  <div className="inf-role-desc">{t(meta.descKey)}</div>
                </div>
                <span className="inf-row-wrap">
                  {state.status === 'delisted' ? (
                    <Badge variant="error" size="sm">{t('Delisted')}: {state.configuredModel}</Badge>
                  ) : null}
                  {state.status === 'default' || !state.configuredModel ? (
                    <Badge variant="info" size="sm">{t('Hub default')}</Badge>
                  ) : (
                    <Badge variant="brand" size="sm">{t('Custom')}</Badge>
                  )}
                  <Badge variant="neutral" size="sm">{t(meta.badgeKey)}</Badge>
                </span>
              </div>

              <div className="inf-role-controls">
                <div className="inf-field-col">
                  <span className="inf-field-label">{t('Model')}</span>
                  <DropdownSelect
                    aria-label={t(meta.titleKey)}
                    value={state.effectiveModel || ''}
                    options={modelOptions}
                    disabled={saving || modelOptions.length === 0}
                    onChange={(modelId) => {
                      const pickedRow = list.find((m) => m.id === modelId)
                      const nextGroup = pickedRow?.constraints?.defaultGroup || ''
                      onSelectRoleModel(meta.key, modelId, nextGroup)
                    }}
                  />
                </div>
                <div className="inf-field-col">
                  <span className="inf-field-label">{t('Channel group')}</span>
                  <DropdownSelect
                    aria-label={`${t(meta.titleKey)} ${t('Channel group')}`}
                    value={state.effectiveGroup || ''}
                    options={groupOptions.length ? groupOptions : [{ value: '', label: t('Default group (auto)') }]}
                    disabled={saving || groupOptions.length === 0}
                    onChange={(groupId) => onSelectRoleGroup(meta.key, state.effectiveModel, groupId)}
                  />
                </div>
              </div>

              {pills.length > 0 ? (
                <div className="inf-caps-row">
                  {pills.map((pill) => (
                    <Badge key={pill} variant="neutral" size="sm">{pill}</Badge>
                  ))}
                </div>
              ) : null}
            </section>
          )
        })}
      </div>
    </div>
  )
}
