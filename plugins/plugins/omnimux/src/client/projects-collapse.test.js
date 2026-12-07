import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import {
  PROJECTS_COLLAPSE_CSS,
  PROJECTS_COLLAPSE_STORAGE_KEY,
  PROJECTS_COLLAPSE_STYLE_ID,
  PROJECTS_COLLAPSED_ATTR,
  PROJECTS_ENHANCED_ATTR,
  PROJECTS_TOGGLE_ATTR,
  installProjectsCollapse,
} from './projects-collapse.js'

function createWorkspaceDom(label = '项目', lang = 'zh-CN') {
  const dom = new JSDOM(`<!doctype html><html lang="${lang}"><body>
    <div data-pane="sidebar">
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
