import { notifyQuota, quotaPrecheckFailure } from 'dsh-ui-kit/quota-request'

const BASE = '/omnimux/influencer'
const PRECHECK_CONTEXT = { source: 'omnimux-influencer', capability: 'influencer', userInitiated: true }
const AUTH_RETRY_MESSAGE = 'Please sign in to OmniMux and try again.'
const QUOTA_EXCEEDED_MESSAGE = 'Insufficient user quota'

export function normalizeApiErrorMessage(code, message) {
  const rawMessage = typeof message === 'string' ? message.trim() : ''
  if (code === 'needs-omnimux' || code === 'auth-required') {
    if (!rawMessage || rawMessage === 'needs-omnimux' || rawMessage === 'auth-required') {
      return AUTH_RETRY_MESSAGE
    }
    return rawMessage
  }
  if (code === 'quota-exceeded' || code === 'insufficient-quota') {
    if (!rawMessage || rawMessage === 'quota-exceeded' || rawMessage === 'insufficient-quota') {
      return QUOTA_EXCEEDED_MESSAGE
    }
    return rawMessage
  }
  return rawMessage
}

function isAuthGateOpen() {
  const phase = typeof window !== 'undefined' ? window.__omnimuxAuth?.getSnapshot?.()?.phase : undefined
  return Boolean(phase && phase !== 'closed')
}

function isQuotaGateOpen() {
  return typeof window !== 'undefined' && window.__omnimuxQuota?.getSnapshot?.()?.phase === 'open'
}

function buildPrecheckError(pre) {
  const rawCode = pre?.body?.error
  const isQuota = rawCode === 'quota-exceeded' || pre?.status === 402
  const code = isQuota ? 'quota-exceeded' : (rawCode || 'needs-omnimux')
  const err = new Error(normalizeApiErrorMessage(code, ''))
  err.code = code
  err.status = isQuota ? 402 : (pre?.status || 401)
  err.handledByGate = isQuota ? isQuotaGateOpen() : isAuthGateOpen()
  return err
}

async function request(path, options = {}) {
  const { method = 'GET', body, signal, checkQuota = false } = options
  if (checkQuota) {
    const wasLoggedInBeforePrecheck = typeof window !== 'undefined' && window.__omnimuxAuth?.isLoggedIn?.() === true
    let pre = await quotaPrecheckFailure(PRECHECK_CONTEXT)
    // Only retry once when an unsigned session completed LoginGate sign-in during precheck.
    if (
      pre
      && pre.body?.error !== 'quota-exceeded'
      && pre.status !== 402
      && !wasLoggedInBeforePrecheck
      && typeof window !== 'undefined'
      && window.__omnimuxAuth?.isLoggedIn?.() === true
    ) {
      pre = await quotaPrecheckFailure(PRECHECK_CONTEXT)
    }
    if (pre) {
      throw buildPrecheckError(pre)
    }
  }
  const headers = {}
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal,
  })
  let payload = null
  try {
    payload = await res.json()
  } catch (err) {
    console.warn('omnimux-influencer: non-JSON HTTP response', res.status, err?.message)
  }
  if (!res.ok) {
    notifyQuota({ ok: false, status: res.status, body: payload }, PRECHECK_CONTEXT)
    const code = payload?.error || `http-${res.status}`
    const normalized = normalizeApiErrorMessage(code, payload?.message)
    const msg = normalized || (payload?.error || `HTTP ${res.status}`)
    const error = new Error(msg)
    error.code = code
    error.status = res.status
    error.details = payload?.details
    error.handledByGate = (code === 'quota-exceeded' || res.status === 402) && isQuotaGateOpen()
    throw error
  }
  return payload
}

async function meteredRequest(path, options = {}) {
  return request(path, { ...options, checkQuota: true })
}

export const api = {
  getOverview: () => request('/overview'),
  getModelConfig: () => request('/model-config'),
  updateModelConfig: (patch) => request('/model-config', { method: 'PUT', body: patch }),
  resetModelConfig: (roles) => request('/model-config/reset', { method: 'POST', body: { roles } }),
  randomize: (payload) => request('/randomize', { method: 'POST', body: payload }),
  generateCharacter: (payload) => meteredRequest('/generate/character', { method: 'POST', body: { ...payload, wait: false } }),
  generateMultiView: (payload) => meteredRequest('/generate/multiview', { method: 'POST', body: { ...payload, wait: false } }),
  planMotion: (payload) => meteredRequest('/plan/motion', { method: 'POST', body: payload }),
  planRecreate: (payload, signal) => meteredRequest('/plan/recreate', { method: 'POST', body: payload, signal }),
  cancelRecreate: (runId) => request('/plan/recreate/cancel', { method: 'POST', body: { runId } }),
  generateMotion: (payload) => meteredRequest('/generate/motion', { method: 'POST', body: { ...payload, wait: false } }),
  listTasks: () => request('/tasks'),
  getTask: (taskId) => request(`/tasks/${encodeURIComponent(taskId)}`),
  deleteTask: (taskId) => request(`/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE', body: { confirm: true } }),
  retryTask: (taskId) => meteredRequest(`/tasks/${encodeURIComponent(taskId)}/retry`, { method: 'POST', body: { wait: false } }),
  uploadFile: (payload) => request('/upload', { method: 'POST', body: payload }),
  pickFile: (kind, opts = {}) => request('/pick-file', { method: 'POST', body: { kind, ...opts } }),
  saveToAssetLibrary: (payload) => request('/assets/save', { method: 'POST', body: payload }),
  saveLocalPreset: (payload) => request('/local-presets', { method: 'POST', body: payload }),
  deleteLocalPreset: (id) => request(`/local-presets/${encodeURIComponent(id)}`, { method: 'DELETE', body: {} }),
  listReferences: () => request('/references'),
}
