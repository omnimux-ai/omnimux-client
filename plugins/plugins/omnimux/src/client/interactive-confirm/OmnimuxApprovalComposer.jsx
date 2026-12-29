import React, { useEffect, useRef, useState } from 'react'
import { Button } from 'dsh-ui-kit/button'
import { getGlobalInteractiveConfirmStore } from './store.js'

/**
 * Structured confirmation card mounted on `conversation.composer` (priority 0).
 * Replaces the generic single-line approval prompt for OmniMux cost/risk gates
 * with quote details, rejection guidance fed back to the LLM, and strict
 * risk-gated session remember.
 */
export function OmnimuxApprovalComposer({ matched, store: propStore, t = (key, fallback) => fallback || key }) {
  const store = propStore || getGlobalInteractiveConfirmStore()
  const req = matched?.request
  const requestId = req?.id || matched?.key || ''

  const [rememberChecked, setRememberChecked] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [guidance, setGuidance] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorText, setErrorText] = useState('')
  const guidanceRef = useRef(null)

  useEffect(() => {
    setRememberChecked(false)
    setRejectOpen(false)
    setGuidance('')
    setSubmitting(false)
    setErrorText('')
  }, [requestId])

  useEffect(() => {
    if (rejectOpen && typeof guidanceRef.current?.focus === 'function') {
      guidanceRef.current.focus()
    }
  }, [rejectOpen])

  if (!req) return null

  const tr = (key, fallback) => {
    const value = typeof t === 'function' ? t(key) : ''
    return value && value !== key ? value : fallback
  }

  const isDanger = req.tone === 'danger' || req.approveDanger
  const allowRemember = req.allowRemember === true

  const submitDecision = async (decision, guidanceText = '') => {
    if (submitting || !requestId) return
    setSubmitting(true)
    setErrorText('')
    try {
      const result = await store.resolveApproval(requestId, {
        decision,
        guidance: guidanceText,
        rememberInSession: decision === 'allow' && allowRemember && rememberChecked,
      })
      if (!result?.ok) {
        setErrorText(result?.error || tr('approval.submitFailed', '提交确认结果失败，请重试'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  const specs = Array.isArray(req.specs) ? [...req.specs] : []
  if (typeof req.accountBalance === 'number' && Number.isFinite(req.accountBalance) && !specs.some((s) => s.label === '当前账户余额')) {
    const afterText = typeof req.estimatedPoints === 'number' && Number.isFinite(req.estimatedPoints)
      ? `（完成后剩 ${Math.max(0, req.accountBalance - req.estimatedPoints)} 积分）`
      : ''
    specs.push({
      label: tr('approval.accountBalance', '当前账户余额'),
      value: `${req.accountBalance} 积分${afterText}`,
    })
  }

  return (
    <section
      className={`omx-approval-card${isDanger ? ' omx-approval-card--danger' : ''}`}
      role="region"
      aria-label={req.title}
      data-omnimux-composer-card="approval"
      data-approval-key={requestId}
    >
      <div className="omx-approval-head">
        <h2 className="omx-approval-title">{req.title}</h2>
        {req.subtitle ? <p className="omx-approval-sub">{req.subtitle}</p> : null}
      </div>

      {specs.length > 0 ? (
        <div className="omx-approval-specs">
          {specs.map((item, idx) => (
            <div key={`${item.label}-${idx}`} className="omx-approval-spec">
              <span className="omx-approval-spec-k">{item.label}</span>
              <span className={`omx-approval-spec-v${item.tone ? ` is-${item.tone}` : ''}`}>{item.value}</span>
            </div>
          ))}
        </div>
      ) : null}

      {req.riskNote ? (
        <div className={`omx-approval-note${isDanger ? ' is-danger' : ''}`}>
          {req.riskNote}
        </div>
      ) : null}

      {allowRemember ? (
        <label className="omx-approval-remember">
          <input
            type="checkbox"
            checked={rememberChecked}
            disabled={submitting}
            onChange={(e) => setRememberChecked(e.target.checked)}
          />
          <span>{tr('approval.rememberSession', '本会话内同类低风险媒体生成不再询问')}</span>
        </label>
      ) : null}

      {errorText ? (
        <p className="omx-approval-error" role="alert">{errorText}</p>
      ) : null}

      {rejectOpen ? (
        <div className="omx-approval-reject">
          <textarea
            ref={guidanceRef}
            className="omx-approval-textarea"
            value={guidance}
            disabled={submitting}
            placeholder={req.placeholder || tr('approval.guidancePlaceholder', '输入调整要求，将随拒绝原因回传当前回合')}
            aria-label={tr('approval.guidanceLabel', '拒绝修改建议')}
            onChange={(e) => setGuidance(e.target.value)}
          />
          <div className="omx-approval-actions">
            <Button
              variant="primary"
              disabled={submitting}
              onClick={() => { void submitDecision('deny', guidance.trim() || '暂不执行，请先按更低成本方案调整参数') }}
            >
              {tr('approval.rejectAndSend', '拒绝并回传修改意见')}
            </Button>
            <Button
              variant="ghost"
              disabled={submitting}
              onClick={() => setRejectOpen(false)}
            >
              {tr('approval.collapse', '收起')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="omx-approval-actions">
          <Button
            variant={isDanger ? 'danger' : 'primary'}
            disabled={submitting}
            onClick={() => { void submitDecision('allow') }}
          >
            {req.approveLabel || tr('approval.approve', '批准执行')}
          </Button>
          <Button
            variant="secondary"
            disabled={submitting}
            onClick={() => setRejectOpen(true)}
          >
            {tr('approval.rejectWithGuidance', '拒绝并提建议')}
          </Button>
          <Button
            variant="ghost"
            disabled={submitting}
            onClick={() => { void submitDecision('cancel') }}
          >
            {tr('approval.cancel', '取消')}
          </Button>
        </div>
      )}
    </section>
  )
}

export default OmnimuxApprovalComposer
