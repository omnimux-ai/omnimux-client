import assert from 'node:assert/strict'
import test from 'node:test'
import { NAV_RAIL_CSS } from './nav-rail.js'
import { runCdpMediaProbe } from '../../test-support/cdp-media-probe.mjs'

const UPSTREAM_FIXTURE_CSS = `
  html[data-theme="dark"] {
    --dsw-specific-sidebar-fill: rgb(27, 27, 28);
    --dsw-specific-sidebar-wash-top: rgba(56, 72, 118, 0.22);
    --dsw-alias-bg-layer-1: rgb(27, 27, 28);
  }
  html[data-theme="light"] {
    --dsw-specific-sidebar-fill: rgb(249, 250, 251);
    --dsw-specific-sidebar-wash-top: rgba(120, 145, 205, 0.16);
    --dsw-alias-bg-layer-1: rgb(249, 250, 251);
  }
  html[data-platform="darwin"]:not([data-next-material="off"]) .frame .sidebarCol {
    background:
      linear-gradient(180deg, var(--dsw-specific-sidebar-wash-top) 0%, transparent 180px),
      color-mix(in srgb, var(--dsw-specific-sidebar-fill) 40%, transparent);
  }
  html[data-platform="darwin"] .frame[data-sidebar-drawer] .sidebarCol {
    background: var(--dsw-specific-sidebar-fill);
  }
`

test('macOS reduced-transparency overrides 82% translucent surface in dark and light themes', async () => {
  const html = `
    <div class="appFrame frame">
      <aside id="omnimux-nav-rail" data-omnimux-nav-rail="1"></aside>
      <div class="sidebarCol" id="col-main"></div>
    </div>
    <div class="appFrame frame" data-sidebar-drawer="1">
      <div class="sidebarCol" id="col-drawer"></div>
    </div>
    <script>
      document.documentElement.setAttribute('data-omnimux-nav-rail-active', '1')
      document.documentElement.setAttribute('data-platform', 'darwin')
      document.documentElement.setAttribute('data-next-material', 'transparent')
      document.documentElement.setAttribute('data-theme', 'dark')
    </script>
  `

  const [step1, step2, step3] = await runCdpMediaProbe({
    name: 'nav-rail-reduced-transparency',
    styles: `${UPSTREAM_FIXTURE_CSS}\n${NAV_RAIL_CSS}`,
    html,
    steps: [
      {
        emulatedMedia: [],
        measure: () => {
          const read = (id) => {
            const style = getComputedStyle(document.getElementById(id))
            return {
              backgroundColor: style.backgroundColor,
              backgroundImage: style.backgroundImage,
            }
          }
          return {
            reducedMatches: matchMedia('(prefers-reduced-transparency: reduce)').matches,
            rail: read('omnimux-nav-rail'),
            colMain: read('col-main'),
          }
        },
      },
      {
        emulatedMedia: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
        measure: () => {
          const read = (id) => {
            const style = getComputedStyle(document.getElementById(id))
            return {
              backgroundColor: style.backgroundColor,
              backgroundImage: style.backgroundImage,
            }
          }
          document.documentElement.setAttribute('data-theme', 'dark')
          const dark = {
            rail: read('omnimux-nav-rail'),
            colMain: read('col-main'),
          }
          document.documentElement.setAttribute('data-theme', 'light')
          const light = {
            rail: read('omnimux-nav-rail'),
            colMain: read('col-main'),
            colDrawer: read('col-drawer'),
          }
          return {
            reducedMatches: matchMedia('(prefers-reduced-transparency: reduce)').matches,
            dark,
            light,
          }
        },
      },
      {
        emulatedMedia: [],
        measure: () => {
          document.documentElement.setAttribute('data-theme', 'dark')
          const read = (id) => {
            const style = getComputedStyle(document.getElementById(id))
            return {
              backgroundColor: style.backgroundColor,
              backgroundImage: style.backgroundImage,
            }
          }
          return {
            reducedMatches: matchMedia('(prefers-reduced-transparency: reduce)').matches,
            rail: read('omnimux-nav-rail'),
            colMain: read('col-main'),
          }
        },
      },
    ],
  })

  assert.equal(step1.reducedMatches, false)
  assert.equal(step1.rail.backgroundColor, 'color(srgb 0.105882 0.105882 0.109804 / 0.82)')
  assert.equal(step1.colMain.backgroundColor, 'color(srgb 0.105882 0.105882 0.109804 / 0.82)')
  assert.equal(step1.colMain.backgroundImage, 'none')

  assert.equal(step2.reducedMatches, true)
  assert.equal(step2.dark.rail.backgroundColor, 'rgb(27, 27, 28)')
  assert.equal(step2.dark.colMain.backgroundColor, 'rgb(27, 27, 28)')
  assert.equal(step2.dark.colMain.backgroundImage, 'none')
  assert.equal(step2.light.rail.backgroundColor, 'rgb(249, 250, 251)')
  assert.equal(step2.light.colMain.backgroundColor, 'rgb(249, 250, 251)')
  assert.equal(step2.light.colMain.backgroundImage, 'none')
  assert.equal(step2.light.colDrawer.backgroundColor, 'rgb(249, 250, 251)')

  assert.equal(step3.reducedMatches, false)
  assert.equal(step3.rail.backgroundColor, 'color(srgb 0.105882 0.105882 0.109804 / 0.82)')
  assert.equal(step3.colMain.backgroundColor, 'color(srgb 0.105882 0.105882 0.109804 / 0.82)')
  assert.equal(step3.colMain.backgroundImage, 'none')
})
