import { Button, InputField } from 'dsh-ui-kit'
import { AgentBrandIcon } from './agent-brand-icons.jsx'
import {
  AGENT_SKELETON_COUNT,
  agentCardSubtitle,
  agentConnectionBadge,
  isAgentSelectable,
} from './agent-live-view.js'
import { openAuthUrl } from './use-omnimux-auth.js'
import { oauthMethodLabel, oauthPrimaryLabel } from './agent-runtime-api.js'

/** Presentational grid and scan-state views for discovered runtime agents. */
export function AgentScanGrid({
  t,
  viewState,
  scanError,
  busy,
  scanning,
  agents,
  selectedAgent,
  onScanNow,
  onSelectAgent,
}) {
  return (
    <>
      {viewState === 'loading' ? (
        <div className="omx-agent-grid-wrap">
          <div
            className="omx-agent-grid omx-agent-skeleton-grid"
            role="status"
            aria-busy="true"
            aria-label={t('runtime.scanning')}
            data-agent-scan-state="loading"
          >
            {Array.from({ length: AGENT_SKELETON_COUNT }, (_, index) => (
              <div key={index} className="omx-agent-skeleton-card" aria-hidden="true">
                <span className="omx-agent-skeleton-icon" />
                <span className="omx-agent-skeleton-copy">
                  <span className="omx-agent-skeleton-head">
                    <span className="omx-agent-skeleton-bar is-title" />
                    <span className="omx-agent-skeleton-bar is-badge" />
                  </span>
                  <span className="omx-agent-skeleton-bar is-sub" />
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {viewState === 'error' ? (
        <div className="omx-agent-scan-error" role="alert" data-agent-scan-state="error">
          <span className="omx-agent-scan-error-text">{scanError || t('runtime.scanFailed')}</span>
          <Button variant="secondary" size="sm" disabled={busy || scanning} onClick={onScanNow}>
            {t('auth.gate.retry')}
          </Button>
        </div>
      ) : null}

      {viewState === 'empty' ? (
        <p className="omx-agent-empty" role="status" data-agent-scan-state="empty">{t('runtime.noAgents')}</p>
      ) : null}

      {agents.length > 0 ? (
        <div className="omx-agent-grid-wrap">
          <div
            className={`omx-agent-grid is-loaded${viewState === 'rescanning' ? ' is-scanning' : ''}`}
            aria-busy={viewState === 'rescanning' ? 'true' : undefined}
            data-agent-scan-state={viewState}
          >
            {agents.map((row) => {
              const selectable = isAgentSelectable(row)
              const isSelected = selectedAgent === row.id
              const badge = agentConnectionBadge(t, row)
              return (
                <Button
                  key={row.id}
                  variant="ghost"
                  className={`omx-agent-card ${isSelected ? 'selected' : ''} ${selectable ? '' : 'disabled'}`}
                  disabled={!selectable}
                  aria-pressed={isSelected ? 'true' : 'false'}
                  onClick={() => {
                    if (!selectable) return
                    onSelectAgent(row)
                  }}
                >
                  <span className="omx-agent-icon" data-agent-icon={row.id} aria-hidden="true"><AgentBrandIcon id={row.id} name={row.name} /></span>
                  <span className="omx-agent-card-copy">
                    <span className="omx-agent-card-head">
                      <span className="omx-agent-name">{row.name}</span>
                      {badge ? <span className="omx-agent-badge" data-kind={badge.kind}>{badge.label}</span> : null}
                    </span>
                    <span className="omx-agent-version">
                      {agentCardSubtitle(t, row)}
                    </span>
                  </span>
                </Button>
              )
            })}
          </div>
        </div>
      ) : null}
    </>
  )
}

/** Presentational live OAuth attempt status card, device-code copy, and manual prompt input. */
export function AgentOAuthBox({
  t,
  selectedId,
  selectedOAuth,
  copiedKind,
  manualInput,
  submittingManual,
  onManualInputChange,
  onSubmitManual,
  onCancelOAuth,
  onCopyText,
}) {
  if (!selectedOAuth) return null
  return (
    <div className="omx-oauth-box" role="region" aria-live="polite" data-oauth-status={selectedOAuth.status}>
      <div className="omx-oauth-head">
        <span className="omx-oauth-status">
          {selectedOAuth.status === 'exchanging'
            ? t('runtime.oauthExchanging')
            : selectedOAuth.notice?.code
              ? t('runtime.oauthWaitingDevice')
              : selectedOAuth.status === 'awaiting_user'
                ? t('runtime.oauthWaitingBrowser')
                : t('runtime.oauthStarting')}
        </span>
        <Button variant="ghost" disabled={selectedOAuth.cancellable === false} onClick={onCancelOAuth}>
          {t('runtime.oauthCancel')}
        </Button>
      </div>
      {selectedOAuth.notice?.code ? (
        <div className="omx-device-code-row">
          <code className="omx-device-code">{selectedOAuth.notice.code}</code>
          <Button variant="secondary" onClick={() => onCopyText(selectedOAuth.notice.code, 'code')}>
            {copiedKind === 'code' ? t('runtime.oauthCopied') : t('runtime.oauthCopyCode')}
          </Button>
        </div>
      ) : null}
      {selectedOAuth.notice?.url ? (
        <div className="omx-oauth-actions">
          <Button variant="primary" onClick={() => openAuthUrl(selectedOAuth.notice.url)}>
            {t('runtime.oauthOpenPage')}
          </Button>
          <Button variant="secondary" onClick={() => onCopyText(selectedOAuth.notice.url, 'url')}>
            {copiedKind === 'url' ? t('runtime.oauthCopied') : t('runtime.oauthCopyUrl')}
          </Button>
        </div>
      ) : null}
      {selectedOAuth.pendingPrompt ? (
        <div className="omx-oauth-manual-row">
          <InputField
            id={`omx-oauth-manual-${selectedId}`}
            aria-label={selectedOAuth.pendingPrompt.message || t('runtime.oauthManualPlaceholder')}
            type={selectedOAuth.pendingPrompt.kind === 'secret' ? 'password' : 'text'}
            value={manualInput}
            placeholder={selectedOAuth.pendingPrompt.placeholder || t('runtime.oauthManualPlaceholder')}
            disabled={submittingManual}
            onChange={(event) => onManualInputChange(event.target.value)}
          />
          <Button
            variant="secondary"
            disabled={submittingManual || !manualInput.trim()}
            onClick={onSubmitManual}
          >
            {t('runtime.oauthManualSubmit')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/** Presentational footer action cluster for CLI auth import, OAuth start, and continue actions. */
export function AgentPanelFooter({
  t,
  footerPlan,
  selected,
  busy,
  scanning,
  importingId,
  startingOAuth = false,
  isOnboarding,
  subAuthorized,
  chatOnlyFooter,
  needsCliLogin,
  continueLabel,
  onStartOAuth,
  onImportCliAuth,
  onContinue,
}) {
  if (!footerPlan.visible || !footerPlan.primary) return null
  return (
    <div
      className="omx-agent-footer"
      data-has-selection={selected ? 'true' : 'false'}
      data-footer-kind={footerPlan.primary.kind}
    >
      {footerPlan.secondary.length > 0 ? (
        <div className="omx-agent-footer-secondary">
          {footerPlan.secondary.map((action) => (
            <Button
              key={action.method}
              variant="secondary"
              disabled={busy || startingOAuth}
              onClick={() => onStartOAuth(selected, action.method)}
            >
              {oauthMethodLabel(t, action.method, footerPlan.primary.kind === 'import' && action.method === 'browser')}
            </Button>
          ))}
        </div>
      ) : null}
      {footerPlan.primary.kind === 'import' ? (
        <Button
          variant="primary"
          className="omx-agent-footer-primary"
          data-agent-footer-primary="import"
          loading={importingId === selected.id}
          disabled={busy || startingOAuth || importingId === selected.id}
          onClick={() => onImportCliAuth(selected)}
        >
          {importingId === selected.id
            ? t('runtime.cliImporting')
            : isOnboarding
              ? t('runtime.cliImportContinueCta')
              : t('runtime.cliImportCta', { name: selected.name })}
        </Button>
      ) : footerPlan.primary.kind === 'oauth' ? (
        <Button
          variant="primary"
          className="omx-agent-footer-primary"
          data-agent-footer-primary="oauth"
          loading={startingOAuth}
          disabled={busy || startingOAuth}
          onClick={() => onStartOAuth(selected, footerPlan.primary.method)}
        >
          {oauthPrimaryLabel(t, footerPlan.primary.method, isOnboarding)}
        </Button>
      ) : (
        <Button
          variant="primary"
          className="omx-agent-footer-primary"
          data-agent-footer-primary="continue"
          disabled={busy || startingOAuth || scanning || !selected || (!selected.installed && !subAuthorized)}
          onClick={() => onContinue({ connectComposer: chatOnlyFooter, loginOnly: needsCliLogin })}
        >
          {t(continueLabel)}
        </Button>
      )}
    </div>
  )
}
