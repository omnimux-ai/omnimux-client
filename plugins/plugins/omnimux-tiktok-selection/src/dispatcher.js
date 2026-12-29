import { constants as fsConstants, lstatSync, realpathSync } from 'node:fs'
import { open as openFile } from 'node:fs/promises'
import { extname, sep } from 'node:path'
import { createAsyncJobRegistry } from './async-jobs.js'
import {
  DEFAULT_GATE_CRITERIA,
  OPERATIONAL_LIMITS,
  TIKTOK_CATEGORIES,
  TIKTOK_REGIONS,
} from './constants.js'
import { SelectionError } from './errors.js'
import { requireConfirm as hostKitRequireConfirm } from '../lib/host-kit.js'

const ASSET_MEDIA_MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
})

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const WEBM_SIG = Buffer.from([0x1a, 0x45, 0xdf, 0xa3])
const QUICKTIME_BOXES = new Set(['ftyp', 'moov', 'wide', 'mdat', 'free'])

function matchesMediaSignature(mime, header) {
  if (!Buffer.isBuffer(header) || header.length < 4) return false
  if (mime === 'image/png') {
    return header.length >= PNG_SIG.length && header.subarray(0, PNG_SIG.length).equals(PNG_SIG)
  }
  if (mime === 'image/jpeg') {
    return header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff
  }
  if (mime === 'image/webp') {
    return (
      header.length >= 12
      && header.subarray(0, 4).toString('ascii') === 'RIFF'
      && header.subarray(8, 12).toString('ascii') === 'WEBP'
    )
  }
  if (mime === 'image/gif') {
    if (header.length < 6) return false
    const tag = header.subarray(0, 6).toString('ascii')
    return tag === 'GIF87a' || tag === 'GIF89a'
  }
  if (mime === 'video/mp4') {
    return header.length >= 8 && header.subarray(4, 8).toString('ascii') === 'ftyp'
  }
  if (mime === 'video/quicktime') {
    return header.length >= 8 && QUICKTIME_BOXES.has(header.subarray(4, 8).toString('ascii'))
  }
  if (mime === 'video/webm') {
    return header.subarray(0, WEBM_SIG.length).equals(WEBM_SIG)
  }
  return false
}

function confirmSelectionAction(confirm, actionLabel) {
  return hostKitRequireConfirm(confirm, actionLabel, {
    message: `${actionLabel}属于破坏性操作，必须显式传入 confirm: true 后才可执行。`,
  })
}

/**
 * Single-source business dispatcher shared by HTTP routes and Agent tools.
 */
export function createSelectionDispatcher({
  store,
  dataSource,
  threeGate,
  assetsPipeline,
  scheduler,
  asyncJobs,
  coverLocalizer,
  logger,
}) {
  const jobRegistry = asyncJobs || createAsyncJobRegistry({ store, logger })

  function decorateLibraryItem(item) {
    if (!item) return item
    const hasLocalCover = Boolean(item.localCoverPath && item.coverStatus === 'ready')
    return {
      ...item,
      hasLocalCover,
      localCoverUrl: hasLocalCover
        ? `/omnimux/tiktok-selection/assets/media/${encodeURIComponent(item.id)}/cover`
        : '',
    }
  }

  function runInBackground(jobId, work) {
    Promise.resolve()
      .then(work)
      .catch((err) => {
        logger?.warn?.('omnimux-tiktok-selection: background job error', { jobId, error: err?.message })
        jobRegistry.completeJob(jobId, { status: 'failed', error: err?.message || '后台任务执行失败' })
      })
  }
  function asObj(args) {
    return args && typeof args === 'object' && !Array.isArray(args) ? args : {}
  }

  async function getOverview() {
    return {
      stats: store.summaryStats(),
      capabilities: dataSource.getCapabilities(),
      regions: TIKTOK_REGIONS,
      categories: TIKTOK_CATEGORIES,
      limits: OPERATIONAL_LIMITS,
      defaultGateCriteria: DEFAULT_GATE_CRITERIA,
      snapshots: store.listSnapshots(),
      settings: store.getSettings(),
    }
  }

  async function queryRank(args = {}) {
    return dataSource.queryRank(asObj(args))
  }

  async function searchProducts(args = {}) {
    return dataSource.searchProducts(asObj(args))
  }

  async function importSnapshot(args = {}) {
    return dataSource.importSnapshot(asObj(args))
  }

  async function getProductDetail(args = {}) {
    return dataSource.getProductDetail(asObj(args))
  }

  async function gateDryRun(args = {}) {
    return threeGate.dryRunEstimate(asObj(args))
  }

  async function createTask(args = {}) {
    const safe = asObj(args)
    const awaitCompletion = safe.awaitCompletion !== false
    return threeGate.createAndRunTask(safe.criteria || safe, {
      estimate: safe.estimate,
      awaitCompletion,
    })
  }

  async function listTasks(args = {}) {
    threeGate.reconcileOrphanTasks?.()
    const tasks = store.listTasks(asObj(args))
    return { count: tasks.length, tasks }
  }

  async function getTask(args = {}) {
    threeGate.reconcileOrphanTasks?.()
    const safe = asObj(args)
    const taskId = String(safe.taskId || safe.id || '').trim()
    if (!taskId) throw new SelectionError('invalid-request', 'taskId is required')
    const task = store.getTask(taskId)
    if (!task) throw new SelectionError('not-found', `Task ${taskId} not found`)
    return { task }
  }

  async function listJobs(args = {}) {
    const jobs = jobRegistry.listJobs(asObj(args))
    return { count: jobs.length, jobs }
  }

  async function getJob(args = {}) {
    const safe = asObj(args)
    const id = String(safe.id || safe.jobId || '').trim()
    if (!id) throw new SelectionError('invalid-request', 'job id is required')
    const job = jobRegistry.getJob(id)
    if (!job) throw new SelectionError('not-found', `Job ${id} not found`)
    return { job }
  }

  async function controlTask(args = {}) {
    const safe = asObj(args)
    args = safe
    const taskId = String(safe.taskId || safe.id || '').trim()
    const action = String(args.action || '').trim()
    if (!taskId) throw new SelectionError('invalid-request', 'taskId is required')
    if (action === 'stop') {
      return { ok: true, task: threeGate.stopTask(taskId) }
    }
    if (action === 'retry_incomplete') {
      return { ok: true, task: await threeGate.retryIncomplete(taskId, { awaitCompletion: args.awaitCompletion !== false }) }
    }
    if (action === 'clone_run') {
      return { ok: true, task: await threeGate.cloneAndRun(taskId, { awaitCompletion: args.awaitCompletion !== false }) }
    }
    if (action === 'override_row') {
      const itemId = String(args.itemId || '').trim()
      const rowAction = String(args.rowAction || '').trim()
      if (!itemId) throw new SelectionError('invalid-request', 'itemId is required for override_row')
      if (rowAction === 'delete') {
        const denied = confirmSelectionAction(args.confirm, '删除三闸判定明细记录')
        if (denied) return denied
      }
      const res = store.overrideGateItem(taskId, itemId, rowAction)
      return { ok: true, ...res, task: store.getTask(taskId) }
    }
    throw new SelectionError('invalid-request', `Unsupported task control action: ${action}`)
  }

  async function listLibrary(args = {}) {
    const items = store.listLibrary(asObj(args)).map(decorateLibraryItem)
    return {
      count: items.length,
      revision: store.revision(),
      items,
    }
  }

  async function ingestProducts(args = {}) {
    args = asObj(args)
    const products = Array.isArray(args.products) ? args.products : args.product ? [args.product] : []
    const res = store.ingestProducts(products, {
      region: args.region,
      source: args.source || 'manual',
      rankPeriod: args.rankPeriod || '',
      sourceDetail: args.sourceDetail || '',
      sourceTaskId: args.sourceTaskId || '',
      checkRiskWords: args.checkRiskWords !== false,
    })
    if (res.added.length > 0 && coverLocalizer) {
      coverLocalizer.scheduleLocalize(res.added)
    }
    return res
  }

  async function updateStatus(args = {}) {
    args = asObj(args)
    const mode = String(args.action || 'status')
    const ids = Array.isArray(args.ids) ? args.ids : args.id ? [args.id] : []
    if (mode === 'enrich_channel') {
      if (ids.length === 0) throw new SelectionError('invalid-request', 'ids array is required')
      const awaitCompletion = args.awaitCompletion !== false
      const job = jobRegistry.createJob({
        kind: 'enrich_channel',
        title: `补全渠道占比 (${ids.length})`,
        targetIds: ids,
        total: ids.length,
        status: 'running',
        items: ids.map((id) => ({ itemId: String(id), status: 'queued' })),
      })
      const execute = async () => {
        const results = []
        for (const id of ids) {
          const item = store.getLibraryItem(id)
          if (!item) {
            results.push({ id, ok: false, error: 'not-found' })
            jobRegistry.markItem(job.id, (e) => e.itemId === String(id), { itemId: String(id), status: 'failed', error: 'not-found' })
            continue
          }
          const res = await dataSource.enrichChannelMetrics(item)
          if (res.ok && res.metrics) {
            store.updateLibraryItem(item.id, { channelMetrics: res.metrics })
            results.push({ id: item.id, productId: item.productId, ok: true, metrics: res.metrics })
            jobRegistry.markItem(job.id, (e) => e.itemId === String(id), { itemId: item.id, productId: item.productId, status: 'completed', error: '' })
          } else {
            results.push({ id: item.id, productId: item.productId, ok: false, error: res.code, message: res.message })
            jobRegistry.markItem(job.id, (e) => e.itemId === String(id), { itemId: item.id, productId: item.productId, status: 'failed', error: res.message || res.code })
          }
        }
        const succeeded = results.filter((r) => r.ok).length
        const failed = results.length - succeeded
        const payload = { total: results.length, succeeded, results, jobId: job.id }
        jobRegistry.completeJob(job.id, {
          status: failed === 0 ? 'completed' : succeeded > 0 ? 'partial' : 'failed',
          result: payload,
          error: failed > 0 && succeeded === 0 ? (results.find((r) => !r.ok)?.message || 'channel-source-unavailable') : '',
        })
        return payload
      }
      if (!awaitCompletion) {
        runInBackground(job.id, execute)
        return { accepted: true, job: jobRegistry.getJob(job.id) }
      }
      return execute()
    }
    return store.batchUpdateStatus(ids, args.selectionStatus, args.reviewNotes)
  }

  async function removeProducts(args = {}) {
    args = asObj(args)
    const denied = confirmSelectionAction(args.confirm, '批量移除选品库商品')
    if (denied) return denied
    const ids = Array.isArray(args.ids) ? args.ids : args.id ? [args.id] : []
    return { ok: true, ...store.removeLibraryItems(ids) }
  }

  async function generateAssets(args = {}) {
    args = asObj(args)
    const kind = String(args.kind || '').trim()
    const awaitCompletion = args.awaitCompletion !== false
    const productIds = Array.isArray(args.productIds) ? args.productIds : args.productId ? [args.productId] : []

    if (kind === 'retry_slot') {
      const plan = assetsPipeline.planRetrySlot({
        itemId: args.itemId,
        slotId: args.slotId,
        kind: args.slotKind || args.mediaKind,
        prompt: args.prompt || '',
        model: args.model || '',
      })
      const job = jobRegistry.createJob({
        kind: 'retry_slot',
        title: `重试${plan.kind === 'video' ? '视频' : '图片'} ${plan.item.productId}`,
        targetId: plan.item.id,
        targetIds: [plan.item.id],
        status: 'running',
        total: 1,
        items: [{
          itemId: plan.item.id,
          productId: plan.item.productId,
          slotId: plan.slot.id,
          kind: plan.kind,
          status: 'generating',
        }],
      })
      const execute = async () => {
        const res = await assetsPipeline.runRetrySlot(plan, {
          onSlotSettled: (item, slot) => {
            jobRegistry.markItem(
              job.id,
              (entry) => entry.slotId === slot.id,
              { itemId: item.id, productId: item.productId, slotId: slot.id, kind: slot.kind, status: slot.status, error: slot.error || '' },
            )
          },
        })
        const payload = { ...res, jobId: job.id }
        jobRegistry.completeJob(job.id, {
          status: res.ok ? 'completed' : 'failed',
          result: payload,
          error: res.ok ? '' : (res.error || '重试失败'),
        })
        return payload
      }
      if (!awaitCompletion) {
        runInBackground(job.id, execute)
        return { accepted: true, job: jobRegistry.getJob(job.id) }
      }
      return execute()
    }

    if (kind === 'script') {
      if (productIds.length === 0) throw new SelectionError('invalid-request', 'productIds array is required')
      if (!awaitCompletion) {
        const job = jobRegistry.createJob({
          kind: 'script',
          title: `生成视频脚本 (${productIds.length})`,
          targetIds: productIds,
          status: 'running',
          total: productIds.length,
          items: productIds.map((id) => ({ itemId: String(id), kind: 'script', status: 'queued' })),
        })
        runInBackground(job.id, async () => {
          const res = await assetsPipeline.generateVideoScript({
            productIds,
            extraSellingPoints: args.extraSellingPoints || '',
          })
          const nextItems = (res.results || []).map((entry) => ({
            itemId: entry.id || entry.productId,
            productId: entry.productId,
            kind: 'script',
            status: entry.ok ? 'completed' : 'failed',
            error: entry.ok ? '' : (entry.error || '脚本生成失败'),
          }))
          jobRegistry.completeJob(job.id, {
            status: res.failed === 0 ? 'completed' : res.succeeded > 0 ? 'partial' : 'failed',
            items: nextItems,
            progress: { completed: res.succeeded, failed: res.failed, total: res.total },
            result: res,
            error: res.failed > 0 && res.succeeded === 0 ? (nextItems.find((x) => x.error)?.error || '脚本生成失败') : '',
          })
        })
        return { accepted: true, job: jobRegistry.getJob(job.id) }
      }
      return assetsPipeline.generateVideoScript({
        productIds,
        extraSellingPoints: args.extraSellingPoints || '',
      })
    }

    if (kind === 'image') {
      const plan = assetsPipeline.planImages({
        productIds,
        countPerProduct: args.countPerProduct,
        skipExisting: args.skipExisting !== false,
        prompt: args.prompt || '',
        model: args.model || '',
      })
      const jobItems = plan.entries.flatMap((entry) =>
        entry.slots.map((slot) => ({
          itemId: entry.item.id,
          productId: entry.item.productId,
          slotId: slot.id,
          kind: 'image',
          status: 'generating',
        })),
      )
      const job = jobRegistry.createJob({
        kind: 'image',
        title: `生成图片 (${plan.planned})`,
        targetIds: plan.entries.map((entry) => entry.item.id),
        status: 'running',
        total: plan.planned,
        items: jobItems,
      })
      const execute = async () => {
        const res = await assetsPipeline.runImagePlan(plan, {
          onSlotSettled: (item, slot) => {
            jobRegistry.markItem(
              job.id,
              (entry) => entry.slotId === slot.id,
              { itemId: item.id, productId: item.productId, slotId: slot.id, kind: 'image', status: slot.status, error: slot.error || '' },
            )
          },
        })
        const created = (res.results || []).reduce((acc, r) => acc + (r.created || 0), 0)
        const failed = (res.results || []).reduce((acc, r) => acc + (r.failed || 0), 0)
        const payload = { ...res, jobId: job.id }
        jobRegistry.completeJob(job.id, {
          status: failed === 0 ? 'completed' : created > 0 ? 'partial' : 'failed',
          result: payload,
          progress: { completed: created, failed, total: plan.planned },
          error: failed > 0 && created === 0 ? '生图失败' : '',
        })
        return payload
      }
      if (!awaitCompletion) {
        runInBackground(job.id, execute)
        return { accepted: true, planned: plan.planned, job: jobRegistry.getJob(job.id) }
      }
      return execute()
    }

    if (kind === 'video') {
      const plan = assetsPipeline.planVideos({
        productIds,
        countPerProduct: args.countPerProduct,
        skipExisting: args.skipExisting !== false,
        useExistingScript: args.useExistingScript !== false,
        prompt: args.prompt || '',
        model: args.model || '',
      })
      const jobItems = plan.entries.flatMap((entry) =>
        entry.slots.map((slot) => ({
          itemId: entry.item.id,
          productId: entry.item.productId,
          slotId: slot.id,
          kind: 'video',
          status: 'generating',
        })),
      )
      const job = jobRegistry.createJob({
        kind: 'video',
        title: `生成视频 (${plan.planned})`,
        targetIds: plan.entries.map((entry) => entry.item.id),
        status: 'running',
        total: plan.planned,
        items: jobItems,
      })
      const execute = async () => {
        const res = await assetsPipeline.runVideoPlan(plan, {
          onSlotSettled: (item, slot) => {
            jobRegistry.markItem(
              job.id,
              (entry) => entry.slotId === slot.id,
              { itemId: item.id, productId: item.productId, slotId: slot.id, kind: 'video', status: slot.status, error: slot.error || '' },
            )
          },
        })
        const created = (res.results || []).reduce((acc, r) => acc + (r.created || 0), 0)
        const failed = (res.results || []).reduce((acc, r) => acc + (r.failed || 0), 0)
        const payload = { ...res, jobId: job.id }
        jobRegistry.completeJob(job.id, {
          status: failed === 0 ? 'completed' : created > 0 ? 'partial' : 'failed',
          result: payload,
          progress: { completed: created, failed, total: plan.planned },
          error: failed > 0 && created === 0 ? '生视频失败' : '',
        })
        return payload
      }
      if (!awaitCompletion) {
        runInBackground(job.id, execute)
        return { accepted: true, planned: plan.planned, job: jobRegistry.getJob(job.id) }
      }
      return execute()
    }

    if (kind === 'sync_omnimux_products') {
      if (productIds.length === 0) throw new SelectionError('invalid-request', 'productIds array is required')
      if (!awaitCompletion) {
        const job = jobRegistry.createJob({
          kind: 'sync_omnimux_products',
          title: `同步商品库 (${productIds.length})`,
          targetIds: productIds,
          status: 'running',
          total: productIds.length,
          items: productIds.map((id) => ({ itemId: String(id), kind: 'sync', status: 'queued' })),
        })
        runInBackground(job.id, async () => {
          const res = await assetsPipeline.syncToOmnimuxProducts({ productIds })
          const failed = res.total - res.succeeded
          const nextItems = (res.results || []).map((entry) => ({
            itemId: entry.id || entry.productId,
            productId: entry.productId,
            kind: 'sync',
            status: entry.ok ? 'completed' : 'failed',
            error: entry.ok ? '' : (entry.error || '同步失败'),
          }))
          jobRegistry.completeJob(job.id, {
            status: failed === 0 ? 'completed' : res.succeeded > 0 ? 'partial' : 'failed',
            items: nextItems,
            progress: { completed: res.succeeded, failed, total: res.total },
            result: res,
            error: failed > 0 && res.succeeded === 0 ? (nextItems.find((x) => x.error)?.error || '同步失败') : '',
          })
        })
        return { accepted: true, job: jobRegistry.getJob(job.id) }
      }
      return assetsPipeline.syncToOmnimuxProducts({ productIds })
    }
    throw new SelectionError('invalid-request', `Unsupported asset generation kind: ${kind}. Expected one of: script, image, video, sync_omnimux_products`)
  }

  async function manageSchedule(args = {}) {
    args = asObj(args)
    const action = String(args.action || 'list').trim()
    if (action === 'list') {
      const schedules = store.listSchedules()
      return { count: schedules.length, schedules }
    }
    if (action === 'create') {
      return { ok: true, schedule: store.createSchedule(args.schedule || args) }
    }
    if (action === 'update') {
      const id = String(args.id || '').trim()
      if (!id) throw new SelectionError('invalid-request', 'schedule id is required')
      return { ok: true, schedule: store.updateSchedule(id, args.patch || args) }
    }
    if (action === 'run_now') {
      const id = String(args.id || '').trim()
      if (!id) throw new SelectionError('invalid-request', 'schedule id is required')
      const awaitCompletion = args.awaitCompletion !== false
      const prepared = typeof scheduler.prepareScheduleRun === 'function'
        ? scheduler.prepareScheduleRun(id, 'manual')
        : null
      if (!prepared) {
        const run = await scheduler.runScheduleNow(id, 'manual')
        return { ok: true, run }
      }
      const job = jobRegistry.createJob({
        kind: 'schedule_run',
        title: `定时选品 ${prepared.schedule.name}`,
        targetId: prepared.schedule.id,
        targetIds: [prepared.schedule.id],
        status: 'running',
        total: 1,
        items: [{ itemId: prepared.schedule.id, status: 'running' }],
      })
      const execute = async () => {
        const run = await scheduler.executeScheduleRun(prepared)
        const ok = run?.status === 'completed'
        jobRegistry.completeJob(job.id, {
          status: ok ? 'completed' : 'failed',
          items: [{ itemId: prepared.schedule.id, status: ok ? 'completed' : 'failed', error: run?.error || '' }],
          progress: { completed: ok ? 1 : 0, failed: ok ? 0 : 1, total: 1 },
          result: { run },
          error: run?.error || '',
        })
        return { ok: true, run, jobId: job.id }
      }
      if (!awaitCompletion) {
        runInBackground(job.id, execute)
        return { ok: true, accepted: true, run: prepared.run, job: jobRegistry.getJob(job.id) }
      }
      return execute()
    }
    if (action === 'delete') {
      const denied = confirmSelectionAction(args.confirm, '删除自动选品定时任务')
      if (denied) return denied
      const id = String(args.id || '').trim()
      if (!id) throw new SelectionError('invalid-request', 'schedule id is required')
      return { ok: true, ...store.removeSchedule(id) }
    }
    throw new SelectionError('invalid-request', `Unsupported schedule action: ${action}. Expected one of: list, create, update, run_now, delete`)
  }

  async function listRuns(args = {}) {
    const runs = store.listRuns(asObj(args))
    return { count: runs.length, runs }
  }

  async function manageRiskWords(args = {}) {
    args = asObj(args)
    const action = String(args.action || 'list').trim()
    if (action === 'list') {
      const words = store.listRiskWords(args)
      return { count: words.length, words }
    }
    if (action === 'add') {
      return { ok: true, word: store.addRiskWord(args) }
    }
    if (action === 'batch_add') {
      const rawTerms = Array.isArray(args.terms) ? args.terms : String(args.terms || '').split(/[\n,，、]+/)
      const added = []
      const skipped = []
      for (const rawTerm of rawTerms) {
        const term = String(rawTerm || '').trim()
        if (!term) continue
        try {
          added.push(store.addRiskWord({ type: args.type, term, zhName: '', source: args.source || '批量导入', enabled: true }))
        } catch (err) {
          skipped.push({ term, reason: err?.message || 'duplicate' })
        }
      }
      return { ok: true, addedCount: added.length, skippedCount: skipped.length, added, skipped }
    }
    if (action === 'update') {
      const id = String(args.id || '').trim()
      if (!id) throw new SelectionError('invalid-request', 'risk word id is required')
      return { ok: true, word: store.updateRiskWord(id, args) }
    }
    if (action === 'delete') {
      const denied = confirmSelectionAction(args.confirm, '删除风险词条')
      if (denied) return denied
      const id = String(args.id || '').trim()
      if (!id) throw new SelectionError('invalid-request', 'risk word id is required')
      return { ok: true, ...store.removeRiskWord(id) }
    }
    throw new SelectionError('invalid-request', `Unsupported risk word action: ${action}. Expected one of: list, add, batch_add, update, delete`)
  }

  async function manageSettings(args = {}) {
    args = asObj(args)
    const action = String(args.action || 'get').trim()
    if (action === 'get') {
      return {
        settings: store.getSettings(),
        limits: OPERATIONAL_LIMITS,
        capabilities: dataSource.getCapabilities(),
      }
    }
    if (action === 'update' || action === 'reset') {
      const patch = action === 'reset' ? { resetPrompts: true } : args.patch || args
      return {
        ok: true,
        settings: store.updateSettings(patch),
      }
    }
    throw new SelectionError('invalid-request', `Unsupported settings action: ${action}. Expected one of: get, update, reset`)
  }

  async function getAssetMedia(args = {}) {
    const { itemId, slotId } = asObj(args)
    const cleanItemId = String(itemId || '').trim()
    const cleanSlotId = String(slotId || '').trim()
    if (!cleanItemId || !cleanSlotId) {
      throw new SelectionError('invalid-request', 'itemId and slotId are required')
    }
    const item = store.getLibraryItem(cleanItemId)
    if (!item) {
      throw new SelectionError('not-found', `Library item ${cleanItemId} not found`)
    }
    let targetPath = ''
    if (cleanSlotId === 'cover') {
      if (!item.localCoverPath || item.coverStatus !== 'ready') {
        throw new SelectionError('not-found', `Cover for item ${cleanItemId} not found`)
      }
      targetPath = item.localCoverPath
    } else {
      const slots = [...(item.generatedImages || []), ...(item.generatedVideos || [])]
      const slot = slots.find((entry) => entry && entry.id === cleanSlotId && entry.status === 'ready' && entry.path)
      if (!slot) {
        throw new SelectionError('not-found', `Media slot ${cleanSlotId} not found`)
      }
      targetPath = slot.path
    }
    let assetsRootReal
    try {
      assetsRootReal = realpathSync(store.paths.assetsDir)
    } catch {
      throw new SelectionError('not-found', 'Assets directory missing')
    }
    let fileReal
    try {
      fileReal = realpathSync(targetPath)
    } catch {
      throw new SelectionError('not-found', 'Media file missing')
    }
    if (!fileReal.startsWith(assetsRootReal + sep)) {
      throw new SelectionError('forbidden', 'Media path escapes assets directory')
    }
    const mime = ASSET_MEDIA_MIME_BY_EXT[extname(fileReal).toLowerCase()]
    if (!mime) {
      throw new SelectionError('invalid-request', 'Unsupported media type')
    }
    let lst
    try {
      lst = lstatSync(fileReal)
    } catch {
      throw new SelectionError('not-found', 'Media file missing')
    }
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new SelectionError('forbidden', 'Media target is not a regular file')
    }
    let fh
    try {
      const nofollowFlag = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0
      fh = await openFile(fileReal, fsConstants.O_RDONLY | nofollowFlag)
    } catch (err) {
      if (err && typeof err === 'object' && (err.code === 'ELOOP' || err.code === 'EACCES' || err.code === 'EPERM')) {
        throw new SelectionError('forbidden', 'Media file rejected')
      }
      throw new SelectionError('not-found', 'Media file missing')
    }
    try {
      const fst = await fh.stat()
      if (!fst.isFile() || fst.dev !== lst.dev || fst.ino !== lst.ino) {
        throw new SelectionError('forbidden', 'Media file changed during validation')
      }
      const header = Buffer.alloc(16)
      const { bytesRead } = await fh.read(header, 0, header.length, 0)
      if (!matchesMediaSignature(mime, header.subarray(0, bytesRead))) {
        throw new SelectionError('invalid-request', 'Media file content does not match declared type')
      }
      return {
        fileHandle: fh,
        absolutePath: fileReal,
        mime,
        size: fst.size,
      }
    } catch (err) {
      await fh.close().catch(() => {})
      throw err
    }
  }

  return {
    getOverview,
    queryRank,
    searchProducts,
    importSnapshot,
    getProductDetail,
    gateDryRun,
    createTask,
    listTasks,
    getTask,
    listJobs,
    getJob,
    controlTask,
    listLibrary,
    ingestProducts,
    updateStatus,
    removeProducts,
    generateAssets,
    getAssetMedia,
    manageSchedule,
    listRuns,
    manageRiskWords,
    manageSettings,
  }
}
