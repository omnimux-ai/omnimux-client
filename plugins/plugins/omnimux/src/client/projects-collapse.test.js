import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import {
  PROJECTS_COLLAPSE_CSS,
  PROJECTS_COLLAPSE_STORAGE_KEY,
  PROJECTS_COLLAPSE_STYLE_ID,
  PROJECTS_COLLAPSED_ATTR,
  PROJECTS_ENHANCED_ATTR,
  PROJECTS_NEW_SESSION_ATTR,
  PROJECTS_TOGGLE_ATTR,
  TOP_NEW_SESSION_HIDDEN_ATTR,
  installProjectsCollapse,
} from './projects-collapse.js'

function createWorkspaceDom(label = '项目', lang = 'zh-CN', { withNewSession = false } = {}) {
  const topSessionMarkup = withNewSession
    ? `<div class="newSessionRow"><button type="button" class="newSession" aria-label="${lang.startsWith('zh') ? '新对话' : 'New session'}" aria-keyshortcuts="Meta+N"><span>${lang.startsWith('zh') ? '新对话' : 'New session'}</span></button></div>`
    : ''
  const dom = new JSDOM(`<!doctype html><html lang="${lang}"><body>
    <div data-pane="sidebar">
      ${topSessionMarkup}
      <div class="ws-root">
        <div class="sectionHeader" data-sidebar-workspace-header="">
          <span class="sectionLabel wide">${label}</span>
          <div class="searchSlot"><button type="button" class="searchButton" aria-label="搜索">S</button></div>
          <div class="headerActions">
            <button type="button" aria-haspopup="menu" aria-label="视图">V</button>
            <button type="button" aria-label="添加工作区">+</button>
          </div>
        </div>
        <div class="listArea" data-sidebar-list-area="">
          <div data-row-key="workspace:default">default-workspace</div>
        </div>
      </div>
    </div>
  </body></html>`, { url: 'http://localhost/' })
  return dom
}

const tick = () => new Promise(resolve => setTimeout(resolve, 20))

test('installProjectsCollapse adds toggle matching header label, toggles collapsed state, and persists', async () => {
  const dom = createWorkspaceDom('项目', 'zh-CN')
  const { document, localStorage } = dom.window

  const dispose = installProjectsCollapse(document)
  const root = document.querySelector('.ws-root')
  const header = document.querySelector('[data-sidebar-workspace-header]')
  const listArea = document.querySelector('[data-sidebar-list-area]')
  const toggle = document.querySelector(`[${PROJECTS_TOGGLE_ATTR}="1"]`)

  assert.ok(toggle)
  assert.equal(header.lastElementChild, toggle, 'toggle stays trailing DOM node to isolate React child ordering')
  assert.equal(header.getAttribute(PROJECTS_ENHANCED_ATTR), '1')
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(toggle.getAttribute('title'), '折叠 项目')
  assert.equal(toggle.getAttribute('aria-label'), '折叠 项目')
  assert.equal(toggle.getAttribute('aria-controls'), listArea.id)
  assert.equal(root.getAttribute(PROJECTS_COLLAPSED_ATTR), 'false')

  toggle.click()
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(toggle.getAttribute('title'), '展开 项目')
  assert.equal(root.getAttribute(PROJECTS_COLLAPSED_ATTR), 'true')
  assert.equal(localStorage.getItem(PROJECTS_COLLAPSE_STORAGE_KEY), '1')

  // Unmount and re-install restores persisted collapsed state
  dispose()
  assert.equal(document.querySelector(`[${PROJECTS_TOGGLE_ATTR}="1"]`), null)
  assert.equal(document.getElementById(PROJECTS_COLLAPSE_STYLE_ID), null)

  const dispose2 = installProjectsCollapse(document)
  const toggle2 = document.querySelector(`[${PROJECTS_TOGGLE_ATTR}="1"]`)
  assert.equal(toggle2.getAttribute('aria-expanded'), 'false')
  assert.equal(toggle2.getAttribute('title'), '展开 项目')
  assert.equal(root.getAttribute(PROJECTS_COLLAPSED_ATTR), 'true')
  dispose2()
})

test('auto-expands Projects when search expands or add-workspace is clicked, without expanding for view menu', async () => {
  const dom = createWorkspaceDom('Projects', 'en')
  const { document } = dom.window
  const dispose = installProjectsCollapse(document)
  const root = document.querySelector('.ws-root')
  const toggle = document.querySelector(`[${PROJECTS_TOGGLE_ATTR}="1"]`)
  assert.equal(toggle.getAttribute('title'), 'Collapse Projects')

  // Collapse first
  toggle.click()
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(toggle.getAttribute('title'), 'Expand Projects')

  // Clicking ViewOptionsMenu (aria-haspopup="menu") keeps collapsed
  document.querySelector('button[aria-haspopup="menu"]').click()
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')

  // Search box expanding via class mutation auto-expands Projects
  const searchSlot = document.querySelector('.searchSlot')
  searchSlot.classList.add('searchExpanded')
  await tick()
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(root.getAttribute(PROJECTS_COLLAPSED_ATTR), 'false')

  // Collapse again, then click add-workspace button -> auto-expands
  toggle.click()
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  document.querySelector('button[aria-label="添加工作区"]').click()
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')

  dispose()
})

test('handles rail collapse/restore of React sectionLabel without removing trailing toggle', async () => {
  const dom = createWorkspaceDom('项目', 'zh-CN')
  const { document } = dom.window
  const dispose = installProjectsCollapse(document)
  const header = document.querySelector('[data-sidebar-workspace-header]')
  const label = header.querySelector('.sectionLabel')
  const actions = header.querySelector('.headerActions')
  const toggle = header.querySelector(`[${PROJECTS_TOGGLE_ATTR}="1"]`)

  // Simulate React unmounting wide label when collapsing to rail
  label.remove()
  await tick()
  assert.equal(toggle.hidden, true)
  assert.equal(header.hasAttribute(PROJECTS_ENHANCED_ATTR), false)

  // Simulate React re-inserting wide label before headerActions (must not collide with trailing toggle)
  header.insertBefore(label, actions)
  await tick()
  assert.equal(toggle.hidden, false)
  assert.equal(header.getAttribute(PROJECTS_ENHANCED_ATTR), '1')
  assert.equal(header.lastElementChild, toggle)

  dispose()
})

test('projects-collapse CSS uses pure dsw tokens, zero !important, zero raw hex, and zero middle dots', () => {
  assert.equal(PROJECTS_COLLAPSE_CSS.includes('!important'), false)
  assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(/i.test(PROJECTS_COLLAPSE_CSS), false)
  assert.equal(PROJECTS_COLLAPSE_CSS.includes('\u00b7'), false)
  assert.equal(PROJECTS_COLLAPSE_CSS.includes('.dshDesktop'), false)
})

test('hides top newSessionRow, mounts header new-session button trailing toggle, delegates native and React clicks without expanding Projects, and restores on rail/dispose', async () => {
  const dom = createWorkspaceDom('项目', 'zh-CN', { withNewSession: true })
  const { document } = dom.window
  const dispose = installProjectsCollapse(document)

  const header = document.querySelector('[data-sidebar-workspace-header]')
  const label = header.querySelector('.sectionLabel')
  const actions = header.querySelector('.headerActions')
  const topRow = document.querySelector('.newSessionRow')
  const official = document.querySelector('.newSession')
  const toggle = header.querySelector(`[${PROJECTS_TOGGLE_ATTR}="1"]`)
  const headerNewBtn = header.querySelector(`[${PROJECTS_NEW_SESSION_ATTR}="1"]`)

  assert.ok(headerNewBtn)
  assert.equal(topRow.getAttribute(TOP_NEW_SESSION_HIDDEN_ATTR), '1')
  assert.equal(header.lastElementChild, headerNewBtn, 'header new-session button must be trailing child')
  assert.equal(toggle.nextElementSibling, headerNewBtn, 'toggle stays immediately before header new-session button')
  assert.equal(headerNewBtn.getAttribute('aria-label'), '新对话')
  assert.equal(headerNewBtn.getAttribute('title'), '新对话')
  assert.equal(headerNewBtn.getAttribute('aria-keyshortcuts'), 'Meta+N')
  assert.equal(headerNewBtn.hidden, false)

  // Click delegation while Projects is collapsed must trigger official button and bubble WITHOUT expanding Projects
  toggle.click()
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  let nativeClicks = 0
  let docBubbles = 0
  official.addEventListener('click', () => { nativeClicks += 1 })
  document.addEventListener('click', event => {
    if (event.target instanceof dom.window.Element && event.target.closest(`[${PROJECTS_NEW_SESSION_ATTR}="1"]`)) {
      docBubbles += 1
    }
  })
  headerNewBtn.click()
  assert.equal(nativeClicks, 1)
  assert.equal(docBubbles, 1)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'clicking new-session must not auto-expand Projects')

  // __reactProps$ onClick delegation
  let reactPropClicks = 0
  official.__reactProps$test = {
    onClick: () => { reactPropClicks += 1 },
  }
  headerNewBtn.click()
  assert.equal(reactPropClicks, 1)
  delete official.__reactProps$test

  // Collapsing to rail (sectionLabel removed) hides header new-session and restores top row
  label.remove()
  await tick()
  assert.equal(headerNewBtn.hidden, true)
  assert.equal(topRow.hasAttribute(TOP_NEW_SESSION_HIDDEN_ATTR), false)

  // Restoring wide mode hides top row again and keeps trailing [toggle, headerNewBtn] order
  header.insertBefore(label, actions)
  await tick()
  assert.equal(headerNewBtn.hidden, false)
  assert.equal(topRow.getAttribute(TOP_NEW_SESSION_HIDDEN_ATTR), '1')
  assert.equal(toggle.nextElementSibling, headerNewBtn)
  assert.equal(header.lastElementChild, headerNewBtn)

  // Removal of official newSession (canStartSession=false) hides header new-session and restores top row attr
  topRow.remove()
  await tick()
  assert.equal(headerNewBtn.hidden, true)

  dispose()
  assert.equal(header.querySelector(`[${PROJECTS_NEW_SESSION_ATTR}="1"]`), null)
})

test('does not render header new-session button when official newSession control is absent (canStartSession=false)', () => {
  const dom = createWorkspaceDom('Projects', 'en', { withNewSession: false })
  const { document } = dom.window
  const dispose = installProjectsCollapse(document)
  assert.equal(document.querySelector(`[${PROJECTS_NEW_SESSION_ATTR}="1"]`), null)
  assert.equal(document.querySelector(`[${TOP_NEW_SESSION_HIDDEN_ATTR}="1"]`), null)
  dispose()
})

test('mirrors disabled state without MutationObserver microtask loop and prefers outer newSessionRow over inner inline-row', async () => {
  const dom = createWorkspaceDom('项目', 'zh-CN', { withNewSession: true })
  const { document } = dom.window
  const outerRow = document.querySelector('.newSessionRow')
  const official = document.querySelector('.newSession')
  const wsRoot = document.querySelector('.ws-root')

  // Wrap official button with an inner .omnimux-sidebar-inline-row inside .newSessionRow
  const inlineWrapper = document.createElement('div')
  inlineWrapper.className = 'omnimux-sidebar-inline-row'
  outerRow.appendChild(inlineWrapper)
  inlineWrapper.appendChild(official)

  const dispose = installProjectsCollapse(document)
  const headerNewBtn = document.querySelector(`[${PROJECTS_NEW_SESSION_ATTR}="1"]`)
  assert.ok(headerNewBtn)
  assert.equal(outerRow.getAttribute(TOP_NEW_SESSION_HIDDEN_ATTR), '1', 'outer newSessionRow must receive hidden marker')
  assert.equal(inlineWrapper.hasAttribute(TOP_NEW_SESSION_HIDDEN_ATTR), false)

  // Disable official button + mutate observed class -> must quiesce without starving setTimeout
  let clickCount = 0
  official.addEventListener('click', () => { clickCount += 1 })
  official.disabled = true
  wsRoot.classList.add('benign-class-mutation')
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(headerNewBtn.disabled, true)

  // Clicking disabled header button does not delegate while disabled
  headerNewBtn.click()
  assert.equal(clickCount, 0)

  // Re-enable official button -> recovers cleanly without observer churn
  official.disabled = false
  wsRoot.classList.remove('benign-class-mutation')
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(headerNewBtn.disabled, false)
  headerNewBtn.click()
  assert.equal(clickCount, 1)

  dispose()
})

test('projects-collapse CSS overrides nav-rail scrollArea grid rows cleanly when dual-pane split is mounted', () => {
  assert.match(
    PROJECTS_COLLAPSE_CSS,
    /html\[data-omnimux-nav-rail-active="1"\]\s+\[data-sidebar-scrollport\]:has\(\.omx-sidebar-split\)\s*\{[^}]*grid-template-rows:\s*0px max-content 0px minmax\(208px,\s*1fr\);[^}]*align-content:\s*stretch;/,
  )
  assert.match(
    PROJECTS_COLLAPSE_CSS,
    /html\[data-omnimux-nav-rail-active="1"\]\s+\[data-sidebar-scrollport\]:has\(\.omx-sidebar-split\):has\(\[data-omnimux-projects-collapsed="true"\]\)\s*\{[^}]*grid-template-rows:\s*0px max-content 0px minmax\(124px,\s*1fr\);/,
  )
})
