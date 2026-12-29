/**
 * Material generator executor: dispatches generative material nodes through the
 * GenerationGateway seam (key: 'material:generate').
 *
 * All non-generative / pass-through logic has been cleanly separated into
 * `importExecutor.ts`.
 */

import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { assertProjectWriteSafe } from '../../projects/paths.ts';
import type { ResolveExecutionProjectFile } from './executionMediaSource.ts';
import { collectMaterialSlotInputs } from './materialSlotInputs.ts';
import { resolveGenerationPrompt } from '../../shared/graph/generationPrompt.ts';
import { effectiveVideoAssetFields, narrowModelByLineConstraints } from '../../shared/validation/lineConstraints.ts';
import { directoryChannelGroups, resolveLineConstraints } from '../../shared/validation/channelGroups.ts';
import { parseModelAndGroup, readChannelRouting } from '../../shared/validation/channelRouting.ts';
import { readVisualLineSelection } from '../../shared/validation/executionReadiness.ts';
import { readPreparedExecutionInputs } from '../../shared/graph/feedSlot/prepareExecutionSlotGraph.ts';
import type { CapabilityCatalog, GenerationErrorDetail } from '../../shared/api.ts';
import {
  buildGenerationErrorDetailFromCatalog,
  extractGenerationErrorDetail,
} from '../../shared/validation/generationErrorDetail.ts';
import { compileMultimodalPrompt, PROMPT_REF_REGEX } from './multimodalCompiler.ts';
import {
  collectAssignedMediaSlotRefs,
  MOCK_PROMPT_SENTINEL,
} from '../../shared/validation/promptTemplate.ts';
import { orderMediaSlotItemsForDisplay } from '../../shared/graph/slotDisplayOrder.ts';
import type { AwaitTaskResult, GenerationGateway, SubmitRequest } from '../seam/gateway';
import { SeamGatewayError } from '../seam/SeamGatewayError.ts';
import { openWorkflowSubmission } from '../seam/submitGuard.ts';
import { validateGeneratedResult } from '../seam/generatedResult.ts';
import { reconcileUpstreamTask } from './upstreamReconcile.ts';
import type {
  NodeExecutor,
  NodeOutput,
} from '../executors/registry';

/** Deterministic per-node fail switch for the M3 mock path (node data flag). */
function readMockFail(nodeData: Record<string, unknown>): boolean {
  return nodeData.mockFail === true;
}

function isUpstreamTerminalError(error: unknown): boolean {
  if (error instanceof SeamGatewayError) {
    return error.code === 'omnimux-failed' || error.code === 'omnimux-task-timeout' || error.code === 'omnimux-invalid-response';
  }
  if (!error || typeof error !== 'object') return false;
  const coded = error as { code?: unknown };
  return coded.code === 'omnimux-failed' || coded.code === 'omnimux-task-timeout' || coded.code === 'omnimux-invalid-response';
}

function readString(source: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = source?.[key];
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function readDuration(data: Record<string, unknown>): number | undefined {
  const fromParams = (data.params as Record<string, unknown> | undefined)?.duration;
  if (typeof fromParams === 'number') return fromParams;
  if (typeof data.duration === 'number') return data.duration;
  return undefined;
}

function readNumber(source: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = source?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readBoolean(source: Record<string, unknown> | undefined, key: string): boolean | undefined {
  const value = source?.[key];
  return typeof value === 'boolean' ? value : undefined;
}

function readRouting(params: Record<string, unknown> | undefined, catalog: CapabilityCatalog,
  capability: SubmitRequest['capability']): Pick<SubmitRequest, 'strategy' | 'allowedGroups'> {
  const visual = capability === 'image' || capability === 'video';
  const model = readString(params, 'model') ?? catalog.defaults?.[capability];
  const inlineGroup = parseModelAndGroup(model).group;
  const intent = readChannelRouting(params?.routing, inlineGroup);
  const line = visual ? readVisualLineSelection(catalog, { ...params, model }) : undefined;
  if (line?.message) {
    const detail = buildGenerationErrorDetailFromCatalog({
      catalog,
      outputType: capability,
      modelId: model,
      routing: params?.routing,
      operationId: readString(params, 'operation'),
      code: 'line_selection_required',
    });
    throw new SeamGatewayError('line_selection_required', line.message, detail);
  }
  const groups = line?.requestGroups ?? (intent.allowedGroups.length ? intent.allowedGroups
    : intent.pinnedGroup ? [intent.pinnedGroup] : []);
  return { ...(intent.strategy ? { strategy: intent.strategy } : {}), ...(groups.length ? { allowedGroups: groups } : {}) };
}

function readMaterialType(nodeData: Record<string, unknown>): 'text' | 'image' | 'video' | 'audio' {
  const value = nodeData.materialType;
  if (value === 'image' || value === 'video' || value === 'audio') return value;
  return 'text';
}

function extFor(capability: 'text' | 'image' | 'video' | 'audio'): string {
  if (capability === 'image') return 'png';
  if (capability === 'video') return 'mp4';
  if (capability === 'audio') return 'mp3';
  return 'txt';
}

export function createMaterialGatewayExecutor(opts: {
  gateway: GenerationGateway;
  resolveProjectFile?: ResolveExecutionProjectFile;
}): NodeExecutor {
  return {
    key: 'material:generate',
    async execute(node, ctx): Promise<NodeOutput> {
      const gateway = ctx.gateway ?? opts.gateway;
      const prepared = readPreparedExecutionInputs(node.data);
      const runSnapshot = ctx.runSnapshot ?? prepared?.snapshot;
      const data = structuredClone(node.data ?? {});
      const params = runSnapshot?.params ?? data.params as Record<string, unknown> | undefined;
      // A persisted task belongs to the hub; collecting it needs no source or catalog.
      const capability = readMaterialType(data);
      const fileId = createHash('sha256').update(node.id).digest('hex');
      const dest = join(ctx.mediaDir, `${fileId}-${randomUUID()}.${extFor(capability)}`);
      assertProjectWriteSafe(dest, ctx.mediaDir);

      /**
       * Shared tail of both paths: validate the settled result, hand it to the
       * project store and describe the node output.
       *
       * @param record.prompt Prompt recorded with the artifact. The reconcile
       *   path records the resolved prompt without multimodal recompilation,
       *   because its request was compiled and submitted by another process.
       */
      const finalizeMedia = async (
        settled: AwaitTaskResult,
        record: { prompt: string; modelId?: string },
      ): Promise<NodeOutput> => {
        ctx.signal?.throwIfAborted();
        const metadata = validateGeneratedResult(settled, capability, dest);
        ctx.reportProgress?.(90, '生成完成');
        const simulated = settled.simulated === true;

        if (capability === 'text') {
          return {
            text: settled.text!,
            ...(simulated ? { simulated: true } : {}),
          };
        }

        if (ctx.persistGenerated) {
          const persisted = await ctx.persistGenerated({
            nodeId: node.id,
            nodeType: node.type,
            tmpAbs: dest,
            materialType: capability,
            prompt: record.prompt,
            modelId: record.modelId,
          });
          return {
            relativePath: persisted.relativePath,
            ...(persisted.relPath ? { relPath: persisted.relPath } : {}),
            ...(persisted.sha256 ? { sha256: persisted.sha256 } : {}),
            assetId: persisted.assetId,
            ...(simulated ? { simulated: true } : {}),
            mediaAssets: [{
              type: capability,
              url: persisted.url,
              relativePath: persisted.relativePath,
              ...(persisted.relPath ? { relPath: persisted.relPath } : {}),
              ...(persisted.sha256 ? { sha256: persisted.sha256 } : {}),
              assetId: persisted.assetId,
              ...metadata,
              ...(persisted.mimeType ? { mimeType: persisted.mimeType } : {}),
              ...(persisted.sizeBytes != null ? { sizeBytes: persisted.sizeBytes } : {}),
              ...(persisted.durationSec != null ? { durationSec: persisted.durationSec } : {}),
            }],
          };
        }

        const url = ctx.toPublicUrl ? ctx.toPublicUrl(settled.url) : settled.url;
        return {
          ...(simulated ? { simulated: true } : {}),
          ...(settled.relativePath ? { relativePath: settled.relativePath } : {}),
          ...(settled.assetId ? { assetId: settled.assetId } : {}),
          mediaAssets: [{ type: capability, url, ...metadata,
            ...(settled.relativePath ? { relativePath: settled.relativePath } : {}),
            ...(settled.assetId ? { assetId: settled.assetId } : {}),
          }],
        };
      };

      // #1382: a recovered node may already own an upstream task. Reconciling it
      // reuses that work; preparing the request instead would re-validate inputs
      // the hub no longer needs (and may no longer have), and submitting again
      // would discard a finished artifact and bill a second time.
      const upstreamTaskRef = ctx.readUpstreamTask?.();
      if (upstreamTaskRef) {
        const outcome = await reconcileUpstreamTask({
          gateway,
          ref: upstreamTaskRef,
          dest,
          signal: ctx.signal,
          capability,
        });
        ctx.signal?.throwIfAborted();
        if (outcome.kind === 'downloaded') {
          const output = await finalizeMedia(outcome.result, {
            prompt: upstreamTaskRef.omittedNodePrompt ? '' : resolveGenerationPrompt(data),
            modelId: readString(params, 'model'),
          });
          ctx.clearUpstreamTask?.('completed');
          return output;
        }
        // Only clear the reference for confirmed terminal upstream failures;
        // keep it for transient network/auth interruptions so recovery can resume.
        if (outcome.kind === 'failed') {
          if (isUpstreamTerminalError(outcome.error)) {
            ctx.clearUpstreamTask?.();
          }
          throw outcome.error;
        }
        ctx.clearUpstreamTask?.();
        throw new Error('原生成任务无法取回；请重新确认完整输入后创建新的生成任务');
      }

      const blocked = prepared?.assignment.blocked[0];
      if (blocked) throw new SeamGatewayError(blocked.code, blocked.message ?? '当前输入尚不满足生成要求');
      const enrichAndRethrow = (
        error: unknown,
        errCtx: {
          catalog?: CapabilityCatalog;
          modelId?: string;
          groupId?: string;
          routing?: unknown;
          operationId?: string;
        } = {},
      ): never => {
        if (!ctx.signal?.aborted) {
          const baseDetail = extractGenerationErrorDetail(error);
          const errCode = error instanceof SeamGatewayError
            ? error.code
            : (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
                ? (error as { code: string }).code
                : undefined);
          const enriched = errCtx.catalog
            ? buildGenerationErrorDetailFromCatalog({
                catalog: errCtx.catalog,
                outputType: capability,
                modelId: errCtx.modelId ?? readString(params, 'model'),
                groupId: errCtx.groupId,
                routing: errCtx.routing ?? params?.routing,
                operationId: errCtx.operationId ?? readString(params, 'operation'),
                code: errCode,
                baseDetail,
              })
            : baseDetail;
          if (enriched) {
            if (error instanceof SeamGatewayError) {
              throw error.withDetails(enriched);
            }
            if (error instanceof Error) {
              (error as Error & { details?: GenerationErrorDetail }).details = enriched;
            }
          }
        }
        throw error;
      };

      const inputs = { ...ctx, runSnapshot, upstreamOutputs: structuredClone(ctx.upstreamOutputs), upstreamBindings: structuredClone(ctx.upstreamBindings) };
      const submission = ctx.submission ?? await openWorkflowSubmission(gateway, ctx.catalog);
      const catalog = submission.catalog;
      let upstream: ReturnType<typeof collectMaterialSlotInputs>;
      let routing: ReturnType<typeof readRouting>;
      try {
        upstream = collectMaterialSlotInputs(data, inputs, catalog, opts.resolveProjectFile);
        routing = readRouting(params, catalog, capability);
      } catch (error) {
        enrichAndRethrow(error, {
          catalog,
          modelId: readString(params, 'model'),
          routing: params?.routing,
          operationId: readString(params, 'operation'),
        });
        throw error;
      }
      if (!runSnapshot && data.inputBindingVersion !== 1 && capability === 'audio' && upstream.texts.length && resolveGenerationPrompt(data).trim()) {
        throw new Error('当前音频任务不能分别表达上游正文和本地要求；请保留一个正文来源并调整音色、语速等参数');
      }
      // Upstream reference mapping (multi-modal references + audioTrack + backward compatibility)
      const references = [...upstream.references];
      const managed = upstream.managedGroup;
      const inputReferences = [...references, ...(upstream.audioTrack ? [upstream.audioTrack] : [])];
      const activePromptSources = new Set((runSnapshot
        ? [...runSnapshot.assigned, ...runSnapshot.deferred]
        : [...inputReferences, ...(upstream.textInputs ?? [])]).map(item => item.sourceNodeId));
      const projectPrompt = (prompt: string | undefined) => runSnapshot || managed ? prompt?.replace(PROMPT_REF_REGEX, (token, sourceId) =>
        activePromptSources.has(sourceId) ? token : '') : prompt;
      const rawPrompt = projectPrompt(upstream.prompt) ?? '';

      // Compile multimodal prompt (Issue #714 / T05)
      const modelId = upstream.modelId ?? readString(params, 'model');
      const modelDef = catalog.models?.find((m) => m.id === modelId) as Record<string, unknown> | undefined;
      const supportsInterleaved = Boolean(
        modelDef?.supportsInterleaved ||
        (!managed && params?.supportsInterleaved)
      );

      const upstreamOutputs = new Map(inputReferences.flatMap(ref => ref.sourceNodeId
        ? [[ref.sourceNodeId, { mediaUrl: ref.pathOrUrl, mimeType: ref.mimeType }] as const] : []));

      const explicitEdgeOrder = Array.isArray(data.slotDisplayOrder)
        ? data.slotDisplayOrder.filter((id): id is string => typeof id === 'string')
        : undefined;
      const displayOrderedReferences = orderMediaSlotItemsForDisplay(
        upstream.slotLayout,
        inputReferences,
        (ref) => ({
          slot: ref.targetSlot,
          edgeId: ref.edgeId,
          sourceNodeId: ref.sourceNodeId,
          mediaType: ref.type,
        }),
        { explicitEdgeOrder },
      );
      const assignedReferences = collectAssignedMediaSlotRefs(displayOrderedReferences);
      const compiled = compileMultimodalPrompt({
        rawPrompt,
        assignedReferences,
        ignoreMockSentinel: !String(upstream.localText ?? resolveGenerationPrompt(data)).includes(MOCK_PROMPT_SENTINEL),
        // The resolved Slot population alone authorizes media consumption, not legacy caches.
        slotState: undefined,
        upstreamOutputs,
        modelContract: {
          supportsInterleaved,
          category: capability,
        },
      });

      const prompt = compiled.cleanedPrompt;

      // Tokens annotate the prompt; they cannot add media beyond the resolved Slot set.

      const audioTrack = upstream.audioTrack;
      const image = references.find((r) => r.type === 'image')?.pathOrUrl || undefined;
      const audio = references.find((r) => r.type === 'audio')?.pathOrUrl || audioTrack?.pathOrUrl;

      const orderedReferences = displayOrderedReferences.filter((ref) => ref !== upstream.audioTrack);
      const request: SubmitRequest = {
        capability,
        prompt,
        ...(runSnapshot || data.inputBindingVersion === 1 ? {
          localText: projectPrompt(upstream.localText),
          textInputs: upstream.textInputs?.map(input => ({ ...input, textContent: projectPrompt(input.textContent) ?? '' })),
        } : {}),
        interleavedParts: compiled.interleavedParts && compiled.interleavedParts.length > 0
          ? compiled.interleavedParts
          : undefined,
        ...(managed ? {} : { image, audio }),
        references: orderedReferences.length > 0 ? orderedReferences : undefined,
        audioTrack,
        duration: managed ? readNumber(params, 'duration')
          : upstream.documentDuration ?? (runSnapshot ? readNumber(params, 'duration') : readDuration(data)),
        operation: upstream.operationId,
        model: upstream.modelId,
        resolution: readString(params, 'resolution'),
        resolutionLimit: readNumber(params, 'resolutionLimit'),
        fps: readNumber(params, 'fps'),
        bitrateLevel: readString(params, 'bitrateLevel'),
        bitrate: readNumber(params, 'bitrate'),
        scene: readString(params, 'scene'),
        enhanceStyle: readString(params, 'enhanceStyle'),
        quality: readString(params, 'quality'),
        background: readString(params, 'background'),
        n: readNumber(params, 'n'),
        aspectRatio: readString(params, 'aspectRatio'),
        voice: readString(params, 'voice'),
        style: readString(params, 'style'),
        instrumental: readBoolean(params, 'instrumental'),
        speed: readNumber(params, 'speed'),
        format: readString(params, 'format') ?? (capability === 'audio' ? readString(params, 'outputFormat') : undefined),
        emo_control_method: readString(params, 'emo_control_method'),
        emo_happy: readNumber(params, 'emo_happy'),
        emo_sad: readNumber(params, 'emo_sad'),
        emo_angry: readNumber(params, 'emo_angry'),
        sound: readBoolean(params, 'sound'),
        seed: readNumber(params, 'seed'),
        watermark: readBoolean(params, 'watermark'),
        outputFormat: readString(params, 'outputFormat'),
        referenceTaskType: readString(params, 'referenceTaskType'),
        generationType: readString(params, 'generationType'),
        returnLastFrame: readBoolean(params, 'returnLastFrame'),
        webSearch: readBoolean(params, 'webSearch'),
        nsfwCheck: readBoolean(params, 'nsfwCheck'),
        fileUrl: readString(params, 'fileUrl'),
        linkUrl: readString(params, 'linkUrl'),
        ...(managed ? {
          allowedGroups: [managed.wireGroup ?? managed.id],
          effectiveVideoVersion: upstream.effectiveVideoVersion,
        } : routing),
        dest,
        signal: ctx.signal,
        mockFail: readMockFail(data),
      };
      if (upstream.variant) {
        for (const key of [
          'duration', 'resolution', 'resolutionLimit', 'fps', 'bitrateLevel', 'bitrate', 'scene', 'enhanceStyle',
          'quality', 'background', 'n', 'aspectRatio', 'voice', 'style', 'instrumental',
          'speed', 'format', 'emo_control_method', 'emo_happy', 'emo_sad', 'emo_angry', 'sound', 'seed', 'watermark', 'outputFormat', 'referenceTaskType', 'generationType',
          'returnLastFrame', 'webSearch', 'nsfwCheck',
        ] as const) {
          if (!Object.hasOwn(upstream.variant.parameters ?? {}, key)) delete request[key];
        }
        const urlInputs = effectiveVideoAssetFields(upstream.variant);
        for (const key of ['fileUrl', 'linkUrl'] as const) {
          if (!urlInputs.includes(key)) delete request[key];
        }
      }
      if (capability === 'image' && request.background !== undefined) {
        const ops = Array.isArray(modelDef?.operations)
          ? (modelDef.operations as Array<{ id?: string; aliases?: string[]; parameters?: Record<string, unknown> }>)
          : [];
        const opDef = upstream.variant ?? ops.find(
          (op) => op?.id === upstream.operationId
            || (Array.isArray(op?.aliases) && op.aliases.includes(upstream.operationId ?? '')),
        );
        const lineConstraints = modelId
          ? resolveLineConstraints(modelId, params?.routing, directoryChannelGroups(catalog, modelId))
          : undefined;
        const baseOpParams = opDef?.parameters && typeof opDef.parameters === 'object'
          ? opDef.parameters
          : undefined;
        const effectiveOpParams = modelId && baseOpParams && lineConstraints?.parameters && Object.keys(lineConstraints.parameters).length > 0
          ? ((narrowModelByLineConstraints({ id: modelId, parameters: baseOpParams }, modelId, lineConstraints).parameters as Record<string, unknown> | undefined) ?? baseOpParams)
          : baseOpParams;
        const bgDef = effectiveOpParams && Object.hasOwn(effectiveOpParams, 'background')
          ? (effectiveOpParams.background as { supported?: unknown; fixed?: unknown; options?: unknown } | undefined)
          : undefined;
        const lineBgConstraint = lineConstraints?.parameters?.background;
        const unsupportedByOp = Boolean(opDef) && (!baseOpParams || !Object.hasOwn(baseOpParams, 'background'));
        const unsupportedByDef = bgDef?.supported === false
          || (typeof bgDef?.fixed === 'string' && bgDef.fixed.trim() !== '' && bgDef.fixed.trim() !== request.background)
          || (Array.isArray(bgDef?.options) && bgDef.options.length === 0);
        const unsupportedByLine = lineBgConstraint?.supported === false
          || (typeof lineBgConstraint?.fixed === 'string' && lineBgConstraint.fixed.trim() !== '' && lineBgConstraint.fixed.trim() !== request.background)
          || (Array.isArray(lineBgConstraint?.only) && !lineBgConstraint.only.includes(request.background));
        if (unsupportedByOp || unsupportedByDef || unsupportedByLine) {
          delete request.background;
        }
      }
      if (upstream.operationId === 'image_upscale' || upstream.operationId === 'video_upscale') {
        const opDef = upstream.variant ?? (Array.isArray(modelDef?.operations)
          ? (modelDef.operations as Array<{ id?: string; parameters?: Record<string, unknown> }>).find((op) => op?.id === upstream.operationId)
          : undefined);
        const declaredOpParams = opDef?.parameters ?? {};
        if (upstream.operationId === 'image_upscale') {
          if (!Object.hasOwn(declaredOpParams, 'aspectRatio')) delete request.aspectRatio;
          if (!Object.hasOwn(declaredOpParams, 'quality')) delete request.quality;
          if (!Object.hasOwn(declaredOpParams, 'background')) delete request.background;
          if (!Object.hasOwn(declaredOpParams, 'prompt')) request.prompt = '';
        } else {
          if (!Object.hasOwn(declaredOpParams, 'duration')) delete request.duration;
          if (!Object.hasOwn(declaredOpParams, 'aspectRatio')) delete request.aspectRatio;
          if (!Object.hasOwn(declaredOpParams, 'prompt')) request.prompt = '';
        }
      }
      // Strip undeclared audio parameters when the active operation declares a parameter contract.
      if (capability === 'audio') {
        const ops = Array.isArray(modelDef?.operations)
          ? (modelDef.operations as Array<{ id?: string; aliases?: string[]; parameters?: Record<string, unknown> }>)
          : [];
        const opDef = upstream.variant ?? ops.find(
          (op) => op?.id === upstream.operationId
            || (Array.isArray(op?.aliases) && op.aliases.includes(upstream.operationId ?? '')),
        );
        const opParams = opDef?.parameters && typeof opDef.parameters === 'object' ? opDef.parameters : undefined;
        const modelParams = modelDef?.parameters && typeof modelDef.parameters === 'object'
          ? (modelDef.parameters as Record<string, unknown>)
          : undefined;
        if (upstream.operationId !== 'voice_clone') {
          delete request.emo_control_method;
          delete request.emo_happy;
          delete request.emo_sad;
          delete request.emo_angry;
        }
        if (opParams) {
          for (const key of ['emo_control_method', 'emo_happy', 'emo_sad', 'emo_angry', 'speed', 'format', 'instrumental'] as const) {
            const declaredOnOp = Object.hasOwn(opParams, key);
            const declaredOnModel = key.startsWith('emo_')
              ? false
              : Boolean(modelParams && Object.hasOwn(modelParams, key));
            if (!declaredOnOp && !declaredOnModel) {
              delete request[key];
            }
          }
        }
        for (const key of ['emo_control_method', 'emo_happy', 'emo_sad', 'emo_angry', 'format'] as const) {
          if (request[key] === undefined) delete request[key];
        }
      }
      // Synchronous speech preserves reference audio when supplied (reference audio clone mode).
      if (capability === 'audio' && upstream.operationId === 'text_to_speech') {
        delete request.image;
        delete request.interleavedParts;
        const hasReferenceAudio = (Array.isArray(request.references) && request.references.some((r) => r && r.type === 'audio'))
          || Boolean(request.audioTrack?.pathOrUrl) || Boolean(request.audio);
        if (!hasReferenceAudio) {
          delete request.references;
          delete request.audio;
          delete request.audioTrack;
        }
      }

      // Auto-enrich remote media metadata (Issue #2722):
      // A remote (https) reference has no local statSync, so its sizeBytes is
      // undefined unless probed. The submit guard strictly requires sizeBytes
      // for any slot with maxSizeMb constraints. Asynchronously probe remote
      // URLs via a lightweight HEAD request with timeout before submission.
      const isSafePublicRemoteUrl = (rawUrl: string): boolean => {
        try {
          const parsed = new URL(rawUrl);
          if (!['http:', 'https:'].includes(parsed.protocol)) return false;
          const host = parsed.hostname.toLowerCase();
          if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0') return false;
          if (/^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return false;
          if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host)) return false;
          return true;
        } catch {
          return false;
        }
      };

      const enrichRemoteReference = async <T extends { pathOrUrl?: string; sizeBytes?: number; mimeType?: string }>(
        ref: T,
      ): Promise<T> => {
        const url = ref?.pathOrUrl;
        if (typeof url !== 'string' || !isSafePublicRemoteUrl(url)) {
          return ref;
        }
        if (ref.sizeBytes !== undefined && ref.mimeType !== undefined) {
          return ref;
        }
        try {
          const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(3000) });
          if (!res.ok) return ref;
          const patch: Record<string, unknown> = {};
          const len = res.headers.get('content-length');
          if (len) {
            const num = Number(len);
            if (Number.isFinite(num) && num >= 0) patch.sizeBytes = num;
          }
          const ct = res.headers.get('content-type');
          if (ct && !ref.mimeType) {
            const mime = ct.split(';')[0]?.trim().toLowerCase();
            if (mime && mime !== 'application/octet-stream' && mime !== 'binary/octet-stream') {
              patch.mimeType = mime;
            }
          }
          return { ...ref, ...patch };
        } catch {
          return ref;
        }
      };

      if (Array.isArray(request.references) && request.references.length > 0) {
        request.references = await Promise.all(request.references.map(enrichRemoteReference));
      }
      if (request.audioTrack) {
        request.audioTrack = await enrichRemoteReference(request.audioTrack);
      }

      ctx.signal?.throwIfAborted();
      let submitted: Awaited<ReturnType<typeof submission.submit>>['task'];
      let submittedModel: string | undefined;
      let omittedNodePrompt: boolean | undefined;
      try {
        ({ task: submitted, model: submittedModel, omittedNodePrompt } = await submission.submit(request));
      } catch (error) {
        enrichAndRethrow(error, {
          catalog,
          modelId: request.model ?? modelId,
          groupId: request.allowedGroups?.[0],
          routing: params?.routing,
          operationId: request.operation,
        });
        throw error;
      }
      // Record the receipt immediately, even if local abort raced submission.
      // Recovery or a manual retry can still use the accepted upstream task.
      if (submitted.mode === 'submitted') {
        ctx.recordUpstreamTask?.({
          taskId: submitted.taskId,
          capability,
          submittedAt: Date.now(),
          ...(submitted.taskRef ? { taskRef: submitted.taskRef } : {}),
          ...(omittedNodePrompt ? { omittedNodePrompt } : {}),
          // #1386: persist which backend owns the task alongside its id, so the
          // recovery in a later process routes the reconcile back to that same
          // backend instead of assuming the hub.
          ...(submitted.owner ? { owner: submitted.owner } : {}),
        });
      }
      try {
        ctx.signal?.throwIfAborted();
        ctx.reportProgress?.(10, '已提交生成任务');
        ctx.reportProgress?.(40, '生成中…');
        const settled = await gateway.awaitTask(submitted.taskId, dest, ctx.signal);
        const output = await finalizeMedia(settled, { prompt, modelId: submittedModel });
        ctx.clearUpstreamTask?.('completed');
        return output;
      } catch (error) {
        // 区分终态失败与瞬态/可恢复受阻：
        // 仅在上游明确终态失败、超时或不可恢复响应时清除引用；
        // 瞬态网络错误、401/403 鉴权中断保留 upstreamTask，供用户点击恢复继续收取！
        if (!ctx.signal?.aborted && isUpstreamTerminalError(error)) {
          ctx.clearUpstreamTask?.();
        }
        enrichAndRethrow(error, {
          catalog,
          modelId: submittedModel ?? request.model ?? modelId,
          groupId: request.allowedGroups?.[0],
          routing: params?.routing,
          operationId: request.operation,
        });
        throw error;
      }
    },
  };
}
