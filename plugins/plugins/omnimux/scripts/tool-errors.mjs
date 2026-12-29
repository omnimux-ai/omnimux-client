#!/usr/bin/env node
/**
 * One-click summary CLI for the Hub's rolling local tool-error log.
 *
 * Usage:
 *   corepack pnpm tool:errors [--hours 24 | --all] [--plugin <p>] [--tool <t>]
 *                             [--code <c>] [--session <s>] [--limit 20] [--top 15]
 *                             [--dir <path>] [--home <dshHome>] [--json]
 */

import { formatToolErrorSummary, summarizeToolErrorLogs } from '../src/session/tool-error-log.js'

function parseArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      opts.help = true
    } else if (arg === '--all') {
      opts.all = true
    } else if (arg === '--json') {
      opts.json = true
    } else if (arg === '--hours') {
      opts.hours = Number(argv[++i])
    } else if (arg === '--limit') {
      opts.limit = Number(argv[++i])
    } else if (arg === '--top') {
      opts.top = Number(argv[++i])
    } else if (arg === '--plugin') {
      opts.plugin = argv[++i]
    } else if (arg === '--tool') {
      opts.tool = argv[++i]
    } else if (arg === '--code') {
      opts.code = argv[++i]
    } else if (arg === '--session') {
      opts.session = argv[++i]
    } else if (arg === '--dir') {
      opts.dir = argv[++i]
    } else if (arg === '--home') {
      opts.homeDir = argv[++i]
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  return opts
}

function printHelp() {
  console.log([
    'Usage: corepack pnpm tool:errors [options]',
    '',
    'Options:',
    '  --hours <N>       Look back N hours (default: 24)',
    '  --all             Scan all retained log files regardless of age',
    '  --plugin <name>   Filter by plugin name substring',
    '  --tool <name>     Filter by tool name substring',
    '  --code <code>     Filter by error code substring',
    '  --session <id>    Filter by session ID substring',
    '  --top <N>         Max grouped buckets/sessions to show (default: 15)',
    '  --limit <N>       Max recent failures to show (default: 20)',
    '  --home <path>     Override DSH_HOME',
    '  --dir <path>      Override log directory directly',
    '  --json            Print structured JSON output',
    '  -h, --help        Show this help message',
  ].join('\n'))
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    printHelp()
    return
  }
  for (const key of ['hours', 'limit', 'top']) {
    if (opts[key] !== undefined && (!Number.isFinite(opts[key]) || opts[key] < 0)) {
      throw new Error(`--${key} must be a non-negative number`)
    }
  }
  const summary = await summarizeToolErrorLogs(opts)
  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    console.log(formatToolErrorSummary(summary))
  }
}

main().catch((err) => {
  console.error(`tool:errors failed: ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
