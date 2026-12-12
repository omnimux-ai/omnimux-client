/**
 * "存为配方": hand one analysed inspiration to a fresh chat session as a prefilled draft that asks the
 * Agent to turn the deconstruction into a replication recipe and save it with `clip_recipe_save`.
 *
 * Same red lines as the replicate CTA: nothing is sent (the user submits), the library tab stays open,
 * and a failure surfaces through the shared CTA status keys. Pure helpers here, DOM work stays in
 * `replicate-to-chat.js`.
 */
import { hasRenderableLegacyAnalysis } from '../analysis-input.js'
import { oneClickReplicate } from './replicate-to-chat.js'

export const RECIPE_SKILL = 'clip-recreate'

/** True once a deconstruction result exists (a finished analysis entry or the legacy field). */
export function hasCompletedAnalysis(row) {
  if (!row || typeof row !== 'object') return false
  if (row.analysis_results && typeof row.analysis_results === 'object') {
    if (Object.values(row.analysis_results).some((entry) => entry?.status === 'done' && entry?.result)) return true
  }
  return hasRenderableLegacyAnalysis(row.deconstruction) || hasRenderableLegacyAnalysis(row.analysis)
}

function isVideoRow(row) {
  const type = String(row?.type || row?.content_shape || '').toLowerCase()
  return type === 'video' || Boolean(row?.local_paths && typeof row.local_paths === 'object' && row.local_paths.video)
}

/** A local video that is simply not deconstructed yet: the only case where "先完成拆解" is the right hint. */
export function awaitingAnalysis(row) {
  if (!row || typeof row !== 'object') return false
  return Boolean(row.is_local) && row.import_status !== 'importing' && isVideoRow(row) && !hasCompletedAnalysis(row)
}

/** Enabled only for a local, finished, video inspiration that is not still importing. */
export function canSaveRecipe(row) {
  if (!row || typeof row !== 'object') return false
  if (!row.is_local) return false
  if (row.import_status === 'importing') return false
  return isVideoRow(row) && hasCompletedAnalysis(row)
}

export const RECIPE_PROMPT_BODY = '把这条灵感沉淀成复刻配方：先读取它的拆解结果，再用抽帧与节拍分析核对分镜时间，写成 omnimux.replication-recipe/v0.1，用 clip_recipe_save 先校验再保存到资产库。只保存配方，不套用商品，不导出成片。'

export function buildRecipePrompt() {
  return `/${RECIPE_SKILL}\n\n${RECIPE_PROMPT_BODY}`
}

/**
 * @param {Record<string, any>} row
 * @param {Parameters<typeof oneClickReplicate>[1]} [io]
 */
export function saveRecipeToChat(row, io = {}) {
  if (!canSaveRecipe(row)) return Promise.resolve({ ok: false, error: 'not-ready' })
  // A row replicated before carries creation_reference; never let that route this action
  // through the replication prompt or its reference attachments.
  return oneClickReplicate({ ...row, creation_reference: undefined }, { ...io, prompt: buildRecipePrompt() })
}

/** The replicate status line reads "正在准备复刻", which is wrong while saving a recipe; failures still surface. */
export function withoutReplicatingStatus(report) {
  return (key) => { if (key !== 'card.cta.replicating') report(key) }
}
