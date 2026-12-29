import { JSON_TOOL_OUTPUT as jsonOut, createDomainGatedPromptText, createManagedMediaDirProvider, objectParams } from '../lib/host-kit.js'
import { ensureInfluencerDirs } from './paths.js'
import { createInfluencerGatewayService } from './gateway-service.js'
import { registerInfluencerRoutes } from './http-routes.js'

export const name = 'omnimux-influencer'
export const inject = ['tools', 'systemPrompt']

export const INFLUENCER_TOOL_NAMES = Object.freeze([
  'influencer_get_overview',
  'influencer_generate_character',
  'influencer_generate_multiview',
  'influencer_generate_styling',
  'influencer_plan_recreate',
  'influencer_inspect_video',
  'influencer_generate_motion',
  'influencer_upscale',
  'influencer_list_tasks',
  'influencer_save_asset',
])

export function apply(ctx, config = {}) {
  const service = createInfluencerGatewayService({
    ...config,
    getService: (serviceName) => ctx.get?.(serviceName),
    logger: ctx.logger ?? console,
  })

  if (typeof ctx.provide === 'function') {
    ctx.provide('influencerService', service)
  }

  const mountMediaProvider = (mediaCtx) => {
    const resolver = mediaCtx.mediaResolver ?? mediaCtx.get?.('mediaResolver')
    if (!resolver || typeof resolver.registerProvider !== 'function') return
    const dirs = ensureInfluencerDirs(config)
    const provider = createManagedMediaDirProvider({
      scope: 'influencer-media',
      buckets: { cache: dirs.cacheDir, outputs: dirs.outputsDir, uploads: dirs.uploadsDir },
      bucketField: 'bucket',
    })
    const mount = () => resolver.registerProvider(provider)
    if (typeof mediaCtx.effect === 'function') mediaCtx.effect(mount, 'omnimux-influencer: media resolver provider')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['mediaResolver'], mountMediaProvider)
  else mountMediaProvider(ctx)

  const mountHttp = (httpCtx) => {
    const server = httpCtx.webServer ?? httpCtx.get?.('webServer')
    if (!server || typeof server.register !== 'function') return
    const mount = () => registerInfluencerRoutes(server, service, {
      getConnection: () => httpCtx.get?.('connection') ?? ctx.get?.('connection'),
    })
    if (typeof httpCtx.effect === 'function') httpCtx.effect(mount, 'omnimux-influencer: http')
    else if (typeof ctx.effect === 'function') ctx.effect(mount, 'omnimux-influencer: http')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['webServer'], mountHttp)
  else mountHttp(ctx)

  const tools = ctx.tools
  if (tools && typeof tools.register === 'function') {
    const track = (disposer, toolName) => {
      if (typeof disposer === 'function' && typeof ctx.effect === 'function') {
        ctx.effect(() => disposer, `omnimux-influencer: ${toolName}`)
      }
    }

    track(tools.register({
      name: 'influencer_get_overview',
      description: 'Read cloud Character Studio options, trait taxonomy, styling categories, and recent cloud tasks.',
      parameters: objectParams({
        tier: { type: 'string', enum: ['normal', 'freak', 'total', 'cats', 'dogs'], description: 'Character tier filter' },
        locale: { type: 'string', enum: ['zh', 'en'], description: 'Taxonomy locale' },
        includeStyles: { type: 'boolean', description: 'Also fetch cloud styling categories/templates' },
        includeRecentTasks: { type: 'boolean', description: 'Also fetch recent cloud tasks (default true)' },
      }),
      output: jsonOut,
      execute: (args, exec) => service.getOverview(args, exec),
    }), 'influencer_get_overview')

    track(tools.register({
      name: 'influencer_generate_character',
      description: 'Create a cloud character design or turnaround sheet via /api/influencer/v1/characters (uploads local paths or asset:<id> references automatically; waits & auto-syncs completed character sheets to local Asset Library by default).',
      parameters: objectParams({
        tier: { type: 'string', enum: ['normal', 'freak', 'total', 'cats', 'dogs'], description: 'Character tier' },
        selection: { type: 'object', description: 'Trait selection map (categoryId -> optionId[])' },
        brief: { type: 'string', description: 'Character brief description' },
        prompt: { type: 'string', description: 'Prompt text when using design model flow' },
        image_url: { type: 'string', description: 'Single reference image URL, local path, or asset:<id>' },
        reference_images: {
          type: 'array',
          description: 'Up to 4 reference images with optional slot (front | half | full | side_full)',
          items: { type: 'object' },
        },
        model: { type: 'string', description: 'Cloud image model identifier' },
        model_version: { type: 'string', enum: ['flare', 'sunburst'], description: 'Only for gpt-image-2.6' },
        view_mode: { type: 'string', enum: ['portrait', 'expression_4', 'dual_sheet', 'turnaround_3', 'multiview_8'], description: 'Output view mode' },
        aspect_ratio: { type: 'string', description: 'Aspect ratio compatible with view_mode' },
        framing: { type: 'string', enum: ['closeup', 'half_body', 'full_body'], description: 'Only for portrait view_mode' },
        resolution: { type: 'string', enum: ['1K', '1.5K', '2K'], description: 'Output resolution' },
        identity_lock: { type: 'boolean', description: 'Preserve facial identity across reference edits' },
        request_id: { type: 'string', description: 'Optional idempotency key (auto-generated if omitted)' },
        wait: { type: 'boolean', description: 'Wait for cloud completion and auto-ingest into local Asset Library (default true)' },
        timeoutSec: { type: 'number', description: 'Maximum wait seconds when wait=true (default 600)' },
      }),
      output: jsonOut,
      execute: (args, exec) => service.generateCharacter(args, exec),
    }), 'influencer_generate_character')

    track(tools.register({
      name: 'influencer_generate_multiview',
      description: 'Derive a 16:9 multi-view turnaround sheet from a completed character task and attach it to the character in Asset Library.',
      parameters: objectParams({
        parentTaskId: { type: 'string', required: true, description: 'Source character task ID' },
        request_id: { type: 'string', description: 'Optional idempotency key' },
        wait: { type: 'boolean', description: 'Wait for completion and attach to character asset (default true)' },
        timeoutSec: { type: 'number', description: 'Maximum wait seconds when wait=true (default 600)' },
      }),
      output: jsonOut,
      execute: (args, exec) => service.generateMultiView(args, exec),
    }), 'influencer_generate_multiview')

    track(tools.register({
      name: 'influencer_generate_styling',
      description: 'Create a cloud look/costume/pose/scene styling image for 1-3 subject images (uploads local/asset inputs automatically; auto-syncs completed styling outputs to local Asset Library).',
      parameters: objectParams({
        subject_images: {
          type: 'array',
          required: true,
          description: '1 to 3 subject image URLs, local paths, or asset:<id> references',
          items: { type: 'string' },
        },
        references: {
          type: 'array',
          description: 'Styling slot references ({ slot: costume|pose|scene|style|accessory|furniture|animal, url?, template_id?, revision?, variant? })',
          items: { type: 'object' },
        },
        selection: { type: 'object', description: 'Styling selection map' },
        preset_id: { type: 'string', description: 'Cloud styling preset identifier' },
        prompt: { type: 'string', description: 'Styling prompt override/addition' },
        model: { type: 'string', description: 'Cloud image model identifier' },
        model_version: { type: 'string', enum: ['flare', 'sunburst'], description: 'Only for gpt-image-2.6' },
        resolution: { type: 'string', enum: ['1K', '2K'], description: 'Output resolution' },
        aspect_ratio: { type: 'string', enum: ['3:4', '9:16', '1:1', '16:9'], description: 'Output aspect ratio' },
        framing: { type: 'string', enum: ['closeup', 'half_body', 'full_body'], description: 'Framing' },
        request_id: { type: 'string', description: 'Optional idempotency key' },
        wait: { type: 'boolean', description: 'Wait for completion and auto-ingest to Asset Library (default true)' },
        timeoutSec: { type: 'number', description: 'Maximum wait seconds when wait=true (default 600)' },
      }),
      output: jsonOut,
      execute: (args, exec) => service.generateStyling(args, exec),
    }), 'influencer_generate_styling')

    track(tools.register({
      name: 'influencer_plan_recreate',
      description: 'Analyze a reference video and 1-30 subject images in OmniMux cloud to compile a recreation prompt before calling influencer_generate_motion(mode="recreate").',
      parameters: objectParams({
        video_url: { type: 'string', required: true, description: 'Reference video URL, local path, or asset:<id> (max 64MB)' },
        image_urls: {
          type: 'array',
          required: true,
          description: '1 to 30 subject/reference image URLs, local paths, or asset:<id>',
          items: { type: 'string' },
        },
        image_tags: {
          type: 'array',
          description: 'Optional short labels matching image_urls',
          items: { type: 'string' },
        },
        prompt: { type: 'string', description: 'Optional guidance note for recreation analysis' },
        resolution: { type: 'string', enum: ['480p', '720p', '1080p'], description: 'Default 720p' },
        wait: { type: 'boolean', description: 'Wait for compiled prompt result (default true)' },
        timeoutSec: { type: 'number', description: 'Maximum wait seconds when wait=true (default 600)' },
      }),
      output: jsonOut,
      execute: (args, exec) => service.planRecreate(args, exec),
    }), 'influencer_plan_recreate')

    track(tools.register({
      name: 'influencer_inspect_video',
      description: 'Pre-validate a reference video or video task against OmniMux cloud motion/replace/recreate requirements.',
      parameters: objectParams({
        mode: { type: 'string', enum: ['motion', 'replace', 'recreate'], description: 'Default motion' },
        video_url: { type: 'string', description: 'Video URL or local path (max 64MB recreate / 100MB motion)' },
        video_task_id: { type: 'string', description: 'Existing cloud video task ID' },
      }),
      output: jsonOut,
      execute: (args, exec) => service.inspectVideo(args, exec),
    }), 'influencer_inspect_video')

    track(tools.register({
      name: 'influencer_generate_motion',
      description: 'Submit a cloud motion-transfer, character-replace, or compiled recreate video task via /api/influencer/v1/videos.',
      parameters: objectParams({
        mode: { type: 'string', enum: ['motion', 'replace', 'recreate'], description: 'Default motion' },
        character_task_id: { type: 'string', description: 'Existing character task ID' },
        image_urls: {
          type: 'array',
          description: 'Ordered image URLs, local paths, or asset:<id> references',
          items: { type: 'string' },
        },
        video_url: { type: 'string', description: 'Driving video URL or local path (required for motion/replace unless video_task_id set)' },
        video_task_id: { type: 'string', description: 'Existing cloud video task ID for driving video' },
        prompt: { type: 'string', description: 'Motion or compiled recreate prompt' },
        resolution: { type: 'string', enum: ['480p', '720p', '1080p'], description: 'Default 720p' },
        aspect_ratio: { type: 'string', enum: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'], description: 'Output aspect ratio' },
        duration_sec: { type: 'number', description: '5-30 integer seconds (only for mode="recreate")' },
        request_id: { type: 'string', description: 'Optional idempotency key' },
        wait: { type: 'boolean', description: 'Wait for video completion (default true)' },
        timeoutSec: { type: 'number', description: 'Maximum wait seconds when wait=true (default 600)' },
      }),
      output: jsonOut,
      execute: (args, exec) => service.generateMotion(args, exec),
    }), 'influencer_generate_motion')

    track(tools.register({
      name: 'influencer_upscale',
      description: 'Upscale a Character Studio image or video in OmniMux cloud via /api/influencer/v1/upscales.',
      parameters: objectParams({
        media_type: { type: 'string', enum: ['image', 'video'], description: 'Media type' },
        model: { type: 'string', description: 'Image: nano-banana-3 | volc-image-upscale; Video: volc-video-upscale-gen | volc-video-upscale-standard | volc-video-upscale-fast' },
        source_task_id: { type: 'string', description: 'Source cloud task ID to upscale' },
        image_url: { type: 'string', description: 'Single image URL, local path, or asset:<id> (<=10MB)' },
        image_urls: { type: 'array', description: 'Image URLs/paths for nano-banana-3 (<=10MB each)', items: { type: 'string' } },
        video_url: { type: 'string', description: 'Video URL or local path (<=200MB)' },
        resolution: { type: 'string', description: 'Target resolution (e.g. 2K/4K/8K for image; 720p/1080p/2k/4k for video)' },
        resolution_limit: { type: 'number', description: 'Video short-side pixel limit (128-2160)' },
        output_format: { type: 'string', enum: ['png', 'jpeg'], description: 'nano-banana-3 only' },
        fps: { type: 'number', description: 'Target video FPS (15-120)' },
        bitrate_level: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Bitrate level' },
        bitrate: { type: 'number', description: 'Target bitrate kbps (10-150000)' },
        scene: { type: 'string', enum: ['common', 'ugc', 'short_series', 'aigc', 'old_film'], description: 'Video scene' },
        enhance_style: { type: 'string', enum: ['hd', 'natural'], description: 'Enhancement style' },
        request_id: { type: 'string', description: 'Optional idempotency key' },
        wait: { type: 'boolean', description: 'Wait for upscale completion (default true)' },
        timeoutSec: { type: 'number', description: 'Maximum wait seconds when wait=true (default 600)' },
      }),
      output: jsonOut,
      execute: (args, exec) => service.upscale(args, exec),
    }), 'influencer_upscale')

    track(tools.register({
      name: 'influencer_list_tasks',
      description: 'List cloud Character Studio tasks or fetch single task details and artifact URLs by taskId.',
      parameters: objectParams({
        taskId: { type: 'string', description: 'Optional task ID for single-task detail and artifacts' },
        kind: { type: 'string', enum: ['character', 'multiview', 'styling', 'video', 'image_upscale', 'video_upscale'], description: 'Optional task kind filter' },
        status: { type: 'string', enum: ['waiting', 'submitting', 'reconciling', 'queued', 'running', 'in_progress', 'succeeded', 'failed', 'unknown'], description: 'Optional task status filter' },
        parentTaskId: { type: 'string', description: 'Optional completed character task ID to fetch its detail and child multiview tasks' },
        page: { type: 'number', description: 'Page number (1-based)' },
        pageSize: { type: 'number', description: 'Items per page' },
      }),
      output: jsonOut,
      execute: (args, exec) => service.listTasks(args, exec),
    }), 'influencer_list_tasks')

    track(tools.register({
      name: 'influencer_save_asset',
      description: 'Explicitly sync and save a cloud Character Studio task artifact (character sheet, multiview, styling, or video) to the local Desktop Asset Library.',
      parameters: objectParams({
        taskId: { type: 'string', required: true, description: 'Cloud task ID whose artifact should be saved locally' },
        name: { type: 'string', description: 'Optional local asset display name (max 40 chars)' },
        description: { type: 'string', description: 'Optional asset description' },
        assetType: { type: 'string', enum: ['character', 'custom', 'material'], description: 'Defaults to character (images) or custom (videos); material maps to custom' },
      }),
      output: jsonOut,
      execute: (args) => service.saveAsset(args),
    }), 'influencer_save_asset')
  }

  const systemPrompt = ctx.systemPrompt
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    const promptBody = [
      '## 角色工作台（omnimux-influencer 云端统一版）',
      '- Character Studio 界面直连云端工作台，所有生成任务、历史与模型配置均以云端服务为唯一真源。',
      '- 角色定妆、多视图、换装造型完成后（`wait=true`）会自动同步到本地资产库 `character` 分类；动作视频仅在显式调用 `influencer_save_asset` 或用户点击保存时入库。',
      '- 如需从同款视频复刻动作：先调用 `influencer_plan_recreate` 编译提示词，再将返回结果传入 `influencer_generate_motion(mode="recreate")`；本地文件与 `asset:<id>` 会自动上传。',
    ].join('\n')
    const registerPrompt = () => systemPrompt.section({
      name: 'influencer:ops',
      order: 65,
      text: createDomainGatedPromptText(ctx, 'influencer', promptBody),
    })
    if (typeof ctx.effect === 'function') {
      ctx.effect(registerPrompt, 'omnimux-influencer: prompt')
    } else {
      registerPrompt()
    }
  }

  return { service }
}
