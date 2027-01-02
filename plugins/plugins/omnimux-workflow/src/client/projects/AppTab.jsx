/**
 * plugins/omnimux-workflow/src/client/projects/AppTab.jsx
 *
 * Dedicated AI Application Tab for native ui-sidebar-right.
 * Structure:
 * - Left (448px outer, 398px inner): Dynamic Form Panel with 40px inputs, 80px textareas, 44px Ink CTA "立即生成".
 * - Right: Task outputs & Showcase management with real media playback and state tracking.
 *
 * Authority: docs/contracts/ai-app-ui-spec.md & docs/contracts/workflow-app-boundary.md
 */

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { DurationControl } from 'dsh-ui-kit/duration-control'
import { injectWorkflowStyles } from '../styles.js'
import { narrowModelByLineConstraints } from '../../shared/validation/lineConstraints.ts'
import { findDefaultChannelGroup, isChannelGroupAvailable } from '../../shared/validation/channelRouting.ts'
import {
  appIdFromTabId,
  forgetOpenAppTab,
  readOpenAppManifest,
  registerOpenAppTab,
  rememberOpenAppManifest,
  isAppOwnedByUser,
  createProjectForkFromManifest,
  friendlyForkError,
  resolveAppEditTarget,
  resolveOwningProject,
  restoreBuiltinAppDefault,
  toPublishedAppEntry,
} from './appLibrary.js'
import { findProjectByRoot, listProjects } from '../api.js'
import { createProjectNavigation } from './project-navigation.js'
import { ForkAppProjectDialog } from './ForkAppProjectDialog.jsx'
import {
  resolveOptions,
  resolveModelAspectRatios,
  isAspectRatioSupported,
  resolveModelDurations,
  resolveModelResolutions,
  sanitizeModelDuration,
  sanitizeModelResolution,
  isAspectRatioField,
  isDurationField,
  isResolutionField,
  resolveWidget,
  displayValueOf,
  sanitizePreviewUrl,
  resolveDefaultNodeModelId,
  isSlotOrImportNode,
  shouldShowModelSelector,
} from './appTabWidgets.js'
import { compactManifestForExecution } from '../../shared/publish/publishSnapshot.ts'

export {
  resolveOptions,
  resolveModelAspectRatios,
  isAspectRatioSupported,
  resolveModelDurations,
  resolveModelResolutions,
  sanitizeModelDuration,
  sanitizeModelResolution,
  isAspectRatioField,
  isDurationField,
  isResolutionField,
  resolveWidget,
  displayValueOf,
  sanitizePreviewUrl,
  resolveDefaultNodeModelId,
  shouldShowModelSelector,
}

export function normalizeCatalogModels(catalogData, category = 'video', routingByModel = {}) {
  const targetCategory = category === 'image' ? 'image' : 'video'
  let rawList = []
  if (Array.isArray(catalogData)) {
    rawList = catalogData
  } else if (catalogData && typeof catalogData === 'object') {
    if (Array.isArray(catalogData[targetCategory])) {
      rawList = catalogData[targetCategory]
    } else if (Array.isArray(catalogData.models)) {
      rawList = catalogData.models
    }
  }

  const normalized = rawList
    .filter((m) => {
      if (!m || !m.id) return false
      if (m.category && m.category !== targetCategory) return false
      if (m.type && m.type !== targetCategory) return false
      return true
    })
    .map((rawModel) => {
      const channels = rawModel.channelGroups ?? rawModel.channels
      const availableChannels = Array.isArray(channels)
        ? channels.filter(channel => channel?.id && isChannelGroupAvailable(channel))
        : []
      const routing = routingByModel[rawModel.id]
      const allowedGroups = Array.isArray(routing?.allowedGroups) ? routing.allowedGroups : []
      const selectedIds = [routing?.channelGroupId, ...allowedGroups, routing?.group]
        .flatMap(group => typeof group === 'string' && group.trim() ? [group.trim()] : [])
      const defaultChannel = findDefaultChannelGroup(availableChannels)
      const selectedChannels = routing?.sourceType === 'byok' ? [] : selectedIds.length > 0
        ? availableChannels.filter(channel => selectedIds.includes(channel.id) || selectedIds.includes(channel.wireGroup))
        : defaultChannel ? [defaultChannel] : []
      const constraints = { parameters: Object.assign({}, ...selectedChannels.map(channel => channel.constraints?.parameters || {})) }
      const m = narrowModelByLineConstraints(rawModel, rawModel.id, constraints)
      const id = m.id === 'seedance-2-0' ? 'seedance-2.0' : m.id
      const name = m.name || m.label || id
      const subtitle = m.subtitle || m.desc || m.badge || ''
      const rawOptions = m.parameters?.aspectRatio?.options
      let options = []
      if (Array.isArray(rawOptions) && rawOptions.length > 0) {
        options = rawOptions.map((opt) => {
          if (opt && typeof opt === 'object' && 'value' in opt) {
            return { label: opt.label || opt.value, value: String(opt.value) }
          }
          return { label: String(opt), value: String(opt) }
        })
      }
      const defaultValue =
        m.parameters?.aspectRatio?.defaultValue ||
        m.parameters?.aspectRatio?.default ||
        (options[0]?.value ?? (targetCategory === 'image' ? '1:1' : '16:9'))
      return {
        id,
        name,
        label: name,
        subtitle,
        channels,
        defaultParameterConstraints: constraints.parameters,
        parameters: {
          ...m.parameters,
          aspectRatio: {
            defaultValue,
            options,
          },
          duration: m.parameters?.duration,
          resolution: m.parameters?.resolution,
        },
      }
    })

  return normalized
}

/**
 * 根据模型 ID 从当前可用模型列表中解析真实模型契约对象。
 * 支持符号归一化比对（将 `-`、`_`、`.` 统一），消除展示名称与激活契约对象的模型分歧。
 */
export function resolveKnownModelSpec(modelId, availableModels = []) {
  if (!modelId || typeof modelId !== 'string') return null
  const trimmed = modelId.trim()
  if (!trimmed) return null
  const lower = trimmed.toLowerCase()
  const stripped = lower.replace(/[-_.]/g, '')

  const matchFn = (m) => {
    if (!m || typeof m.id !== 'string') return false
    const mLower = m.id.trim().toLowerCase()
    return m.id === trimmed || mLower === lower || mLower.replace(/[-_.]/g, '') === stripped
  }

  if (Array.isArray(availableModels)) {
    const inAvail = availableModels.find(matchFn)
    if (inAvail) return inAvail
  }

  return null
}

/**
 * 统一推导单选下拉与分段切换控件的模型动态选项（分辨率 / 时长）
 */
export function resolveFieldModelOptions(prop, activeModelObj, isRes, isDur, isCount = false) {
  let opts = resolveOptions(prop)
  if (isRes) {
    const modelResolutions = resolveModelResolutions(activeModelObj, prop)
    if (modelResolutions && modelResolutions.length > 0) {
      opts = modelResolutions
    }
  } else if (isDur) {
    const durSpec = resolveModelDurations(activeModelObj, prop)
    if (durSpec.options && durSpec.options.length > 0) {
      opts = durSpec.options
    }
  } else if (isCount) {
    const countOptions = resolveOptions(activeModelObj?.parameters?.n)
    if (countOptions.length > 0) opts = countOptions
  }
  return opts
}

const EMPTY_PROPS = Object.freeze({})
const EMPTY_REQUIRED = Object.freeze([])

const DEFAULT_PRODUCTS = Object.freeze([
  {
    id: 'prod-001',
    name: '智能降噪真无线耳机',
    sub: '数码影音 / 现货',
    url: 'https://files.omnimux.ai/templates/explore-v1/sha256/56/563bcc8673326ea1358efbc69e4fcfc549510d3c06cfe1eeeeb965007e573aa3.webp',
    preview: 'https://files.omnimux.ai/templates/explore-v1/sha256/56/563bcc8673326ea1358efbc69e4fcfc549510d3c06cfe1eeeeb965007e573aa3.webp',
  },
    {
    id: 'prod-002',
    name: '超轻透气缓震跑鞋',
    sub: '运动户外 / 现货',
    url: 'https://files.omnimux.ai/templates/explore-v1/sha256/c3/c39a91e4064def62675ea3cb9c253e67c2919b5886d373199a879c63a383af12.webp',
    preview: 'https://files.omnimux.ai/templates/explore-v1/sha256/c3/c39a91e4064def62675ea3cb9c253e67c2919b5886d373199a879c63a383af12.webp',
  },
    {
    id: 'prod-003',
    name: '极简便携桌面加湿器',
    sub: '家居生活 / 现货',
    url: 'https://files.omnimux.ai/templates/explore-v1/sha256/56/563bcc8673326ea1358efbc69e4fcfc549510d3c06cfe1eeeeb965007e573aa3.webp',
    preview: 'https://files.omnimux.ai/templates/explore-v1/sha256/56/563bcc8673326ea1358efbc69e4fcfc549510d3c06cfe1eeeeb965007e573aa3.webp',
  },
    {
    id: 'prod-004',
    name: '极简智能触控保温杯',
    sub: '日常器物 / 现货',
    url: 'https://files.omnimux.ai/templates/explore-v1/sha256/c3/c39a91e4064def62675ea3cb9c253e67c2919b5886d373199a879c63a383af12.webp',
    preview: 'https://files.omnimux.ai/templates/explore-v1/sha256/c3/c39a91e4064def62675ea3cb9c253e67c2919b5886d373199a879c63a383af12.webp',
  },
])

function IconCheck({ size = 12, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M3.5 8.5l3 3 6-7" />
    </svg>
  )
}

function IconClose({ size = 12, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  )
}

function IconSpinner({ size = 12, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`omx-apptab-spin ${className}`} aria-hidden="true">
      <path d="M8 2a6 6 0 1 0 6 6" />
    </svg>
  )
}

function IconAlert({ size = 14, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M8 2.5l5.5 10.5H2.5L8 2.5zM8 6.5v3.5M8 12v.5" />
    </svg>
  )
}

function IconSparkle({ size = 16, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z" />
    </svg>
  )
}

function IconRocket({ size = 36, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09zM12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6.05 11a22.35 22.35 0 0 1-3.95 2zM9 9l3 3M15 9l-3 3" />
    </svg>
  )
}

function IconPalette({ size = 32, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
      <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
      <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
      <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
      <path d="M12 2C6.49 2 2 6.49 2 12s4.49 10 10 10c1.38 0 2.5-1.12 2.5-2.5 0-.61-.23-1.21-.64-1.67-.39-.45-.61-1.02-.61-1.64 0-1.38 1.12-2.5 2.5-2.5H17c2.76 0 5-2.24 5-5 0-4.42-4.03-8.69-10-8.69z" />
    </svg>
  )
}

function IconChevronDown({ size = 14, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <polyline points="6 9 12 15 18 9" />
    </svg>
  )
}

function IconFolder({ size = 16, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
    </svg>
  )
}

function IconUpload({ size = 16, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  )
}

function IconStore({ size = 16, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7" />
      <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
      <path d="M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4" />
      <path d="M2 7h20" />
    </svg>
  )
}

function IconLink2({ size = 16, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M9 17H7A5 5 0 0 1 7 7h2" />
      <path d="M15 7h2a5 5 0 1 1 0 10h-2" />
      <line x1="8" y1="12" x2="16" y2="12" />
    </svg>
  )
}

/**
 * Reads manifest from localStorage cache by appId, or the newest manifest when
 * no appId is known (legacy tabs that only carry a title).
 *
 * 指定了 appId 却查不到时**必须**返回 null：官方内置应用从不写这份缓存，
 * 若继续回落「最新一条」就会把用户最近发布的应用表单渲染到内置应用标签页上，
 * 张冠李戴。调用方拿到 null 后再走只读接口按 appId 解析。
 *
 * @param {string} [appId]
 * @returns {object|null}
 */
export function readCachedManifest(appId) {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage?.getItem('omnimux_apps_manifests')
    if (!raw) return null
    const map = JSON.parse(raw)
    const wanted = typeof appId === 'string' ? appId.trim() : ''
    if (wanted) return map[wanted] || null
    const values = Object.values(map)
    if (values.length > 0) {
      return values.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))[0]
    }
  } catch {
    return null
  }
  return null
}

const MAX_APP_DRAFT_ENTRIES = 30
const appFormDraftCache = new Map()

function containsEphemeralUploadRef(node) {
  if (typeof node === 'string') return /^blob:/i.test(node.trimStart())
  if (!node || typeof node !== 'object') return false
  if (Array.isArray(node)) return node.some((item) => containsEphemeralUploadRef(item))
  if (node.source === 'upload') return true
  if (typeof node.url === 'string' && /^blob:/i.test(node.url.trimStart())) return true
  if (typeof node.preview === 'string' && /^blob:/i.test(node.preview.trimStart())) return true
  return Object.values(node).some((val) => containsEphemeralUploadRef(val))
}

function isSafeScalarDraftValue(value) {
  if (typeof value === 'string') {
    const trimmed = value.trimStart()
    if (/^blob:/i.test(trimmed)) return false
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        if (containsEphemeralUploadRef(JSON.parse(trimmed))) return false
      } catch {
        // Plain non-JSON text starting with `{` or `[` is safe to keep as a scalar string.
      }
    }
    return true
  }
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'boolean') return true
  return false
}

/**
 * Keep only plain scalar/non-blob values when caching in-memory drafts across
 * single-tab AI App switches so File/Blob/ObjectURL objects are never retained.
 * @param {Record<string, unknown> | null | undefined} values
 * @returns {Record<string, unknown>}
 */
export function sanitizeScalarDraftValues(values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return {}
  const clean = {}
  for (const [key, val] of Object.entries(values)) {
    if (isSafeScalarDraftValue(val)) {
      clean[key] = val
    } else if (Array.isArray(val) && val.every((item) => isSafeScalarDraftValue(item))) {
      clean[key] = [...val]
    }
  }
  return clean
}

function draftCacheKey(tabId, appId) {
  return tabId && appId ? `${tabId}::${appId}` : ''
}

function saveAppFormDraft(tabId, appId, draft) {
  const key = draftCacheKey(tabId, appId)
  if (!key || !draft) return
  const formValues = sanitizeScalarDraftValues(draft.formValues)
  const linkDrafts = sanitizeScalarDraftValues(draft.linkDrafts)
  const selectedModel = typeof draft.selectedModel === 'string' ? draft.selectedModel : ''
  appFormDraftCache.delete(key)
  appFormDraftCache.set(key, { formValues, linkDrafts, selectedModel })
  while (appFormDraftCache.size > MAX_APP_DRAFT_ENTRIES) {
    const oldest = appFormDraftCache.keys().next().value
    if (oldest === undefined) break
    appFormDraftCache.delete(oldest)
  }
}

function readAppFormDraft(tabId, appId) {
  const key = draftCacheKey(tabId, appId)
  return key ? appFormDraftCache.get(key) ?? null : null
}

export function clearAppFormDraftCacheForTests() {
  appFormDraftCache.clear()
}

/**
 * Apply an async task mutation to the target app's persisted cache without
 * corrupting the currently displayed app's React state after a single-tab switch.
 */
export function patchTaskRecordForApp({
  targetAppId,
  currentAppId,
  isMounted = true,
  taskId,
  patch,
  readTasks = readCachedTasks,
  writeTasks = writeCachedTasks,
  setVisibleTasks,
}) {
  if (!targetAppId || !taskId || !patch) return false
  const persisted = readTasks(targetAppId)
  let found = false
  const next = persisted.map((item) => {
    if (item?.taskId !== taskId) return item
    found = true
    return { ...item, ...patch }
  })
  if (!found) return false
  writeTasks(targetAppId, next)
  if (isMounted && currentAppId === targetAppId && typeof setVisibleTasks === 'function') {
    setVisibleTasks(next)
  }
  return true
}

/**
 * Reads tasks from localStorage for given appId.
 * @param {string} appId
 * @returns {Array<object>}
 */
export function readCachedTasks(appId) {
  if (typeof window === 'undefined' || !appId) return []
  try {
    const raw = window.localStorage?.getItem(`omnimux_apps_tasks_${appId}`)
    if (!raw) return []
    const list = JSON.parse(raw)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

/**
 * Writes tasks to localStorage for given appId.
 * @param {string} appId
 * @param {Array<object>} tasks
 */
export function writeCachedTasks(appId, tasks) {
  if (typeof window === 'undefined' || !appId) return
  try {
    window.localStorage?.setItem(`omnimux_apps_tasks_${appId}`, JSON.stringify(tasks))
  } catch (err) {
    console.debug('[omnimux-workflow] writeCachedTasks failed', appId, err)
    return
  }
  if (typeof window.dispatchEvent === 'function' && typeof window.CustomEvent === 'function') {
    window.dispatchEvent(new window.CustomEvent('omnimux-app-tasks-updated', { detail: { appId } }))
  }
}

/**
 * AppTab component for native ui-sidebar-right.
 * @param {object} props
 */
export function AppTab(props) {
  const t = typeof props?.t === 'function' ? props.t : (k) => k
  useEffect(() => {
    injectWorkflowStyles()
  }, [])

  const seed = props?.seed || props?.tab || props
  const navigation = useMemo(() => createProjectNavigation({
    sessions: props?.sessions,
    workspaces: props?.workspaces,
    layout: props?.layout,
    getSessionNavigation: props?.getSessionNavigation,
    getSidebarRight: props?.getSidebarRight,
    getSidebarRightTabs: props?.getSidebarRightTabs,
    t: props?.t,
  }), [props?.sessions, props?.workspaces, props?.layout, props?.getSessionNavigation, props?.getSidebarRight, props?.getSidebarRightTabs, props?.t])
  const tabId = typeof seed?.id === 'string' ? seed.id : ''
  const explicitManifest = seed?.extra?.manifest || props?.extra?.manifest || props?.manifest
  // 标签页 id 里绑定的应用：只有插件自有面板布局才是 `app_<appId>`。
  const tabBoundAppId = appIdFromTabId(seed?.id)
  // 应用身份：宿主原生 surface 会丢掉 seed.id 与 extra，只把 `meta` 转给标签页，
  // 所以 meta.appId 是那条布局下唯一的身份通道。
  const seedAppId = (typeof seed?.meta?.appId === 'string' && seed.meta.appId)
    || (typeof props?.meta?.appId === 'string' && props.meta.appId)
    || tabBoundAppId

  const [appId, setAppId] = useState(seedAppId)
  const switchedViaEventRef = useRef(false)
  const [manifest, setManifest] = useState(() => {
    const isStaleExplicit = Boolean(
      explicitManifest?.appId
      && seedAppId
      && explicitManifest.appId !== seedAppId
      && (Boolean(seed?.meta?.appId) || Boolean(readOpenAppManifest(seedAppId))),
    )
    const matchingExplicit = explicitManifest && !isStaleExplicit ? explicitManifest : null
    return matchingExplicit || readCachedManifest(seedAppId) || readOpenAppManifest(seedAppId)
  })

  // 标签页重挂载（宿主按新导航参数重建记录）时同步应用身份。
  useEffect(() => {
    if (!seedAppId) return
    setAppId((prev) => (prev === seedAppId ? prev : seedAppId))
  }, [seedAppId])

  // 应用标签页打开事件：宿主对同一个 kind 只保留一个标签页，重复打开是
  // 「聚焦已存在 + 刷新导航参数」——记录表在已存在时不会重写 meta，所以
  // 标签页还挂着的时候必须靠这条事件换到被点应用。
  // 自有面板布局里每个应用各自一个标签页，那种布局只认领自己绑定的应用。
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onAppOpen = (e) => {
      const detail = e?.detail
      const nextId = typeof detail?.appId === 'string' ? detail.appId : ''
      if (!nextId) return
      if (detail?.tabId && tabId && detail.tabId !== tabId) return
      if (tabBoundAppId && tabBoundAppId !== nextId) return
      switchedViaEventRef.current = Boolean(explicitManifest?.appId && explicitManifest.appId !== nextId)
      if (detail?.manifest) rememberOpenAppManifest(nextId, detail.manifest)
      setAppId(nextId)
      const next = detail?.manifest || readCachedManifest(nextId) || readOpenAppManifest(nextId)
      if (next) {
        setManifest(next)
        return
      }
      // 缓存未命中时立即清空旧 manifest，避免旧应用的表单挂在新 appId 下。
      setManifest((prev) => (prev && prev.appId === nextId ? prev : null))
    }
    window.addEventListener('omnimux-app-open', onAppOpen)
    return () => {
      window.removeEventListener('omnimux-app-open', onAppOpen)
    }
  }, [tabBoundAppId, tabId, explicitManifest?.appId])

  // 应用身份变化（或显式 manifest 后到）时同步面板内容。
  // 注意：单页复用后宿主 params.extra.manifest 仍可能是首次建页时的旧应用，
  // 已发生切换或 meta.appId / 内存清单指向另一应用时禁止用旧 explicitManifest 回弹。
  useEffect(() => {
    const isStaleExplicit = Boolean(
      explicitManifest?.appId
      && appId
      && explicitManifest.appId !== appId
      && (switchedViaEventRef.current || Boolean(seed?.meta?.appId) || Boolean(readOpenAppManifest(appId))),
    )
    if (explicitManifest && !isStaleExplicit) {
      setManifest((prev) => {
        if (!prev) return explicitManifest
        if (prev === explicitManifest) return prev
        if (prev.appId === explicitManifest.appId && prev.version === explicitManifest.version && prev.updatedAt === explicitManifest.updatedAt) {
          return prev
        }
        return explicitManifest
      })
      return
    }
    if (!appId) return
    const resolved = readCachedManifest(appId) || readOpenAppManifest(appId)
    if (resolved) {
      setManifest((prev) => (
        prev && prev.appId === resolved.appId && prev.version === resolved.version && prev.updatedAt === resolved.updatedAt
          ? prev
          : resolved
      ))
      return
    }
    // 缓存未命中时保留已属于当前 appId 的实时清单，否则清空旧 manifest 走空态。
    setManifest((prev) => (prev && prev.appId === appId ? prev : null))
  }, [explicitManifest, appId, seed?.meta?.appId])

  const sessionId = (typeof props?.scope?.sessionId === 'string' && props.scope.sessionId)
    || (typeof props?.sessionId === 'string' && props.sessionId)
    || (typeof seed?.scope?.sessionId === 'string' && seed.scope.sessionId)
    || undefined
  // 把 chip 标题改成应用名：宿主记录表首次铸造时不通知订阅者，不主动改名的话
  // 标签页会一直停在描述符兜底名「AI 应用」（宿主文档化的自改名路径就是 updateTab）。
  const manifestName = manifest?.metadata?.name
  useEffect(() => {
    if (!tabId || !manifestName) return
    const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (!wb || typeof wb.updateTab !== 'function') return
    wb.updateTab(tabId, { title: manifestName, meta: { appId } }, sessionId)
  }, [tabId, appId, manifestName, sessionId])

  // 登记「哪个标签页正开着哪个应用」：宿主给的标签页 id 只有这里读得到，
  // 删除应用时按它关闭。卸载时**不**注销——删除操作发生时应用标签页通常正在
  // 后台（库页在前台），注销会让关闭动作丢掉目标。
  useEffect(() => {
    if (!tabId) return
    registerOpenAppTab(tabId, appId)
  }, [tabId, appId])

  // Form schema and default values
  const properties = useMemo(() => manifest?.formSchema?.properties || EMPTY_PROPS, [manifest?.formSchema?.properties])
  const requiredList = useMemo(() => manifest?.formSchema?.required || EMPTY_REQUIRED, [manifest?.formSchema?.required])

  const initialFormValues = useMemo(() => {
    const vals = {}
    for (const [key, prop] of Object.entries(properties)) {
      const widget = resolveWidget(key, prop, manifest?.fieldMappings?.[key])
      if (manifest?.demoSnapshot?.[key] !== undefined) {
        vals[key] = manifest.demoSnapshot[key]
      } else if (prop.default !== undefined) {
        if (prop.type === 'array' && widget !== 'multi-tags' && Array.isArray(prop.default)) {
          vals[key] = prop.default[0] ?? ''
        } else {
          vals[key] = prop.default
        }
      } else if (manifest?.fieldMappings?.[key]?.defaultValue !== undefined) {
        vals[key] = manifest.fieldMappings[key].defaultValue
      } else if (prop.type === 'boolean') {
        vals[key] = false
      } else if (prop.type === 'number' || prop.type === 'integer') {
        vals[key] = prop.minimum ?? 0
      } else if (prop.type === 'array') {
        vals[key] = widget === 'multi-tags' ? (Array.isArray(prop.default) ? prop.default : []) : ''
      } else {
        vals[key] = ''
      }
    }
    return vals
  }, [properties, manifest?.demoSnapshot, manifest?.fieldMappings])

  const [formValues, setFormValues] = useState(initialFormValues)
  const [errors, setErrors] = useState({})
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [activeRightTab, setActiveRightTab] = useState('tasks')
  const [tasks, setTasks] = useState(() => readCachedTasks(manifest?.appId))
  const [openDropdownKey, setOpenDropdownKey] = useState(null)
  const [selectedModel, setSelectedModel] = useState('')
  const [modelCatalog, setModelCatalog] = useState(null)
  const [catalogStatus, setCatalogStatus] = useState('loading')
  const catalogAliveRef = useRef(true)
  const catalogSeqRef = useRef(0)

  const loadCatalog = useCallback(async () => {
    const reqSeq = ++catalogSeqRef.current
    const isLatest = () => catalogAliveRef.current && reqSeq === catalogSeqRef.current
    setCatalogStatus('loading')
    try {
      const resp = await fetch('/omnimux/model-catalog')
      if (!resp.ok) {
        if (isLatest()) {
          setCatalogStatus('error')
        }
        return
      }
      const data = await resp.json()
      if (isLatest()) {
        if (data && typeof data === 'object') {
          setModelCatalog(data)
          setCatalogStatus('ready')
        } else {
          setCatalogStatus('error')
        }
      }
    } catch {
      if (isLatest()) {
        setCatalogStatus('error')
      }
    }
  }, [])

  useEffect(() => {
    catalogAliveRef.current = true
    void loadCatalog()
    const onCatalogUpdated = () => { void loadCatalog() }
    window.addEventListener?.('omnimux:model-catalog-updated', onCatalogUpdated)
    return () => {
      catalogAliveRef.current = false
      window.removeEventListener?.('omnimux:model-catalog-updated', onCatalogUpdated)
    }
  }, [loadCatalog])

  const currentCategory =
    manifest?.metadata?.category === 'image' || manifest?.category === 'image' ? 'image' : 'video'
  const availableModels = useMemo(() => {
    const nodes = manifest?.workflowBinding?.snapshot?.nodes || []
    const primary = nodes.find(node => {
      if (isSlotOrImportNode(node)) return false
      const data = node.data || {}
      return data.tool === `omnimux_${currentCategory}_submit` || data.materialType === currentCategory || data.type === currentCategory || node.type === currentCategory
    })
    const primaryModel = primary?.data?.model || primary?.data?.params?.model
    const primaryRouting = primary?.data?.params?.routing
    const routingByModel = primaryModel && primaryRouting ? { [primaryModel]: primaryRouting } : {}
    return normalizeCatalogModels(modelCatalog, currentCategory, routingByModel)
  }, [modelCatalog, currentCategory, manifest?.workflowBinding?.snapshot])

  const defaultNodeModelId = useMemo(() => {
    return resolveDefaultNodeModelId(manifest, modelCatalog)
  }, [manifest, modelCatalog])

  const defaultModelObj = useMemo(() => {
    if (!defaultNodeModelId) return null
    return resolveKnownModelSpec(defaultNodeModelId, availableModels)
  }, [defaultNodeModelId, availableModels])

  const selectedModelObj = useMemo(() => {
    return selectedModel ? resolveKnownModelSpec(selectedModel, availableModels) : null
  }, [selectedModel, availableModels])

  const activeModelObj = useMemo(() => {
    if (selectedModel) {
      return selectedModelObj
    }
    if (defaultNodeModelId) {
      return defaultModelObj
    }
    return availableModels[0] || null
  }, [selectedModel, selectedModelObj, defaultNodeModelId, defaultModelObj, availableModels])

  /**
   * 「生成模型」选择器显示门禁：仅当工作流快照证明存在「绑定生成模型的生成节点」时才渲染。
   * 提取 / 拆解 / 分镜 / 纯文本编辑类应用没有任何生成节点，选择器必须整体不出现，
   * 否则会列出与其能力无关的视频模型列表（例如「提取视频」应用显示 Seedance 2.0）。
   * 内置应用无内嵌快照时保持既有行为（证据不足不隐藏），判定真源见 `shouldShowModelSelector`。
   */
  const showModelSelector = useMemo(() => shouldShowModelSelector(manifest), [manifest])
  const hasVerifiedCatalog = modelCatalog !== null
  const isSelectedModelUnavailable = Boolean(
    showModelSelector && hasVerifiedCatalog && selectedModel && !selectedModelObj,
  )
  const isPresetModelUnavailable = Boolean(
    showModelSelector && hasVerifiedCatalog && defaultNodeModelId && !defaultModelObj,
  )
  const isActiveModelUnavailable = Boolean(
    isSelectedModelUnavailable || (!selectedModel && isPresetModelUnavailable),
  )

  const defaultModelName = useMemo(() => {
    // 若 manifest 显式声明了默认节点模型，则仅在当前目录命中该模型时展示预设推荐项，
    // 绝不把目录首项伪装成该工程的「工程预设推荐模型」。
    if (defaultNodeModelId) {
      return defaultModelObj?.name || ''
    }
    return availableModels[0]?.name || ''
  }, [defaultNodeModelId, defaultModelObj, availableModels])
  const [linkDrafts, setLinkDrafts] = useState({})
  const [promptModal, setPromptModal] = useState(null)
  const [productPickerModal, setProductPickerModal] = useState(null)
  const [customProducts, setCustomProducts] = useState(DEFAULT_PRODUCTS)
  const fileInputRef = useRef(null)
  const uploadTargetKeyRef = useRef(null)
  const loadedAppIdRef = useRef(null)
  const isMountedRef = useRef(true)
  const currentAppIdRef = useRef(manifest?.appId || appId || '')
  currentAppIdRef.current = manifest?.appId || appId || ''
  const latestDraftStateRef = useRef({ formValues, linkDrafts, selectedModel })
  latestDraftStateRef.current = { formValues, linkDrafts, selectedModel }
  const createdObjectUrlsRef = useRef(new Map())

  // 安全释放指定字段曾创建的 Object URL（杜绝内存累积泄露，H-01）
  const revokeCreatedUrl = useCallback((key) => {
    if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return
    const existing = createdObjectUrlsRef.current.get(key)
    if (existing) {
      try {
        URL.revokeObjectURL(existing)
      } catch {
        // ignore
      }
      createdObjectUrlsRef.current.delete(key)
    }
  }, [])

  // 组件卸载时释放所有未释放的 Object URL（H-01）并保存标量草稿
  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      if (loadedAppIdRef.current) {
        saveAppFormDraft(tabId, loadedAppIdRef.current, latestDraftStateRef.current)
      }
      if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return
      for (const url of createdObjectUrlsRef.current.values()) {
        try {
          URL.revokeObjectURL(url)
        } catch {
          // ignore
        }
      }
      createdObjectUrlsRef.current.clear()
    }
  }, [tabId])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const handleWindowClick = (e) => {
      if (openDropdownKey && !e.target.closest?.('.omx-apptab-select-single')) {
        setOpenDropdownKey(null)
      }
    }
    window.addEventListener('click', handleWindowClick)
    return () => window.removeEventListener('click', handleWindowClick)
  }, [openDropdownKey])

  // Update tasks and formValues when manifest changes
  useEffect(() => {
    if (manifest?.appId && loadedAppIdRef.current !== manifest.appId) {
      const prevAppId = loadedAppIdRef.current
      if (prevAppId) {
        saveAppFormDraft(tabId, prevAppId, latestDraftStateRef.current)
      }
      loadedAppIdRef.current = manifest.appId
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        for (const url of createdObjectUrlsRef.current.values()) {
          try {
            URL.revokeObjectURL(url)
          } catch (err) {
            console.debug('[omnimux-workflow] revokeObjectURL failed on app switch', err)
          }
        }
        createdObjectUrlsRef.current.clear()
      }
      setTasks(readCachedTasks(manifest.appId))
      const savedDraft = readAppFormDraft(tabId, manifest.appId)
      const mergedValues = { ...initialFormValues }
      if (savedDraft?.formValues) {
        for (const [key, val] of Object.entries(savedDraft.formValues)) {
          if (Object.hasOwn(properties, key)) mergedValues[key] = val
        }
      }
      setFormValues(mergedValues)
      setErrors({})
      setLinkDrafts(savedDraft?.linkDrafts ? { ...savedDraft.linkDrafts } : {})
      setOpenDropdownKey(null)
      setPromptModal(null)
      setSelectedModel(savedDraft?.selectedModel || '')
      setIsSubmitting(false)
    }
  }, [tabId, manifest?.appId, initialFormValues, properties])

  useEffect(() => {
    if (typeof window === 'undefined' || !manifest?.appId) return undefined
    const targetId = manifest.appId
    const onTasksUpdated = (event) => {
      if (event?.detail?.appId === targetId) {
        setTasks(readCachedTasks(targetId))
      }
    }
    window.addEventListener('omnimux-app-tasks-updated', onTasksUpdated)
    return () => { window.removeEventListener('omnimux-app-tasks-updated', onTasksUpdated) }
  }, [manifest?.appId])

  // 监听模型切换，若已选参数不被新模型支持，自动自愈收敛为新模型合法值 (Issue #2631, #2642)
  // 注意：依赖项不包含 formValues，避免用户在时长/数值输入框连续输入多位数时被强制 clamp 打断
  useEffect(() => {
    // 仅当用户显式选择了且在当前目录真实存在的模型时，才触发强制参数自愈收敛；已下线或默认智能推荐状态下尊重原生默认参数
    if (!selectedModelObj) return

    setFormValues((prev) => {
      let next = prev
      for (const [key, prop] of Object.entries(properties)) {
        const mapping = manifest?.fieldMappings?.[key]

        // 1. 比例自愈校验
        if (isAspectRatioField(key, prop, mapping)) {
          const modelRatios = resolveModelAspectRatios(selectedModelObj, null)
          if (modelRatios && modelRatios.length > 0) {
            const validRatioValues = modelRatios.map((r) => String(r.value))
            const currentVal = next[key]
            if (currentVal && !validRatioValues.includes(String(currentVal))) {
              const fallbackVal =
                selectedModelObj.parameters?.aspectRatio?.defaultValue ||
                selectedModelObj.parameters?.aspectRatio?.default ||
                validRatioValues[0]
              if (fallbackVal) {
                if (next === prev) next = { ...prev }
                next[key] = String(fallbackVal)
              }
            }
          }
        }
        // 2. 时长自愈校验
        else if (isDurationField(key, prop, mapping)) {
          const currentVal = next[key]
          if (currentVal !== undefined && currentVal !== null && currentVal !== '') {
            const sanitized = sanitizeModelDuration(selectedModelObj, currentVal)
            if (sanitized !== undefined && sanitized !== currentVal) {
              if (next === prev) next = { ...prev }
              next[key] = sanitized
            }
          }
        }
        // 3. 分辨率自愈校验
        else if (isResolutionField(key, prop, mapping)) {
          // Default-line restrictions project options, never rewrite a saved request.
          if (selectedModelObj.defaultParameterConstraints?.resolution) continue
          const currentVal = next[key]
          if (currentVal !== undefined && currentVal !== null && currentVal !== '') {
            const sanitized = sanitizeModelResolution(selectedModelObj, currentVal)
            if (sanitized !== undefined && sanitized !== currentVal) {
              if (next === prev) next = { ...prev }
              next[key] = sanitized
            }
          }
        }
      }
      return next
    })
  }, [selectedModelObj, properties, manifest])

  const handleFieldChange = useCallback((key, val) => {
    setFormValues((prev) => ({ ...prev, [key]: val }))
    setErrors((prev) => {
      if (!prev[key]) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }, [])

  const handleClearPicked = useCallback((key) => {
    revokeCreatedUrl(key)
    handleFieldChange(key, '')
  }, [handleFieldChange, revokeCreatedUrl])

  // 统一的本地文件上传处理，供点击上传与拖拽上传复用（H-01 & M-03）
  const handleDirectUploadFile = useCallback((key, file) => {
    if (!file || !key) return
    revokeCreatedUrl(key)
    let objectUrl = ''
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      try {
        objectUrl = URL.createObjectURL(file)
        createdObjectUrlsRef.current.set(key, objectUrl)
      } catch {
        objectUrl = ''
      }
    }
    const picked = {
      name: file.name,
      sub: `${Math.max(1, Math.round(file.size / 1024))} KB / 本地上传`,
      url: objectUrl || file.name,
      source: 'upload',
      type: file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : 'image',
    }
    handleFieldChange(key, JSON.stringify(picked))
  }, [handleFieldChange, revokeCreatedUrl])

  const handleOpenUpload = useCallback((key) => {
    uploadTargetKeyRef.current = key
    fileInputRef.current?.click()
  }, [])

  const handleFileChange = useCallback((e) => {
    const file = e.target.files?.[0]
    const key = uploadTargetKeyRef.current
    e.target.value = ''
    if (file && key) {
      handleDirectUploadFile(key, file)
    }
  }, [handleDirectUploadFile])

  // 接收 explicitVal 参数，先计算最新 nextDrafts 后分别更新，保持状态更新纯度（M-04）
  const handleCommitLink = useCallback((key, explicitVal) => {
    const draft = (typeof explicitVal === 'string' ? explicitVal : linkDrafts[key] || '').trim()
    const nextDrafts = { ...linkDrafts, [key]: '' }
    setLinkDrafts(nextDrafts)
    if (draft) {
      handleFieldChange(key, draft)
    }
  }, [handleFieldChange, linkDrafts])

  // 轻量模态输入框提交，包含安全白名单校验（M-05 & H-02）
  const handlePromptModalSubmit = useCallback(() => {
    if (!promptModal) return
    const { key, value } = promptModal
    const trimmed = (value || '').trim()
    if (!trimmed) {
      setPromptModal(null)
      return
    }
    const safeUrl = sanitizePreviewUrl(trimmed)
    if (!safeUrl) {
      setPromptModal((prev) => ({ ...prev, error: '链接协议不支持，仅放行 http(s):// 或本地素材路径' }))
      return
    }
    handleFieldChange(key, safeUrl)
    setPromptModal(null)
  }, [promptModal, handleFieldChange])

  // 打开商品库选择弹窗，支持异步获取用户建档商品及默认商品库展示
  const handleOpenProductPicker = useCallback((key) => {
    setProductPickerModal({
      key,
      title: '从商品库选择商品',
      search: '',
    })
    if (typeof fetch === 'function') {
      fetch('/omnimux/products/collection')
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          const list = Array.isArray(data?.products) ? data.products : []
          if (list.length > 0) {
            const mapped = list.map((p, idx) => ({
              id: p.id || `prod-remote-${idx}`,
              name: p.name || p.title || '未命名商品',
              sub: p.sub || (p.sku || p.price ? `规格: ${p.sku || p.price}` : '商品库'),
              url: p.link || p.url || '',
              preview: p.preview || p.image || p.url || '',
            }))
            setCustomProducts(mapped)
          }
        })
        .catch((err) => {
          console.warn('[omnimux-workflow] 获取商品列表失败:', err?.message)
        })
    }
  }, [])

  // 从商品库选择已有商品并直接回填（先释放原有临时 Object URL）
  const handleSelectProduct = useCallback((item) => {
    if (!productPickerModal) return
    const { key } = productPickerModal
    revokeCreatedUrl(key)
    const picked = {
      name: item.name,
      sub: item.sub || '商品库',
      url: item.url || item.preview,
      preview: item.preview || item.url,
      source: 'product',
    }
    handleFieldChange(key, JSON.stringify(picked))
    setProductPickerModal(null)
  }, [productPickerModal, handleFieldChange, revokeCreatedUrl])

  // 商品库弹窗输入外部链接提交（增加协议安全清洗与释放原有 Object URL）
  const handleProductModalSubmitLink = useCallback(() => {
    if (!productPickerModal) return
    const { key, search } = productPickerModal
    const trimmed = (search || '').trim()
    if (!trimmed) {
      setProductPickerModal(null)
      return
    }
    const safeUrl = sanitizePreviewUrl(trimmed)
    if (!safeUrl) {
      setProductPickerModal((prev) => ({ ...prev, error: '链接协议不支持，仅放行 http(s):// 或本地素材路径' }))
      return
    }
    revokeCreatedUrl(key)
    handleCommitLink(key, safeUrl)
    setProductPickerModal(null)
  }, [productPickerModal, handleCommitLink, revokeCreatedUrl])

  // Execute generation
  const handleGenerate = useCallback(async (e) => {
    if (e) e.preventDefault()
    if (isSubmitting || !manifest) return

    // Validate required fields
    const newErrors = {}
    for (const reqKey of requiredList) {
      const val = formValues[reqKey]
      if (val === undefined || val === null || val === '' || (Array.isArray(val) && val.length === 0)) {
        newErrors[reqKey] = '此项为必填项'
      }
    }
    for (const [key, prop] of Object.entries(properties)) {
      const mapping = manifest?.fieldMappings?.[key]
      const value = formValues[key]
      if (value === undefined || value === null || value === '') continue
      if (isResolutionField(key, prop, mapping)) {
        const options = resolveModelResolutions(activeModelObj, null)
        if (options.length > 0 && !options.some((option) => String(option.value).toLowerCase() === String(value).toLowerCase())) {
          newErrors[key] = `当前默认线路不支持 ${value}，请选择 ${options.map((option) => option.value).join('、')}`
        }
      } else if (key === 'n' || /^(data\.)?params\.n$/.test(mapping?.targetPath || mapping?.targetField || '')) {
        const options = activeModelObj?.parameters?.n?.options
        if (Array.isArray(options) && options.length > 0 && !options.some((option) => Number(option?.value ?? option) === Number(value))) {
          newErrors[key] = '当前默认线路不支持此图片数量'
        }
      }
    }
    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors)
      return
    }

    const effectiveSelectedModelId = selectedModelObj?.id || ''
    if (
      showModelSelector
      && ((selectedModel && !selectedModelObj) || (!selectedModel && isPresetModelUnavailable))
    ) {
      setErrors((prev) => ({
        ...prev,
        __model__: '所选模型当前不可用，请重试加载目录或重选模型',
      }))
      return
    }
    const effectiveFormValues = { ...formValues }
    for (const [key, prop] of Object.entries(properties)) {
      const mapping = manifest?.fieldMappings?.[key]
      const rawVal = effectiveFormValues[key]
      if (rawVal === undefined || rawVal === null || rawVal === '') continue
      if (effectiveSelectedModelId && isDurationField(key, prop, mapping) && activeModelObj) {
        const sanitized = sanitizeModelDuration(activeModelObj, rawVal)
        if (sanitized !== undefined && sanitized !== rawVal) {
          effectiveFormValues[key] = sanitized
        }
      } else if ((prop.type === 'number' || prop.type === 'integer') && typeof rawVal === 'number' && !Number.isNaN(rawVal)) {
        let clamped = rawVal
        if (typeof prop.minimum === 'number' && clamped < prop.minimum) clamped = prop.minimum
        if (typeof prop.maximum === 'number' && clamped > prop.maximum) clamped = prop.maximum
        if (clamped !== rawVal) {
          effectiveFormValues[key] = clamped
        }
      }
    }
    if (effectiveSelectedModelId) {
      effectiveFormValues.__model__ = effectiveSelectedModelId
    }

    const targetAppId = manifest.appId
    setIsSubmitting(true)
    const taskId = `task_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
    const now = new Date().toISOString()
    const newTask = {
      taskId,
      appId: targetAppId,
      status: 'running',
      createdAt: now,
      updatedAt: now,
      inputs: effectiveFormValues,
    }

    const updatedTasks = [newTask, ...readCachedTasks(targetAppId)]
    writeCachedTasks(targetAppId, updatedTasks)
    if (isMountedRef.current && currentAppIdRef.current === targetAppId) {
      setTasks(updatedTasks)
      setActiveRightTab('tasks')
    }

    const markTaskTerminal = (tId, status, extra = {}) => {
      patchTaskRecordForApp({
        targetAppId,
        currentAppId: currentAppIdRef.current,
        isMounted: isMountedRef.current,
        taskId: tId,
        patch: {
          status,
          updatedAt: new Date().toISOString(),
          ...extra,
        },
        setVisibleTasks: setTasks,
      })
    }

    try {
      let executionId = ''
      let artifacts = []
      let mediaUrl = ''
      let executionWorkspaceId = String(manifest?.workflowBinding?.workspaceId || '')

      const win = typeof window !== 'undefined' ? window : null
      if (win && typeof win.__OMNIMUX_APPS_EXECUTE__ === 'function') {
        const res = await win.__OMNIMUX_APPS_EXECUTE__(manifest, effectiveFormValues)
        executionId = res.executionId || res.jobId || ''
        if (res.artifacts) artifacts = res.artifacts
        if (res.mediaUrl) mediaUrl = res.mediaUrl
      } else {
        // Workflow host app-execution fallback (omnimux-apps bridge absent).
        const response = await fetch('/omnimux-workflow/api/apps/executions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            version: manifest.version,
            inputs: effectiveFormValues,
            manifest: compactManifestForExecution(manifest),
          }),
        }).catch(() => null)

        if (!response || !response.ok) {
          const errData = await response?.json?.().catch(() => ({}))
          throw new Error(errData?.message || `生成任务启动失败 (HTTP ${response?.status || '503'})`)
        }

        const data = await response.json().catch(() => ({}))
        executionId = data.executionId || data.jobId || ''
        if (data.workspaceId) executionWorkspaceId = data.workspaceId
        if (data.artifacts) artifacts = data.artifacts
        if (data.mediaUrl) mediaUrl = data.mediaUrl
      }

      if (executionId) {
        patchTaskRecordForApp({
          targetAppId,
          currentAppId: currentAppIdRef.current,
          isMounted: isMountedRef.current,
          taskId,
          patch: { executionId },
          setVisibleTasks: setTasks,
        })
      }

      const instantMediaUrl = mediaUrl || (Array.isArray(artifacts) && artifacts[0]?.url)
      if (instantMediaUrl) {
        markTaskTerminal(taskId, 'completed', {
          outputs: { mediaUrl: instantMediaUrl, artifacts },
        })
        return
      }

      if (executionId) {
        const pollInterval = 1000
        const maxAttempts = 120
        let attempts = 0

        const pollStatus = async () => {
          attempts++
          try {
            let statusResult = null
            if (win && typeof win.__OMNIMUX_APPS_POLL__ === 'function') {
              statusResult = await win.__OMNIMUX_APPS_POLL__(executionId)
            } else {
              const res = await fetch(
                `/omnimux-workflow/api/workspaces/${encodeURIComponent(executionWorkspaceId)}/executions/${encodeURIComponent(executionId)}`,
              ).catch(() => null)
              if (res && res.ok) {
                statusResult = await res.json().catch(() => null)
                if (statusResult?.execution) statusResult = statusResult.execution
              }
            }

            if (!statusResult) {
              if (attempts < maxAttempts) {
                setTimeout(pollStatus, pollInterval)
              } else {
                markTaskTerminal(taskId, 'failed', { error: '轮询对账超时' })
              }
              return
            }

            const currentStatus = String(statusResult.status || '').toUpperCase()
            if (currentStatus === 'COMPLETED') {
              const declaredOutput = manifest?.publishPlan?.outputs?.[0]
              const nodeOutput = declaredOutput ? statusResult.nodeOutputs?.[declaredOutput.nodeId] : null
              const nodeAsset = Array.isArray(nodeOutput?.mediaAssets) ? nodeOutput.mediaAssets[0] : null
              const finalMediaUrl =
                nodeAsset?.url ||
                statusResult.mediaUrl ||
                statusResult.artifacts?.[0]?.url ||
                statusResult.outputs?.mediaUrl ||
                ''
              markTaskTerminal(taskId, 'completed', {
                outputs: {
                  mediaUrl: finalMediaUrl,
                  artifacts: statusResult.artifacts || [],
                },
              })
            } else if (
              currentStatus === 'FAILED' ||
              currentStatus === 'ERROR' ||
              currentStatus === 'CANCELED' ||
              currentStatus === 'CANCELLED'
            ) {
              markTaskTerminal(taskId, 'failed', {
                error: statusResult.error || '任务执行中断或失败',
              })
            } else {
              if (attempts < maxAttempts) {
                setTimeout(pollStatus, pollInterval)
              } else {
                markTaskTerminal(taskId, 'failed', { error: '任务执行超时，请稍后刷新查看' })
              }
            }
          } catch (pollErr) {
            if (attempts < maxAttempts) {
              setTimeout(pollStatus, pollInterval)
            } else {
              markTaskTerminal(taskId, 'failed', { error: '网络轮询异常中断' })
            }
          }
        }

        setTimeout(pollStatus, 500)
      } else {
        markTaskTerminal(taskId, 'failed', { error: '未返回有效的任务执行标识' })
      }
    } catch (err) {
      markTaskTerminal(taskId, 'failed', {
        error: err?.message || '生成失败，请重试',
      })
    } finally {
      if (isMountedRef.current && currentAppIdRef.current === targetAppId) {
        setIsSubmitting(false)
      }
    }
  }, [isSubmitting, manifest, requiredList, formValues, selectedModel, selectedModelObj, isPresetModelUnavailable, showModelSelector, properties, activeModelObj])

  // Apply demo snapshot
  const handleApplyDemo = useCallback((snapshot) => {
    if (!snapshot) return
    setFormValues((prev) => ({ ...prev, ...snapshot }))
    setErrors({})
  }, [])

  const [isEditing, setIsEditing] = useState(false)
  const [editNotice, setEditNotice] = useState(null)
  const noticeTimerRef = useRef(null)
  const showTemporaryNotice = useCallback((notice, delay = 3500) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    setEditNotice(notice)
    noticeTimerRef.current = setTimeout(() => {
      setEditNotice(null)
      noticeTimerRef.current = null
    }, delay)
  }, [])

  useEffect(() => () => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
  }, [])

  const [forkDialogOpen, setForkDialogOpen] = useState(false)
  const [forkContext, setForkContext] = useState({ hostProject: null, initialPath: '' })
  const [forkBusy, setForkBusy] = useState(false)
  const [forkError, setForkError] = useState('')

  const [showRestoreConfirm, setShowRestoreConfirm] = useState(false)
  const [isRestoring, setIsRestoring] = useState(false)
  const isOverridden = Boolean(manifest?.isUserOverridden || manifest?.metadata?.isUserOverridden)

  // 恢复官方初始出厂配置
  const handleRestoreDefault = useCallback(async () => {
    if (!manifest?.appId || isRestoring) return
    setIsRestoring(true)
    try {
      const res = restoreBuiltinAppDefault(manifest.appId)
      if (res.ok) {
        showTemporaryNotice({ type: 'success', text: '已恢复官方初始配置' })
        setShowRestoreConfirm(false)
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('omnimux-app-tabs-changed'))
        }
        setManifest((prev) => {
          if (!prev) return prev
          const next = { ...prev }
          delete next.isUserOverridden
          if (next.metadata) {
            const nextMeta = { ...next.metadata }
            delete nextMeta.isUserOverridden
            next.metadata = nextMeta
          }
          return next
        })
      } else {
        showTemporaryNotice({ type: 'error', text: '恢复默认失败，请重试' })
      }
    } catch (err) {
      showTemporaryNotice({ type: 'error', text: err?.message || '操作失败' })
    } finally {
      setIsRestoring(false)
    }
  }, [manifest, isRestoring, showTemporaryNotice])

  // 点击「编辑应用」：根据应用归属自适应分诊
  // 同一个用户的应用直接打开所属项目画布定位工作流组；不同用户/官方预设应用则弹出「创建副本」确认窗
  const handleEditApp = useCallback(async () => {
    if (!manifest || isEditing) return
    setIsEditing(true)
    setEditNotice({ type: 'info', text: '正在检查应用源工程...' })

    try {
      const projectsRes = await listProjects().catch(() => ({ ok: false }))
      const projects = (projectsRes.ok && Array.isArray(projectsRes.body?.projects))
        ? projectsRes.body.projects
        : []

      const isOwner = isAppOwnedByUser(manifest, projects)

      if (isOwner) {
        // 1. 同一个用户的应用：走项目导航到项目所属工作区与创作页画布
        const target = resolveAppEditTarget(toPublishedAppEntry(manifest) || {
          projectId: manifest.workflowBinding?.projectId,
          workspaceId: manifest.workflowBinding?.workspaceId,
          groupId: manifest.workflowBinding?.sourceGroupId,
        })
        const project = resolveOwningProject(projects, target)
        const targetPage = (project?.pages ?? []).find((page) => page?.canvasWorkspaceId === target.workspaceId)
          || (project?.pages ?? []).find((page) => page?.id === project?.activePageId)
          || (project?.pages ?? [])[0]
        if (!project) {
          showTemporaryNotice({ type: 'error', text: '找不到应用所属项目，请到项目库打开。' })
          return
        }
        const opened = await navigation.openProject(project, {
          pageId: targetPage?.id,
          focusGroupId: target.groupId,
        })
        if (opened.ok) {
          showTemporaryNotice({ type: 'success', text: '已进入应用源画布，可直接编辑与调试。' })
        } else {
          showTemporaryNotice({ type: 'error', text: '打开画布失败，请重试。' })
        }
      } else {
        // 2. 官方预设应用或未在当前工作区拥有的应用：唤起创建副本弹窗让用户自由选择
        const sessions = props?.ctx?.sessions
        let hostProject = null
        let initialPath = ''
        try {
          const snap = sessions?.list?.getSnapshot?.()
          const currentId = snap?.current
          const row = currentId ? snap?.byId?.[currentId] : null
          const workspaceDir = typeof row?.cwd === 'string' ? row.cwd : ''
          if (workspaceDir) {
            const bound = await findProjectByRoot(workspaceDir).catch(() => null)
            if (bound?.ok) {
              hostProject = bound.body?.project || null
              initialPath = workspaceDir
            }
          }
        } catch {
          hostProject = null
        }

        setForkContext({ hostProject, initialPath })
        setForkError('')
        setForkDialogOpen(true)
        setEditNotice(null)
      }
    } catch (err) {
      showTemporaryNotice({ type: 'error', text: friendlyForkError(err?.message, '操作失败，请重试。') })
    } finally {
      setIsEditing(false)
    }
  }, [manifest, isEditing, props?.ctx, showTemporaryNotice, navigation])

  // 处理弹窗提交创建副本
  const handleForkSubmit = useCallback(async ({ mode, title, projectRoot }) => {
    setForkBusy(true)
    setForkError('')
    try {
      const hostProject = mode === 'page' ? forkContext.hostProject : null
      const { project, workspaceId, groupId } = await createProjectForkFromManifest(manifest, {
        hostProject,
        projectTitle: title,
        pageTitle: title,
        projectRoot,
      })

      // 副本已落库：走项目导航切到所属工作区与创作页画布
      const targetPage = (project?.pages ?? []).find((page) => page?.canvasWorkspaceId === workspaceId)
        || (project?.pages ?? []).find((page) => page?.id === project?.activePageId)
        || (project?.pages ?? [])[0]
      const opened = await navigation.openProject(project, {
        pageId: targetPage?.id,
        focusGroupId: groupId,
      })
      setForkDialogOpen(false)
      if (opened.ok) {
        showTemporaryNotice({
          type: 'success',
          text: hostProject?.id
            ? `已在当前项目新建创作页「${title}」。`
            : `已为你创建「${title}」工程副本，编辑后可随时重新打包发布。`,
        })
      } else {
        showTemporaryNotice({ type: 'error', text: '副本已创建，打开画布失败，请在项目库查看。' })
      }
    } catch (err) {
      setForkError(friendlyForkError(err?.message, '创建副本失败，请重试。'))
    } finally {
      setForkBusy(false)
    }
  }, [manifest, forkContext, props?.ctx, showTemporaryNotice, navigation])

  if (!manifest) {
    return (
      <div className="omx-apptab-empty">
        <div className="omx-apptab-empty-icon">
          <IconRocket size={36} />
        </div>
        <div className="omx-apptab-empty-title">
          {(props?.t?.('projects.appEmptyLoaded') && props.t('projects.appEmptyLoaded') !== 'projects.appEmptyLoaded') ? props.t('projects.appEmptyLoaded') : '暂无已加载的 AI 应用'}
        </div>
        <div>{(props?.t?.('projects.appEmptyLoadedHint') && props.t('projects.appEmptyLoadedHint') !== 'projects.appEmptyLoadedHint') ? props.t('projects.appEmptyLoadedHint') : '请先在创作画布中点击「发布为 AI 应用」，或通过应用中心打开。'}</div>
      </div>
    )
  }

  const categoryLabel = {
    video: (props?.t?.('projects.appCategoryVideo') && props.t('projects.appCategoryVideo') !== 'projects.appCategoryVideo') ? props.t('projects.appCategoryVideo') : '视频应用',
    image: (props?.t?.('projects.appCategoryImage') && props.t('projects.appCategoryImage') !== 'projects.appCategoryImage') ? props.t('projects.appCategoryImage') : '图片应用',
    audio: (props?.t?.('projects.appCategoryAudio') && props.t('projects.appCategoryAudio') !== 'projects.appCategoryAudio') ? props.t('projects.appCategoryAudio') : '音频应用',
  }[manifest.metadata?.category] || ((props?.t?.('projects.appCategoryUnknown') && props.t('projects.appCategoryUnknown') !== 'projects.appCategoryUnknown') ? props.t('projects.appCategoryUnknown') : 'AI 应用')

  return (
    <div className="omx-apptab-root">
      {/* 顶部应用信息 Header */}
      <div className="omx-apptab-header">
        <div className="omx-apptab-header-left">
          <div className="omx-apptab-title">
            {manifest.metadata?.name || ((props?.t?.('projects.appCategoryUnknown') && props.t('projects.appCategoryUnknown') !== 'projects.appCategoryUnknown') ? props.t('projects.appCategoryUnknown') : 'AI 应用')}
          </div>
          <span className="omx-apptab-badge">
            {categoryLabel}
          </span>
          <span className="omx-apptab-version">
            v{manifest.version || '1.0.0'}
          </span>
          {manifest.metadata?.description && (
            <div className="omx-apptab-desc" title={manifest.metadata.description}>
              {manifest.metadata.description}
            </div>
          )}
        </div>
        <div className="omx-apptab-header-right">
          {editNotice && (
            <span className={`omx-apptab-notice omx-apptab-notice--${editNotice.type}`}>
              {editNotice.text}
            </span>
          )}
          {isOverridden && (
            <button // exempt-ui01 ai-app-ui-spec 顶栏恢复默认按钮
              type="button"
              className="omx-apptab-restore-btn"
              onClick={() => setShowRestoreConfirm(true)}
              disabled={isRestoring || isEditing}
              title="恢复为官方初始配置"
            >
              <span>{isRestoring ? '恢复中...' : '恢复默认'}</span>
            </button>
          )}
          <button // exempt-ui01 ai-app-ui-spec 右上角编辑应用按钮
            type="button"
            className="omx-apptab-edit-btn"
            onClick={handleEditApp}
            disabled={isEditing}
            title="编辑应用画布与工作流"
          >
            <svg
              className="omx-apptab-edit-icon"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
            </svg>
            <span>{isEditing ? '处理中...' : '编辑应用'}</span>
          </button>
        </div>
      </div>

      {/* 工作台核心双栏分区卡片 */}
      <div className="omx-apptab-body">
        {/* 左侧动态表单面板：规范外宽 448px，左右内边距各 24px，内可用宽 398px */}
        <div className="omx-apptab-form-panel">
          <form className="omx-apptab-form" onSubmit={handleGenerate} noValidate>
            <div className="omx-apptab-form-fields">
              {/* 生成模型选择器：仅当工作流快照含「绑定生成模型的生成节点」时渲染 */}
              {showModelSelector && (
              <div className={`omx-apptab-field-group ${openDropdownKey === '__model_selector__' ? 'is-dropdown-open' : ''}`}>
                <div className="omx-apptab-label-row">
                  <label className="omx-apptab-label">生成模型</label>
                  <span className="omx-apptab-hint">选择生成底座模型，智能推荐为当前场景最优模型</span>
                </div>
                <div className={`omx-apptab-select-single ${openDropdownKey === '__model_selector__' ? 'is-open' : ''}`}>
                  <div
                    className={`omx-apptab-select-trigger ${openDropdownKey === '__model_selector__' ? 'is-open' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      setOpenDropdownKey(openDropdownKey === '__model_selector__' ? null : '__model_selector__')
                    }}
                  >
                    <span>
                      {selectedModel
                        ? (isSelectedModelUnavailable
                            ? `${selectedModel}（已不可用）`
                            : (availableModels.find((m) => m.id === selectedModel)?.name || selectedModel))
                        : (isPresetModelUnavailable
                            ? `${defaultNodeModelId}（已不可用）`
                            : (defaultModelName || (catalogStatus === 'loading' ? '加载模型目录中...' : '模型目录暂不可用')))}
                    </span>
                    <IconChevronDown size={14} />
                  </div>

                  {(catalogStatus === 'error' || (catalogStatus === 'ready' && availableModels.length === 0)) && (
                    <div role="alert" className="omx-apptab-catalog-error">
                      <span>模型目录暂不可用</span>
                      <button // exempt-ui01 ai-app-ui-spec inline catalog retry action
                        type="button"
                        className="omx-apptab-catalog-retry-btn"
                        onClick={() => { void loadCatalog() }}
                      >
                        重试
                      </button>
                    </div>
                  )}
                  {isActiveModelUnavailable && (
                    <div role="alert" className="omx-apptab-catalog-error">
                      <span>所选模型已从当前目录移除，请重新选择模型</span>
                    </div>
                  )}
                  {errors.__model__ && (
                    <div className="omx-apptab-error-text">
                      <IconAlert size={14} />
                      <span>{errors.__model__}</span>
                    </div>
                  )}

                  {openDropdownKey === '__model_selector__' && (
                    <div className="omx-apptab-select-options">
                      {defaultModelName ? (
                        <div
                          className={`omx-apptab-select-option ${selectedModel === '' ? 'is-selected' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            setSelectedModel('')
                            setErrors((prev) => (prev.__model__ ? { ...prev, __model__: undefined } : prev))
                            setOpenDropdownKey(null)
                          }}
                        >
                          <div className="omx-apptab-model-option-content">
                            <span className="omx-apptab-model-name">
                              {defaultModelName}
                            </span>
                            <span className="omx-apptab-model-sub">
                              工程预设推荐模型
                            </span>
                          </div>
                          {selectedModel === '' && <IconCheck size={12} className="omx-apptab-option-check" />}
                        </div>
                      ) : null}
                      {availableModels.map((m) => {
                        const isSelected = selectedModel === m.id
                        return (
                          <div
                            key={m.id}
                            className={`omx-apptab-select-option ${isSelected ? 'is-selected' : ''}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              setSelectedModel(m.id)
                              setErrors((prev) => (prev.__model__ ? { ...prev, __model__: undefined } : prev))
                              setOpenDropdownKey(null)
                            }}
                          >
                            <div className="omx-apptab-model-option-content">
                              <span className="omx-apptab-model-name">{m.name}</span>
                              {m.subtitle && <span className="omx-apptab-model-sub">{m.subtitle}</span>}
                            </div>
                            {isSelected && <IconCheck size={12} className="omx-apptab-option-check" />}
                          </div>
                        )
                      })}
                      {availableModels.length === 0 && !defaultModelName && (
                        <div
                          className="omx-apptab-select-option omx-apptab-select-option--static"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span className="omx-apptab-model-sub">
                            {catalogStatus === 'loading' ? '加载模型目录中...' : '模型目录暂不可用'}
                          </span>
                          {catalogStatus !== 'loading' && (
                            <button // exempt-ui01 ai-app-ui-spec inline catalog retry action
                              type="button"
                              className="omx-apptab-catalog-retry-btn"
                              onClick={(e) => {
                                e.stopPropagation()
                                void loadCatalog()
                              }}
                            >
                              重试
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
              )}

              {Object.entries(properties).map(([key, prop]) => {
                const isRequired = requiredList.includes(key)
                const error = errors[key]
                const val = formValues[key] ?? ''
                const title = prop.title || manifest.fieldMappings?.[key]?.fieldTitle || key
                const mapping = manifest.fieldMappings?.[key]
                const desc = prop.description || mapping?.fieldDescription
                const widget = resolveWidget(key, prop, mapping)

                const isDur = isDurationField(key, prop, mapping)
                const isRes = isResolutionField(key, prop, mapping)
                const isCount = key === 'n' || /^(data\.)?params\.n$/.test(mapping?.targetPath || mapping?.targetField || '')

                if ((widget === 'select-single' || widget === 'segmented-tabs')
                  && resolveFieldModelOptions(prop, activeModelObj, isRes, isDur, isCount).length === 1) {
                  return null
                }
                if (widget === 'ratio-cards' && resolveModelAspectRatios(activeModelObj, prop).length === 1) {
                  return null
                }

                const isDropdownOpen = openDropdownKey === key

                return (
                  <div key={key} className={`omx-apptab-field-group ${isDropdownOpen ? 'is-dropdown-open' : ''}`}>
                      <div className="omx-apptab-label-row">
                        <label className="omx-apptab-label">
                          {title}
                          {isRequired && (
                            <span className="omx-apptab-required">*</span>
                          )}
                        </label>
                        {desc && (
                          <span className="omx-apptab-hint">
                            {desc}
                          </span>
                        )}
                      </div>

                      {/* 1. 比例卡片组 */}
                      {widget === 'ratio-cards' ? (
                        (() => {
                          const modelRatios = resolveModelAspectRatios(activeModelObj, prop)
                          const ratios = modelRatios.length > 0 ? modelRatios : [
                            { label: '1:1', value: '1:1' },
    { label: '16:9', value: '16:9' },
    { label: '9:16', value: '9:16' },
    { label: '4:3', value: '4:3' },
                          ]
                          return (
                            <div className="omx-apptab-ratio-grid">
                              {ratios.map((r) => {
                                const rVal = String(r.value)
                                const isActive = String(val) === rVal
                                return (
                                  <button // exempt-ui01 ai-app-ui-spec 40px ratio card
                                    key={rVal}
                                    type="button"
                                    title={r.label}
                                    className={`omx-apptab-ratio-card ${isActive ? 'is-active' : ''}`}
                                    onClick={() => handleFieldChange(key, rVal)}
                                  >
                                    {rVal}
                                  </button>
                                )
                              })}
                            </div>
                          )
                        })()
                      ) : widget === 'select-single' ? (
                      /* 2. 定制下拉选择器 */
                      (() => {
                        const opts = resolveFieldModelOptions(prop, activeModelObj, isRes, isDur, isCount)
                        const currentOpt = opts.find((o) => String(o.value) === String(val))
                        const displayLabel = currentOpt ? currentOpt.label : (val || prop.placeholder || '请选择')
                        const isOpen = openDropdownKey === key
                        return (
                          <div className={`omx-apptab-select-single ${isOpen ? 'is-open' : ''}`}>
                            <div
                              className={`omx-apptab-select-trigger ${error ? 'is-error' : ''} ${isOpen ? 'is-open' : ''}`}
                              onClick={(e) => {
                                e.stopPropagation()
                                setOpenDropdownKey(isOpen ? null : key)
                              }}
                            >
                              <span>{displayLabel}</span>
                              <IconChevronDown size={14} />
                            </div>
                            {isOpen && (
                              <div className="omx-apptab-select-options">
                                {opts.map((opt) => (
                                  <div
                                    key={String(opt.value)}
                                    className={`omx-apptab-select-option ${String(val) === String(opt.value) ? 'is-selected' : ''}`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      handleFieldChange(key, opt.value)
                                      setOpenDropdownKey(null)
                                    }}
                                  >
                                    <span>{opt.label}</span>
                                    {String(val) === String(opt.value) && <IconCheck size={14} />}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )
                      })()
                    ) : widget === 'segmented-tabs' ? (
                      /* 3. 选项卡分段切换 */
                      (() => {
                        const opts = resolveFieldModelOptions(prop, activeModelObj, isRes, isDur, isCount)
                        return (
                          <div className="omx-apptab-seg-tabs" role="tablist">
                            {opts.map((opt) => {
                              const isOn = String(val ?? '') === String(opt.value)
                              return (
                                <button // exempt-ui01 ai-app-ui-spec 40px segmented tab
                                  key={String(opt.value)}
                                  type="button"
                                  role="tab"
                                  aria-selected={isOn}
                                  className={`omx-apptab-seg-tab ${isOn ? 'is-on' : ''}`}
                                  onClick={() => handleFieldChange(key, opt.value)}
                                >
                                  {opt.label}
                                </button>
                              )
                            })}
                          </div>
                        )
                      })()
                    ) : widget === 'multi-tags' ? (
                      /* 4. 多选胶囊 */
                      (() => {
                        const opts = resolveOptions(prop)
                        const selected = Array.isArray(val) ? val.map(String) : []
                        const max = typeof prop.maxItems === 'number' ? prop.maxItems : undefined
                        const limitHit = max !== undefined && selected.length >= max
                        return (
                          <div className="omx-apptab-multi-box">
                            <div className="omx-apptab-multi-tags">
                              {opts.map((opt) => {
                                const optVal = String(opt.value)
                                const isOn = selected.includes(optVal)
                                const isLocked = !isOn && limitHit
                                return (
                                  <button // exempt-ui01 ai-app-ui-spec 30px capsule tag
                                    key={optVal}
                                    type="button"
                                    className={`omx-apptab-mtag ${isOn ? 'is-on' : ''} ${isLocked ? 'is-locked' : ''}`}
                                    disabled={isLocked}
                                    onClick={() => {
                                      const next = isOn
                                        ? selected.filter((entry) => entry !== optVal)
                                        : [...selected, optVal]
                                      handleFieldChange(key, next)
                                    }}
                                  >
                                    {isOn && <IconCheck size={13} />}
                                    <span>{opt.label}</span>
                                  </button>
                                )
                              })}
                            </div>
                            <div className="omx-apptab-multi-foot">
                              <span>{max !== undefined ? `已选 ${selected.length} / ${max}` : `已选 ${selected.length}`}</span>
                              {limitHit && <span className="omx-apptab-multi-limit">已达上限，先取消一项</span>}
                            </div>
                          </div>
                        )
                      })()
                    ) : widget === 'library-picker' ? (
                      /* 5. 库选择器 */
                      (() => {
                        const hasVal = typeof val === 'string' && val.trim() !== ''
                        if (hasVal) {
                          const disp = displayValueOf(val)
                          return (
                            <div className="omx-apptab-picked">
                              <div className="omx-apptab-picked-thumb">
                                <IconFolder size={18} />
                              </div>
                              <div className="omx-apptab-picked-info">
                                <div className="omx-apptab-picked-title">{disp.name}</div>
                                {disp.sub && <div className="omx-apptab-picked-sub">{disp.sub}</div>}
                              </div>
                              <button // exempt-ui01 ai-app-ui-spec 24px clear picked item
                                type="button"
                                className="omx-apptab-picked-clear"
                                aria-label="移除"
                                onClick={() => handleClearPicked(key)}
                              >
                                <IconClose size={12} />
                              </button>
                            </div>
                          )
                        }
                        return (
                          <button // exempt-ui01 ai-app-ui-spec 40px library trigger button
                            type="button"
                            className="omx-apptab-library-trigger"
                            onClick={() => {
                              setPromptModal({
                                key,
                                title: '从资产库选择素材',
                                placeholder: '请输入素材 URL、http(s) 链接或本地路径',
                                value: '',
                                error: '',
                              })
                            }}
                          >
                            <span>{prop.placeholder || '从资产库选择…'}</span>
                            <IconFolder size={16} />
                          </button>
                        )
                      })()
                    ) : widget === 'media-extractor' ? (
                      /* 6. 媒体提取器 */
                      (() => {
                        const hasVal = typeof val === 'string' && val.trim() !== ''
                        if (hasVal) {
                          const disp = displayValueOf(val)
                          return (
                            <div className="omx-apptab-picked">
                              <div className="omx-apptab-picked-thumb">
                                {disp.source === 'upload' ? <IconUpload size={18} /> : <IconLink2 size={18} />}
                              </div>
                              <div className="omx-apptab-picked-info">
                                <div className="omx-apptab-picked-title">{disp.name}</div>
                                {disp.sub && <div className="omx-apptab-picked-sub">{disp.sub}</div>}
                              </div>
                              <button // exempt-ui01 ai-app-ui-spec 24px clear picked item
                                type="button"
                                className="omx-apptab-picked-clear"
                                aria-label="移除"
                                onClick={() => handleClearPicked(key)}
                              >
                                <IconClose size={12} />
                              </button>
                            </div>
                          )
                        }
                        return (
                          <div className="omx-apptab-extractor">
                            <input
                              type="text"
                              className="omx-apptab-extractor-input"
                              value={linkDrafts[key] ?? ''}
                              placeholder={prop.placeholder || '粘贴视频链接或上传，自动解析'}
                              onChange={(e) => setLinkDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
                              onBlur={(e) => handleCommitLink(key, e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  handleCommitLink(key, e.target.value)
                                }
                              }}
                            />
                            <button // exempt-ui01 ai-app-ui-spec 36px local upload button
                              type="button"
                              className="omx-apptab-extractor-icon-btn"
                              aria-label="本地上传"
                              onClick={() => handleOpenUpload(key)}
                            >
                              <IconUpload size={16} />
                            </button>
                            <button // exempt-ui01 ai-app-ui-spec 36px asset library button
                              type="button"
                              className="omx-apptab-extractor-icon-btn"
                              aria-label="从资产库选择"
                              onClick={() => {
                                setPromptModal({
                                  key,
                                  title: '从资产库选择素材',
                                  placeholder: '请输入视频 URL 或素材路径',
                                  value: '',
                                  error: '',
                                })
                              }}
                            >
                              <IconFolder size={16} />
                            </button>
                            <button // exempt-ui01 ai-app-ui-spec 36px parse button
                              type="button"
                              className="omx-apptab-extractor-btn"
                              onClick={() => handleCommitLink(key, linkDrafts[key])}
                            >
                              解析
                            </button>
                          </div>
                        )
                      })()
                    ) : widget === 'product-link' ? (
                      /* 7. 商品链接 + 商品库选择 + 本地上传三合一复合控件 */
                      (() => {
                        const hasVal = typeof val === 'string' && val.trim() !== ''
                        if (hasVal) {
                          const disp = displayValueOf(val)
                          const rawUrl = disp.url || (typeof val === 'string' ? val : '')
                          const safeUrl = sanitizePreviewUrl(rawUrl)
                          return (
                            <div className="omx-apptab-picked">
                              <div className="omx-apptab-picked-thumb">
                                {safeUrl ? (
                                  <img src={safeUrl} alt="Preview" className="omx-apptab-picked-thumb-img" />
                                ) : disp.source === 'upload' ? (
                                  <IconUpload size={18} />
                                ) : (
                                  <IconStore size={18} />
                                )}
                              </div>
                              <div className="omx-apptab-picked-info">
                                <div className="omx-apptab-picked-title">{disp.name || '已选商品'}</div>
                                <div className="omx-apptab-picked-sub">{disp.sub || (disp.source === 'upload' ? '本地上传' : '商品库')}</div>
                              </div>
                              <button // exempt-ui01 ai-app-ui-spec 24px clear picked item
                                type="button"
                                className="omx-apptab-picked-clear"
                                aria-label="移除"
                                onClick={() => handleClearPicked(key)}
                              >
                                <IconClose size={12} />
                              </button>
                            </div>
                          )
                        }
                        return (
                          <div
                            className="omx-apptab-extractor omx-apptab-product-widget"
                            onDragOver={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                            }}
                            onDrop={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                              const file = e.dataTransfer?.files?.[0]
                              if (file) handleDirectUploadFile(key, file)
                            }}
                          >
                            <input
                              type="text"
                              className="omx-apptab-extractor-input"
                              value={linkDrafts[key] ?? ''}
                              placeholder={prop.placeholder || '粘贴商品链接，或从商品库选择'}
                              onChange={(e) => setLinkDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
                              onBlur={(e) => handleCommitLink(key, e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  handleCommitLink(key, e.target.value)
                                }
                              }}
                            />
                            <button // exempt-ui01 ai-app-ui-spec 36px store button
                              type="button"
                              className="omx-apptab-extractor-icon-btn"
                              aria-label="从商品库选择"
                              title="从商品库选择"
                              onClick={() => handleOpenProductPicker(key)}
                            >
                              <IconStore size={16} />
                            </button>
                            <button // exempt-ui01 ai-app-ui-spec 36px upload button
                              type="button"
                              className="omx-apptab-extractor-icon-btn"
                              aria-label="本地上传"
                              title="本地上传"
                              onClick={() => handleOpenUpload(key)}
                            >
                              <IconUpload size={16} />
                            </button>
                          </div>
                        )
                      })()
                    ) : widget === 'media-uploader' ? (
                      /* 8. 媒体上传器 */
                      (() => {
                        const hasVal = typeof val === 'string' && val.trim() !== ''
                        if (hasVal) {
                          const disp = displayValueOf(val)
                          const rawUrl = disp.url || val
                          const safeUrl = sanitizePreviewUrl(rawUrl)
                          return (
                            <div className="omx-apptab-picked">
                              <div className="omx-apptab-picked-thumb">
                                {safeUrl ? (
                                  <img src={safeUrl} alt="Preview" className="omx-apptab-picked-thumb-img" />
                                ) : (
                                  <IconUpload size={18} />
                                )}
                              </div>
                              <div className="omx-apptab-picked-info">
                                <div className="omx-apptab-picked-title">{disp.name || '已上传素材'}</div>
                                <div className="omx-apptab-picked-sub">点击右侧更换或移除</div>
                              </div>
                              <button // exempt-ui01 ai-app-ui-spec 24px clear button
                                type="button"
                                className="omx-apptab-picked-clear"
                                aria-label="移除"
                                onClick={() => handleClearPicked(key)}
                              >
                                <IconClose size={12} />
                              </button>
                            </div>
                          )
                        }
                        return (
                          <div
                            className="omx-apptab-uploader"
                            onClick={() => handleOpenUpload(key)}
                            onDragOver={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                            }}
                            onDrop={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                              const file = e.dataTransfer?.files?.[0]
                              if (file) handleDirectUploadFile(key, file)
                            }}
                          >
                            <IconUpload size={20} className="omx-apptab-uploader-icon" />
                            <span className="omx-apptab-uploader-hint">
                              点击选择或拖拽上传媒体素材
                            </span>
                            <button // exempt-ui01 ai-app-ui-spec 24px inline link button
                              type="button"
                              className="omx-apptab-uploader-link-btn"
                              onClick={(e) => {
                                e.stopPropagation()
                                setPromptModal({
                                  key,
                                  title: '输入媒体素材资源链接',
                                  placeholder: '请输入图片或视频 URL (http/https)',
                                  value: '',
                                  error: '',
                                })
                              }}
                            >
                              或输入网络链接
                            </button>
                          </div>
                        )
                      })()
                    ) : widget === 'switch-boolean' || prop.type === 'boolean' ? (
                      <label className="omx-apptab-checkbox-label">
                        <input
                          type="checkbox"
                          className="omx-apptab-checkbox"
                          checked={Boolean(val)}
                          onChange={(e) => handleFieldChange(key, e.target.checked)}
                        />
                        <span>启用 {title}</span>
                      </label>
                    ) : widget === 'slider-range' || prop.type === 'number' || prop.type === 'integer' ? (
                      (() => {
                        const durSpec = isDur ? resolveModelDurations(activeModelObj, prop) : null
                        const min = durSpec?.range?.min ?? prop.minimum
                        const max = durSpec?.range?.max ?? prop.maximum
                        const step = durSpec?.range?.step ?? (prop.type === 'integer' ? 1 : 'any')
                        if (isDur && typeof min === 'number' && typeof max === 'number' && Number.isFinite(min) && Number.isFinite(max) && max > min && typeof step === 'number' && Number.isFinite(step) && step > 0) {
                          const numericVal = typeof val === 'number' && Number.isFinite(val)
                            ? val
                            : (val !== '' && val !== undefined && val !== null && Number.isFinite(Number(val)) ? Number(val) : min)
                          return (
                            <DurationControl
                              layout="inline"
                              value={numericVal}
                              min={min}
                              max={max}
                              step={step}
                              unit="s"
                              showLimits
                              invalid={Boolean(error)}
                              ariaLabel={title}
                              onChange={(next) => {
                                const finalVal = selectedModel && activeModelObj
                                  ? (sanitizeModelDuration(activeModelObj, next) ?? next)
                                  : next
                                handleFieldChange(key, finalVal)
                              }}
                            />
                          )
                        }
                        return (
                          <input
                            type="number"
                            className={`omx-apptab-input ${error ? 'is-error' : ''}`}
                            value={val}
                            min={min}
                            max={max}
                            step={step}
                            onChange={(e) => handleFieldChange(key, e.target.value === '' ? '' : Number(e.target.value))}
                            onBlur={(e) => {
                              const raw = e.target.value
                              if (raw === '' || raw === undefined || raw === null) return
                              const num = Number(raw)
                              if (Number.isNaN(num)) return
                              if (selectedModel && isDur && activeModelObj) {
                                const sanitized = sanitizeModelDuration(activeModelObj, num)
                                if (sanitized !== undefined && sanitized !== num) {
                                  handleFieldChange(key, sanitized)
                                }
                              } else {
                                let clamped = num
                                if (typeof min === 'number' && clamped < min) clamped = min
                                if (typeof max === 'number' && clamped > max) clamped = max
                                if (clamped !== num) {
                                  handleFieldChange(key, clamped)
                                }
                              }
                            }}
                          />
                        )
                      })()
                    ) : widget === 'textarea' || (key.toLowerCase().includes('prompt') || prop.title?.includes('提示') || prop.maxLength > 100) ? (
                      <textarea
                        className={`omx-apptab-textarea ${error ? 'is-error' : ''}`}
                        value={val}
                        rows={3}
                        placeholder={prop.description || `请输入${title}...`}
                        onChange={(e) => handleFieldChange(key, e.target.value)}
                      />
                    ) : (
                      <input
                        type="text"
                        className={`omx-apptab-input ${error ? 'is-error' : ''}`}
                        value={val}
                        placeholder={prop.description || `请输入${title}...`}
                        onChange={(e) => handleFieldChange(key, e.target.value)}
                      />
                    )}

                    {error && (
                      <div className="omx-apptab-error-text">
                        <IconAlert size={14} />
                        <span>{error}</span>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            {/* 44px 主按钮：“立即生成” */}
            <div className="omx-apptab-cta-wrap">
              <button // exempt-ui01 ai-app-ui-spec 44px 独立应用主 CTA 按钮
                type="submit"
                disabled={isSubmitting}
                className="omx-apptab-cta-btn"
              >
                {isSubmitting ? (
                  <>
                    <IconSpinner size={16} />
                    <span>正在发起生成...</span>
                  </>
                ) : (
                  <>
                    <IconSparkle size={16} />
                    <span>立即生成</span>
                  </>
                )}
              </button>
            </div>
          </form>

          {/* 隐式文件上传 input */}
          <input
            type="file"
            accept="video/*,image/*,audio/*"
            ref={fileInputRef}
            style={{ display: 'none' }}
            onChange={handleFileChange}
          />
        </div>

        {/* 右侧工作台：任务输出与示例展示 */}
        <div className="omx-apptab-output-panel">
          {/* 右侧 Compact Tabs */}
          <div className="omx-apptab-right-tabs">
            <button // exempt-ui01 ai-app-ui-spec 28px compact tabs
              type="button"
              className={`omx-apptab-tab-pill ${activeRightTab === 'tasks' ? 'is-active' : ''}`}
              onClick={() => setActiveRightTab('tasks')}
            >
              任务记录 ({tasks.length})
            </button>
            <button // exempt-ui01 ai-app-ui-spec 28px compact tabs
              type="button"
              className={`omx-apptab-tab-pill ${activeRightTab === 'showcase' ? 'is-active' : ''}`}
              onClick={() => setActiveRightTab('showcase')}
            >
              示例演示 ({manifest.showcase?.items?.length || 0})
            </button>
          </div>

          {/* 右侧主体内容 */}
          <div className="omx-apptab-output-content">
            {activeRightTab === 'tasks' ? (
              tasks.length === 0 ? (
                <div className="omx-apptab-tasks-empty">
                  <div className="omx-apptab-tasks-empty-icon">
                    <IconPalette size={32} />
                  </div>
                  <div className="omx-apptab-tasks-empty-title">
                    暂无生成记录
                  </div>
                  <div className="omx-apptab-tasks-empty-desc">
                    在左侧填写配置参数后，点击「立即生成」即可发起真实 AI 生成任务，并在此查看最终产物。
                  </div>
                </div>
              ) : (
                <div className="omx-apptab-tasks-list">
                  {tasks.map((task) => (
                    <div
                      key={task.taskId}
                      className="omx-apptab-task-card"
                    >
                      <div className="omx-apptab-task-header">
                        <div className="omx-apptab-task-meta">
                          <span className={`omx-apptab-status-badge ${task.status === 'completed' ? 'is-completed' : task.status === 'failed' ? 'is-failed' : ''}`}>
                            {task.status === 'completed' ? (
                              <>
                                <IconCheck size={12} />
                                <span>生成成功</span>
                              </>
                            ) : task.status === 'failed' ? (
                              <>
                                <IconClose size={12} />
                                <span>生成失败</span>
                              </>
                            ) : (
                              <>
                                <IconSpinner size={12} />
                                <span>正在生成...</span>
                              </>
                            )}
                          </span>
                          <span className="omx-apptab-task-time">
                            {new Date(task.createdAt).toLocaleTimeString()}
                          </span>
                        </div>
                        <span className="omx-apptab-task-id">
                          {task.taskId}
                        </span>
                      </div>

                      {/* 产物展示 */}
                      {task.status === 'completed' && task.outputs?.mediaUrl && (
                        <div className="omx-apptab-media-box">
                          {manifest.metadata?.category === 'video' || task.outputs.mediaUrl.endsWith('.mp4') ? (
                            <video
                              controls
                              src={task.outputs.mediaUrl}
                              className="omx-apptab-media-video"
                            />
                          ) : manifest.metadata?.category === 'audio' || task.outputs.mediaUrl.endsWith('.mp3') ? (
                            <div className="omx-apptab-media-audio">
                              <audio controls src={task.outputs.mediaUrl} />
                            </div>
                          ) : (
                            <img
                              src={task.outputs.mediaUrl}
                              alt="Generated"
                              className="omx-apptab-media-img"
                            />
                          )}
                        </div>
                      )}

                      {task.status === 'failed' && (
                        <div className="omx-apptab-error-box">
                          {task.error || '执行异常中断'}
                        </div>
                      )}

                      {/* 输入参数摘要 */}
                      <div className="omx-apptab-inputs-summary">
                        {Object.entries(task.inputs || {}).map(([k, v]) => (
                          <span key={k}>
                            <strong>{properties[k]?.title || k}:</strong> {String(v)}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )
            ) : (
              /* 示例演示 Tab */
              <div className="omx-apptab-showcase-list">
                {(!manifest.showcase?.items || manifest.showcase.items.length === 0) ? (
                  <div className="omx-apptab-showcase-empty">
                    发布者暂未配置示例演示
                  </div>
                ) : (
                  manifest.showcase.items.map((item) => (
                    <div
                      key={item.id}
                      className="omx-apptab-showcase-card"
                    >
                      <div className="omx-apptab-showcase-header">
                        <div className="omx-apptab-showcase-title">{item.title}</div>
                        {manifest.demoSnapshot && (
                          <button // exempt-ui01 ai-app-ui-spec 示例参数填充按钮
                            type="button"
                            className="omx-apptab-showcase-btn"
                            onClick={() => handleApplyDemo(manifest.demoSnapshot)}
                          >
                            填入此示例参数
                          </button>
                        )}
                      </div>

                      {item.mediaUrl && (
                        <div className="omx-apptab-showcase-media">
                          {item.mediaType === 'video' ? (
                            <video
                              controls
                              poster={item.posterUrl}
                              src={item.mediaUrl}
                              className="omx-apptab-media-video"
                            />
                          ) : item.mediaType === 'audio' ? (
                            <div className="omx-apptab-media-audio">
                              <audio controls src={item.mediaUrl} />
                            </div>
                          ) : (
                            <img
                              src={item.mediaUrl}
                              alt={item.title}
                              className="omx-apptab-media-img"
                            />
                          )}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 轻量内联录入弹层（消除原生 window.prompt，M-05 & H-02） */}
      {promptModal && (
        <div
          className="omx-apptab-modal-mask"
          onClick={() => setPromptModal(null)}
        >
          <div
            className="omx-apptab-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="omx-apptab-modal-header">
              <span className="omx-apptab-modal-title">{promptModal.title}</span>
              <button // exempt-ui01 ai-app-ui-spec 28px modal close button
                type="button"
                className="omx-apptab-modal-close"
                aria-label="关闭"
                onClick={() => setPromptModal(null)}
              >
                <IconClose size={14} />
              </button>
            </div>
            <div className="omx-apptab-modal-body">
              <input
                type="text"
                className="omx-apptab-input"
                autoFocus
                value={promptModal.value}
                placeholder={promptModal.placeholder}
                onChange={(e) => {
                  const v = e.target.value
                  setPromptModal((prev) => ({ ...prev, value: v, error: '' }))
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handlePromptModalSubmit()
                  } else if (e.key === 'Escape') {
                    setPromptModal(null)
                  }
                }}
              />
              {promptModal.error && (
                <div className="omx-apptab-error-text">
                  <IconAlert size={14} />
                  <span>{promptModal.error}</span>
                </div>
              )}
            </div>
            <div className="omx-apptab-modal-footer">
              <button // exempt-ui01 ai-app-ui-spec 32px modal cancel button
                type="button"
                className="omx-apptab-btn-ghost"
                onClick={() => setPromptModal(null)}
              >
                取消
              </button>
              <button // exempt-ui01 ai-app-ui-spec 32px modal submit button
                type="button"
                className="omx-apptab-btn-primary"
                onClick={handlePromptModalSubmit}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 从商品库选择已有商品的交互弹窗 */}
      {productPickerModal && (
        <div
          className="omx-apptab-modal-mask"
          onClick={() => setProductPickerModal(null)}
        >
          <div
            className="omx-apptab-modal is-wide"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="omx-apptab-modal-header">
              <span className="omx-apptab-modal-title">{productPickerModal.title}</span>
              <button // exempt-ui01 ai-app-ui-spec 28px modal close button
                type="button"
                className="omx-apptab-modal-close"
                aria-label="关闭"
                onClick={() => setProductPickerModal(null)}
              >
                <IconClose size={14} />
              </button>
            </div>
            <div className="omx-apptab-modal-body">
              <input
                type="text"
                className="omx-apptab-input"
                autoFocus
                value={productPickerModal.search || ''}
                placeholder="搜索商品名称或输入商品链接 (https://...)"
                onChange={(e) => {
                  const s = e.target.value
                  setProductPickerModal((prev) => ({ ...prev, search: s, error: '' }))
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleProductModalSubmitLink()
                  } else if (e.key === 'Escape') {
                    setProductPickerModal(null)
                  }
                }}
              />
              {productPickerModal.error && (
                <div className="omx-apptab-error-text">
                  <IconAlert size={14} />
                  <span>{productPickerModal.error}</span>
                </div>
              )}
              <div className="omx-apptab-product-list">
                {customProducts
                  .filter((p) => {
                    const q = (productPickerModal.search || '').trim().toLowerCase()
                    if (!q) return true
                    return p.name.toLowerCase().includes(q) || (p.sub && p.sub.toLowerCase().includes(q))
                  })
                  .map((item) => {
                    const safeThumb = sanitizePreviewUrl(item.preview)
                    return (
                      <div
                        key={item.id}
                        className="omx-apptab-product-item"
                        onClick={() => handleSelectProduct(item)}
                      >
                        {safeThumb ? (
                          <img src={safeThumb} alt={item.name} className="omx-apptab-product-item-thumb" />
                        ) : (
                          <div className="omx-apptab-product-item-thumb">
                            <IconStore size={18} />
                          </div>
                        )}
                        <div className="omx-apptab-product-item-meta">
                          <div className="omx-apptab-product-item-name">{item.name}</div>
                          {item.sub && <div className="omx-apptab-product-item-sub">{item.sub}</div>}
                        </div>
                      </div>
                    )
                  })}
              </div>
            </div>
            <div className="omx-apptab-modal-footer">
              <button // exempt-ui01 ai-app-ui-spec 32px modal cancel button
                type="button"
                className="omx-apptab-btn-ghost"
                onClick={() => setProductPickerModal(null)}
              >
                取消
              </button>
              <button // exempt-ui01 ai-app-ui-spec 32px modal submit button
                type="button"
                className="omx-apptab-btn-primary"
                onClick={handleProductModalSubmitLink}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}

      {forkDialogOpen ? (
        <ForkAppProjectDialog
          manifest={manifest}
          hostProject={forkContext.hostProject}
          initialPath={forkContext.initialPath}
          busy={forkBusy}
          error={forkError}
          t={props?.t}
          onCancel={() => {
            if (!forkBusy) setForkDialogOpen(false)
          }}
          onSubmit={handleForkSubmit}
        />
      ) : null}

      {/* 恢复官方出厂默认确认弹窗 (SaaS 极简标准) */}
      {showRestoreConfirm && (
        <div
          className="omx-apptab-modal-mask"
          onClick={() => setShowRestoreConfirm(false)}
        >
          <div
            className="omx-apptab-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="omx-apptab-modal-header">
              <span className="omx-apptab-modal-title">恢复官方默认配置</span>
              <button // exempt-ui01 ai-app-ui-spec 弹窗关闭按钮
                type="button"
                className="omx-apptab-modal-close"
                aria-label="关闭"
                onClick={() => setShowRestoreConfirm(false)}
              >
                <IconClose size={14} />
              </button>
            </div>
            <div className="omx-apptab-modal-body">
              <div className="omx-apptab-restore-desc">
                确定还原为官方出厂配置？您的本地工程与画布仍会保留，但该应用将恢复为初始参数。
              </div>
            </div>
            <div className="omx-apptab-modal-footer">
              <button // exempt-ui01 ai-app-ui-spec 32px modal cancel button
                type="button"
                className="omx-apptab-btn-ghost"
                onClick={() => setShowRestoreConfirm(false)}
              >
                取消
              </button>
              <button // exempt-ui01 ai-app-ui-spec 32px modal submit button
                type="button"
                className="omx-apptab-btn-primary"
                onClick={handleRestoreDefault}
                disabled={isRestoring}
              >
                {isRestoring ? '恢复中...' : '确认恢复'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
