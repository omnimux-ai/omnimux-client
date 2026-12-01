import { Button, IconRefreshOutline14, Tabs } from 'dsh-ui-kit'
import { minutesBetween } from '../format.js'

function formatMinutes(t, info, ago) {
  if (info.kind === 'justNow') return t(ago ? 'sync.justNow' : 'sync.soon')
  const template = t(ago ? 'sync.minutesAgo' : 'sync.minutesLater')
  return template.replace('{n}', String(info.minutes))
}

/**
 * Layer 2: active analytics tab + sync status + Sync now.
 */
export function ActionNavRow({ t, tab, syncStatus, syncing, syncDisabled = false, now = Date.now(), onTabChange, onSync }) {
  const last = minutesBetween(syncStatus?.lastSyncedAt, now)
  const next = minutesBetween(syncStatus?.nextSyncAt, now)
  const caption = syncing
    ? t('sync.pulling')
    : syncStatus?.lastSyncedAt
      ? t('sync.summary')
        .replace('{last}', formatMinutes(t, last, true))
        .replace('{next}', formatMinutes(t, next, false))
      : syncDisabled
        ? ''
        : t('loading')

  return (
    <div className="omnimux-analytics-stage-action-row">
      <Tabs
        variant="underline"
        items={[
          { id: 'posting', label: t('tab.posting') },
        ]}
        activeId={tab === 'inbox' ? 'posting' : tab}
        onChange={onTabChange}
      />
      <div className="omnimux-analytics-sync">
        {caption !== '' ? <span className="omnimux-analytics-sync-caption">{caption}</span> : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          loading={syncing}
          disabled={syncing || syncDisabled}
          leadingIcon={<IconRefreshOutline14 size={14} />}
          onClick={onSync}
        >
          {syncing ? t('sync.syncing') : t('sync.now')}
        </Button>
      </div>
    </div>
  )
}
