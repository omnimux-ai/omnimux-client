import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { MemorySessionDataService, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import LlmRuntime, { ToolCallId } from '@deepseek-ai/dsh-llm'
import PtcRuntime, { type PtcRunRequest, type PtcRunResult, type PtcRunSpec } from '@deepseek-ai/dsh-ptc-runtime'
import { approveEscalation, ESCALATION_SCHEMA_FIELDS, validateEscalationArgs } from '@deepseek-ai/dsh-sandbox'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as Registry from '@deepseek-ai/dsh-tool-registry-ptc'
import { executeDefinitionFixture, executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { defineTool, RUN_CODE_NAME, type ToolHostId } from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import ApprovalService, { type ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'

const widerPermission = { sandbox_permissions: 'workspace-write', justification: 'Allow this fixture operation' } as const
const probeName = 'observe_tool_scope'

/** Run the registry's real host bindings without launching a process or touching a file. */
class ApprovalProbeRuntime extends PtcRuntime {
  readonly language = 'typescript'
  readonly isolation = 'test'
  readonly programModes: Array<PtcRunSpec['sandboxPolicy']> = []
  readonly toolResults: unknown[] = []
  override get sandboxMode() { return 'read-only' as const }
  resolve(request: PtcRunRequest): PtcRunSpec {
    return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: 5_000 }
  }
  async run(spec: PtcRunSpec): Promise<PtcRunResult> {
    this.programModes.push(spec.sandboxPolicy)
    const observe = spec.bindings[0]!.functions[probeName]!
    this.toolResults.push(await observe({}))
    try {
      this.toolResults.push(await observe(widerPermission))
    } catch {
      this.toolResults.push('blocked')
    }
    this.toolResults.push(await observe({}))
    return { output: [] }
  }
}

async function start(nestedDecision: ApprovalOutcome) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(AgentLoop)
  await ctx.plugin(SandboxPolicy, { mode: 'read-only' })
  await ctx.plugin(ApprovalService, { policy: 'ask' })
  await ctx.plugin(ApprovalProbeRuntime)
  await ctx.plugin(Registry)
  const approvalTools: string[] = []
  ctx.on('approval/request', async request => {
    approvalTools.push(request.toolName)
    return request.toolName === RUN_CODE_NAME ? 'allowed-once' : nestedDecision
  })
  ctx.tools.register(defineTool({
    name: probeName,
    description: 'Report this invocation’s file permission',
    parameters: { ...ESCALATION_SCHEMA_FIELDS.command },
    output: { schema: { type: 'string' }, render: (_args, mode) => [{ type: 'text', text: mode }] },
    async execute(args, exec) {
      const policy = ctx.sandboxPolicy.resolve({
        ...exec.agent === undefined ? {} : { session: exec.agent.session },
        ...exec.parent === undefined ? {} : { parent: exec.parent.token },
      })
      validateEscalationArgs(args.sandbox_permissions, args.justification)
      if (args.sandbox_permissions === undefined || args.justification === undefined) return policy.mode
      return approveEscalation({
        requestedMode: args.sandbox_permissions,
        justification: args.justification,
        effectiveMode: policy.mode,
        subject: 'operation',
      }, { approver: ctx.approval, agent: exec.agent, callId: exec.callId, toolName: exec.name, signal: exec.signal })
    },
  }))
  const { agent } = await ctx.agents.create({ sessionId: SessionId('ptc-approval-boundary') })
  agent.session.append('turn/start', { turn: 1 })
  const input = {
    agent,
    callId: ToolCallId('run-approval-probe'),
    name: RUN_CODE_NAME,
    arguments: { code: 'await tools.observe_tool_scope({})', description: 'Check program and tool access', ...widerPermission },
    signal: new AbortController().signal,
  }
  return { ctx, agent, input, approvalTools, runtime: ctx.ptcRuntime as ApprovalProbeRuntime }
}

describe('Desktop program and tool approval scope', () => {
  it.each([
    ['allowed-once', 'workspace-write'],
    ['rejected', 'blocked'],
  ] as const)('keeps the nested tool independent when its approval is %s', async (decision, result) => {
    const { ctx, agent, input, approvalTools, runtime } = await start(decision)
    const toolStep = ToolStep.capture(ctx.tools, agent)
    const prompt = await ctx.systemPrompt.assemble({ session: agent.session, scope: agent, toolStep })
    const execution = await executeModelToolFixture(ctx, { ...input, toolStep })

    expect(execution.error).toBeUndefined()
    expect(runtime.programModes.map(policy => policy?.mode)).toEqual(['workspace-write'])
    expect(runtime.toolResults).toEqual(['read-only', result, 'read-only'])
    expect(approvalTools).toEqual([RUN_CODE_NAME, probeName])
    expect(prompt.sections.find(section => section.name === 'tools:sdk')?.text).toContain('sandbox_permissions')
    expect(ctx.sandboxPolicy.resolve({ session: agent.session }).mode).toBe('read-only')
  })

  it('does not ask for an outer approval that cannot authorize a remote-bound program', async () => {
    const { ctx, agent, input, approvalTools, runtime } = await start('allowed-once')
    const execution = await executeDefinitionFixture(ctx, {
      ...ctx.tools.get(RUN_CODE_NAME, agent)!,
      host: 'bound',
      resolveHost: () => ({ id: 'approval-fixture' as ToolHostId }),
    }, input)

    expect(execution.error?.info?.code).toBe('INVALID_ARGS')
    expect(execution.error?.message).toContain('Request approval on individual tools')
    expect(approvalTools).toEqual([])
    expect(runtime.programModes).toEqual([])
  })
})
