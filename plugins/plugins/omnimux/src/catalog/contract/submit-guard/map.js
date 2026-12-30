/** Profile-driven vendor payload mapping from validated logical requests. */
import { GUARD_CODES } from './codes.js'
import { collectMappedBindings } from './map-bindings.js'
import { assertVendorBodyAllowed } from './map-contract.js'
import { H3_AUTODL_MODEL, isH3AutoDlLipSync, mapH3LipSyncMedia } from '../../../media/vendors/autodl-h3.js'
export { DEFAULT_PROFILE_PAYLOADS, resolveProfilePayloadContract, assertVendorBodyAllowed } from './map-contract.js'

/**
 * OpenAI DALL-E 3 size mapping matrix.
 *
 * Matrix specification:
 * - 1:1 + 1K ➜ size: "1024x1024"
 * - 1:1 + 2K ➜ size: "1024x1024", quality: "hd" (若未指定)
 * - 16:9 + 1K/2K ➜ size: "1792x1024"
 * - 9:16 + 1K/2K ➜ size: "1024x1792"
 * - 横屏聚类（4:3、21:9 等）➜ size: "1792x1024"
 * - 竖屏聚类（3:4、2:3 等）➜ size: "1024x1792"
 * - auto ➜ size: "1792x1024"
 *
 * @param {string} [aspectRatio]
 * @param {string} [resolution]
 * @returns {{ size: string, quality?: string }}
 */
export function mapOpenAiImageSize(aspectRatio = '16:9', resolution = '2K') {
  const ratio = typeof aspectRatio === 'string' && aspectRatio.trim() ? aspectRatio.trim() : '16:9'
  const res = typeof resolution === 'string' && resolution.trim() ? resolution.trim().toUpperCase() : '2K'

  if (res === '4K') {
    if (ratio === '1:1') {
      return { size: '2048x2048', quality: 'hd' }
    }
    if (ratio === '9:16' || ratio === '3:4' || ratio === '2:3' || ratio === '4:5') {
      return { size: '2160x3840', quality: 'hd' }
    }
    if (ratio === '16:9' || ratio === '4:3' || ratio === '3:2' || ratio === '21:9' || ratio === 'auto') {
      return { size: '3840x2160', quality: 'hd' }
    }
    const parts = ratio.split(':')
    if (parts.length === 2) {
      const w = parseFloat(parts[0])
      const h = parseFloat(parts[1])
      if (!Number.isNaN(w) && !Number.isNaN(h) && h > 0) {
        if (w < h) return { size: '2160x3840', quality: 'hd' }
        if (w > h) return { size: '3840x2160', quality: 'hd' }
        return { size: '2048x2048', quality: 'hd' }
      }
    }
    return { size: '3840x2160', quality: 'hd' }
  }

  if (ratio === '1:1') {
    return {
      size: '1024x1024',
      ...(res === '2K' ? { quality: 'hd' } : {}),
    }
  }

  // 竖屏聚类：9:16, 3:4, 2:3, etc.
  if (ratio === '9:16' || ratio === '3:4' || ratio === '2:3' || ratio === '4:5') {
    return { size: '1024x1792' }
  }

  // 横屏聚类：16:9, 4:3, 3:2, 21:9, auto, etc.
  if (ratio === '16:9' || ratio === '4:3' || ratio === '3:2' || ratio === '21:9' || ratio === 'auto') {
    return { size: '1792x1024' }
  }

  // 兜底：按比例高宽比判断或默认横屏
  const parts = ratio.split(':')
  if (parts.length === 2) {
    const w = parseFloat(parts[0])
    const h = parseFloat(parts[1])
    if (!Number.isNaN(w) && !Number.isNaN(h) && h > 0) {
      if (w < h) {
        return { size: '1024x1792' }
      }
      if (w > h) {
        return { size: '1792x1024' }
      }
      return {
        size: '1024x1024',
        ...(res === '2K' ? { quality: 'hd' } : {}),
      }
    }
  }

  return { size: '1792x1024' }
}

/**
 * @param {{
 *   operation: object,
 *   profile: object,
 *   modelId: string,
 *   group?: string,
 *   prompt: string,
 *   bindings: Array<{ slot: string, role?: string, type: string, pathOrUrl: string, asset: object }>,
 *   bySlot: Map<string, object[]>,
 *   extras?: Record<string, unknown>,
 *   managed?: boolean,
 * }} args
 */
export function mapValidatedPlanToVendor(args) {
  const { profile } = args
  const profileId = profile.id
  const opId = args.operation.id
  const speech = profileId === 'audioGenerate' && opId === 'text_to_speech'
  const h3LipSync = isH3AutoDlLipSync(args.modelId, opId)
    && (!args.operation.gatewayProtocol || args.operation.gatewayProtocol === 'openai_video')
  /** @type {Record<string, unknown>} */
  let vendor = {}
  /** @type {Record<string, unknown>} */
  const logical = {}
  let targetModelId
  const prompt = typeof args.prompt === 'string' ? args.prompt : ''
  // Issue #3063: indextts-2 voice_clone keeps the script in `prompt_text` —
  // the AutoDL contract has no bare `prompt` field, so skip the generic write.
  // H3 classifies image + audio as lip-sync only when there is no text.
  const isVideoUpscale = opId === 'video_upscale'
  const isImageUpscale = opId === 'image_upscale'
  const isLayerDecomposition = opId === 'layer_decomposition'
  const suppressGenericPrompt = h3LipSync
    || (profileId === 'audioGenerate' && opId === 'voice_clone')
    || isVideoUpscale
    || isImageUpscale
  if (prompt && profileId !== 'speechToText' && !suppressGenericPrompt) {
    vendor[speech ? 'input' : 'prompt'] = prompt
    logical.prompt = prompt
  }
  const extras = args.extras && typeof args.extras === 'object' ? args.extras : {}
  // Old snapshots predate protocol declarations. Keep their legacy wire shape.
  const openAiVideo = args.operation.gatewayProtocol === 'openai_video'
    || (!args.managed && !args.operation.gatewayProtocol && args.modelId === 'muse-video')
  const autoDlVideo = args.modelId === H3_AUTODL_MODEL
    && (!args.operation.gatewayProtocol || args.operation.gatewayProtocol === 'openai_video')
  const {
    firstFrames, lastFrames, references, audioTracks, sources,
    genericImages, genericAudio, genericVideo, sourceVideos,
    referenceVideos, referenceAudios, documentUrls, webpageUrls,
  } = collectMappedBindings(args.bindings, args.bySlot)

  if (profileId === 'videoGenerate' || profile.seam === 'videoGenerate' && profileId !== 'videoDigitalHuman') {
    // Cloud adapters consume the canonical operation, not upstream providers.
    // MediaKit video_upscale strictly rejects unknown keys including `operation`.
    if (!isVideoUpscale) vendor.operation = opId
    logical.operation = opId
    // AutoDL ComfyUI lane (`minimax-h3-video`): the upstream contract collects
    // every media slot from the top-level `metadata` block via
    // `ref_image_<N>` / `ref_audio_<N>` / `first_frame` / `last_frame` /
    // `audio_duration` (see gateway collectSlots + detectShape). The legacy
    // `image_with_roles` / `image_urls` / `video_urls` / `file_url` / `link_url`
    // field family is not part of that wire shape and is forbidden here; the
    // lone `audio_urls` top-level emitted for digital_human satisfies the
    // profile's requirement. AutoDL reads the real slot from `metadata`.
    if (h3LipSync) {
      const lipSyncMedia = mapH3LipSyncMedia(args.bindings, extras.duration)
      if (lipSyncMedia) Object.assign(vendor, lipSyncMedia)
    } else if (autoDlVideo) {
      const metadata = {}
      firstFrames.forEach((url, i) => { metadata[`ref_image_${i}`] = url })
      references.forEach((url, i) => { metadata[`ref_image_${firstFrames.length + i}`] = url })
      const audioUrls = opId === 'video_multi_ref'
        ? args.bindings.filter((binding) => binding.type === 'audio').map((binding) => binding.pathOrUrl)
        : audioTracks
      audioUrls.forEach((url, i) => { metadata[`ref_audio_${i}`] = url })
      if (opId === 'first_last_frame') {
        if (firstFrames[0]) metadata.first_frame = firstFrames[0]
        if (lastFrames[0]) metadata.last_frame = lastFrames[0]
      } else if (opId === 'first_frame' || opId === 'end_frame') {
        if (firstFrames[0]) metadata.first_frame = firstFrames[0]
        if (lastFrames[0]) metadata.last_frame = lastFrames[0]
      }
      if (Object.keys(metadata).length) vendor.metadata = metadata
    } else if (openAiVideo && opId === 'first_frame') {
      // `openai_video` first-frame lane: the frame is the plain `image` URL.
      // `image_with_roles` belongs to the frame-role contract and would not be
      // read by this model's upstream.
      if (firstFrames[0]) vendor.image = firstFrames[0]
    } else if (opId === 'first_frame' || opId === 'first_last_frame' || opId === 'end_frame') {
      const rows = []
      if (opId !== 'end_frame' && firstFrames[0]) rows.push({ url: firstFrames[0], role: 'first_frame' })
      if ((opId === 'end_frame' || opId === 'first_last_frame') && lastFrames[0]) {
        rows.push({ url: lastFrames[0], role: 'last_frame' })
      }
      if (rows.length) vendor.image_with_roles = rows
    } else if (opId === 'video_multi_ref' || opId === 'video_edit') {
      const images = references.length ? references : genericImages
      const videos = opId === 'video_edit' ? [...sourceVideos, ...referenceVideos] : referenceVideos
      if (images.length) vendor[openAiVideo && args.managed ? 'images' : 'image_urls'] = [...images]
      if (videos.length) vendor.video_urls = [...videos]
      if (referenceAudios.length) vendor.audio_urls = [...referenceAudios]
    } else if (opId === 'video_extend') {
      const images = references.length ? references : genericImages
      if (images.length) vendor.image_urls = [...images]
      if (sourceVideos.length) vendor.video_urls = [...sourceVideos]
      if (referenceAudios.length) vendor.audio_urls = [...referenceAudios]
    } else if (opId === 'document_to_video') {
      if (documentUrls[0]) vendor.file_url = documentUrls[0]
    } else if (opId === 'webpage_to_video') {
      if (webpageUrls[0]) vendor.link_url = webpageUrls[0]
    } else if (isVideoUpscale) {
      const sourceVideo = sourceVideos[0] || referenceVideos[0] || genericVideo[0]
      if (sourceVideo) vendor.video_url = sourceVideo
    }
    if ((args.bindings ?? []).length > 0) {
      logical.references = args.bindings.map((binding) => ({
        type: binding.type, role: binding.role || binding.asset?.role,
        slot: binding.slot, pathOrUrl: binding.pathOrUrl,
      }))
    }
  } else if (profileId === 'videoDigitalHuman') {
    const img = firstFrames[0] || genericImages[0] || references[0]
    if (img) {
      vendor.image = img
      logical.image = img
    }
    const audioUrl = audioTracks[0] || genericAudio[0]
    if (audioUrl) {
      vendor.audioTrack = { role: 'audio_track', type: 'audio', pathOrUrl: audioUrl }
      logical.audioTrack = vendor.audioTrack
    }
  } else if (profileId === 'imageGenerate') {
    if (genericImages.length || references.length || firstFrames.length) {
      const urls = [...firstFrames, ...references, ...genericImages].filter((u, i, a) => a.indexOf(u) === i)
      if (urls.length) {
        const family = args.family || args.model?.family
        const isSeedream = family === 'seedream' || String(args.modelId ?? '').startsWith('seedream')

        logical.image = urls[0]
        if (urls.length > 1) {
          logical.references = urls.map((pathOrUrl) => ({ type: 'image', role: 'reference', pathOrUrl }))
        }

        if (isSeedream) {
          vendor.image = urls[0]
          vendor.image_urls = urls
        } else if (urls.length > 1) {
          // Upstream openai-compatible adapter rejects `images` alongside legacy single-image `image`
          // ("images 不能与旧版单图字段同时使用"), and gateway-upload does not host `vendor.references`.
          vendor.images = urls
        } else {
          vendor.image = urls[0]
        }
      }
    }
  } else if (profileId === 'speechToText') {
    const audioUrl = sources[0] || audioTracks[0] || genericAudio[0]
    if (audioUrl) {
      logical.audio = audioUrl
      vendor.file = audioUrl
      const isUrlFirstAsr = args.modelId === 'doubao-asr-bigmodel'
        || String(args.modelId ?? '').startsWith('doubao-asr')
        || args.modelId === 'seedasr-auc'
        || args.modelId === 'bigasr-auc'
      if (isUrlFirstAsr) {
        vendor.url = audioUrl
        vendor.audio_url = audioUrl
      }
    }
  } else if (profileId === 'audioGenerate' && opId === 'voice_clone') {
    // 网关文档（indextts-2，Issue #3063）：克隆走 AutoDL 任务通道
    // POST /v1/tasks/autodl。朗读文稿进 prompt_text、参考音链接进
    // prompt_simple，emo_control_method 必填且文档推荐
    // 「与音色参考音频相同」；emo_* 强度可选，仅在上游显式给值时透传。
    const sampleUrl = audioTracks[0] || genericAudio[0] || sources[0]
    if (prompt) {
      vendor.prompt_text = prompt
      logical.prompt_text = prompt
    }
    if (sampleUrl) {
      vendor.prompt_simple = sampleUrl
      logical.prompt_simple = sampleUrl
      logical.voiceSample = sampleUrl
    }
    vendor.emo_control_method = typeof extras.emo_control_method === 'string' && extras.emo_control_method
      ? extras.emo_control_method
      : '与音色参考音频相同'
    for (const key of ['emo_happy', 'emo_sad', 'emo_angry']) {
      const raw = extras[key]
      if (raw === undefined || raw === null || raw === '') continue
      const value = Number(raw)
      if (Number.isFinite(value)) {
        vendor[key] = value
        logical[key] = value
      }
    }
    vendor.model = args.modelId
    logical.model = args.modelId
  } else if (profileId === 'textComplete') {
    if (genericImages.length || references.length || firstFrames.length) {
      logical.image = firstFrames[0] || references[0] || genericImages[0]
    }
    if (genericVideo.length) logical.video = genericVideo[0]
  }

  // Extras have passed the effective model + operation parameter contract.
  if (profileId === 'imageGenerate' && isImageUpscale) {
    vendor.operation = 'image_upscale'
    logical.operation = 'image_upscale'
    if (typeof extras.resolution === 'string' && extras.resolution) {
      vendor.resolution = extras.resolution.trim().toUpperCase()
      logical.resolution = vendor.resolution
    }
    if (typeof extras.outputFormat === 'string' && extras.outputFormat) {
      vendor.output_format = extras.outputFormat
      logical.outputFormat = extras.outputFormat
    }
  } else if (profileId === 'imageGenerate' && isLayerDecomposition) {
    vendor.operation = 'layer_decomposition'
    logical.operation = 'layer_decomposition'
    if (typeof extras.resolution === 'string' && extras.resolution) {
      vendor.resolution = extras.resolution.trim().toUpperCase()
      logical.resolution = vendor.resolution
    }
    if (typeof extras.aspectRatio === 'string' && extras.aspectRatio) {
      vendor.aspect_ratio = extras.aspectRatio.trim()
      logical.aspectRatio = vendor.aspect_ratio
    }
    if (typeof extras.outputFormat === 'string' && extras.outputFormat) {
      vendor.output_format = extras.outputFormat
      logical.outputFormat = extras.outputFormat
    }
  } else if (profileId === 'imageGenerate') {
    const supplied = args.suppliedFields instanceof Set ? args.suppliedFields : null
    const isSupplied = (key) => !supplied || supplied.has(key)
    const hasDeclaredParam = (name) => Boolean(args.operation?.parameters?.[name] || args.model?.parameters?.[name])
    const isOpneAi = args.family === 'openai'
      || args.model?.family === 'openai'
      || String(args.modelId ?? '').startsWith('gpt-image')

    const standardGptImage = args.modelId === 'gpt-image-2.5'
      && (args.group === 'default' || args.group === 'standard')
    const isGatewayRatioGptImage = !standardGptImage
      && String(args.modelId ?? '').startsWith('gpt-image')
      && args.modelId !== 'gpt-image-2.5'
      && (args.model?.gatewaySource === true || /^gpt-image-(?:2\.[6-9]|[3-9])/.test(String(args.modelId ?? '')))
    if (standardGptImage) {
      vendor.size = extras.aspectRatio || 'auto'
      if (vendor.size !== 'auto') vendor.resolution = '1K'
      logical.aspectRatio = vendor.size
      logical.resolution = '1K'
    } else if (isGatewayRatioGptImage) {
      // Newer gateway gpt-image contracts (e.g. gpt-image-2.6) accept ratio strings in `size`
      // plus explicit semantic `resolution` tiers (`1K`/`2K`/`4K`), rejecting DALL-E pixel dimensions.
      vendor.size = (typeof extras.aspectRatio === 'string' && extras.aspectRatio) ? extras.aspectRatio : 'auto'
      logical.aspectRatio = vendor.size
      if (typeof extras.resolution === 'string' && extras.resolution) {
        const resVal = extras.resolution.trim().toUpperCase()
        vendor.resolution = resVal
        logical.resolution = resVal
      }
      if (args.userSpecifiedQuality && typeof extras.quality === 'string' && extras.quality) {
        vendor.quality = extras.quality
        logical.quality = extras.quality
      }
    } else if (isOpneAi) {
      const openAiMapped = mapOpenAiImageSize(extras.aspectRatio, extras.resolution)
      vendor.size = openAiMapped.size

      if (args.userSpecifiedQuality && typeof extras.quality === 'string' && extras.quality) {
        vendor.quality = extras.quality
        logical.quality = extras.quality
      } else if (openAiMapped.quality) {
        vendor.quality = openAiMapped.quality
        logical.quality = openAiMapped.quality
      } else if (typeof extras.quality === 'string' && extras.quality) {
        vendor.quality = extras.quality
        logical.quality = extras.quality
      }

      if (typeof extras.aspectRatio === 'string' && extras.aspectRatio) {
        logical.aspectRatio = extras.aspectRatio
      }
      if (typeof extras.resolution === 'string' && extras.resolution) {
        logical.resolution = extras.resolution
      }
      // 严禁向 vendor 注入 aspect_ratio
    } else {
      const isSeedreamFamily = args.family === 'seedream' || String(args.modelId ?? '').startsWith('seedream')
      const isMuseImage = args.family === 'muse' || String(args.modelId ?? '').startsWith('muse-image')
      const declaredSizeDef = args.operation?.parameters?.size
      if (isSeedreamFamily && declaredSizeDef) {
        // Gateway seedream contracts accept semantic resolution tiers (1K/1.5K/2K) in `size`
        // and reject aspect ratios / `resolution`.
        let resolvedSize
        if (isSupplied('size') && typeof extras.size === 'string' && extras.size) {
          resolvedSize = extras.size
        } else if (isSupplied('resolution') && typeof extras.resolution === 'string' && extras.resolution) {
          const matched = Array.isArray(declaredSizeDef.options)
            ? declaredSizeDef.options.find((opt) => typeof opt?.value === 'string'
                && opt.value.toLowerCase() === extras.resolution.trim().toLowerCase())?.value
            : undefined
          resolvedSize = matched ?? extras.resolution
        } else if (typeof extras.size === 'string' && extras.size) {
          resolvedSize = extras.size
        }
        if (resolvedSize) {
          vendor.size = resolvedSize
          logical.size = resolvedSize
          logical.resolution = resolvedSize
        }
      } else {
        if (typeof extras.aspectRatio === 'string' && extras.aspectRatio) {
          // doubao-seedream and muse-image expect the ratio in `size` rather than `aspect_ratio`.
          if (isSeedreamFamily || isMuseImage) vendor.size = extras.aspectRatio
          else vendor.aspect_ratio = extras.aspectRatio
          logical.aspectRatio = extras.aspectRatio
        }
        if (typeof extras.resolution === 'string' && extras.resolution) {
          logical.resolution = extras.resolution
          const omitSyntheticResolution = args.operation?.resolutionDerivedFromOutputSizes === true
            && !isSupplied('resolution')
          if (!isSeedreamFamily && !omitSyntheticResolution) vendor.resolution = extras.resolution
        }
      }
      if (typeof extras.quality === 'string' && extras.quality
        && (!args.operation?.gatewaySource || hasDeclaredParam('quality'))) {
        vendor.quality = extras.quality
        logical.quality = extras.quality
      }
    }

    if (!standardGptImage) {
      if (isSupplied('version') && typeof extras.version === 'string' && extras.version) {
        vendor.version = extras.version
        logical.version = extras.version
      }
      if (isSupplied('complexity') && typeof extras.complexity === 'string' && extras.complexity) {
        vendor.complexity = extras.complexity
        logical.complexity = extras.complexity
      }
      if (isSupplied('outputFormat') && typeof extras.outputFormat === 'string' && extras.outputFormat) {
        vendor.output_format = extras.outputFormat
        logical.outputFormat = extras.outputFormat
      }
      if (isSupplied('background') && typeof extras.background === 'string' && extras.background) {
        vendor.background = extras.background
        logical.background = extras.background
      }
      if (isSupplied('seed') && typeof extras.seed === 'number' && Number.isInteger(extras.seed)) {
        vendor.seed = extras.seed
        logical.seed = extras.seed
      }
      if (isSupplied('watermark') && typeof extras.watermark === 'boolean') {
        vendor.watermark = extras.watermark
        logical.watermark = extras.watermark
      }
    }

    if (typeof extras.n === 'number' && extras.n > 0) {
      vendor.n = extras.n
      logical.n = extras.n
    }
  }

  if (!isVideoUpscale && !isImageUpscale && typeof extras.duration === 'number' && (extras.duration > 0 || extras.duration === -1)) {
    vendor.duration = extras.duration
    logical.duration = extras.duration
  }
  if (!isVideoUpscale && !isImageUpscale && typeof extras.aspectRatio === 'string' && extras.aspectRatio) {
    if (profileId === 'videoGenerate' || profileId === 'videoDigitalHuman') {
      const isKling = !args.managed && (args.family === 'kling' || args.model?.family === 'kling' || String(args.modelId ?? '').startsWith('kling'))
      // These families read the ratio as `aspect_ratio`; the generic gateway
      // field `size` is not their contract.
      const useAspectRatio = openAiVideo || isKling
        || (!args.managed && (args.modelId.startsWith('minimax-h3') || args.modelId === 'grok-imagine-video-1-5'))
      vendor[useAspectRatio ? 'aspect_ratio' : 'size'] = extras.aspectRatio
      if (isKling) {
        vendor.metadata = { ...(vendor.metadata || {}), aspect_ratio: extras.aspectRatio }
      }
    }
    logical.aspectRatio = extras.aspectRatio
  }
  if (!isImageUpscale && typeof extras.resolution === 'string' && extras.resolution) {
    if (isVideoUpscale) {
      if (extras.resolutionLimit === undefined) {
        vendor.resolution = extras.resolution.trim().toLowerCase()
        logical.resolution = vendor.resolution
      }
    } else if (profileId === 'videoGenerate' || profileId === 'videoDigitalHuman') {
      const isWan = !args.managed && (args.modelId === 'wan-3.0' || args.family === 'wan' || args.model?.family === 'wan')
      vendor.resolution = isWan ? extras.resolution.toUpperCase() : extras.resolution
      logical.resolution = extras.resolution
    } else {
      logical.resolution = extras.resolution
    }
  }
  if (profileId === 'videoGenerate' && isVideoUpscale) {
    if (typeof extras.resolutionLimit === 'number' && Number.isInteger(extras.resolutionLimit)) {
      vendor.resolution_limit = extras.resolutionLimit
      logical.resolutionLimit = extras.resolutionLimit
    }
    if (typeof extras.fps === 'number' && Number.isFinite(extras.fps)) {
      vendor.fps = extras.fps
      logical.fps = extras.fps
    }
    if (typeof extras.bitrateLevel === 'string' && extras.bitrateLevel) {
      vendor.bitrate_level = extras.bitrateLevel
      logical.bitrateLevel = extras.bitrateLevel
    }
    if (typeof extras.bitrate === 'number' && Number.isInteger(extras.bitrate)) {
      vendor.bitrate = extras.bitrate
      logical.bitrate = extras.bitrate
    }
    if (typeof extras.scene === 'string' && extras.scene) {
      vendor.scene = extras.scene
      logical.scene = extras.scene
    }
    if (typeof extras.enhanceStyle === 'string' && extras.enhanceStyle) {
      vendor.enhance_style = extras.enhanceStyle
      logical.enhanceStyle = extras.enhanceStyle
    }
  } else if (profileId === 'videoGenerate') {
    if (typeof extras.sound === 'boolean') {
      const isWan = !args.managed && (args.modelId === 'wan-3.0' || args.family === 'wan' || args.model?.family === 'wan')
      vendor[isWan ? 'audio' : 'generate_audio'] = extras.sound
      logical.sound = extras.sound
    }
    if (typeof extras.seed === 'number' && Number.isInteger(extras.seed)) {
      vendor.seed = extras.seed
      logical.seed = extras.seed
    }
    if (typeof extras.watermark === 'boolean') {
      vendor.watermark = extras.watermark
      logical.watermark = extras.watermark
    }
    if (typeof extras.outputFormat === 'string' && extras.outputFormat) {
      vendor.output_format = extras.outputFormat
      logical.outputFormat = extras.outputFormat
    }
    if (typeof extras.referenceTaskType === 'string' && extras.referenceTaskType) {
      vendor.omni_reference_task_type = extras.referenceTaskType
      logical.referenceTaskType = extras.referenceTaskType
    }
    if (typeof extras.generationType === 'string' && extras.generationType) {
      vendor.generation_type = extras.generationType
      logical.generationType = extras.generationType
    }
    if (typeof extras.returnLastFrame === 'boolean') {
      vendor.return_last_frame = extras.returnLastFrame
      logical.returnLastFrame = extras.returnLastFrame
    }
    if (extras.webSearch === true) {
      vendor.tools = [{ type: 'web_search' }]
      logical.webSearch = true
    }
    if (typeof extras.nsfwCheck === 'boolean') {
      vendor.nsfw_check = extras.nsfwCheck
      logical.nsfwCheck = extras.nsfwCheck
    }
  }
  if (speech) {
    for (const key of ['voice', 'speed', 'format']) {
      if (extras[key] !== undefined && extras[key] !== null && extras[key] !== '') {
        vendor[key === 'format' ? 'response_format' : key] = extras[key]
        logical[key] = extras[key]
      }
    }
    const audioUrl = referenceAudios[0] ?? genericAudio[0] ?? audioTracks[0]?.url
    if (audioUrl) {
      const usesReferenceAudioSlot = args.modelId === 'indextts-2'
        || Boolean(args.bySlot?.has('reference_audio'))
        || (Array.isArray(args.operation?.inputs) && args.operation.inputs.some((slot) => slot?.slot === 'reference_audio'))
      if (usesReferenceAudioSlot) {
        vendor.reference_audio = audioUrl
        logical.reference_audio = audioUrl
      } else {
        vendor.references = [{ audio_url: audioUrl }]
        logical.references = [{ audio_url: audioUrl }]
      }
    }
  } else if ((profileId === 'audioGenerate' && opId !== 'voice_clone') || (profileId === 'imageGenerate' && !isImageUpscale)) {
    if (args.modelId === 'suno' || opId === 'text_to_music') {
      for (const key of ['title', 'tags', 'style', 'duration']) {
        if (extras[key] !== undefined && extras[key] !== null && extras[key] !== '') {
          vendor[key] = extras[key]
          logical[key] = extras[key]
        }
      }
      if (typeof extras.instrumental === 'boolean') {
        vendor.instrumental = extras.instrumental
        logical.instrumental = extras.instrumental
      }
      if (args.modelId) {
        vendor.model = args.modelId
        logical.model = args.modelId
      }
    }
    if (typeof extras.format === 'string' && extras.format) {
      vendor.format = extras.format
      logical.format = extras.format
    }
    if (args.modelId !== 'suno' && opId !== 'text_to_music') {
      const metadata = {}
      for (const key of ['speech', 'audio', 'voice', 'style', 'instrumental', 'speed']) {
        if (extras[key] !== undefined && extras[key] !== null && extras[key] !== '') {
          metadata[key] = extras[key]
          logical[key] = extras[key]
        }
      }
      if (genericAudio[0] && metadata.audio === undefined) metadata.audio = genericAudio[0]
      if (Object.keys(metadata).length) vendor.metadata = metadata
    }
  }
  if (profileId === 'textComplete') {
    if (typeof extras.system === 'string' && extras.system) {
      vendor.system = extras.system
      logical.system = extras.system
    }
    if (typeof extras.maxTokens === 'number') {
      vendor.maxTokens = extras.maxTokens
      logical.maxTokens = extras.maxTokens
    }
  }
  if (profileId === 'speechToText') {
    vendor.model = args.modelId
    logical.model = args.modelId
    for (const key of ['language', 'response_format']) {
      if (typeof extras[key] === 'string' && extras[key]) {
        vendor[key] = extras[key]
        logical[key] = extras[key]
      }
    }
  }
  // minimax-h3-video (AutoDL ComfyUI lane): the wire shape carries every media
  // slot inside `metadata`, so the frame-family `image_with_roles` require on
  // first_frame / first_last_frame / end_frame must not fire for this model.
  // Build a per-call profile view that relaxes those shape requires while the
  // emitted fields still pass the allow list (metadata / audio_urls stay).
  let effectiveProfile = profile
  if (autoDlVideo && profile?.operationVendorShapes) {
    const shapes = {}
    for (const [shapeOpId, shape] of Object.entries(profile.operationVendorShapes)) {
      if (!shape) { shapes[shapeOpId] = shape; continue }
      const allow = Array.isArray(shape.allow) ? shape.allow.filter((f) => f !== 'image_with_roles') : shape.allow
      const require = Array.isArray(shape.require) ? shape.require.filter((f) => f !== 'image_with_roles') : shape.require
      shapes[shapeOpId] = { ...shape, allow, require }
    }
    effectiveProfile = { ...profile, operationVendorShapes: shapes }
  } else if (openAiVideo && profile?.operationVendorShapes) {
    const mediaField = opId === 'first_frame' ? 'image'
      : opId === 'video_multi_ref' && args.managed ? 'images' : undefined
    if (mediaField) {
      const shape = profile.operationVendorShapes[opId]
      const replacedField = mediaField === 'image' ? 'image_with_roles' : 'image_urls'
      const allow = Array.isArray(shape?.allow) ? [...shape.allow.filter((field) => field !== replacedField), mediaField] : shape?.allow
      const require = Array.isArray(shape?.require)
        ? [...shape.require.filter((field) => field !== replacedField), mediaField]
        : shape?.require
      effectiveProfile = {
        ...profile,
        vendorFields: [...(profile.vendorFields ?? []), mediaField],
        forbiddenVendorFields: (profile.forbiddenVendorFields ?? []).filter((field) => field !== mediaField),
        operationVendorShapes: { ...profile.operationVendorShapes, [opId]: { ...shape, allow, require } },
      }
    }
  }
  const checked = assertVendorBodyAllowed(vendor, effectiveProfile, opId)
  if (!checked.ok) return checked
  vendor = checked.body

  const hasFrameFamily = (Array.isArray(vendor.image_with_roles)
    && vendor.image_with_roles.some((row) => row?.role === 'first_frame' || row?.role === 'last_frame'))
    || (profileId === 'videoGenerate' && typeof vendor.image === 'string')
  const hasReferenceFamily = ['images', 'image_urls', 'video_urls', 'audio_urls', 'file_url', 'link_url']
    .some((field) => vendor[field] !== undefined)
  if (hasFrameFamily && hasReferenceFamily) {
    return { ok: false, code: GUARD_CODES.VENDOR_FIELD_FORBIDDEN, message: 'frame inputs and reference inputs must not coexist', profileId }
  }
  if (vendor.file_url !== undefined && vendor.link_url !== undefined) {
    return { ok: false, code: GUARD_CODES.VENDOR_FIELD_FORBIDDEN, message: 'file_url and link_url must not coexist', profileId }
  }
  return {
    ok: true,
    vendorPayload: vendor,
    logicalPayload: logical,
  }
}
