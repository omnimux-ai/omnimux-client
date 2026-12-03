import { notifyQuota, quotaPrecheckFailure } from 'dsh-ui-kit/quota-request'

const BASE = '/omnimux/influencer'

async function request(path, options = {}) {
  const { method = 'GET', body, signal, checkQuota = false } = options
  if (checkQuota) {
    const pre = await quotaPrecheckFailure({ source: 'omnimux-influencer' })
    if (pre) {
      const err = new Error(pre.body?.error || 'Insufficient quota or authentication required')
      err.code = pre.body?.error || 'quota-exceeded'
      err.status = pre.status
      throw err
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
    notifyQuota({ ok: false, status: res.status, body: payload }, { source: 'omnimux-influencer' })
    const msg = payload?.message || payload?.error || `HTTP ${res.status}`
    const error = new Error(msg)
    error.code = payload?.error || `http-${res.status}`
    error.status = res.status
    error.details = payload?.details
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
  generateCharacter: (payload) => meteredRequest('/generate/character', { method: 'POST', body: payload }),
  generateMultiView: (payload) => meteredRequest('/generate/multiview', { method: 'POST', body: payload }),
  planMotion: (payload) => meteredRequest('/plan/motion', { method: 'POST', body: payload }),
  planRecreate: (payload, signal) => meteredRequest('/plan/recreate', { method: 'POST', body: payload, signal }),
  cancelRecreate: (runId) => request('/plan/recreate/cancel', { method: 'POST', body: { runId } }),
  generateMotion: (payload) => meteredRequest('/generate/motion', { method: 'POST', body: payload }),
  listTasks: () => request('/tasks'),
  getTask: (taskId) => request(`/tasks/${encodeURIComponent(taskId)}`),
  deleteTask: (taskId) => request(`/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE', body: { confirm: true } }),
  retryTask: (taskId) => meteredRequest(`/tasks/${encodeURIComponent(taskId)}/retry`, { method: 'POST', body: {} }),
  uploadFile: (payload) => request('/upload', { method: 'POST', body: payload }),
  pickFile: (kind, opts = {}) => request('/pick-file', { method: 'POST', body: { kind, ...opts } }),
  saveToAssetLibrary: (payload) => request('/assets/save', { method: 'POST', body: payload }),
  saveLocalPreset: (payload) => request('/local-presets', { method: 'POST', body: payload }),
  deleteLocalPreset: (id) => request(`/local-presets/${encodeURIComponent(id)}`, { method: 'DELETE', body: {} }),
  listReferences: () => request('/references'),
}
