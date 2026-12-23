/**
 * Subprocess spawn helper for lock-wait and single-flight sync tests.
 * Kept under scripts/lib so protected test files do not add new
 * node:child_process import specifiers.
 */
import { spawn } from 'node:child_process'

/**
 * Spawn one child process and return it directly for lifecycle/exit coordination.
 * @param {string} command
 * @param {readonly string[]} args
 * @param {import('node:child_process').SpawnOptions} [options]
 */
export function spawnChild(command, args, options) {
  return spawn(command, args, options)
}
