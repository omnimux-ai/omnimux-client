import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const canvasTabPath = join(here, '../../src/client/projects/CanvasTab.jsx')
const libraryPath = join(here, '../../src/client/projects/ProjectLibraryPage.jsx')
const projectCanvasPath = join(here, '../../src/client/projects/projectCanvas.js')
const clientIndexPath = join(here, '../../src/client/index.js')

const canvasTabSrc = readFileSync(canvasTabPath, 'utf8')
const librarySrc = readFileSync(libraryPath, 'utf8')
const projectCanvasSrc = readFileSync(projectCanvasPath, 'utf8')
const clientIndexSrc = readFileSync(clientIndexPath, 'utf8')

test('E2E 契约: CanvasTab 按会话绑定创作页且仅在可见时挂载单活 CanvasBridge', () => {
  assert.match(
    canvasTabSrc,
    /const contextForThisSession = context\.sessionId === sessionId \? context : null/,
    'CanvasTab 必须严格按 sessionId 过滤 WorkspaceContextStore 快照',
  )
  assert.match(
    canvasTabSrc,
    /function readMetaCanvasHint\(meta, sessionId\)/,
    'CanvasTab 必须通过 readMetaCanvasHint 拦截非本会话的 tab.meta',
  )
  assert.match(
    canvasTabSrc,
    /if \(owner && sessionId && owner !== sessionId\)/,
    'tab.meta.canvasSessionId 与当前会话不一致时必须忽略',
  )
  assert.match(
    canvasTabSrc,
    /visible && targetWorkspaceId && !isLoading \?/,
    'CanvasTab 仅在 visible 为 true 时挂载单活 CanvasBridge，防止后台 Tab 抢占根节点',
  )
  assert.match(
    canvasTabSrc,
    /if \(contextForThisSession\?\.sessionPageSource === 'session' && !navAdvancedWhileMounted\) return/,
    'CanvasTab 禁止用重挂载/延迟打开时的旧 tab.meta 覆写既有宿主会话绑定',
  )
})

test('E2E 契约: ProjectLibraryPage 不再依赖全局 canvasPresence 或 active-canvas-changed 广播', () => {
  assert.doesNotMatch(librarySrc, /canvasPresence|presence\?\.markVisible/)
  assert.doesNotMatch(librarySrc, /omnimux:active-canvas-changed/)
  assert.match(librarySrc, /navigation\.openPage\(selectedProject, page\)/)
})

test('E2E 契约: projectCanvas 与客户端事件桥隔离前后台会话', () => {
  assert.match(
    projectCanvasSrc,
    /const scopedCanvasWorkspaceId = sessionId \? canvasWorkspaceId : ''/,
    '必须使用 sessionId ? canvasWorkspaceId : \'\' 严格联动作用域工作区 id',
  )
  assert.match(
    projectCanvasSrc,
    /if \(scopedCanvasWorkspaceId\) nextMeta\.canvasWorkspaceId = scopedCanvasWorkspaceId/,
    '仅当 scopedCanvasWorkspaceId 存在时才向单例 Tab 透传 meta.canvasWorkspaceId',
  )
  assert.match(
    clientIndexSrc,
    /omnimux:workflow:session-page-changed/,
    '客户端入口必须订阅宿主按会话发布的创作页变更事件',
  )
  assert.match(
    clientIndexSrc,
    /queueBackgroundOpen/,
    '后台会话开画布请求必须排队，严禁抢占前台焦点',
  )
  assert.match(
    clientIndexSrc,
    /queuedBackgroundSessions\.has\(targetSessionId\)/,
    '后台会话已排队开画布后收到 openCanvas=false 的新切页事件必须刷新队列载荷',
  )
  assert.doesNotMatch(clientIndexSrc, /createCanvasPresence|canvas-presence/)
})
