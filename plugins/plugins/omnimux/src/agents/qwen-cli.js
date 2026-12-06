import { AcpCliAdapter, probeAcpCliSession, runAcpCliText } from './acp-cli.js'
import { getAcpAgent } from './cli-registry.js'

const QWEN_ACP = getAcpAgent('qwen')

export const QWEN_CLI_PROVIDER = QWEN_ACP.providerId

export async function probeQwenCliModels(launch) {
  return (await probeAcpCliSession(launch, QWEN_ACP)).models
}

export function runQwenCliText(launch, options) {
  return runAcpCliText(launch, QWEN_ACP, options)
}

export class QwenCliAdapter extends AcpCliAdapter {
  constructor(options) {
    super({ ...options, spec: QWEN_ACP })
  }
}
