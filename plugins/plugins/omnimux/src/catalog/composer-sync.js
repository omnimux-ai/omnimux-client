/**
 * Keep the composer's text-model list in step with the execution hub.
 *
 * The list the app's model button renders comes from the `llm-pi-ai` provider
 * profile. That namespace declares `omnimux` as a configurable provider, so the
 * list is already a settings surface: writing `providers.omnimux.models` there
 * narrows what the route serves, and the app's own selectors re-read it on
 * `settings/document-updated`. Nothing in the official UI changes — only the
 * list it reads.
 *
 * This module owns that write. It never invents a model, never empties the list
 * because the hub is unreachable, and never throws into plugin startup.
 */

import {
  catalogIds,
  composeComposerModels,
  filterComposerHubRows,
  isRouteReasoningCompatible,
  modelSupportsRequestReasoningEffort,
  sameModelList,
} from './composer-list.js';

import { describeSettingsCached, isSettingsEventBacked } from '../settings/describe-cache.js';
import {
  findDescriptor,
  findPiAiConfigEntry,
  OMNIMUX_PROVIDER,
  PI_AI_NAMESPACE,
  withPiAiDescriptorRetry,
} from '../settings/pi-ai-store.js';

export { findDescriptor, OMNIMUX_PROVIDER, PI_AI_NAMESPACE };

/**
 * One layer's model rows for a provider route.
 *
 * `base` is the composition layer `cordis.patch.yml` writes and no user layer
 * can silently replace; `user` is what a previous sync (or a person editing the
 * official Models page) stored. Field truth comes from `base`; `user` is only
 * read to decide whether a write is needed.
 *
 * @param {unknown} layer
 * @param {string} provider
 * @returns {Array<Record<string, unknown>>}
 */
export function providerModels(layer, provider = OMNIMUX_PROVIDER) {
  const root = layer && typeof layer === 'object' ? /** @type {Record<string, unknown>} */ (layer) : null;
  const providers = root && root.providers && typeof root.providers === 'object'
    ? /** @type {Record<string, unknown>} */ (root.providers)
    : null;
  const profile = providers && providers[provider] && typeof providers[provider] === 'object'
    ? /** @type {Record<string, unknown>} */ (providers[provider])
    : null;
  return Array.isArray(profile?.models) ? /** @type {Array<Record<string, unknown>>} */ (profile.models) : [];
}

/**
 * Read a provider route's configured `reasoning` default from a settings layer.
 * @param {unknown} layer
 * @param {string} provider
 * @returns {string | undefined}
 */
export function providerReasoning(layer, provider = OMNIMUX_PROVIDER) {
  const root = layer && typeof layer === 'object' ? /** @type {Record<string, unknown>} */ (layer) : null;
  const providers = root && root.providers && typeof root.providers === 'object'
    ? /** @type {Record<string, unknown>} */ (root.providers)
    : null;
  const profile = providers && providers[provider] && typeof providers[provider] === 'object'
    ? /** @type {Record<string, unknown>} */ (providers[provider])
    : null;
  const raw = typeof profile?.reasoning === 'string' ? profile.reasoning.trim() : '';
  return raw || undefined;
}

/**
 * One sync attempt's outcome, for logging and tests. `reason` names the branch
 * that ran; only `written` means the document changed.
 * @typedef {{ written: boolean, reason: string, modelIds?: string[], error?: unknown }} ComposerSyncResult
 */

/**
 * Build the sync closure over a settings provider.
 *
 * @param {{
 *   settings: { describe?: Function, update?: Function },
 *   configEditor?: { entries?: Function, edit?: Function },
 *   log?: (event: string, detail?: Record<string, unknown>) => void,
 * }} deps
 * @returns {{ sync: (input: { hubText?: unknown, hiddenIds?: unknown }) => Promise<ComposerSyncResult> }}
 */
export function createComposerListSync(deps) {
  const getSettings = () => (typeof deps?.getSettings === 'function' ? deps.getSettings() : deps?.settings);
  const getConfigEditor = () => (typeof deps?.getConfigEditor === 'function' ? deps.getConfigEditor() : deps?.configEditor);
  const getAgentDefaultModel = () => (typeof deps?.getAgentDefaultModel === 'function' ? deps.getAgentDefaultModel() : deps?.agentDefaultModel);
  const log = typeof deps?.log === 'function' ? deps.log : () => {};

  /**
   * Clear a stale persisted `agentDefaultModel.reasoningEffort` when the
   * default selection points at an `omnimux` model that cannot accept that
   * effort (for example `max` saved under an older route default).
   * @param {Array<Record<string, unknown>>} target
   */
  async function reconcileAgentDefaultReasoning(target) {
    const defaults = getAgentDefaultModel();
    if (!defaults || typeof defaults.currentSelection !== 'function' || typeof defaults.saveSelection !== 'function') {
      return;
    }
    let selection;
    try {
      selection = defaults.currentSelection();
    } catch (error) {
      log('composer-default-reasoning-read-failed', { message: error instanceof Error ? error.message : String(error) });
      return;
    }
    if (!selection || typeof selection !== 'object') return;
    if (selection.provider !== OMNIMUX_PROVIDER) return;
    const modelId = typeof selection.model === 'string' ? selection.model.trim() : '';
    const effort = typeof selection.reasoningEffort === 'string' ? selection.reasoningEffort.trim() : '';
    if (!modelId || !effort) return;
    const row = target.find((item) => item && item.id === modelId);
    if (!row || modelSupportsRequestReasoningEffort(row, effort)) return;
    try {
      await defaults.saveSelection({ provider: OMNIMUX_PROVIDER, model: modelId });
      log('composer-default-reasoning-cleared', { model: modelId, clearedEffort: effort });
    } catch (error) {
      log('composer-default-reasoning-clear-failed', {
        model: modelId,
        clearedEffort: effort,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  function configEntry() {
    return findPiAiConfigEntry(getConfigEditor(), {
      onError: (error) => {
        log('composer-list-config-entries-failed', { message: error instanceof Error ? error.message : String(error) });
      },
    });
  }

  /**
   * Fallback for hosts where `settings.describe()` does not expose the
   * `llm-pi-ai` form. The official config editor still owns the active profile
   * entry; editing that entry preserves the provider's credential/address
   * fields and writes only the model list.
   *
   * @param {{ hubText?: unknown, hiddenIds?: unknown }} input
   * @returns {Promise<ComposerSyncResult>}
   */
  async function syncViaConfigEditor(input) {
    const configEditor = getConfigEditor();
    if (!configEditor || typeof configEditor.edit !== 'function') {
      return { written: false, reason: 'namespace-absent' };
    }
    const entry = configEntry();
    if (!entry) return { written: false, reason: 'namespace-absent' };

    const eligibleHub = filterComposerHubRows(input?.hubText);
    if (catalogIds(eligibleHub).length === 0) return { written: false, reason: 'hub-empty' };

    try {
      const current = providerModels(entry.options?.config);
      const currentReasoning = providerReasoning(entry.options?.config);
      const target = composeComposerModels({
        hubText: eligibleHub,
        shippedModels: current,
        hiddenIds: input?.hiddenIds,
      });
      if (target.length === 0) return { written: false, reason: 'hidden-all' };
      const modelsChanged = !sameModelList(current, target);
      const clearReasoning = currentReasoning !== undefined && !isRouteReasoningCompatible(target, currentReasoning);
      if (!modelsChanged && !clearReasoning) {
        await reconcileAgentDefaultReasoning(target);
        return { written: false, reason: 'unchanged', modelIds: target.map((row) => String(row.id)) };
      }
      await configEditor.edit(entry, (raw, inherited) => {
        const config = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        const providers = config.providers && typeof config.providers === 'object' && !Array.isArray(config.providers)
          ? config.providers
          : {};
        const inheritedProviders = inherited && typeof inherited === 'object'
          && !Array.isArray(inherited)
          && inherited.providers && typeof inherited.providers === 'object' && !Array.isArray(inherited.providers)
          ? inherited.providers
          : {};
        const inheritedOmnimux = inheritedProviders[OMNIMUX_PROVIDER]
          && typeof inheritedProviders[OMNIMUX_PROVIDER] === 'object'
          && !Array.isArray(inheritedProviders[OMNIMUX_PROVIDER])
          ? inheritedProviders[OMNIMUX_PROVIDER]
          : {};
        const previous = providers[OMNIMUX_PROVIDER] && typeof providers[OMNIMUX_PROVIDER] === 'object'
          && !Array.isArray(providers[OMNIMUX_PROVIDER])
          ? providers[OMNIMUX_PROVIDER]
          : {};
        const nextOmnimux = { ...inheritedOmnimux, ...previous, models: target };
        if (!isRouteReasoningCompatible(target, nextOmnimux.reasoning)) {
          delete nextOmnimux.reasoning;
        }
        return {
          ...config,
          providers: {
            ...providers,
            [OMNIMUX_PROVIDER]: nextOmnimux,
          },
        };
      });
      await reconcileAgentDefaultReasoning(target);
      log('composer-list-written', { count: target.length, via: 'config-editor', clearedReasoning: clearReasoning });
      return { written: true, reason: 'written', modelIds: target.map((row) => String(row.id)) };
    } catch (error) {
      log('composer-list-write-failed', { message: error instanceof Error ? error.message : String(error) });
      return { written: false, reason: 'write-failed', error };
    }
  }

  /**
   * Bring the composer list in line with the hub. Idempotent: an already-matching
   * list is not rewritten.
   *
   * @param {{ hubText?: unknown, hiddenIds?: unknown }} input
   * @returns {Promise<ComposerSyncResult>}
   */
  async function sync(input) {
    const settings = getSettings();
    const configEditor = getConfigEditor();
    const settingsUsable = settings
      && typeof settings.describe === 'function'
      && typeof settings.update === 'function';
    if (!settingsUsable) {
      if (!configEditor) return { written: false, reason: 'settings-unavailable' };
      return syncViaConfigEditor(input);
    }

    const eligibleHub = filterComposerHubRows(input?.hubText);
    const hubIds = catalogIds(eligibleHub);
    // An empty hub bucket is "no information", not "the user wants nothing":
    // a cold hub, an unreadable contract, or a host that has not finished
    // loading must never empty a working list. Keep the last accepted one.
    if (hubIds.length === 0) return { written: false, reason: 'hub-empty' };

    // Fast unchanged check against the event-invalidated descriptor cache; only
    // enter the fresh describe-and-retry write path when a mutation is needed.
    if (isSettingsEventBacked(settings)) {
      try {
        const cachedDesc = findDescriptor(describeSettingsCached(settings), PI_AI_NAMESPACE);
        if (cachedDesc) {
          const cachedTarget = composeComposerModels({
            hubText: eligibleHub,
            shippedModels: providerModels(cachedDesc.base),
            hiddenIds: input?.hiddenIds,
          });
          if (cachedTarget.length === 0) return { written: false, reason: 'hidden-all' };
          const cachedCurrent = providerModels(cachedDesc.user);
          const cachedUserReasoning = providerReasoning(cachedDesc.user);
          const cachedBaseReasoning = providerReasoning(cachedDesc.base);
          const cachedClearReasoning = (cachedUserReasoning !== undefined && !isRouteReasoningCompatible(cachedTarget, cachedUserReasoning))
            || (cachedBaseReasoning !== undefined && !isRouteReasoningCompatible(cachedTarget, cachedBaseReasoning));
          if (sameModelList(cachedCurrent, cachedTarget) && !cachedClearReasoning) {
            await reconcileAgentDefaultReasoning(cachedTarget);
            return { written: false, reason: 'unchanged', modelIds: cachedTarget.map((row) => String(row.id)) };
          }
        }
      } catch (err) {
        console.debug?.('omnimux: cached settings describe skipped, retrying via descriptor helper', err instanceof Error ? err.message : String(err));
      }
    }

    // A concurrent writer moves the revision; re-read and recompose once rather
    // than overwrite a change this sync never saw.
    const result = await withPiAiDescriptorRetry(settings, async (descriptor) => {
      const target = composeComposerModels({
        hubText: eligibleHub,
        shippedModels: providerModels(descriptor.base),
        hiddenIds: input?.hiddenIds,
      });
      // The hub lists models but the user hid every one of them. Writing an
      // empty list would leave the composer with nothing usable, so keep the
      // last accepted one and report the distinct reason instead.
      if (target.length === 0) return { written: false, reason: 'hidden-all' };

      const current = providerModels(descriptor.user);
      const modelsChanged = !sameModelList(current, target);
      const userReasoning = providerReasoning(descriptor.user);
      const baseReasoning = providerReasoning(descriptor.base);
      const userReasoningIncompatible = userReasoning !== undefined
        && !isRouteReasoningCompatible(target, userReasoning);
      const baseReasoningIncompatible = baseReasoning !== undefined
        && !isRouteReasoningCompatible(target, baseReasoning);
      const clearReasoning = userReasoningIncompatible || baseReasoningIncompatible;

      if (!modelsChanged && !clearReasoning) {
        await reconcileAgentDefaultReasoning(target);
        return { written: false, reason: 'unchanged', modelIds: target.map((row) => String(row.id)) };
      }

      let clearedReasoning = false;
      if (clearReasoning) {
        if (baseReasoningIncompatible) {
          if (configEditor && typeof configEditor.edit === 'function') {
            return syncViaConfigEditor(input);
          }
          // SettingsForms.mutate restores inherited `base` values on `unset`;
          // calling `mutate` without `configEditor` would re-trigger
          // `settings/document-updated` in a loop without removing `base.reasoning`.
          if (modelsChanged) {
            await settings.update(
              PI_AI_NAMESPACE,
              { providers: { [OMNIMUX_PROVIDER]: { models: target } } },
              descriptor.revision,
            );
          } else {
            log('composer-reasoning-unset-unsupported', { effectiveReasoning: baseReasoning });
            await reconcileAgentDefaultReasoning(target);
            return { written: false, reason: 'reasoning-unset-unsupported', modelIds: target.map((row) => String(row.id)) };
          }
        } else if (typeof settings.mutate === 'function') {
          const ops = [];
          if (modelsChanged) {
            ops.push({ op: 'set', path: ['providers', OMNIMUX_PROVIDER, 'models'], value: target });
          }
          ops.push({ op: 'unset', path: ['providers', OMNIMUX_PROVIDER, 'reasoning'] });
          await settings.mutate(PI_AI_NAMESPACE, ops, descriptor.revision);
          clearedReasoning = true;
        } else if (configEditor && typeof configEditor.edit === 'function') {
          return syncViaConfigEditor(input);
        } else if (modelsChanged) {
          await settings.update(
            PI_AI_NAMESPACE,
            { providers: { [OMNIMUX_PROVIDER]: { models: target } } },
            descriptor.revision,
          );
        } else {
          log('composer-reasoning-unset-unsupported', { effectiveReasoning: userReasoning });
          await reconcileAgentDefaultReasoning(target);
          return { written: false, reason: 'reasoning-unset-unsupported', modelIds: target.map((row) => String(row.id)) };
        }
      } else {
        await settings.update(
          PI_AI_NAMESPACE,
          { providers: { [OMNIMUX_PROVIDER]: { models: target } } },
          descriptor.revision,
        );
      }
      await reconcileAgentDefaultReasoning(target);
      log('composer-list-written', { count: target.length, clearedReasoning });
      return { written: true, reason: 'written', modelIds: target.map((row) => String(row.id)) };
    });

    if (result.status === 'ok') return result.value;
    if (result.status === 'describe-failed') return { written: false, reason: 'describe-failed', error: result.error };
    if (result.status === 'absent') return syncViaConfigEditor(input);

    // A host may report the namespace in describe() but still refuse the
    // form write. Fall back to the official profile editor before giving up.
    const fallback = await syncViaConfigEditor(input);
    if (fallback.written || fallback.reason === 'unchanged') return fallback;
    // A refused write leaves the previous list serving. Report it; never
    // retry with a smaller list and never clear the list to "recover".
    const stale = Boolean(result.error && typeof result.error === 'object' && result.error.code === 'SETTINGS_CONFLICT');
    log('composer-list-write-failed', { message: result.error instanceof Error ? result.error.message : String(result.error) });
    return { written: false, reason: stale ? 'conflict' : 'write-failed', error: result.error };
  }

  return { sync };
}
