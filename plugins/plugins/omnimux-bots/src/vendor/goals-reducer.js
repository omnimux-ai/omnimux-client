// Adapted from DS Bot v0.4.3 (https://github.com/Fei-Craft/DS-Bot, commit 5a9dc8d3dc9e2dc22679a97e7028476ace62640c)
// Licensed under the Apache License, Version 2.0 (see ./LICENSE and ./NOTICE).
// Apache-2.0 §4(b) modification notice (2026-12-03):
// - Extracted pure group-goal state machine and normalization helpers from upstream `ds-bot/src/host/goals.js` (lines 1-458).
// - Omitted host-coupled imports (`@deepseek-ai/dsh-llm`, `@deepseek-ai/dsh-tools`, `./constants.js`, `./text.js`, `./tools.js`, `SOURCE_KIND`) and host runtime `install(rt)` / tool registration (upstream lines 460-952).
// - Shimmed and exported `GOAL_IDLE_NUDGES` (2), `GOAL_STAGE_REWORK_LIMIT` (4), and surrogate-safe `headOf` from upstream `constants.js` and `text.js`.
// - Exported bounds, error helpers, and prompt duty/nudge constants (`TITLE_MAX`, `BRIEF_MAX`, `TEXT_MAX`, `REASON_MAX`, `EVENTS_MAX`, `PAST_MAX`, `wrongState`, `noGoal`, `allPassed`, `DUTY_*`, `dutyOf`, `NUDGE_LINE`, `RESUME_LINE`) for OmniMux Bots host consumption.
// - De-branded references in `noGoal`, `allPassed`, `DUTY_*`, and `NUDGE_LINE` (upstream lines 3, 32, 35, 443-457) from `'DS Bot'` -> `'OmniMux Bots'` and `'group_goal'` -> `'omnimux_bot_group_goal'`.
// - Added optional task `deliverable`/`blocker` bounds and fields plus scoped member `reportGoalTask` helper for shared group goal reporting.
// - Added pure `describeGoalPendingConfirmation(goal)` helper surfacing non-human report handoff guidance without altering DSH session-goal authority.
//
// Group goals: one outcome the whole group works toward, checked stage by stage.
// The state lives on the room (room.goal, archived into room.pastGoals), the admin
// runs it with the omnimux_bot_group_goal tool, the user steers it from the goal endpoints,
// and the relay wakes the admin when nothing runs and the goal is not done.
import { randomUUID } from 'node:crypto'

export const GOAL_IDLE_NUDGES = 2
export const GOAL_STAGE_REWORK_LIMIT = 4
// The first `max` UTF-16 units of a text, never half of a character.
export const headOf = (text, max) => (text.length <= max ? text : text.slice(0, /[\uD800-\uDBFF]/.test(text[max - 1]) ? max - 1 : max))

export const TITLE_MAX = 80
export const BRIEF_MAX = 2000
export const TEXT_MAX = 2000
const RULE_MAX = 300
const RULES_MAX = 20
const STAGES_MAX = 20
const STAGE_TITLE_MAX = 80
const STAGE_ACCEPTANCE_MAX = 1000
const TASKS_MAX = 12
const TASK_MAX = 500
const NOTE_MAX = 300
export const DELIVERABLE_MAX = 500
export const BLOCKER_MAX = 300
export const REASON_MAX = 300
const FEEDBACK_MAX = 1000
const EVENT_TEXT_MAX = 300
export const EVENTS_MAX = 50
export const PAST_MAX = 5

const tooLong = (what, max) => `${what} is too long: at most ${max}.`
const tooMany = (what, max) => `At most ${max} ${what}.`
const required = (field, action) => `${field} is required for ${action}.`
export const noGoal = room => `"${room.name}" has no goal. Start one with omnimux_bot_group_goal draft or start.`
export const wrongState = (room, goal, action, allowed) => `The goal of "${room.name}" is ${goal.status}; ${action} needs it to be ${allowed}.`
const pausedRun = room => `The goal of "${room.name}" is paused. The user resumes it; until then, talk with the user and write their corrections in with revise.`
export const allPassed = room => `Every stage of "${room.name}" has passed. Call omnimux_bot_group_goal complete with the evidence and a summary.`

export const TASK_LABEL = { pending: 'not started', working: 'working', reported: 'reported', done: 'done' }

const goalId = () => `goal-${randomUUID().replace(/-/g, '').slice(0, 8)}`

// The goal's own stamp on every change: a new revision the client polls, the
// change in its event list, and the idle bookkeeping reset.
export function touchGoal(goal, event, now = Date.now(), { keepNudges = false } = {}) {
  goal.revision += 1
  goal.updatedAt = now
  if (!keepNudges) {
    goal.nudges = 0
    delete goal.idle
  }
  if (event !== undefined) goal.events = [...(goal.events ?? []), { at: now, ...event }].slice(-EVENTS_MAX)
}

export function archiveGoal(room) {
  const goal = room.goal
  if (goal === undefined) return
  room.pastGoals = [...(room.pastGoals ?? []), goal].slice(-PAST_MAX)
  delete room.goal
}

function newGoal({ brief = '', title, by = 'user', event = 'draft' } = {}, now) {
  const text = String(brief).trim()
  const goal = {
    id: goalId(),
    revision: 0,
    status: 'drafting',
    title: (title !== undefined && String(title).trim() !== '' ? String(title).trim() : text.split('\n')[0]).slice(0, TITLE_MAX),
    ...(text !== '' ? { brief: text.slice(0, BRIEF_MAX) } : {}),
    objective: '',
    acceptance: '',
    constraints: [],
    stages: [],
    current: -1,
    nudges: 0,
    by,
    createdAt: now,
    updatedAt: now,
    events: [],
    // Stage and task ids are never reused inside a goal, not even by a revise
    // that drops the stages they were on.
    counter: { stage: 0, task: 0 },
  }
  if (event !== undefined) touchGoal(goal, { kind: event, by }, now)
  return goal
}

// What every task's bot must be: a current member, named exactly. `memberOf`
// resolves a name to the member or undefined; `memberNames` is for the refusal.
function cleanStages(room, list, action, memberOf, memberNames) {
  if (!Array.isArray(list) || list.length === 0) return { error: required('stages', action) }
  if (list.length > STAGES_MAX) return { error: tooMany('stages', STAGES_MAX) }
  const stages = []
  for (const [index, item] of list.entries()) {
    const n = index + 1
    const title = String(item?.title ?? '').trim()
    if (title === '') return { error: required(`stage ${n} title`, action) }
    if (title.length > STAGE_TITLE_MAX) return { error: tooLong(`stage ${n} title`, STAGE_TITLE_MAX) }
    const acceptance = String(item?.acceptance ?? '').trim()
    if (acceptance === '') return { error: required(`stage ${n} acceptance`, action) }
    if (acceptance.length > STAGE_ACCEPTANCE_MAX) return { error: tooLong(`stage ${n} acceptance`, STAGE_ACCEPTANCE_MAX) }
    const items = Array.isArray(item?.tasks) ? item.tasks : []
    if (items.length === 0) return { error: required(`stage ${n} tasks`, action) }
    if (items.length > TASKS_MAX) return { error: tooMany(`tasks in stage ${n}`, TASKS_MAX) }
    const tasks = []
    for (const entry of items) {
      const name = String(entry?.bot ?? '').trim()
      const task = String(entry?.task ?? '').trim()
      if (task === '') return { error: required(`a task of stage ${n}`, action) }
      if (task.length > TASK_MAX) return { error: tooLong(`a task in stage ${n}`, TASK_MAX) }
      const bot = memberOf(name)
      if (bot === undefined) return { error: `${name} is not a member of "${room.name}". Members: ${memberNames.join(', ')}.` }
      tasks.push({ botId: bot.id, task })
    }
    stages.push({ title, acceptance, tasks })
  }
  return { stages }
}

function cleanConstraints(list, action) {
  if (list === undefined) return {}
  if (!Array.isArray(list)) return { error: required('constraints', action) }
  if (list.length > RULES_MAX) return { error: tooMany('constraints', RULES_MAX) }
  const constraints = []
  for (const item of list) {
    const text = String(item ?? '').trim()
    if (text === '') continue
    if (text.length > RULE_MAX) return { error: tooLong('a constraint', RULE_MAX) }
    constraints.push(text)
  }
  return { constraints }
}

function cleanFields(input, fields) {
  for (const [field, max] of fields) {
    const value = input[field]
    if (value === undefined) continue
    if (String(value).trim().length > max) return { error: tooLong(field, max) }
  }
  return {}
}

// A cleaned stage becomes a stored one: fresh ids, tasks pending unless the same
// member had the same task in the stage this one replaces (a revise keeps it).
function buildStage(goal, stage, position, previous, status) {
  return {
    id: `s${++goal.counter.stage}`,
    title: stage.title,
    acceptance: stage.acceptance,
    status,
    tasks: stage.tasks.map((task) => {
      const kept = previous?.tasks.find(old => old.botId === task.botId && old.task === task.task)
      return {
        id: `t${++goal.counter.task}`,
        ...task,
        status: kept?.status ?? 'pending',
        ...(kept?.note !== undefined ? { note: kept.note } : {}),
        ...(kept?.deliverable !== undefined ? { deliverable: kept.deliverable } : {}),
        ...(kept?.blocker !== undefined ? { blocker: kept.blocker } : {}),
      }
    }),
    reworks: 0,
  }
}

export function draftGoal(room, { brief = '', title, by = 'user' } = {}, now = Date.now()) {
  const goal = room.goal
  if (goal !== undefined && (goal.status === 'active' || goal.status === 'paused')) {
    return { error: wrongState(room, goal, 'draft', 'new or drafting') }
  }
  const text = String(brief ?? '').trim()
  if (text === '') return { error: required('brief', 'draft') }
  if (text.length > BRIEF_MAX) return { error: tooLong('brief', BRIEF_MAX) }
  const cut = cleanFields({ title }, [['title', TITLE_MAX]])
  if (cut.error !== undefined) return cut
  if (goal?.status === 'complete' || goal?.status === 'stopped') archiveGoal(room)
  const drafting = room.goal?.status === 'drafting' ? room.goal : undefined
  if (drafting !== undefined) {
    drafting.brief = text
    drafting.title = (title !== undefined && String(title).trim() !== '' ? String(title).trim() : text.split('\n')[0]).slice(0, TITLE_MAX)
    touchGoal(drafting, { kind: 'draft', by, text: headOf(text, EVENT_TEXT_MAX) }, now)
    return { goal: drafting, reply: { event: 'draft', title: drafting.title, count: drafting.stages.length } }
  }
  const next = newGoal({ brief: text, title, by }, now)
  room.goal = next
  return { goal: next, reply: { event: 'draft', title: next.title, count: 0 } }
}

export function startGoal(room, input, by, memberOf, memberNames, now = Date.now()) {
  const goal = room.goal
  if (goal !== undefined && (goal.status === 'active' || goal.status === 'paused')) {
    return { error: wrongState(room, goal, 'start', 'new or drafting') }
  }
  const objective = String(input.objective ?? '').trim()
  if (objective === '') return { error: required('objective', 'start') }
  const acceptance = String(input.acceptance ?? '').trim()
  if (acceptance === '') return { error: required('acceptance', 'start') }
  const cut = cleanFields(input, [['objective', TEXT_MAX], ['acceptance', TEXT_MAX], ['title', TITLE_MAX]])
  if (cut.error !== undefined) return cut
  const rules = cleanConstraints(input.constraints, 'start')
  if (rules.error !== undefined) return rules
  const cleaned = cleanStages(room, input.stages, 'start', memberOf, memberNames)
  if (cleaned.error !== undefined) return cleaned
  if (goal?.status === 'complete' || goal?.status === 'stopped') archiveGoal(room)
  const draft = room.goal?.status === 'drafting' ? room.goal : undefined
  const next = draft ?? newGoal({ by, event: undefined }, now)
  if (draft === undefined) room.goal = next
  next.status = 'active'
  next.objective = objective
  next.acceptance = acceptance
  next.constraints = rules.constraints ?? []
  next.title = String(input.title ?? '').trim() || next.title || objective.split('\n')[0].slice(0, TITLE_MAX)
  delete next.brief
  next.stages = cleaned.stages.map((stage, index) => buildStage(next, stage, index, undefined, index === 0 ? 'active' : 'pending'))
  next.current = 0
  next.startedAt = now
  delete next.endedAt
  delete next.summary
  delete next.evidence
  delete next.reason
  delete next.pausedBy
  touchGoal(next, { kind: 'start', by }, now)
  return { goal: next, reply: { event: 'start', title: next.title, stage: 1, count: next.stages.length, next: next.stages[0].title } }
}

export function reviseGoal(room, input, by, memberOf, memberNames, now = Date.now()) {
  const goal = room.goal
  if (goal === undefined) return { error: noGoal(room) }
  if (goal.status !== 'active' && goal.status !== 'paused') return { error: wrongState(room, goal, 'revise', 'active or paused') }
  const reason = String(input.reason ?? '').trim()
  if (reason === '') return { error: required('reason', 'revise') }
  if (reason.length > FEEDBACK_MAX) return { error: tooLong('reason', FEEDBACK_MAX) }
  const cut = cleanFields(input, [['title', TITLE_MAX], ['objective', TEXT_MAX], ['acceptance', TEXT_MAX]])
  if (cut.error !== undefined) return cut
  if (input.objective !== undefined && String(input.objective).trim() === '') return { error: required('objective', 'revise') }
  if (input.acceptance !== undefined && String(input.acceptance).trim() === '') return { error: required('acceptance', 'revise') }
  const rules = cleanConstraints(input.constraints, 'revise')
  if (rules.error !== undefined) return rules
  // Everything validates before anything changes: a refused revise leaves the goal as it was.
  let cleaned
  let keep = []
  if (input.stages !== undefined) {
    cleaned = cleanStages(room, input.stages, 'revise', memberOf, memberNames)
    if (cleaned.error !== undefined) return cleaned
    keep = goal.stages.slice(0, Math.max(0, goal.current))
    if (keep.length + cleaned.stages.length > STAGES_MAX) return { error: tooMany('stages', STAGES_MAX) }
  }
  if (input.title !== undefined && String(input.title).trim() !== '') goal.title = String(input.title).trim()
  if (input.objective !== undefined) goal.objective = String(input.objective).trim()
  if (input.acceptance !== undefined) goal.acceptance = String(input.acceptance).trim()
  if (rules.constraints !== undefined) goal.constraints = rules.constraints
  if (cleaned !== undefined) {
    const previous = goal.stages[goal.current]
    const replacement = cleaned.stages.map((stage, index) => {
      const position = keep.length + index
      return buildStage(goal, stage, position, position === goal.current ? previous : undefined, position === goal.current ? 'active' : 'pending')
    })
    goal.stages = [...keep, ...replacement]
  }
  touchGoal(goal, { kind: 'revise', by, text: headOf(reason, EVENT_TEXT_MAX) }, now)
  return { goal, reply: { event: 'revise', title: goal.title, count: goal.stages.length, text: reason } }
}

const REPORT_STATUSES = new Set(['pending', 'working', 'reported'])

function setValidatedTaskText(task, field, text) {
  if (text === undefined) return
  if (text === '') delete task[field]
  else task[field] = text
}

function validateOptionalTaskText(field, rawValue, max) {
  if (rawValue === undefined) return {}
  if (typeof rawValue !== 'string') return { error: `${field} must be a string.` }
  const text = rawValue.trim()
  if (text.length > max) return { error: tooLong(field, max) }
  return { text }
}

export function taskGoal(room, input, by, memberOf, memberNames, now = Date.now()) {
  const goal = room.goal
  if (goal === undefined) return { error: noGoal(room) }
  if (goal.status !== 'active') return { error: wrongState(room, goal, 'task', 'active') }
  const number = input.stage === undefined ? goal.current + 1 : Number(input.stage)
  const stage = Number.isInteger(number) ? goal.stages[number - 1] : undefined
  if (stage === undefined) return { error: `The goal of "${room.name}" has no stage ${number}.` }
  const taskId = String(input.task_id ?? '').trim()
  const name = String(input.bot ?? '').trim()
  let task
  if (taskId !== '') {
    task = stage.tasks.find(item => item.id === taskId)
    if (task === undefined) return { code: 'not-found', error: `Stage ${number} of "${room.name}" has no task ${taskId}.` }
    if (name !== '') {
      const bot = memberOf(name)
      if (bot === undefined) return { error: `${name} is not a member of "${room.name}". Members: ${memberNames.join(', ')}.` }
      if (task.botId !== bot.id) return { error: `Task ${taskId} in stage ${number} of "${room.name}" does not belong to ${name}.` }
    }
  } else {
    if (name === '') return { error: required('bot', 'task') }
    const bot = memberOf(name)
    if (bot === undefined) return { error: `${name} is not a member of "${room.name}". Members: ${memberNames.join(', ')}.` }
    task = stage.tasks.find(item => item.botId === bot.id)
    if (task === undefined) return { code: 'not-found', error: `${name} has no task in stage ${number} of "${room.name}".` }
  }
  const status = input.status === undefined ? undefined : String(input.status)
  const noteCheck = validateOptionalTaskText('note', input.note, NOTE_MAX)
  if (noteCheck.error !== undefined) return noteCheck
  const deliverableCheck = validateOptionalTaskText('deliverable', input.deliverable, DELIVERABLE_MAX)
  if (deliverableCheck.error !== undefined) return deliverableCheck
  const blockerCheck = validateOptionalTaskText('blocker', input.blocker, BLOCKER_MAX)
  if (blockerCheck.error !== undefined) return blockerCheck
  if (status === undefined && input.note === undefined && input.deliverable === undefined && input.blocker === undefined) {
    return { error: required('status, note, deliverable, or blocker', 'task') }
  }
  if (status !== undefined) task.status = status
  setValidatedTaskText(task, 'note', noteCheck.text)
  setValidatedTaskText(task, 'deliverable', deliverableCheck.text)
  setValidatedTaskText(task, 'blocker', blockerCheck.text)
  const eventParts = [
    noteCheck.text,
    deliverableCheck.text ? `deliverable: ${deliverableCheck.text}` : '',
    blockerCheck.text ? `blocker: ${blockerCheck.text}` : '',
  ].filter(Boolean)
  const eventText = eventParts.length > 0 ? eventParts.join(' | ') : (status || 'updated')
  touchGoal(goal, { kind: 'task', by, stage: stage.id, text: headOf(eventText, EVENT_TEXT_MAX) }, now, { keepNudges: true })
  return { goal }
}

/** Allow an assigned group member to report progress, deliverable, or blocker on their own task only. */
export function reportGoalTask(room, input, actorBotId, memberOf, now = Date.now()) {
  const goal = room.goal
  if (goal === undefined) return { error: noGoal(room) }
  if (goal.status !== 'active') return { error: wrongState(room, goal, 'report', 'active') }
  const number = input.stage === undefined ? goal.current + 1 : Number(input.stage)
  const stage = Number.isInteger(number) ? goal.stages[number - 1] : undefined
  if (stage === undefined) return { code: 'not-found', error: `The goal of "${room.name}" has no stage ${number}.` }
  if (number - 1 !== goal.current || stage.status !== 'active') {
    return { code: 'forbidden', error: `Members can only report tasks in the current active stage (${goal.current + 1}).` }
  }

  const name = String(input.bot ?? '').trim()
  if (name !== '') {
    const target = memberOf?.(name)
    if (!target || target.id !== actorBotId) {
      return { code: 'forbidden', error: 'Members can only report their own assigned goal tasks.' }
    }
  }

  const taskId = String(input.task_id ?? '').trim()
  let task
  if (taskId !== '') {
    task = stage.tasks.find(item => item.id === taskId)
    if (task === undefined) return { code: 'not-found', error: `Stage ${number} of "${room.name}" has no task ${taskId}.` }
    if (task.botId !== actorBotId) {
      return { code: 'forbidden', error: 'Members can only report their own assigned goal tasks.' }
    }
  } else {
    const mine = stage.tasks.filter(item => item.botId === actorBotId)
    if (mine.length === 0) {
      return { code: 'forbidden', error: `You have no assigned task in stage ${number} of "${room.name}".` }
    }
    if (mine.length > 1) {
      return { error: `Multiple tasks are assigned to you in stage ${number}; specify task_id.` }
    }
    task = mine[0]
  }

  const status = input.status === undefined ? undefined : String(input.status)
  if (status === 'done') {
    return { code: 'forbidden', error: 'Members cannot mark a goal task done; report status "reported" for admin or Main Bot verification.' }
  }
  if (status !== undefined && !REPORT_STATUSES.has(status)) {
    return { error: 'report status must be "pending", "working", or "reported".' }
  }
  const noteCheck = validateOptionalTaskText('note', input.note, NOTE_MAX)
  if (noteCheck.error !== undefined) return noteCheck
  const deliverableCheck = validateOptionalTaskText('deliverable', input.deliverable, DELIVERABLE_MAX)
  if (deliverableCheck.error !== undefined) return deliverableCheck
  const blockerCheck = validateOptionalTaskText('blocker', input.blocker, BLOCKER_MAX)
  if (blockerCheck.error !== undefined) return blockerCheck
  if (status === undefined && input.note === undefined && input.deliverable === undefined && input.blocker === undefined) {
    return { error: required('status, note, deliverable, or blocker', 'report') }
  }

  if (status !== undefined) task.status = status
  setValidatedTaskText(task, 'note', noteCheck.text)
  setValidatedTaskText(task, 'deliverable', deliverableCheck.text)
  setValidatedTaskText(task, 'blocker', blockerCheck.text)
  const eventParts = [
    blockerCheck.text ? `blocker: ${blockerCheck.text}` : '',
    deliverableCheck.text ? `deliverable: ${deliverableCheck.text}` : '',
    noteCheck.text,
  ].filter(Boolean)
  const eventText = eventParts.length > 0 ? eventParts.join(' | ') : (status || 'reported')
  touchGoal(goal, { kind: 'task', by: actorBotId, stage: stage.id, text: headOf(eventText, EVENT_TEXT_MAX) }, now, { keepNudges: true })
  return { goal, task }
}

export function passGoal(room, input, by, now = Date.now()) {
  const goal = room.goal
  if (goal === undefined) return { error: noGoal(room) }
  if (goal.status === 'paused') return { error: pausedRun(room) }
  if (goal.status !== 'active') return { error: wrongState(room, goal, 'pass', 'active') }
  const stage = goal.stages[goal.current]
  if (stage === undefined) return { error: allPassed(room) }
  const evidence = String(input.evidence ?? '').trim()
  if (evidence === '') return { error: required('evidence', 'pass') }
  if (evidence.length > TEXT_MAX) return { error: tooLong('evidence', TEXT_MAX) }
  stage.status = 'passed'
  stage.evidence = evidence
  stage.passedAt = now
  for (const task of stage.tasks) task.status = 'done'
  goal.current += 1
  const next = goal.stages[goal.current]
  if (next !== undefined) next.status = 'active'
  touchGoal(goal, { kind: 'pass', by, stage: stage.id, text: headOf(evidence, EVENT_TEXT_MAX) }, now)
  return { goal, reply: { event: 'pass', title: goal.title, stage: goal.current, count: goal.stages.length, ...(next !== undefined ? { next: next.title } : {}), text: evidence } }
}

export function reworkGoal(room, input, by, memberOf, memberNames, now = Date.now()) {
  const goal = room.goal
  if (goal === undefined) return { error: noGoal(room) }
  if (goal.status === 'paused') return { error: pausedRun(room) }
  if (goal.status !== 'active') return { error: wrongState(room, goal, 'rework', 'active') }
  const stage = goal.stages[goal.current]
  if (stage === undefined) return { error: allPassed(room) }
  const reason = String(input.reason ?? '').trim()
  if (reason === '') return { error: required('reason', 'rework') }
  if (reason.length > FEEDBACK_MAX) return { error: tooLong('reason', FEEDBACK_MAX) }
  let only
  if (input.bot !== undefined && String(input.bot).trim() !== '') {
    const name = String(input.bot).trim()
    only = memberOf(name)
    if (only === undefined) return { error: `${name} is not a member of "${room.name}". Members: ${memberNames.join(', ')}.` }
  }
  for (const task of stage.tasks) {
    if (only !== undefined && task.botId !== only.id) continue
    task.status = 'pending'
    delete task.note
    delete task.deliverable
    delete task.blocker
  }
  stage.reworks += 1
  stage.reworksSinceResume = (stage.reworksSinceResume ?? 0) + 1
  stage.feedback = reason
  touchGoal(goal, { kind: 'rework', by, stage: stage.id, text: headOf(reason, EVENT_TEXT_MAX) }, now)
  if (stage.reworksSinceResume >= GOAL_STAGE_REWORK_LIMIT) {
    const pauseReason = `Paused after ${stage.reworksSinceResume} consecutive reworks on stage ${goal.current + 1} ("${stage.title}"). Review progress or resume to continue.`
    goal.status = 'paused'
    goal.pausedBy = 'system'
    goal.pauseCause = 'rework-limit'
    touchGoal(goal, { kind: 'pause', by: 'system', stage: stage.id, text: headOf(pauseReason, EVENT_TEXT_MAX) }, now)
    return {
      goal,
      autoPaused: true,
      reply: { event: 'pause', title: goal.title, count: goal.stages.length, text: pauseReason },
    }
  }
  return { goal, reply: { event: 'rework', title: goal.title, stage: goal.current + 1, count: goal.stages.length, text: reason } }
}

export function completeGoal(room, input, by, now = Date.now()) {
  const goal = room.goal
  if (goal === undefined) return { error: noGoal(room) }
  if (goal.status === 'paused') return { error: pausedRun(room) }
  if (goal.status !== 'active') return { error: wrongState(room, goal, 'complete', 'active') }
  const open = goal.stages.findIndex(stage => stage.status !== 'passed')
  if (open !== -1) return { error: `Stage ${open + 1} "${goal.stages[open].title}" has not passed yet. Pass every stage before complete.` }
  const evidence = String(input.evidence ?? '').trim()
  if (evidence === '') return { error: required('evidence', 'complete') }
  if (evidence.length > TEXT_MAX) return { error: tooLong('evidence', TEXT_MAX) }
  const summary = String(input.summary ?? '').trim()
  if (summary === '') return { error: required('summary', 'complete') }
  if (summary.length > TEXT_MAX) return { error: tooLong('summary', TEXT_MAX) }
  goal.status = 'complete'
  goal.summary = summary
  goal.evidence = evidence
  goal.endedAt = now
  touchGoal(goal, { kind: 'complete', by }, now)
  return { goal, reply: { event: 'complete', title: goal.title, count: goal.stages.length, text: summary } }
}

export function pauseGoal(room, by, now = Date.now(), reason) {
  const goal = room.goal
  if (goal === undefined) return { error: noGoal(room) }
  if (goal.status !== 'active') return { error: wrongState(room, goal, 'pause', 'active') }
  goal.status = 'paused'
  goal.pausedBy = by
  const text = typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : undefined
  touchGoal(goal, { kind: 'pause', by, ...(text ? { text: headOf(text, EVENT_TEXT_MAX) } : {}) }, now)
  return { goal, reply: { event: 'pause', title: goal.title, count: goal.stages.length, ...(text ? { text } : {}) } }
}

export function resumeGoal(room, by, now = Date.now()) {
  const goal = room.goal
  if (goal === undefined) return { error: noGoal(room) }
  if (goal.status !== 'paused') return { error: wrongState(room, goal, 'resume', 'paused') }
  if (by !== 'user' && (goal.pauseCause === 'rework-limit' || goal.pausedBy === 'user')) {
    return { error: `The goal of "${room.name}" is paused and must be resumed by the user.` }
  }
  goal.status = 'active'
  delete goal.pausedBy
  delete goal.pauseCause
  const stage = goal.stages[goal.current]
  if (stage !== undefined) stage.reworksSinceResume = 0
  touchGoal(goal, { kind: 'resume', by }, now)
  return { goal, reply: { event: 'resume', title: goal.title, count: goal.stages.length } }
}

export function stopGoal(room, reason, by, now = Date.now()) {
  const goal = room.goal
  if (goal === undefined) return { error: noGoal(room) }
  if (!['drafting', 'active', 'paused'].includes(goal.status)) {
    return { error: wrongState(room, goal, 'stop', 'drafting, active or paused') }
  }
  const text = String(reason ?? '').trim()
  if (text === '') return { error: required('reason', 'stop') }
  if (text.length > REASON_MAX) return { error: tooLong('reason', REASON_MAX) }
  goal.status = 'stopped'
  goal.reason = text
  goal.endedAt = now
  touchGoal(goal, { kind: 'stop', by, text: headOf(text, EVENT_TEXT_MAX) }, now)
  return { goal, reply: { event: 'stop', title: goal.title, count: goal.stages.length, text } }
}

// Automatic task status, from what happens in the room rather than the tool:
// the admin calling a member moves its task to working, the member's answer
// moves it to reported, and a failure or a user stop puts it back to pending.
// No log line, no round reply — only a new revision.
export function markTasks(room, botId, from, to, note, now = Date.now()) {
  const goal = room.goal
  if (goal?.status !== 'active') return false
  const stage = goal.stages[goal.current]
  if (stage === undefined) return false
  let changed = false
  for (const task of stage.tasks) {
    if (task.botId !== botId || task.status !== from) continue
    task.status = to
    if (note === undefined) delete task.note
    else task.note = note
    changed = true
  }
  if (!changed) return false
  goal.nudges = 0
  delete goal.idle
  goal.revision += 1
  goal.updatedAt = now
  return true
}

export const DUTY_ACTIVE = 'You run this goal. Hand each task of the current stage to its member with @Name; members you call in one message start together. When they report back, check the results against the stage\'s "done when" yourself or have a reviewing member check them. Then call omnimux_bot_group_goal pass with the evidence and hand out the next stage in the same reply, or call omnimux_bot_group_goal rework with what is missing and call the members again. Keep all work inside the objective and the rules. When the user corrects the direction, call omnimux_bot_group_goal revise first. Ask the user only for decisions you cannot make.'
export const DUTY_PASSED = 'Every stage passed. Check the overall "done when", then call omnimux_bot_group_goal complete with the evidence and a summary for the user.'
export const DUTY_PAUSED = 'The user paused this goal. Do not hand out stage work or pass stages. Talk with the user, and write their corrections into the goal with omnimux_bot_group_goal revise. The user resumes it.'
export const DUTY_PAUSED_SYSTEM = 'OmniMux Bots automatically paused this goal after repeated reworks or missing admin. Do not hand out stage work, pass stages, or resume it yourself. Wait for the user to review and resume it.'
export const dutyOf = goal => (goal.status === 'paused'
  ? (goal.pausedBy === 'system' ? DUTY_PAUSED_SYSTEM : DUTY_PAUSED)
  : goal.stages[goal.current] === undefined ? DUTY_PASSED : DUTY_ACTIVE)

export const DUTY_DRAFT = [
  'Align with the user before you write it, following the goal-grill skill:',
  '1. Find the facts yourself (files, code, records) or ask members with @Name. Never ask the user what you can look up.',
  '2. List the decisions only the user can make. Ask them in one message, numbered, each with your recommended answer, so the user can reply "as recommended". Skip this when nothing is open.',
  '3. Then call omnimux_bot_group_goal start: the objective, how to check it is done (commands, tests, files, evidence), the rules to keep, and the stages in order, each with its own check and its tasks for named members.',
].join('\n')
export const NUDGE_LINE = 'Goal check from OmniMux Bots: nothing is running in this group and the goal is not finished. Take the next step now: hand out the current stage\'s tasks that are not done, check a stage whose members have reported, or complete the goal if every stage passed. If you are waiting for the user, reply [PASS].'
export const RESUME_LINE = 'The user resumed the goal. Take the next step now.'

const DELIVERED_PENDING_GUIDANCE = 'This is a non-human report turn and cannot close a user-confirmed session-level goal. Present deliverables and evidence to the user and request direct user confirmation before closing.'
const AWAITING_FINAL_GUIDANCE = 'Every stage passed. Verify overall acceptance, present deliverables to the user, and request direct user confirmation before closing any session-level goal.'

/** Describe whether a group goal requires direct user confirmation before closing a session-level goal. */
export function describeGoalPendingConfirmation(goal) {
  if (goal?.status === 'complete') {
    return {
      required: true,
      status: 'delivered_pending_user_confirmation',
      reason: 'non_human_report_cannot_close_session_goal',
      guidance: DELIVERED_PENDING_GUIDANCE,
    }
  }
  if (
    goal?.status === 'active'
    && Array.isArray(goal.stages)
    && goal.stages.length > 0
    && goal.stages.every(stage => stage?.status === 'passed')
  ) {
    return {
      required: true,
      status: 'awaiting_final_confirmation',
      reason: 'all_stages_passed_pending_user_confirmation',
      guidance: AWAITING_FINAL_GUIDANCE,
    }
  }
  return { required: false, status: 'none' }
}
