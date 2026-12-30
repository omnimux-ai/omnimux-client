import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { NAV_RAIL_ACTIVE_ATTR, NAV_RAIL_CSS } from './nav-rail.js'
import { PROJECTS_COLLAPSE_CSS, PROJECTS_COLLAPSED_ATTR } from './projects-collapse.js'

/**
 * Real-Chromium property regression for the fixed nav-rail + Bots/Projects dual-pane split.
 *
 * Loads production NAV_RAIL_CSS, PROJECTS_COLLAPSE_CSS, and omnimux-bots styles.css
 * alongside exact DSH SidebarRoot + WorkspaceBrowser layout rules to verify:
 *   1. When fixed nav-rail is active, hidden panelList + ::before/::after collapse to 0px
 *      instead of stretching implicit grid tracks into a blank void above Bots;
 *   2. Across all 4 fold states, viewport heights, entry counts, and custom drag heights,
 *      collapsed Projects stays pinned at the bottom and expanded panes honor min/max bounds;
 *   3. Without .omx-sidebar-split (fallback non-split mode), nav-rail still keeps regionArea
 *      flush at the top of the scrollport without top whitespace.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const BOTS_STYLES_PATH = join(HERE, '../../../omnimux-bots/src/client/styles.css')
const BOTS_CSS = readFileSync(BOTS_STYLES_PATH, 'utf8')

const HOST_SIDEBAR_AND_WORKSPACE_CSS = `
:root {
  --dsw-specific-sidebar-fill: #1b1c20;
  --dsw-alias-bg-base: #17181c;
  --dsw-alias-bg-layer-1: #1d1f23;
  --dsw-alias-bg-layer-2: #25262b;
  --dsw-alias-bg-module-platform: rgba(255, 255, 255, 0.06);
  --dsw-alias-bg-multi-select: rgba(255, 255, 255, 0.1);
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.08);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
  --dsw-alias-label-primary: #f2f3f5;
  --dsw-alias-label-secondary: #a1a6b3;
  --dsw-alias-label-tertiary: #7c808c;
  --dsw-alias-state-business-primary: #4d6bfe;
  --dsw-alias-state-warn-primary: #f59e0b;
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.07);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.12);
  --dsw-radius-xs: 6px;
  --dsw-radius-sm: 8px;
  --dsw-radius-md: 12px;
}
.AppFrame_sidebarCol__qa {
  width: 280px;
  height: var(--qa-frame-height, 900px);
  display: flex;
  flex-direction: column;
}
.SidebarRoot_root__qa {
  --dsh-sidebar-inline-padding: 8px;
  --dsh-sidebar-row-padding: 12px;
  --dsh-sidebar-label-gap: 6px;
  --dsh-sidebar-paint-inset: 3px;
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 6px var(--dsh-sidebar-inline-padding);
  box-sizing: border-box;
}
.SidebarRoot_topStrip__qa { flex: none; height: 52px; }
.SidebarRoot_logoRow__qa { flex: none; height: 48px; margin-top: -12px; }
.SidebarRoot_scrollRegion__qa {
  margin-top: 4px;
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  container-type: size;
}
.SidebarRoot_scrollArea__qa {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 4px minmax(0, 1fr) calc(var(--dsh-sidebar-inline-padding) - 2px);
  grid-template-rows: 8px max-content 2px max-content;
  align-content: start;
  margin-left: -4px;
  margin-right: calc(2px - var(--dsh-sidebar-inline-padding));
  overflow-x: hidden;
  overflow-y: auto;
}
.SidebarRoot_scrollArea__qa::before,
.SidebarRoot_scrollArea__qa::after {
  content: '';
  grid-column: 2;
  pointer-events: none;
}
.SidebarRoot_scrollArea__qa::before { grid-row: 1; }
.SidebarRoot_scrollArea__qa::after { grid-row: 3; }
.SidebarRoot_panelList__qa {
  grid-column: 2;
  grid-row: 2;
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-bottom: 8px;
}
.SidebarRoot_panelRow__qa {
  height: 32px;
  display: flex;
  align-items: center;
  padding: 0 8px;
}
.SidebarRoot_regionArea__qa {
  grid-column: 2;
  grid-row: 4;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.SidebarRoot_footArea__qa {
  flex: none;
  height: 0;
  overflow: hidden;
}
.WorkspaceBrowser_root__qa {
  --workspace-toolbar-height: 36px;
  --workspace-toolbar-gap: 0px;
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}
.WorkspaceBrowser_root__qa:not(.rail) {
  flex: none;
  max-height: 100cqh;
}
.WorkspaceBrowser_sectionHeader__qa {
  flex: none;
  display: flex;
  align-items: center;
  height: 36px;
  padding: 0 8px;
}
.WorkspaceBrowser_listArea__qa {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 8px;
}
.WorkspaceBrowser_row__qa {
  height: 30px;
  display: flex;
  align-items: center;
}
`

const COMBINED_CSS = `${HOST_SIDEBAR_AND_WORKSPACE_CSS}\n${BOTS_CSS}\n${NAV_RAIL_CSS}\n${PROJECTS_COLLAPSE_CSS}`

function measureSplitLayoutMatrix() {
  const html = document.documentElement
  const frame = document.getElementById('qa-frame')
  const scrollArea = document.getElementById('qa-scrollport')
  const panelList = document.getElementById('qa-panel-list')
  const regionArea = document.getElementById('qa-region')
  const slotOutlet = document.getElementById('qa-slot-outlet')
  const splitEl = document.getElementById('qa-split')
  const botsPane = document.getElementById('qa-bots-pane')
  const botsStack = document.getElementById('qa-bots-stack')
  const botsScroll = document.getElementById('qa-bots-scroll')
  const handleEl = document.getElementById('qa-split-handle')
  const projectsPane = document.getElementById('qa-projects-pane')
  const projectsRoot = document.getElementById('qa-projects-root')
  const projectsList = document.getElementById('qa-projects-list')

  const setBotCount = count => {
    const items = []
    for (let i = 0; i < count; i += 1) {
      items.push(
        `<div class="omx-bot-line"><button type="button" class="omx-bot-session"><span class="omx-bot-row-body"><span class="omx-bot-row-name">Bot ${i + 1}</span><span class="omx-bot-row-sub">Role ${i + 1}</span></span></button></div>`,
      )
    }
    botsScroll.innerHTML = items.join('')
  }

  const samples = []
  const navRailStates = [true, false]
  const botsCollapsedStates = [false, true]
  const projectsCollapsedStates = [false, true]
  const frameHeights = [960, 760, 560]
  const botCounts = [0, 2, 7, 16]
  const customHeights = [null, 160]

  for (const navRailActive of navRailStates) {
    if (navRailActive) {
      html.setAttribute('data-omnimux-nav-rail-active', '1')
    } else {
      html.removeAttribute('data-omnimux-nav-rail-active')
    }

    for (const frameHeight of frameHeights) {
      frame.style.setProperty('--qa-frame-height', `${frameHeight}px`)

      for (const botCount of botCounts) {
        setBotCount(botCount)

        for (const botsCollapsed of botsCollapsedStates) {
          botsStack.setAttribute('data-omnimux-bots-collapsed', botsCollapsed ? 'true' : 'false')
          botsScroll.hidden = botsCollapsed

          for (const projectsCollapsed of projectsCollapsedStates) {
            projectsRoot.setAttribute('data-omnimux-projects-collapsed', projectsCollapsed ? 'true' : 'false')

            for (const customHeight of customHeights) {
              if (customHeight === null) {
                splitEl.setAttribute('data-omnimux-split-custom', '0')
                splitEl.style.removeProperty('--omnimux-sidebar-bots-height')
              } else {
                splitEl.setAttribute('data-omnimux-split-custom', '1')
                splitEl.style.setProperty('--omnimux-sidebar-bots-height', `${customHeight}px`)
              }

              // Force synchronous style + layout measurement across this state tuple.
              const scrollRect = scrollArea.getBoundingClientRect()
              const panelRect = panelList.getBoundingClientRect()
              const splitRect = splitEl.getBoundingClientRect()
              const botsPaneRect = botsPane.getBoundingClientRect()
              const handleRect = handleEl.getBoundingClientRect()
              const projectsPaneRect = projectsPane.getBoundingClientRect()
              const projectsListRect = projectsList.getBoundingClientRect()

              samples.push({
                navRailActive,
                frameHeight,
                botCount,
                botsCollapsed,
                projectsCollapsed,
                customHeight,
                scrollTop: Math.round(scrollRect.top),
                scrollBottom: Math.round(scrollRect.bottom),
                scrollHeight: Math.round(scrollRect.height),
                panelHeight: Math.round(panelRect.height),
                panelBottom: Math.round(panelRect.bottom),
                splitTop: Math.round(splitRect.top),
                splitBottom: Math.round(splitRect.bottom),
                splitHeight: Math.round(splitRect.height),
                botsPaneTop: Math.round(botsPaneRect.top),
                botsPaneBottom: Math.round(botsPaneRect.bottom),
                botsPaneHeight: Math.round(botsPaneRect.height),
                handleHeight: Math.round(handleRect.height),
                projectsPaneTop: Math.round(projectsPaneRect.top),
                projectsPaneBottom: Math.round(projectsPaneRect.bottom),
                projectsPaneHeight: Math.round(projectsPaneRect.height),
                projectsListHeight: Math.round(projectsListRect.height),
                scrollAreaGridRows: getComputedStyle(scrollArea).gridTemplateRows,
              })
            }
          }
        }
      }
    }
  }

  // Verify bots-hidden mode hides Bots pane + split handle and places Projects flush at top
  html.setAttribute('data-omnimux-nav-rail-active', '1')
  frame.style.setProperty('--qa-frame-height', '760px')
  projectsRoot.setAttribute('data-omnimux-projects-collapsed', 'false')
  splitEl.setAttribute('data-omnimux-bots-hidden', 'true')
  const restoreBar = document.createElement('div')
  restoreBar.className = 'omx-sidebar-bots-restore-bar'
  restoreBar.setAttribute('data-omnimux-bots-restore-bar', '1')
  restoreBar.innerHTML = '<button type="button" class="omx-sidebar-bots-restore-btn">开启 Bots 栏</button>'
  splitEl.appendChild(restoreBar)
  const hiddenScrollRect = scrollArea.getBoundingClientRect()
  const hiddenBotsRect = botsPane.getBoundingClientRect()
  const hiddenHandleRect = handleEl.getBoundingClientRect()
  const hiddenProjectsRect = projectsPane.getBoundingClientRect()
  const hiddenRestoreRect = restoreBar.getBoundingClientRect()
  projectsRoot.setAttribute('data-omnimux-projects-collapsed', 'true')
  const hiddenCollapsedBorderTop = getComputedStyle(projectsPane).borderTopWidth
  const hiddenCollapsedRestoreRect = restoreBar.getBoundingClientRect()
  restoreBar.remove()
  projectsRoot.setAttribute('data-omnimux-projects-collapsed', 'false')
  splitEl.removeAttribute('data-omnimux-bots-hidden')

  // Sibling non-split path: when nav-rail is active without .omx-sidebar-split,
  // panelList stays hidden and regionArea must start flush at scrollport top.
  slotOutlet.replaceChildren(projectsRoot)
  const nonSplitScrollRect = scrollArea.getBoundingClientRect()
  const nonSplitRegionRect = regionArea.getBoundingClientRect()
  const nonSplitProjectsRect = projectsRoot.getBoundingClientRect()

  return {
    samples,
    hiddenBots: {
      scrollTop: Math.round(hiddenScrollRect.top),
      scrollBottom: Math.round(hiddenScrollRect.bottom),
      botsHeight: Math.round(hiddenBotsRect.height),
      handleHeight: Math.round(hiddenHandleRect.height),
      projectsTop: Math.round(hiddenProjectsRect.top),
      restoreHeight: Math.round(hiddenRestoreRect.height),
      restoreBottom: Math.round(hiddenRestoreRect.bottom),
      hiddenCollapsedBorderTop,
      hiddenCollapsedRestoreHeight: Math.round(hiddenCollapsedRestoreRect.height),
    },
    nonSplit: {
      scrollTop: Math.round(nonSplitScrollRect.top),
      regionTop: Math.round(nonSplitRegionRect.top),
      projectsTop: Math.round(nonSplitProjectsRect.top),
    },
  }
}

test('real Chromium: active nav-rail eliminates top blank void above Bots across fold states, heights, and non-split sibling path', () => {
  const probe = runStyleDomProbe({
    name: 'sidebar-split-nav-rail-grid',
    styles: COMBINED_CSS,
    viewportHeight: 1000,
    html: `
      <div class="AppFrame_sidebarCol__qa" id="qa-frame" data-pane="sidebar">
        <div class="SidebarRoot_root__qa">
          <div class="SidebarRoot_topStrip__qa"></div>
          <div class="SidebarRoot_logoRow__qa">OmniMux</div>
          <div class="SidebarRoot_scrollRegion__qa">
            <div class="SidebarRoot_scrollArea__qa" id="qa-scrollport" data-sidebar-scrollport="">
              <nav class="SidebarRoot_panelList__qa" id="qa-panel-list" aria-label="面板">
                <div class="SidebarRoot_panelRow__qa">插件</div>
                <div class="SidebarRoot_panelRow__qa">更多</div>
              </nav>
              <div class="SidebarRoot_regionArea__qa" id="qa-region">
                <div data-slot="sidebar.workspaces" id="qa-slot-outlet" style="display: contents;">
                  <div class="omx-sidebar-split" id="qa-split" data-omnimux-split-custom="0">
                    <div class="omx-sidebar-bots-pane" id="qa-bots-pane">
                      <div class="omx-bots-tree-stack" id="qa-bots-stack" data-omnimux-bots-collapsed="false">
                        <section class="omx-bots-tree" aria-label="Bots">
                          <div class="omx-bot-line">
                            <button type="button" class="omx-bot-group">Bots</button>
                          </div>
                          <div class="omx-bots-scroll" id="qa-bots-scroll"></div>
                        </section>
                      </div>
                    </div>
                    <div class="omx-sidebar-split-handle" id="qa-split-handle" role="separator"></div>
                    <div class="omx-sidebar-projects-pane" id="qa-projects-pane">
                      <div class="WorkspaceBrowser_root__qa" id="qa-projects-root" data-omnimux-projects-collapsed="false">
                        <div class="WorkspaceBrowser_sectionHeader__qa" data-sidebar-workspace-header="">项目</div>
                        <div class="WorkspaceBrowser_listArea__qa" id="qa-projects-list" data-sidebar-list-area="">
                          <div class="WorkspaceBrowser_row__qa">proj-1</div>
                          <div class="WorkspaceBrowser_row__qa">proj-2</div>
                          <div class="WorkspaceBrowser_row__qa">proj-3</div>
                          <div class="WorkspaceBrowser_row__qa">proj-4</div>
                          <div class="WorkspaceBrowser_row__qa">proj-5</div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div class="SidebarRoot_footArea__qa"></div>
        </div>
      </div>
    `,
    measure: measureSplitLayoutMatrix,
  })

  assert.equal(probe.samples.length, 192, 'must evaluate all 192 finite layout combinations')

  for (const s of probe.samples) {
    const tag = `navRail=${s.navRailActive} h=${s.frameHeight} bots=${s.botCount} botsCol=${s.botsCollapsed} projCol=${s.projectsCollapsed} custom=${s.customHeight}`

    if (s.navRailActive) {
      assert.equal(s.panelHeight, 0, `${tag}: hidden panelList height must be 0`)
      assert.ok(
        Math.abs(s.splitTop - s.scrollTop) <= 1,
        `${tag}: splitTop (${s.splitTop}) must sit flush at scrollTop (${s.scrollTop}) without blank void`,
      )
      assert.ok(
        Math.abs(s.botsPaneTop - s.scrollTop) <= 1,
        `${tag}: botsPaneTop (${s.botsPaneTop}) must sit flush at scrollTop (${s.scrollTop}) without blank void`,
      )
      assert.ok(
        Math.abs(s.splitHeight - s.scrollHeight) <= 1,
        `${tag}: splitHeight (${s.splitHeight}) must fill full scrollHeight (${s.scrollHeight})`,
      )
    } else {
      assert.ok(s.panelHeight > 0, `${tag}: visible panelList must have height when nav-rail is off`)
      assert.ok(
        Math.abs(s.splitTop - (s.panelBottom + 10)) <= 2,
        `${tag}: splitTop (${s.splitTop}) must follow visible panelList (${s.panelBottom}) with 8px margin + 2px row gap`,
      )
      assert.ok(
        Math.abs(s.splitBottom - s.scrollBottom) <= 1,
        `${tag}: splitBottom (${s.splitBottom}) must reach scrollBottom (${s.scrollBottom})`,
      )
    }

    if (s.projectsCollapsed) {
      assert.equal(s.handleHeight, 0, `${tag}: split handle must hide when Projects is collapsed`)
      assert.equal(s.projectsListHeight, 0, `${tag}: Projects list must hide when collapsed`)
      assert.ok(
        Math.abs(s.projectsPaneTop - s.botsPaneBottom) <= 2,
        `${tag}: collapsed Projects top (${s.projectsPaneTop}) must sit directly beneath Bots (${s.botsPaneBottom}) without blank chasm`,
      )
      if (!s.botsCollapsed && s.botCount === 0 && s.customHeight === null) {
        assert.ok(
          s.botsPaneHeight < s.splitHeight - s.projectsPaneHeight,
          `${tag}: empty Bots pane (${s.botsPaneHeight}) must hug content height instead of stretching`,
        )
      }
      if (!s.botsCollapsed && s.botCount === 16 && s.frameHeight === 560 && s.customHeight === null) {
        assert.ok(
          Math.abs(s.projectsPaneBottom - s.scrollBottom) <= 2,
          `${tag}: overflowing Bots must push collapsed Projects to scrollBottom (${s.projectsPaneBottom} vs ${s.scrollBottom})`,
        )
      }
    } else if (s.botsCollapsed) {
      assert.equal(s.handleHeight, 0, `${tag}: split handle must hide when Bots is collapsed`)
      assert.ok(
        Math.abs(s.projectsPaneHeight - (s.splitHeight - s.botsPaneHeight)) <= 2,
        `${tag}: expanded Projects must stretch to fill remaining split height when Bots is collapsed`,
      )
    } else {
      assert.ok(s.handleHeight > 0, `${tag}: split handle must be visible when both panes are expanded`)
      if (s.customHeight === null) {
        assert.ok(
          s.botsPaneHeight <= Math.ceil(s.splitHeight * 0.4) + 2,
          `${tag}: uncustomized Bots pane (${s.botsPaneHeight}) must stay capped at 40% of splitHeight (${s.splitHeight})`,
        )
      } else {
        assert.ok(
          Math.abs(s.botsPaneHeight - s.customHeight) <= 2,
          `${tag}: customized Bots pane (${s.botsPaneHeight}) must match custom height (${s.customHeight})`,
        )
      }
      assert.ok(
        s.projectsPaneHeight >= 120,
        `${tag}: expanded Projects pane (${s.projectsPaneHeight}) must preserve >= 120px height`,
      )
    }
  }

  assert.equal(probe.hiddenBots.botsHeight, 0, 'hidden Bots pane must collapse to 0px')
  assert.equal(probe.hiddenBots.handleHeight, 0, 'split handle must hide when Bots is hidden')
  assert.ok(
    Math.abs(probe.hiddenBots.projectsTop - probe.hiddenBots.scrollTop) <= 1,
    `Projects (${probe.hiddenBots.projectsTop}) must sit flush at scrollTop (${probe.hiddenBots.scrollTop}) when Bots is hidden`,
  )
  assert.ok(probe.hiddenBots.restoreHeight > 0, 'restore bar must be visible when Bots is hidden')
  assert.ok(
    Math.abs(probe.hiddenBots.restoreBottom - probe.hiddenBots.scrollBottom) <= 2,
    `restore bar bottom (${probe.hiddenBots.restoreBottom}) must sit at scrollBottom (${probe.hiddenBots.scrollBottom})`,
  )
  assert.equal(probe.hiddenBots.hiddenCollapsedBorderTop, '0px', 'collapsed Projects must drop top border when Bots is hidden')
  assert.ok(probe.hiddenBots.hiddenCollapsedRestoreHeight > 0, 'restore bar must remain visible when both Bots hidden and Projects collapsed')

  assert.ok(
    Math.abs(probe.nonSplit.regionTop - probe.nonSplit.scrollTop) <= 1,
    `non-split sibling regionArea (${probe.nonSplit.regionTop}) must stay flush at scrollTop (${probe.nonSplit.scrollTop})`,
  )
  assert.ok(
    Math.abs(probe.nonSplit.projectsTop - probe.nonSplit.scrollTop) <= 1,
    `non-split sibling Projects (${probe.nonSplit.projectsTop}) must stay flush at scrollTop (${probe.nonSplit.scrollTop})`,
  )
})
