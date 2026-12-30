/**
 * Shared read-only projections and formatted mutation receipts for Bot and group
 * configuration readback (dual-delivery source shared by Agent tools and HTTP routes).
 */

function resolveSection(state, sectionId) {
  if (!sectionId) return null
  const found = (state?.sections ?? []).find(s => s && s.id === sectionId)
  return found ? { id: found.id, name: found.name } : { id: sectionId, name: null }
}

function resolveEnvProfile(state, envProfileId) {
  if (!envProfileId) return null
  const raw = state?.envProfiles
  const list = Array.isArray(raw) ? raw : Object.values(raw ?? {})
  const found = list.find(item => item && item.id === envProfileId)
  return found ? { id: found.id, name: found.name } : { id: envProfileId, name: null }
}

function formatEnvProfileLabel(envProfileId, envProfileName) {
  if (!envProfileId) return 'none'
  return envProfileName ? `"${envProfileName}" [${envProfileId}]` : `[${envProfileId}]`
}

function visibleRoomsForBot(state, botId, { includeAllRooms = false, viewerBotId } = {}) {
  const rooms = Object.values(state?.rooms ?? {}).filter(Boolean)
  const viewerIsMemberOrMain = includeAllRooms || (viewerBotId !== undefined && viewerBotId === botId)
  return rooms
    .filter((room) => {
      const members = Array.isArray(room.members) ? room.members : []
      if (!members.includes(botId)) return false
      if (viewerIsMemberOrMain) return true
      return viewerBotId ? members.includes(viewerBotId) : false
    })
    .map(room => ({
      id: room.id,
      name: room.name,
      isAdmin: room.admin === botId,
      mode: room.mode ?? 'everyone',
    }))
}

/**
 * Build a structured readback projection for a single Bot.
 * Redacts private Bot internals whenever `viewerBotId` is a different Bot.
 */
export function buildBotProfileProjection(bot, state, {
  isMain = false,
  status,
  viewerBotId,
  viewerIsMain = false,
  includeFullInstructions = true,
} = {}) {
  const isPrivateToViewer = bot.private === true && viewerBotId !== undefined && bot.id !== viewerBotId
  if (isPrivateToViewer) {
    return {
      redacted: true,
      id: bot.id,
      name: bot.name,
      ...(bot.role ? { role: bot.role } : {}),
      private: true,
    }
  }

  const section = resolveSection(state, bot.sectionId)
  const envProfile = resolveEnvProfile(state, bot.envProfileId)
  const groups = visibleRoomsForBot(state, bot.id, {
    includeAllRooms: viewerBotId === undefined || viewerIsMain,
    viewerBotId,
  })
  const instructions = typeof bot.instructions === 'string' ? bot.instructions : ''
  return {
    redacted: false,
    id: bot.id,
    name: bot.name,
    role: bot.role ?? '',
    sessionId: bot.sessionId ?? null,
    sectionId: section?.id ?? null,
    sectionName: section?.name ?? null,
    model: bot.model ?? null,
    appliedModel: bot.appliedModel ?? null,
    effectiveModel: bot.appliedModel ?? bot.model ?? null,
    effort: bot.effort ?? null,
    appliedEffort: bot.appliedEffort ?? null,
    workDir: bot.workDir ?? null,
    workspaceId: bot.workspaceId ?? null,
    extraDirs: Array.isArray(bot.extraDirs) ? [...bot.extraDirs] : [],
    skillDirs: Array.isArray(bot.skillDirs) ? [...bot.skillDirs] : [],
    envProfileId: envProfile?.id ?? null,
    envProfileName: envProfile?.name ?? null,
    avatar: bot.avatar?.shape ?? null,
    color: bot.color ?? null,
    isMain: Boolean(isMain),
    private: bot.private === true,
    hidden: bot.hidden === true,
    pinned: bot.pinned === true,
    ...(status !== undefined ? { status } : {}),
    groups,
    instructionsLength: instructions.length,
    ...(includeFullInstructions ? { instructions } : {}),
  }
}

function formatSectionLabel(sectionId, sectionName) {
  if (!sectionId) return 'none'
  return sectionName ? `"${sectionName}" [${sectionId}]` : `[${sectionId}]`
}

function formatModelSummary(projection) {
  if (!projection.effectiveModel && !projection.model) return 'default'
  if (projection.appliedModel && projection.model && projection.appliedModel !== projection.model) {
    return `${projection.appliedModel} (configured: ${projection.model})`
  }
  return projection.effectiveModel ?? projection.model
}

/**
 * Format a single Bot's full readback block for `omnimux_bot_list({ bot })`.
 * Keeps private Bot redaction identical to list mode.
 */
export function formatBotDetailBlock(bot, state, {
  isMain = false,
  status = 'idle',
  selfId,
  viewerIsMain = false,
} = {}) {
  const proj = buildBotProfileProjection(bot, state, {
    isMain,
    status,
    viewerBotId: selfId,
    viewerIsMain,
    includeFullInstructions: true,
  })
  if (proj.redacted) {
    return `- ${proj.name} (id: ${proj.id}${proj.role ? `, role: ${proj.role}` : ''}, private Bot, closed to other Bots)`
  }
  const tags = [
    `id: ${proj.id}`,
    proj.role ? `role: ${proj.role}` : '',
    proj.sectionName ? `section: "${proj.sectionName}"` : '',
    proj.effectiveModel ? `model: ${proj.effectiveModel}` : '',
    proj.effort ? `effort: ${proj.effort}` : '',
    proj.workDir ? `workDir: ${proj.workDir}` : '',
    proj.extraDirs.length ? `extraDirs: ${proj.extraDirs.join(', ')}` : '',
    proj.isMain ? 'Main Bot' : '',
    proj.private ? 'private' : '',
    proj.hidden ? 'hidden' : '',
    proj.id === selfId ? 'you' : `status: ${status}`,
  ].filter(Boolean).join(', ')

  const groupLabel = proj.groups.length > 0
    ? proj.groups.map(g => `"${g.name}" (${g.id}${g.isAdmin ? ', admin' : ''})`).join(', ')
    : 'none'
  const lines = [
    `- ${proj.name} (${tags})`,
    `Section: ${formatSectionLabel(proj.sectionId, proj.sectionName)}`,
    `Model: ${formatModelSummary(proj)}`,
    `Effort: ${proj.effort ?? 'default'}${proj.appliedEffort && proj.appliedEffort !== proj.effort ? ` (applied: ${proj.appliedEffort})` : ''}`,
    `WorkDir: ${proj.workDir ?? 'none'}`,
    `ExtraDirs: ${proj.extraDirs.length > 0 ? proj.extraDirs.join(', ') : 'none'}`,
    `SkillDirs: ${proj.skillDirs.length > 0 ? proj.skillDirs.join(', ') : 'none'}`,
    `EnvProfile: ${formatEnvProfileLabel(proj.envProfileId, proj.envProfileName)}`,
    `Avatar: ${proj.avatar ?? 'none'}`,
    `Flags: main=${proj.isMain}, private=${proj.private}, hidden=${proj.hidden}, pinned=${proj.pinned}`,
    `Groups: ${groupLabel}`,
    proj.instructionsLength > 0
      ? `Instructions (${proj.instructionsLength} chars):\n${proj.instructions}`
      : 'Instructions: (empty)',
  ]
  return lines.join('\n')
}

/**
 * Format the multiline receipt returned by `omnimux_bot_create` and `omnimux_bot_update`.
 * Line 1 preserves the existing summary format so tool cards and legacy parsers stay compatible.
 */
export function formatBotMutationReceipt(verb, bot, state, {
  isMain = false,
  briefSent,
  extraLines = [],
} = {}) {
  const proj = buildBotProfileProjection(bot, state, {
    isMain,
    includeFullInstructions: false,
  })
  const firstLine = verb === 'Created'
    ? `Created ${proj.name} (${proj.id})${proj.workDir ? ` working in ${proj.workDir}` : ''}.`
    : `Updated ${proj.name} (${proj.id}).`
  const details = [
    `Role: ${proj.role || 'none'}`,
    `Section: ${formatSectionLabel(proj.sectionId, proj.sectionName)}`,
    `Model: ${formatModelSummary(proj)}`,
    `Effort: ${proj.effort ?? 'default'}`,
    `WorkDir: ${proj.workDir ?? 'none'}`,
    `ExtraDirs: ${proj.extraDirs.length > 0 ? proj.extraDirs.join(', ') : 'none'}`,
    `SkillDirs: ${proj.skillDirs.length > 0 ? proj.skillDirs.join(', ') : 'none'}`,
    `EnvProfile: ${formatEnvProfileLabel(proj.envProfileId, proj.envProfileName)}`,
    `Avatar: ${proj.avatar ?? 'none'}`,
    `Instructions: ${proj.instructionsLength} chars`,
  ]
  if (briefSent !== undefined) {
    details.push(`BriefSent: ${briefSent ? 'yes' : 'no'}`)
  }
  return [firstLine, ...details, ...extraLines.filter(Boolean)].join('\n')
}

/**
 * Build the enriched JSON receipt for `omnimux_bot_group_create` and `omnimux_bot_group_update`.
 * Preserves existing `{ ok, id, name, members, admin, mode }` keys verbatim.
 */
export function buildGroupReceipt(room, state) {
  const members = Array.isArray(room?.members) ? [...room.members] : []
  const bots = Array.isArray(state?.bots) ? state.bots : Object.values(state?.bots ?? {})
  const byId = new Map(bots.filter(Boolean).map(b => [b.id, b]))
  const memberNames = {}
  for (const memberId of members) {
    const bot = byId.get(memberId)
    if (bot?.name) memberNames[memberId] = bot.name
  }
  const section = resolveSection(state, room?.sectionId)
  const envProfile = resolveEnvProfile(state, room?.envProfileId)
  return {
    ok: true,
    id: room.id,
    name: room.name,
    members,
    memberNames,
    admin: room.admin ?? null,
    mode: room.mode,
    sectionId: section?.id ?? null,
    sectionName: section?.name ?? null,
    workDir: room.workDir ?? null,
    extraDirs: Array.isArray(room.extraDirs) ? [...room.extraDirs] : [],
    skillDirs: Array.isArray(room.skillDirs) ? [...room.skillDirs] : [],
    envProfileId: envProfile?.id ?? null,
    envProfileName: envProfile?.name ?? null,
    notice: room.notice ?? null,
  }
}
