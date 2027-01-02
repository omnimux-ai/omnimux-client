const BASE = '/omnimux/social'

async function request(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    method: options.method || 'GET',
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  })
  const text = await res.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch (err) {
      throw new Error(`Invalid JSON (${res.status}): ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (!res.ok) {
    const err = new Error(data?.message || data?.error || `HTTP ${res.status}`)
    err.code = data?.error || `http-${res.status}`
    err.status = res.status
    if (data?.details !== undefined) err.details = data.details
    throw err
  }
  return data
}

function buildQuery(params = {}) {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '' || v === 'all') continue
    sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export const api = {
  getOverview: () => request('/overview'),
  updateWorkspaceSettings: (body) => request('/workspace/settings', { method: 'POST', body }),
  startOfficialConnect: (body = { platform: 'tiktok' }) => request('/official/connect', { method: 'POST', body }),
  refreshOfficialAccounts: () => request('/official/accounts/refresh', { method: 'POST', body: {} }),
  getOfficialCreatorInfo: (accountId) =>
    request(`/official/accounts/${encodeURIComponent(String(accountId || ''))}/creator-info`),
  runtime: (body) => request('/runtime', { method: 'POST', body }),
  configurePaths: (body) => request('/runtime/paths', { method: 'POST', body }),
  getResidentSessions: () => request('/runtime/sessions'),
  getRuntimeDiagnostics: () => request('/runtime/diagnostics'),
  progressStreamUrl: (clientId = 'default') => `${BASE}/progress/stream${buildQuery({ clientId })}`,
  listProgressTasks: (query) => request(`/progress/tasks${buildQuery(query)}`),
  clearProgressTasks: () => request('/progress/clear', { method: 'POST', body: {} }),
  releaseResidentSessions: (body = {}) => request('/runtime/sessions/release', { method: 'POST', body }),
  getTransportMatrix: () => request('/data/transport-matrix'),

  listAccounts: (query) => request(`/accounts${buildQuery(query)}`),
  createAccount: (body) => request('/accounts', { method: 'POST', body }),
  updateAccount: (id, body) => request(`/accounts/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  setAgentUsable: (id, agentUsable) =>
    request(`/accounts/${encodeURIComponent(id)}/agent-usable`, { method: 'POST', body: { agent_usable: agentUsable } }),
  probeAccountLogin: (id) => request(`/accounts/${encodeURIComponent(id)}/probe-login`, { method: 'POST', body: {} }),
  launchAccountBrowser: (id, body = {}) => request(`/accounts/${encodeURIComponent(id)}/launch`, { method: 'POST', body }),
  stopAccountBrowser: (id) => request(`/accounts/${encodeURIComponent(id)}/stop`, { method: 'POST', body: {} }),
  checkAccountNetwork: (id) => request(`/accounts/${encodeURIComponent(id)}/check-network`, { method: 'POST', body: {} }),
  batchAccounts: (body) => request('/accounts/batch', { method: 'POST', body }),
  startAccountLogin: (body) => request('/accounts/login/start', { method: 'POST', body }),
  confirmDeviceLogin: (sessionId, body = {}) =>
    request(`/accounts/login/${encodeURIComponent(sessionId)}/confirm`, { method: 'POST', body }),
  getLoginSession: (sessionId) => request(`/accounts/login/${encodeURIComponent(sessionId)}`),
  cancelLoginSession: (sessionId) => request(`/accounts/login/${encodeURIComponent(sessionId)}/cancel`, { method: 'POST', body: {} }),
  checkAccountConsistency: (id) => request(`/accounts/${encodeURIComponent(id)}/consistency`, { method: 'POST', body: {} }),
  checkMatrixConsistency: () => request('/accounts/consistency', { method: 'POST', body: {} }),
  deleteAccount: (id, confirm = true) =>
    request(`/accounts/${encodeURIComponent(id)}`, { method: 'DELETE', body: { confirm } }),

  listProfiles: (query) => request(`/profiles${buildQuery(query)}`),
  listPersonas: () => request('/personas'),
  suggestPersona: (query) => request(`/profiles/suggest-persona${buildQuery(query)}`),
  previewProfile: (body) => request('/profiles/preview', { method: 'POST', body }),
  upsertProfile: (body) => request('/profiles', { method: 'POST', body }),
  manageProfiles: (body) => request('/profiles/manage', { method: 'POST', body }),
  launchProfile: (id, body = {}) => request(`/profiles/${encodeURIComponent(id)}/launch`, { method: 'POST', body }),
  stopProfile: (id) => request(`/profiles/${encodeURIComponent(id)}/stop`, { method: 'POST', body: {} }),

  listProxies: () => request('/proxies'),
  upsertProxy: (body) => request('/proxies', { method: 'POST', body }),
  parseProxies: (body) => request('/proxies/parse', { method: 'POST', body }),
  importProxies: (body) => request('/proxies/import', { method: 'POST', body }),
  checkProxy: (body) => request('/proxies/check', { method: 'POST', body }),
  sniffProxy: (body) => request('/proxies/sniff', { method: 'POST', body }),
  deleteProxy: (body) => request('/proxies/delete', { method: 'POST', body }),

  getWarmDefaults: () => request('/warmup/defaults'),
  getWarmStatus: () => request('/warmup/status'),
  startWarmup: (body) => request('/warmup/start', { method: 'POST', body }),
  stopWarmup: (body) => request('/warmup/stop', { method: 'POST', body }),
  clearWarmup: () => request('/warmup/clear', { method: 'POST', body: {} }),
  listFarms: () => request('/farms'),
  createFarm: (body) => request('/farms', { method: 'POST', body }),
  pauseFarm: (farmId, paused = true) =>
    request(`/farms/${encodeURIComponent(farmId)}/pause`, { method: 'POST', body: { paused } }),
  deleteFarm: (farmId, confirm = true) =>
    request(`/farms/${encodeURIComponent(farmId)}`, { method: 'DELETE', body: { confirm } }),

  listBlocklists: () => request('/blocklists'),
  manageBlocklists: (body) => request('/blocklists', { method: 'POST', body }),

  listExtensions: () => request('/extensions'),
  manageExtensions: (body) => request('/extensions', { method: 'POST', body }),

  teamStatus: () => request('/team/status'),
  teamLogin: (body) => request('/team/login', { method: 'POST', body }),
  teamUnlock: (password) => request('/team/unlock', { method: 'POST', body: { password } }),
  teamSync: (body) => request('/team/sync', { method: 'POST', body }),

  listPublishRecords: (query) => request(`/publish/records${buildQuery(query)}`),
  stagePublishMedia: (body) => request('/publish/media/stage', { method: 'POST', body }),
  uploadPublishMedia: async (file) => {
    const res = await fetch(`${BASE}/publish/media/upload`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file?.name || 'media'),
      },
      body: file,
    })
    const text = await res.text()
    let data = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch (err) {
        throw new Error(`Invalid JSON (${res.status}): ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    if (!res.ok) {
      const err = new Error(data?.message || data?.error || `HTTP ${res.status}`)
      err.code = data?.error || `http-${res.status}`
      err.status = res.status
      throw err
    }
    return data
  },
  publishMediaUrl: (sha256) => `${BASE}/publish/media/${encodeURIComponent(String(sha256 || ''))}`,
  createPublishDraft: (body) => request('/publish/records', { method: 'POST', body }),
  publishNow: (body) => request('/publish/now', { method: 'POST', body }),
  preflightPublish: (id, body = {}) => request(`/publish/records/${encodeURIComponent(id)}/preflight`, { method: 'POST', body }),
  injectPublish: (id, body = {}) => request(`/publish/records/${encodeURIComponent(id)}/inject`, { method: 'POST', body }),
  confirmPublish: (id, body = {}) => request(`/publish/records/${encodeURIComponent(id)}/confirm`, { method: 'POST', body }),
  publishRecordNow: (id, body = {}) => request(`/publish/records/${encodeURIComponent(id)}/publish-now`, { method: 'POST', body }),
  cancelPublishTask: (id, body = {}) => request(`/publish/records/${encodeURIComponent(id)}/cancel`, { method: 'POST', body }),
  retryPublishTask: (id, body = {}) => request(`/publish/records/${encodeURIComponent(id)}/retry`, { method: 'POST', body }),
  resolveUncertainPublish: (id, body = {}) => request(`/publish/records/${encodeURIComponent(id)}/resolve-uncertain`, { method: 'POST', body }),
  getPublishClearStats: () => request('/publish/records/clear-stats'),
  clearPublishRecords: (body = {}) => request('/publish/records/clear', { method: 'POST', body }),
  deletePublishRecord: (id, confirm = true) => request(`/publish/records/${encodeURIComponent(id)}`, { method: 'DELETE', body: { confirm } }),

  getRiskOverview: () => request('/risk/overview'),
  applyRiskPreset: (body) => request('/risk/preset', { method: 'POST', body }),
  setRiskStage: (body) => request('/risk/stage', { method: 'POST', body }),
  runRiskProbe: (body) => request('/risk/probe', { method: 'POST', body }),
  clearRiskLock: (body) => request('/risk/clear-lock', { method: 'POST', body }),
  setExitIpLock: (body) => request('/risk/exit-ip-lock', { method: 'POST', body }),
  alignRiskLocale: (body) => request('/risk/align-locale', { method: 'POST', body }),
  manualRiskOverride: (body) => request('/risk/override', { method: 'POST', body }),

  getAnalyticsDashboard: (query) => request(`/analytics/dashboard${buildQuery(query)}`),
  syncAnalytics: (body = {}) => request('/analytics/sync', { method: 'POST', body }),
  cancelAnalyticsSync: (taskId) => request(`/analytics/sync/${encodeURIComponent(String(taskId || ''))}/cancel`, { method: 'POST', body: {} }),
  listAnalyticsWorks: (query) => request(`/analytics/works${buildQuery(query)}`),
  listDevices: (query) => request(`/devices${buildQuery(query)}`),
  discoverDevices: (body) => (body ? request('/devices/discover', { method: 'POST', body }) : request('/devices/discover')),
  probeDevice: (body) => request('/devices/probe', { method: 'POST', body }),
  registerDevice: (body) => request('/devices', { method: 'POST', body }),
  updateDevice: (id, body) => request(`/devices/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  deleteDevice: (id, confirm = true, body = {}) =>
    request(`/devices/${encodeURIComponent(id)}`, { method: 'DELETE', body: { ...body, confirm } }),
  connectDevice: (id, body = {}) => request(`/devices/${encodeURIComponent(id)}/connect`, { method: 'POST', body }),
  disconnectDevice: (id) => request(`/devices/${encodeURIComponent(id)}/disconnect`, { method: 'POST', body: {} }),
  getDeviceHealth: (id) => request(`/devices/${encodeURIComponent(id)}/health`),
  diagnoseDevice: (id) => request(`/devices/${encodeURIComponent(id)}/diagnose`, { method: 'POST', body: {} }),
  getDeviceEvents: (id, query) => request(`/devices/${encodeURIComponent(id)}/events${buildQuery(query)}`),
  setDeviceMaintenance: (id, body) => request(`/devices/${encodeURIComponent(id)}/maintenance`, { method: 'POST', body }),
  batchDevices: (body) => request('/devices/batch', { method: 'POST', body }),
  cancelDeviceBatch: (taskId) => request(`/devices/batch/${encodeURIComponent(String(taskId || ''))}/cancel`, { method: 'POST', body: {} }),
  releaseDeviceLease: (id, body = {}) => request(`/devices/${encodeURIComponent(id)}/release-lease`, { method: 'POST', body }),
  deviceAction: (id, body) => request(`/devices/${encodeURIComponent(id)}/action`, { method: 'POST', body }),
  launchDeviceApp: (id, body) => request(`/devices/${encodeURIComponent(id)}/launch-app`, { method: 'POST', body }),
  importDeviceMedia: (id, body) => request(`/devices/${encodeURIComponent(id)}/import-media`, { method: 'POST', body }),
  deviceScreenshotUrl: (id, bust) =>
    `${BASE}/devices/${encodeURIComponent(id)}/screenshot${bust !== undefined ? `?t=${encodeURIComponent(String(bust))}` : ''}`,
  deviceStreamUrl: (id, bust) =>
    `${BASE}/devices/${encodeURIComponent(id)}/stream${bust !== undefined ? `?t=${encodeURIComponent(String(bust))}` : ''}`,
  getAnalyticsWorkHistory: (workId) => request(`/analytics/works/${encodeURIComponent(String(workId || ''))}/history`),
  compareAnalyticsWorks: (workIds) => request('/analytics/compare', { method: 'POST', body: { workIds } }),
  listAnalyticsSnapshots: (query) => request(`/analytics/snapshots${buildQuery(query)}`),

  listAutoScripts: (query) => request(`/automation/scripts${buildQuery(query)}`),
  getAutoScript: (id) => request(`/automation/scripts/${encodeURIComponent(id)}`),
  listAutoDicts: (query) => request(`/automation/dicts${buildQuery(query)}`),
  createAutoDict: (body) => request('/automation/dicts', { method: 'POST', body }),
  updateAutoDict: (id, body) => request(`/automation/dicts/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  deleteAutoDict: (id, confirm = true) =>
    request(`/automation/dicts/${encodeURIComponent(id)}`, { method: 'DELETE', body: { confirm } }),
  listAutoPlans: (query) => request(`/automation/plans${buildQuery(query)}`),
  getAutoPlan: (id) => request(`/automation/plans/${encodeURIComponent(id)}`),
  createAutoPlan: (body) => request('/automation/plans', { method: 'POST', body }),
  updateAutoPlan: (id, body) => request(`/automation/plans/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  pauseAutoPlan: (id, body = {}) => request(`/automation/plans/${encodeURIComponent(id)}/pause`, { method: 'POST', body }),
  resumeAutoPlan: (id) => request(`/automation/plans/${encodeURIComponent(id)}/resume`, { method: 'POST', body: {} }),
  runAutoPlanNow: (id, body = {}) => request(`/automation/plans/${encodeURIComponent(id)}/run-now`, { method: 'POST', body: { confirm: true, ...body } }),
  deleteAutoPlan: (id, confirm = true) =>
    request(`/automation/plans/${encodeURIComponent(id)}`, { method: 'DELETE', body: { confirm } }),
  detectAutoPlanConflicts: (body) => request('/automation/plans/conflicts', { method: 'POST', body }),
  listAutoRuns: (query) => request(`/automation/runs${buildQuery(query)}`),
  getAutoRun: (id) => request(`/automation/runs/${encodeURIComponent(id)}`),
  getAutoRunLogs: (id) => request(`/automation/runs/${encodeURIComponent(id)}/logs`),
  runAutoBatch: (body) => request('/automation/runs', { method: 'POST', body }),
  cancelAutoRun: (id, confirm = true) =>
    request(`/automation/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: { confirm } }),
  retryAutoRun: (id, confirm = true) =>
    request(`/automation/runs/${encodeURIComponent(id)}/retry`, { method: 'POST', body: { confirm } }),
  resumeAutoRunHumanAuth: (id, confirm = true) =>
    request(`/automation/runs/${encodeURIComponent(id)}/resume-human-auth`, { method: 'POST', body: { confirm } }),

  schedulePublish: (body) => request('/publish/schedule', { method: 'POST', body }),
  reschedulePublishTask: (recordId, body = {}) =>
    request(`/publish/records/${encodeURIComponent(recordId)}/reschedule`, { method: 'POST', body }),
  emergencyPausePublish: (body) => request('/publish/emergency-pause', { method: 'POST', body }),
  resumePausedPublish: (body) => request('/publish/resume-paused', { method: 'POST', body }),
  openPostManager: (recordId, body = {}) =>
    request(`/publish/records/${encodeURIComponent(recordId)}/open-manager`, { method: 'POST', body }),
  publishEvidenceUrl: (evidenceId) => `${BASE}/publish/evidence/${encodeURIComponent(String(evidenceId || ''))}`,
  getNotificationConfig: () => request('/notifications/config'),
  saveNotificationConfig: (body) => request('/notifications/config', { method: 'POST', body }),
  testNotification: () => request('/notifications/test', { method: 'POST', body: {} }),
}
