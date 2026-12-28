import { Drawer } from 'dsh-ui-kit'
import { RuntimeEnvTab } from './RuntimeEnvTab.jsx'

/**
 * Right slide-over drawer hosting RuntimeEnvTab on an opaque L2 surface.
 */
export function EnvSettingsDrawer({
  open,
  onClose,
  overview,
  overviewLoading,
  overviewError,
  pollError,
  onRetry,
  stageVisible,
  profiles,
  proxies,
  blocklists,
  extensions,
  accounts,
  bootstrapping,
  onAutoSetup,
  onCancelSetup,
  t,
  notify,
  reloadAll,
}) {
  return (
    <Drawer
      open={open}
      onClose={onClose}
      placement="right"
      title={t('envSettingsTitle')}
      closeLabel={t('close')}
      width="min(640px, 100vw)"
      className="omnimux-social-env-drawer"
    >
      <div className="omnimux-social-env-drawer-body" data-env-settings-drawer="true">
        <RuntimeEnvTab
          overview={overview}
          overviewLoading={overviewLoading}
          overviewError={overviewError}
          pollError={pollError}
          onRetry={onRetry}
          stageVisible={Boolean(stageVisible && open)}
          profiles={profiles}
          proxies={proxies}
          blocklists={blocklists}
          extensions={extensions}
          accounts={accounts}
          bootstrapping={bootstrapping}
          onAutoSetup={onAutoSetup}
          onCancelSetup={onCancelSetup}
          t={t}
          notify={notify}
          reloadAll={reloadAll}
        />
      </div>
    </Drawer>
  )
}
