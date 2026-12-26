import {
  getModelChannelGroups,
  parseModelAndGroup,
  resolveChannelPlan,
  resolveRequestChannelIntent,
} from '../catalog/serving/channel-groups.js'
import { resolveCurrentSnapshot } from '../catalog/cloud/current.js'
import { getRuntimeContractIndex } from '../catalog/runtime-index.js'
import { findMediaModel } from './catalog.js'
import { selectDeterministicFallbackModel, supportsListedOperation } from '../catalog/default-model.js'
import { resolveScenarioChoice, assertScenarioRequestIntent } from '../settings/runtime-mode.js'
import { OmnimuxError } from './errors.js'
import { attachGenerationErrorDetail, buildHubGenerationErrorDetail } from './generation-error-detail.js'
import { buildModelCatalog, ENV_DEFAULT_KEYS } from '../catalog/list.js'

function throwUnknownGroup(message, req, snapshot, fallbackGroup) {
  const err = new OmnimuxError('unknown-group', message)
  const parsed = parseModelAndGroup(req?.model)
  const modelId = parsed.modelId
  if (!modelId) throw err
  const groupValue = (typeof req?.group === 'string' && req.group.trim()) || parsed.group || fallbackGroup
  const contractModel = getRuntimeContractIndex({ snapshot }).index.get(modelId)
  const detail = buildHubGenerationErrorDetail({
    code: 'unknown-group',
    modelId,
    group: groupValue,
    operation: typeof req?.operation === 'string' ? req.operation : undefined,
    contractModel,
    channelGroups: getModelChannelGroups(modelId, snapshot),
  })
  throw attachGenerationErrorDetail(err, detail)
}

/** @typedef {{modelId:string, channelIntent:object, isOfficialRequest:boolean, isOfficialBypass:boolean, isTaskCollect:boolean, isByok:boolean, requireListed:boolean, finalReq:object, snapshot?:object, catalogView?:object}} RouteDecision */

/** Resolve the saved scenario once; accepted tasks retain their recorded route.
 * @param {{kind:'image'|'video'|'audio', req:object, current?:object, media?:object, env?:Record<string, string | undefined>, snapshot?:object}} input
 * @returns {RouteDecision}
 */
export function resolveExecutionPlan({ kind, req, current, media, env, snapshot: explicitSnapshot }) {
  try { assertScenarioRequestIntent(req) }
  catch (cause) { throw new OmnimuxError('omnimux-invalid-request', cause.message) }
  // P1b: the gateway snapshot is the authority for "which lines exist", so a
  // dedicated line only the gateway publishes must still classify as official
  // instead of being rejected as an unknown channel. Capture once per call.
  const injectedSnapshot = explicitSnapshot ?? req?.snapshot
  const catalogView = injectedSnapshot != null ? undefined : resolveCurrentSnapshot()
  const snapshot = injectedSnapshot ?? catalogView.snapshot
  const snapshotCarrier = { snapshot, ...(catalogView ? { catalogView } : {}) }
  const channelIntent = resolveRequestChannelIntent(req, snapshot)
  const serverEnv = Object.fromEntries(['OMNIMUX_API_KEY', 'OMNIMUX_TOKEN']
    .filter((key) => typeof process.env[key] === 'string' && process.env[key].trim().startsWith('sk-'))
    .map((key) => [key, process.env[key]]))
  const isTaskCollect = Boolean(req.taskRef || req.taskId)
  if (isTaskCollect) {
    return { modelId: req.model || '', channelIntent, isOfficialRequest: false,
      isOfficialBypass: true, isTaskCollect: true, isByok: false, requireListed: false,
      finalReq: { ...req, env: serverEnv }, ...snapshotCarrier }
  }
  const { modelId: requestModelId } = parseModelAndGroup(req.model)
  const explicitProvider = typeof req.provider === 'string' ? req.provider.trim().toLowerCase() : ''
  const target = channelIntent.requestedChannel || channelIntent.effectiveChannel
  if (target && !channelIntent.isByokChannel && !channelIntent.isOfficialChannel) {
    throwUnknownGroup('所选媒体渠道不可用', req, snapshot, target)
  }
  const explicitOfficial = channelIntent.isOfficialChannel || explicitProvider === 'omnimux'
    || Boolean(requestModelId && findMediaModel(kind, requestModelId, snapshot) && !target && !explicitProvider)
  if (channelIntent.isOfficialChannel && target && requestModelId) {
    const lines = resolveChannelPlan(req.model, { group: req.group, allowedGroups: req.allowedGroups, snapshot })
    if (!lines.candidates.length) throwUnknownGroup('所选线路尚未配置或已停用', req, snapshot, target)
  }
  const explicitByok = channelIntent.isByokChannel || (explicitProvider && explicitProvider !== 'omnimux')
  if (explicitByok && explicitOfficial) throwUnknownGroup('所选媒体渠道相互冲突', req, snapshot, target)
  const provider = channelIntent.byokProvider || explicitProvider
  const settings = explicitOfficial || explicitByok
    ? { ...current, scenarioBindings: { ...current?.scenarioBindings,
        [kind]: explicitByok ? { channel: 'byok', provider } : { channel: 'official' } } }
    : current
  const choice = resolveScenarioChoice(settings, kind)
  if (!choice.configured) throw new OmnimuxError('omnimux-unconfigured', choice.reason || '此媒体用途尚未配置')
  const isOfficialRequest = choice.channel === 'official'
  const isByok = choice.channel === 'byok'
  let modelId = requestModelId
  let defaultMetaSource = 'none'
  let opSwitched = false
  const rawConfigModel = typeof media?.providers?.omnimux?.models?.[kind] === 'string'
    ? media.providers.omnimux.models[kind].trim()
    : ''
  const effectiveEnv = env ?? process.env
  const envKey = ENV_DEFAULT_KEYS[kind]
  const rawEnvModel = envKey && typeof effectiveEnv?.[envKey] === 'string' ? effectiveEnv[envKey].trim() : ''
  const explicitEnvModel = rawEnvModel && rawEnvModel !== 'auto' ? rawEnvModel : ''
  const hasExplicitEnv = Boolean(explicitEnvModel)
  if (!modelId) {
    if (isOfficialRequest) {
      const catalog = buildModelCatalog({
        media,
        env: effectiveEnv,
        settingsDefaults: current,
        snapshot,
      })
      const meta = catalog.defaultsMeta?.[kind]
      defaultMetaSource = meta?.source || 'none'
      if (explicitEnvModel && defaultMetaSource !== 'env') {
        defaultMetaSource = 'env-unlisted'
        modelId = explicitEnvModel
      } else if (meta?.savedUnavailable) {
        const readyIds = (catalog[kind] ?? [])
          .filter((row) => row && row.selectable !== false && row.executionStatus === 'ready')
          .map((row) => row.id)
        const suggested = meta.fallbackModelId || readyIds[0] || ''
        const err = new OmnimuxError(
          'omnimux-model-unavailable',
          `已设置的默认模型「${meta.savedModelId}」当前不可用或已下架，请前往插件模型配置重选或恢复自动${suggested ? `（当前推荐：${suggested}）` : ''}`,
          {
            details: {
              kind,
              savedModel: meta.savedModelId,
              ...(suggested ? { suggestedModel: suggested } : {}),
              suggestedModels: readyIds.slice(0, 5),
            },
          },
        )
        throw err
      } else {
        let resolvedId = catalog.defaults?.[kind] || ''
        const requestedOp = typeof req.operation === 'string' && req.operation.trim() ? req.operation.trim() : ''
        if (resolvedId && requestedOp && meta?.source !== 'user' && meta?.source !== 'env') {
          const bucket = catalog[kind] ?? []
          const currentRow = bucket.find((row) => row && row.id === resolvedId)
          if (!supportsListedOperation(currentRow, requestedOp)) {
            const opCandidate = selectDeterministicFallbackModel({
              kind,
              operation: requestedOp,
              selectableRows: bucket,
              snapshot,
            })
            if (opCandidate && opCandidate !== resolvedId) {
              resolvedId = opCandidate
              opSwitched = true
            }
          }
        }
        modelId = resolvedId
      }
    } else {
      modelId = choice.model
    }
  }
  if (!modelId) throw new OmnimuxError('omnimux-unconfigured', '当前用途没有可用模型，请先同步模型目录并选择默认模型')
  const configIgnored = Boolean(rawConfigModel && defaultMetaSource !== 'config' && !hasExplicitEnv)
  const shouldSetFinalReqModel = Boolean(
    req.model
    || isByok
    || defaultMetaSource === 'user'
    || defaultMetaSource === 'env'
    || defaultMetaSource === 'env-unlisted'
    || defaultMetaSource === 'config'
    || opSwitched
    || configIgnored,
  )
  const finalReq = { ...req, provider: isOfficialRequest ? 'omnimux' : choice.provider,
    ...(shouldSetFinalReqModel ? { model: req.model || modelId } : {}),
    ...(isOfficialRequest ? { env: serverEnv } : {}) }
  return { modelId, channelIntent, isOfficialRequest, isOfficialBypass: isOfficialRequest,
    isTaskCollect: false, isByok, requireListed: !isByok, finalReq, ...snapshotCarrier }
}
