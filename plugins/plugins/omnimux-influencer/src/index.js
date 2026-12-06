import { isProductionReleaseChannel } from 'dsh-ui-kit/release-channel'
import { createInfluencerService } from './service.js'
import { registerInfluencerRoutes } from './http-routes.js'
import { registerInfluencerSkills } from './skills-registry.js'

export const name = 'omnimux-influencer'
export const inject = ['tools', 'systemPrompt']

export const INFLUENCER_TOOL_NAMES = Object.freeze([
  'influencer_get_overview',
  'influencer_set_model_config',
  'influencer_generate_character',
  'influencer_generate_multiview',
  'influencer_plan_motion_prompt',
  'influencer_plan_recreate',
  'influencer_generate_motion',
  'influencer_list_tasks',
  'influencer_save_asset',
  'influencer_delete_task',
])

const INFLUENCER_SYSTEM_PROMPT = `This workspace includes OmniMux Character Studio (omnimux-influencer).
Use influencer_* tools to inspect character taxonomy & Hub model eligibility, configure per-role models/channel groups, generate character sheets (auto-saved to Asset Library type: character) and 16:9 multi-view turnarounds (auto-attached to the character asset), plan motion/replace/recreate prompts via Hub headlessSkill, render motion videos, idempotently sync or save local presets, and manage task history.
Deleting history tasks with influencer_delete_task requires confirm: true.`

function objectParams(fields) {
  const properties = {}
  const required = []
  for (const [key, spec] of Object.entries(fields)) {
    const { required: isRequired, ...rest } = spec
    properties[key] = rest
    if (isRequired) required.push(key)
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  }
}

const jsonOut = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

export function apply(ctx, config = {}) {
  if (isProductionReleaseChannel({ moduleUrl: import.meta.url, config })) {
    ctx.logger?.info?.('omnimux-influencer: skipped tool and route registration in production release channel')
    return { disabled: true, channel: 'production' }
  }

  const getService = (serviceName) => ctx.get?.(serviceName)
  const service = createInfluencerService({
    home: config.home,
    rootDir: config.rootDir,
    getService,
    logger: ctx.logger,
    resolver: config.resolver,
  })

  if (typeof service.runner?.startRecoverySubscription === 'function') {
    const disposeRecovery = service.runner.startRecoverySubscription()
    if (typeof ctx.effect === 'function' && typeof disposeRecovery === 'function') {
      ctx.effect(() => disposeRecovery, 'omnimux-influencer: hubEvents recovery')
    }
  }
  if (typeof ctx.effect === 'function' && typeof service.runner?.cancelAll === 'function') {
    ctx.effect(() => () => service.runner.cancelAll(), 'omnimux-influencer: runner cleanup')
  }

  const mountHttp = (httpCtx) => {
    const webServer = httpCtx.webServer ?? httpCtx.get?.('webServer')
    if (!webServer || typeof webServer.register !== 'function') return
    const mount = () => registerInfluencerRoutes(webServer, service, ctx.logger, {
      getConnection: () => httpCtx.get?.('connection') ?? ctx.get?.('connection'),
    })
    if (typeof httpCtx.effect === 'function') httpCtx.effect(mount, 'omnimux-influencer: http routes')
    else mount()
  }

  if (typeof ctx.inject === 'function') ctx.inject(['webServer'], mountHttp)
  else mountHttp(ctx)

  registerInfluencerSkills(ctx)

  const promptService = ctx.systemPrompt ?? ctx.get?.('systemPrompt')
  if (promptService && typeof promptService.section === 'function') {
    const regPrompt = () => promptService.section({
      name: 'influencer:ops',
      order: 74,
      text: INFLUENCER_SYSTEM_PROMPT,
    })
    if (typeof ctx.effect === 'function') ctx.effect(regPrompt, 'influencer.ops')
    else regPrompt()
  }

  const tools = ctx.tools ?? ctx.get?.('tools')
  if (tools && typeof tools.register === 'function') {
    const toolDisposers = []
    const track = (dispose) => {
      if (typeof dispose === 'function') toolDisposers.push(dispose)
    }

    track(tools.register({
      name: 'influencer_get_overview',
      description: 'Get Character Studio taxonomy, presets, motion explore catalogue, Hub model catalog eligibility, active 5-role model config, local presets, and tasks.',
      parameters: objectParams({
        section: { type: 'string', enum: ['all', 'model_config'], description: 'Optional slice filter' },
      }),
      output: jsonOut,
      execute: async (args) => (
        args?.section === 'model_config' ? service.getModelConfig() : service.getOverview()
      ),
    }))

    track(tools.register({
      name: 'influencer_set_model_config',
      description: 'Update or reset per-role model & channel group selections (sheetImage, motionVideo, recreateImage, motionPlanner, recreatePlanner).',
      parameters: objectParams({
        reset: { type: 'boolean', description: 'Reset specified or all roles to Hub defaults' },
        roles: { type: 'object', description: 'Map of role -> { model, group }' },
        resetRoles: { type: 'array', items: { type: 'string' }, description: 'Role names to reset when reset=true' },
        siteOrigin: { type: 'string', description: 'Optional OmniMux site origin for resolving catalog media paths' },
      }),
      output: jsonOut,
      execute: async (args) => (
        args?.reset === true
          ? service.resetModelConfig(args.resetRoles)
          : service.updateModelConfig({ roles: args?.roles, siteOrigin: args?.siteOrigin })
      ),
    }))

    track(tools.register({
      name: 'influencer_generate_character',
      description: 'Generate a character sheet (studio portrait + full body) via Hub imageGenerate and automatically ingest it into Asset Library (type: character).',
      parameters: objectParams({
        tier: { type: 'string', enum: ['normal', 'freak', 'total', 'cats', 'dogs'] },
        selection: { type: 'object', description: 'Category -> option ID array selection map' },
        brief: { type: 'string', description: 'Additional direction prompt' },
        referenceImage: { type: 'string', description: 'Optional reference image path or URL' },
        wait: { type: 'boolean', description: 'Wait for completion (true by default); pass false to return immediately with the created RUNNING task' },
      }),
      output: jsonOut,
      execute: async (args) => ({ task: await service.generateCharacterSheet(args) }),
    }))

    track(tools.register({
      name: 'influencer_generate_multiview',
      description: 'Generate a 16:9 multi-view turnaround sheet (5 full-body views and 3 close-up portraits) derived from a completed character sheet task and automatically attach it to the character asset.',
      parameters: objectParams({
        parentTaskId: { type: 'string', required: true, description: 'Completed root character sheet task_id' },
        wait: { type: 'boolean', description: 'Wait for completion (true by default); pass false to return immediately with the created RUNNING task' },
      }),
      output: jsonOut,
      execute: async (args) => ({ task: await service.generateMultiView(args) }),
    }))

    track(tools.register({
      name: 'influencer_plan_motion_prompt',
      description: 'Use Hub headlessSkill to reverse-analyze a motion clip or rewrite a motion/object-swap prompt.',
      parameters: objectParams({
        mode: { type: 'string', enum: ['motion', 'replace'] },
        action: { type: 'string', enum: ['reverse', 'rewrite'] },
        userPrompt: { type: 'string' },
        stylePrompt: { type: 'string' },
        characterUrls: { type: 'array', items: { type: 'string' } },
        videoUrl: { type: 'string' },
        animalTier: { type: 'string' },
      }),
      output: jsonOut,
      execute: async (args) => service.planMotion(args),
    }))

    track(tools.register({
      name: 'influencer_plan_recreate',
      description: 'Run or cancel the 3-stage AI Recreate pipeline (analyze video, optionally redraw cast keyframes, compose clean @image prompt).',
      parameters: objectParams({
        action: { type: 'string', enum: ['run', 'cancel'] },
        runId: { type: 'string' },
        videoUrl: { type: 'string' },
        characterUrls: { type: 'array', items: { type: 'string' } },
        userPrompt: { type: 'string' },
        onlyText: { type: 'boolean' },
        aspectRatio: { type: 'string' },
      }),
      output: jsonOut,
      execute: async (args) => (
        args?.action === 'cancel'
          ? service.cancelRecreate({ runId: args.runId })
          : service.planRecreate(args)
      ),
    }))

    track(tools.register({
      name: 'influencer_generate_motion',
      description: 'Generate motion transfer, object swap, or recreate video via Hub videoGenerate.',
      parameters: objectParams({
        mode: { type: 'string', enum: ['motion', 'replace', 'recreate'], required: true },
        onlyText: { type: 'boolean' },
        characterUrls: { type: 'array', items: { type: 'string' } },
        videoUrl: { type: 'string' },
        prompt: { type: 'string' },
        stylePrompt: { type: 'string' },
        aspectRatio: { type: 'string' },
        durationSec: { type: 'number' },
        resolution: { type: 'string' },
        sound: { type: 'boolean' },
        wait: { type: 'boolean', description: 'Wait for completion (true by default); pass false to return immediately with the created RUNNING task' },
      }),
      output: jsonOut,
      execute: async (args) => ({ task: await service.generateMotionVideo(args) }),
    }))

    track(tools.register({
      name: 'influencer_list_tasks',
      description: 'List Character Studio tasks, inspect one task by taskId, or list available reference media.',
      parameters: objectParams({
        taskId: { type: 'string', description: 'Optional task_id for single task lookup' },
        kind: { type: 'string', description: 'Optional filter: sheet|multiview|motion|replace|recreate' },
        limit: { type: 'number' },
        includeReferences: { type: 'boolean' },
      }),
      output: jsonOut,
      execute: async (args) => {
        if (args?.taskId) return service.getTask(args.taskId)
        if (args?.includeReferences) {
          return { ...service.listTasks(args), references: await service.listReferences() }
        }
        return service.listTasks(args)
      },
    }))

    track(tools.register({
      name: 'influencer_save_asset',
      description: 'Idempotently sync/save a generated character sheet/multi-view into Asset Library (type: character) or save/delete a local preset.',
      parameters: objectParams({
        target: { type: 'string', enum: ['asset_library', 'local_preset', 'delete_local_preset'], required: true },
        taskId: { type: 'string' },
        presetId: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        tier: { type: 'string' },
        selection: { type: 'object' },
        brief: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
      }),
      output: jsonOut,
      execute: async (args) => {
        if (args?.target === 'delete_local_preset') {
          return { deleted: service.deleteLocalPreset(args.presetId) }
        }
        if (args?.target === 'local_preset') {
          return { preset: service.saveLocalPreset(args) }
        }
        return service.saveToAssetLibrary(args)
      },
    }))

    track(tools.register({
      name: 'influencer_delete_task',
      description: 'Delete a Character Studio task record (destructive; requires confirm: true).',
      parameters: objectParams({
        taskId: { type: 'string', required: true },
        confirm: { type: 'boolean', required: true, description: 'Must be true to confirm deletion' },
      }),
      output: jsonOut,
      execute: async (args) => service.deleteTask({ taskId: args?.taskId, confirm: args?.confirm }),
    }))

    if (typeof ctx.effect === 'function' && toolDisposers.length > 0) {
      ctx.effect(() => () => {
        for (const dispose of toolDisposers) dispose()
      }, 'omnimux-influencer: tools')
    }
  }

  return { service }
}
