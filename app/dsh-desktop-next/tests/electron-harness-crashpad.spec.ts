import { expect, it } from 'vitest'
import { isDetachedSandboxCrashpad } from '../e2e/support/electron-harness.ts'

const app = '/test fixtures/Electron.app/Contents'
const electron = `${app}/MacOS/Electron`
const crashpad = `${app}/Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler`
const database = '/tmp/golden-sandbox/desktop-next-home/electron-user-data/Crashpad'
const command = `${crashpad} --no-rate-limit --database=${database} --handshake-fd=10`

it('recognizes the detached Crashpad helper of the closed sandbox', () => {
  expect(isDetachedSandboxCrashpad({ ppid: 1, command }, electron, database)).toBe(true)
})

it.each([
  ['another sandbox', 1, command.replace('/golden-sandbox/', '/golden-sandbox-2/')],
  ['database path with the same prefix', 1, command.replace(`${database} `, `${database}-other `)],
  ['another parent', 42, command],
  ['noncanonical database path', 1, command.replace('/electron-user-data/Crashpad', '/electron-user-data/other/../Crashpad')],
  ['duplicate database options', 1, `${command} --database=/tmp/other/Crashpad`],
  ['same executable name from another installation', 1, command.replace('/test fixtures/', '/other fixtures/')],
  ['executable path with the same prefix', 1, command.replace(`${crashpad} `, `${crashpad}-other `)],
  ['unknown process inside the sandbox', 1, `/test fixtures/other-process --database=${database}`],
])('does not match %s', (_case, ppid, otherCommand) => {
  expect(isDetachedSandboxCrashpad({ ppid, command: otherCommand }, electron, database)).toBe(false)
})
