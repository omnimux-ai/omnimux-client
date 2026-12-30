import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { Locator, Page, Response } from 'playwright'
import { expect, it } from 'vitest'
import {
  BOTS_E2E_DIAGNOSTIC_PATTERNS,
  BOTS_E2E_ORACLE_OPTIONS,
  completeByokOpenAiOnboarding,
  navigateHome,
  sendComposerPrompt,
  waitForResponseText,
} from '../support/bots-m1-flow.ts'
import { createGoldenSandbox, launchGoldenElectron, type GoldenElectronSession } from '../support/electron-harness.ts'
import { assertPinnedHost, createProductProject, hostJson } from '../support/product-plugin-runtime.ts'
import { ScriptedGateway, type RecordedChatRequest, type ScriptedToolCall } from '../support/scripted-gateway.ts'

const WAIT_MS = 25_000
const CLIP_PROJECT_ROUTE = /^dsh-app:\/\/app\/omnimux-clip\/api\/projects\/([a-f0-9-]{36})$/u

function trackClipProjectResponses(page: Page) {
  const responses: Array<{ id: string; method: string; status: number }> = []
  const observe = (response: Response) => {
    const match = CLIP_PROJECT_ROUTE.exec(response.url())
    if (match?.[1]) responses.push({ id: match[1], method: response.request().method(), status: response.status() })
  }
  page.on('response', observe)
  return (id: string) => {
    const saved = responses.findIndex(row => row.id === id && row.method === 'PUT' && row.status === 200)
    expect(saved, 'the edited project was saved by the Host').toBeGreaterThanOrEqual(0)
    const missing = responses.flatMap((row, index) => row.status === 404 ? [{ ...row, index }] : [])
    expect(missing.length, 'at most one request can miss a newly created project').toBeLessThanOrEqual(1)
    for (const probe of missing) {
      expect(probe, 'only the same new project can be missing before its first save').toMatchObject({ id, method: 'GET' })
      expect(probe.index, 'a saved project must never answer 404').toBeLessThan(saved)
    }
  }
}

async function useTool(
  page: Page,
  gateway: ScriptedGateway,
  prompt: string,
  call: ScriptedToolCall,
  { timeout = WAIT_MS, replyVisible = true } = {},
): Promise<unknown> {
  const matches = (req: RecordedChatRequest) => req.lastUserText.includes(prompt)
  const result = (req: RecordedChatRequest) =>
    req.messages.find(message => message.role === 'tool' && message.tool_call_id === call.id)
  gateway.addChatRule({
    match: req => matches(req) && result(req) !== undefined,
    chunks: [`${call.id} completed`],
  })
  gateway.addChatRule({
    match: matches,
    chunks: [],
    toolCalls: [call],
    finishReason: 'tool_calls',
  })
  await sendComposerPrompt(page, prompt)
  const receipt = await gateway.waitForChatRequest(req => matches(req) && result(req) !== undefined, timeout)
  if (replyVisible) await waitForResponseText(page, `${call.id} completed`, WAIT_MS)
  return result(receipt)?.content
}

async function sandboxPath(session: GoldenElectronSession, target: string): Promise<string> {
  const path = await realpath(target)
  const inside = relative(await realpath(session.sandbox.rootDir), path)
  if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error('Media path escaped the isolated sandbox')
  return path
}

async function createMediaFixture(session: GoldenElectronSession): Promise<string> {
  const project = await createProductProject(session.page, 'Golden Media Workspace')
  const directory = await sandboxPath(session, project.path)
  const video = join(directory, 'golden-solid-color.mp4')
  execFileSync('ffmpeg', [
    '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=steelblue:s=64x48:r=25:d=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video,
  ], { timeout: 20_000 })
  return video
}

async function assertCoreReadTool(page: Page, gateway: ScriptedGateway, directory: string): Promise<void> {
  const file = join(directory, 'golden-note.txt')
  const note = `Synthetic desktop fixture ${randomUUID()}`
  await writeFile(file, note)
  const content = await useTool(page, gateway, 'GOLDEN_CORE_READ Read the local fixture note.', {
    id: 'call_golden_read',
    name: 'read',
    arguments: { file_path: file },
  })
  expect(JSON.stringify(content), 'read tool returned the local file content').toContain(note)
}

async function revealViewerTool(page: Page, callId: string): Promise<Locator> {
  const call = page.locator(`[data-chat-call-id="${callId}"]`)
  const group = page.locator('[data-step-process]').filter({ has: call })
  const turn = await group.getAttribute('data-chat-turn', { timeout: WAIT_MS })
  if (turn === null) throw new Error('The tool card has no conversation turn')
  const turnToggle = page.locator(`button[data-turn-process="${turn}"][aria-expanded="false"]`)
  if (await turnToggle.isVisible()) await turnToggle.click({ timeout: WAIT_MS })
  const groupToggle = group.locator('button[data-process-activity]')
  await groupToggle.waitFor({ state: 'visible', timeout: WAIT_MS })
  if (await groupToggle.getAttribute('aria-expanded') === 'false') await groupToggle.click({ timeout: WAIT_MS })
  return call.locator('.dshview-card')
}

async function activateToolDomain(page: Page, gateway: ScriptedGateway, domain: 'media_gen' | 'clip'): Promise<void> {
  const raw = await useTool(page, gateway, `GOLDEN_ACTIVATE_${domain.toUpperCase()}`, {
    id: `call_golden_activate_${domain}`,
    name: 'omnimux_activate_tools',
    arguments: { domains: [domain] },
  })
  expect(raw, `omnimux_activate_tools(${domain}) returned JSON string`).toBeTypeOf('string')
  const parsed = JSON.parse(raw as string) as { ok?: boolean }
  expect(parsed.ok, `omnimux_activate_tools unlocked ${domain}`).toBe(true)
}

async function assertVideoAndViewer(page: Page, gateway: ScriptedGateway, video: string): Promise<void> {
  await activateToolDomain(page, gateway, 'media_gen')

  const thumbnail = join(dirname(video), 'golden-preview.png')
  const thumbResult = await useTool(page, gateway, 'GOLDEN_EXTRACT_THUMBNAIL', {
    id: 'call_golden_thumbnail',
    name: 'video_process',
    arguments: {
      capability: 'video_thumbnail_extract',
      input: { videoUrl: video, timeSeconds: 0.2, width: 64, height: 48 },
      dest: thumbnail,
    },
  })
  expect(JSON.stringify(thumbResult), 'video_process succeeded').not.toContain('UNKNOWN_TOOL')
  const bytes = await readFile(thumbnail)
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))

  await useTool(page, gateway, 'GOLDEN_DISPLAY_PICTURE', {
    id: 'call_golden_image',
    name: 'display_file',
    arguments: { file_path: thumbnail },
  })
  const image = (await revealViewerTool(page, 'call_golden_image')).locator('img.dshview-image')
  await image.waitFor({ state: 'visible', timeout: WAIT_MS })
  await image.scrollIntoViewIfNeeded({ timeout: WAIT_MS })
  expect(await image.evaluate((node: HTMLImageElement) => node.decode().then(() => node.naturalWidth))).toBe(64)

  await useTool(page, gateway, 'GOLDEN_DISPLAY_VIDEO', {
    id: 'call_golden_video',
    name: 'display_file',
    arguments: { file_path: video },
  })
  const player = (await revealViewerTool(page, 'call_golden_video')).locator('video')
  await player.waitFor({ state: 'visible', timeout: WAIT_MS })
  await player.scrollIntoViewIfNeeded({ timeout: WAIT_MS })
  await expect.poll(() => player.evaluate((node: HTMLVideoElement) => node.videoWidth), { timeout: WAIT_MS }).toBe(64)
  expect(await player.evaluate((node: HTMLVideoElement) => node.duration)).toBeGreaterThan(0)
  await expect.poll(() => player.evaluate((node: HTMLVideoElement) => node.readyState), { timeout: WAIT_MS }).toBeGreaterThanOrEqual(2)
  await player.evaluate((node: HTMLVideoElement) => node.play())
  await expect.poll(() => player.evaluate((node: HTMLVideoElement) => node.currentTime), { timeout: WAIT_MS }).toBeGreaterThan(0)
  await player.evaluate((node: HTMLVideoElement) => node.pause())

  const tail = page.locator('.omx-chat-media-tail').getByRole('button', { name: basename(video), exact: true })
  const preview = tail.locator('video.omx-chat-media-tail__video')
  await preview.waitFor({ state: 'visible', timeout: WAIT_MS })
  await preview.scrollIntoViewIfNeeded({ timeout: WAIT_MS })
  await expect.poll(() => preview.evaluate((node: HTMLVideoElement) => ({
    firstFrame: node.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
    width: node.videoWidth,
  })), { timeout: WAIT_MS }).toEqual({ firstFrame: true, width: 64 })
  expect(await page.locator(`.omx-chat-media-tail img[alt="${basename(video)}"]`).count(), 'the MP4 has no broken image preview').toBe(0)
}

async function saveClipTimeline(page: Page, video: string): Promise<string> {
  await page.locator('[data-omnimux-rail-item="more"]').click({ timeout: WAIT_MS })
  await page.getByRole('menuitem', { name: /^(?:视频剪辑|Video Editing)$/iu }).click({ timeout: WAIT_MS })
  const stage = page.locator('.omnimux-clip-studio-entry')
  await stage.locator('#omnimux-clip-project-name').fill('Golden Media Edit', { timeout: WAIT_MS })
  await stage.locator('form button[type="submit"]').click({ timeout: WAIT_MS })
  await stage.locator('input[type="file"][multiple][accept^="video/*"]').setInputFiles(video, { timeout: WAIT_MS })
  const card = stage.locator('.workspace-media-tile').filter({ hasText: basename(video) })
  await card.hover({ timeout: WAIT_MS })
  await card.locator('.clip-media-card-quick-add').click({ timeout: WAIT_MS })
  await stage.locator('[data-timeline-clip][data-clip-kind="video"]').waitFor({ state: 'visible', timeout: WAIT_MS })
  const id = await stage.getAttribute('data-clip-project-id')
  if (!id) throw new Error('The visible Clip editor has no project ID')
  const readSaved = () => hostJson<{ project: { id: string; timeline: { duration: number }; mediaLibrary: { items: unknown[] } } }>(
    page, `/omnimux-clip/api/projects/${encodeURIComponent(id)}`,
  )
  await expect.poll(async () => (await readSaved()).project.timeline.duration, { timeout: WAIT_MS }).toBeGreaterThan(0)
  const saved = await readSaved()
  expect(saved.project).toMatchObject({
    id,
    mediaLibrary: { items: [expect.objectContaining({ name: basename(video) })] },
  })
  return id
}

async function assertClipExport(session: GoldenElectronSession, gateway: ScriptedGateway, projectId: string): Promise<void> {
  await navigateHome(session.page)
  await activateToolDomain(session.page, gateway, 'clip')
  const content = await useTool(session.page, gateway, 'GOLDEN_CLIP_EXPORT Export this local clip to MP4.', {
    id: 'call_golden_clip_export',
    name: 'clip_export',
    arguments: { projectId, autoOpen: true, confirm: true, resolution: '720p', fps: 25 },
  }, { timeout: 90_000, replyVisible: false })
  expect(content).toBeTypeOf('string')
  const receipt = JSON.parse(content as string) as {
    bytes: number
    output: { videoPath: string; durationSec: number }
  }
  expect(receipt).toMatchObject({
    projectId,
    fileSaved: true,
    status: 'file-saved',
    output: { videoPath: expect.any(String), durationSec: expect.any(Number) },
  })
  const video = await sandboxPath(session, receipt.output.videoPath)
  expect(receipt.bytes).toBeGreaterThan(0)
  expect((await stat(video)).size).toBe(receipt.bytes)
  const metadata = JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name:format=duration', '-of', 'json', video,
  ], { encoding: 'utf8', timeout: 15_000 })) as {
    streams: Array<{ codec_name: string }>
    format: { duration: string }
  }
  expect(metadata.streams).toEqual([expect.objectContaining({ codec_name: 'h264' })])
  expect(Number(metadata.format.duration)).toBeCloseTo(receipt.output.durationSec, 1)
  expect(Number(metadata.format.duration)).toBeGreaterThan(0.5)
}

it('extracts and displays real local media, then edits and exports an MP4 in the desktop', async () => {
  const sandbox = createGoldenSandbox('product-media-tools')
  let gateway: ScriptedGateway | undefined
  let session: GoldenElectronSession | undefined
  try {
    gateway = await ScriptedGateway.start()
    session = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: {
        ...BOTS_E2E_ORACLE_OPTIONS,
        // These responses are checked against the actual project ID and save order below.
        allowConsolePatterns: [
          ...(BOTS_E2E_ORACLE_OPTIONS.allowConsolePatterns ?? []),
          /status of 404 \(Not Found\) \(dsh-app:\/\/app\/omnimux-clip\/api\/projects\/[a-f0-9-]{36}\)$/u,
        ],
        allowHttpClientErrorPatterns: [
          ...(BOTS_E2E_ORACLE_OPTIONS.allowHttpClientErrorPatterns ?? []),
          /^404 dsh-app:\/\/app\/omnimux-clip\/api\/projects\/[a-f0-9-]{36}$/u,
        ],
      },
    })
    const assertClipCreation = trackClipProjectResponses(session.page)
    await assertPinnedHost(session.page)
    await session.dismissPreviewNoticeIfPresent()
    await completeByokOpenAiOnboarding(session.page, gateway)
    const video = await createMediaFixture(session)
    await assertCoreReadTool(session.page, gateway, dirname(video))
    await assertVideoAndViewer(session.page, gateway, video)
    const artifactDir = process.env.OMNIMUX_E2E_ARTIFACT_DIR
    if (artifactDir) {
      await mkdir(artifactDir, { recursive: true })
      await session.page.screenshot({ path: join(artifactDir, 'product-media-tool-roundtrip.png') })
    }
    const clipId = await saveClipTimeline(session.page, video)
    await assertClipExport(session, gateway, clipId)
    expect(gateway.getUnexpectedRequests().map(({ method, pathname }) => ({ method, pathname }))).toEqual([])
    await session.close({ allowedDiagnosticPatterns: BOTS_E2E_DIAGNOSTIC_PATTERNS })
    assertClipCreation(clipId)
  } catch (error) {
    if (!session) throw error
    const artifacts = await session.captureFailureArtifacts('product-media-tools')
    throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifacts}`, { cause: error })
  } finally {
    try { await session?.close({ skipOracleAssert: true, skipDiagnosticsAssert: true }) }
    finally {
      try { await gateway?.close() }
      finally { await sandbox.cleanup() }
    }
  }
}, 270_000)
