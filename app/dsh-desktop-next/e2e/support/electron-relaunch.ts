import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Browser } from 'playwright'
import { collectDescendantPids, type GoldenSandbox } from './electron-harness.ts'

export function observeElectronRelaunch(sandbox: GoldenSandbox) {
  const marker = `--omnimux-e2e-instance=${randomUUID()}`
  const portFile = join(sandbox.desktopNextHome, 'electron-user-data', 'DevToolsActivePort')

  const ownedMainPids = () => {
    const rows = execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' })
    return rows.split('\n').flatMap(row => {
      const [pidText, ...argv] = row.trim().split(/\s+/u)
      const pid = Number(pidText)
      return pid > 1 && pid !== process.pid && argv.includes(marker) ? [pid] : []
    })
  }

  return {
    // Product restart carries the application arguments into the new process.
    args: ['--remote-debugging-port=0', marker],
    forgetEndpoint: () => rmSync(portFile, { force: true }),
    async connect(previousPid: number): Promise<{ browser: Browser; mainPid: number } | undefined> {
      const owned = ownedMainPids().filter(pid => pid !== previousPid)
      if (owned.length === 0) return undefined
      let text: string
      try { text = readFileSync(portFile, 'utf8') } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }
      const [portText, path] = text.split(/\r?\n/u)
      const port = Number(portText)
      if (!Number.isInteger(port) || port <= 0 || port > 65535 || !/^\/devtools\/browser\/[\da-f-]+$/iu.test(path ?? '')) return undefined

      const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${path}`, { timeout: 2_000 })
      try {
        const cdp = await browser.newBrowserCDPSession()
        const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
        await cdp.detach()
        const mainPid = processInfo.find(entry => entry.type === 'browser')?.id
        if (mainPid === undefined || !owned.includes(mainPid)) {
          throw new Error('The relaunched DevTools endpoint belongs to a process outside this test')
        }
        return { browser, mainPid }
      } catch (error) {
        await browser.close()
        throw error
      }
    },
    killRemaining(): number[] {
      const owned = [...new Set(ownedMainPids().flatMap(collectDescendantPids))]
      for (const pid of owned) {
        try { process.kill(pid, 'SIGKILL') } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
        }
      }
      return owned
    },
  }
}
