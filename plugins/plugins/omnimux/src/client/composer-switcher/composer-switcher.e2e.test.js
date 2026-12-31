import assert from 'node:assert/strict'
import test from 'node:test'
import { COMPOSER_COMPACT_CSS } from '../composer-compact.js'
import { HUB_CSS } from '../styles.js'
import { runStyleDomProbe } from '../../../../../scripts/test-fixtures/style-dom-probe.mjs'

const THEME_TOKENS = `
  :root {
    --dsw-alias-bg-base: #ffffff;
    --dsw-alias-bg-layer-1: #ffffff;
    --dsw-alias-bg-layer-2: #ffffff;
    --dsw-alias-bg-layer-3: #f4f5f7;
    --dsw-alias-bg-mask-1: rgba(15, 17, 21, 0.16);
    --dsw-alias-label-primary: #0f1115;
    --dsw-alias-label-secondary: #4e545f;
    --dsw-alias-label-tertiary: #6c727f;
    --dsw-alias-label-dimmed: #9ca3af;
    --dsw-alias-border-l1: rgba(0, 0, 0, 0.06);
    --dsw-alias-border-l2: rgba(0, 0, 0, 0.12);
    --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.07);
    --dsw-alias-interactive-bg-hover-danger: rgba(220, 38, 38, 0.1);
    --dsw-alias-state-error-primary: #dc2626;
    --dsw-alias-state-success-primary: #15803d;
    --dsh-composer-card-max-width: 712px;
  }
  body[data-ds-dark-theme] {
    --dsw-alias-bg-base: #151517;
    --dsw-alias-bg-layer-1: #212123;
    --dsw-alias-bg-layer-2: #242426;
    --dsw-alias-bg-layer-3: #353638;
    --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.56);
    --dsw-alias-label-primary: #f9fafb;
    --dsw-alias-label-secondary: #cfd3d6;
    --dsw-alias-label-tertiary: #adb2b8;
    --dsw-alias-label-dimmed: #7c818a;
    --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
    --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
    --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
    --dsw-alias-interactive-bg-hover-danger: rgba(248, 113, 113, 0.14);
    --dsw-alias-state-error-primary: #f87171;
    --dsw-alias-state-success-primary: #4ade80;
  }
  /* Mirrors the documented sibling hiding rule used by Bots local-model pill. */
  [data-slot="conversation.input.right"]:has([data-omx-bot-local-model="true"]) ~ [data-slot="conversation.input.model"] > *,
  [data-slot="conversation.input.right"]:has([data-omx-bot-local-model="true"]) ~ div > [data-slot="conversation.input.model"] > * {
    display: none;
  }
`

const COMBINED_CSS = `${THEME_TOKENS}\n${HUB_CSS}\n${COMPOSER_COMPACT_CSS}`

test('composer switcher trigger avoids legacy hijack, keeps opaque L2 popovers in dark/light, and coexists with Bots pill and dock collapse', async () => {
  const probe = await runStyleDomProbe({
    name: 'composer-switcher-geometry-and-coexistence',
    styles: COMBINED_CSS,
    viewportHeight: 600,
    html: `
      <div data-composer-seat="">
        <div data-composer-card="" style="width:680px;padding:12px;">
          <div class="b_row">
            <div class="b_trailing">
              <div data-slot="conversation.input.right" id="right-empty"></div>
              <div data-slot="conversation.input.model">
                <div class="omx-cs-root">
                  <button type="button" class="omx-cs-trigger" data-omx-composer-switcher-trigger="true" aria-haspopup="dialog">
                    <span class="omx-cs-name">Gemini Neon</span>
                    <span class="omx-cs-effort-tag">高</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div data-composer-dock="" id="dock-empty">
          <div data-slot="conversation.composer.dock"></div>
          <span class="ContextMeter_root" id="ctx-empty">25%</span>
        </div>
        <div data-composer-dock="" id="dock-auth">
          <div data-slot="conversation.composer.dock">
            <div class="omx-cs-auth-dock" data-omx-composer-auth-chip="true">
              <button type="button" class="omx-cs-auth-trigger">Google 账户</button>
            </div>
          </div>
          <span class="ContextMeter_root" id="ctx-auth">25%</span>
        </div>
      </div>
      <div class="omx-cs-popover" id="pop" data-omx-composer-switcher-popover="true" style="left:12px;bottom:100px;width:368px;">
        <div class="omx-cs-body"><div class="omx-cs-rail"></div><div class="omx-cs-pane"></div></div>
      </div>
      <div class="omx-cs-auth-menu" id="auth-menu" style="left:12px;bottom:100px;width:264px;"></div>
    `,
    measure: `() => {
      const trig = document.querySelector('[data-omx-composer-switcher-trigger="true"]');
      const afterContent = getComputedStyle(trig, '::after').content;
      const beforeContent = getComputedStyle(trig, '::before').content;
      const dockEmptyDisplay = getComputedStyle(document.getElementById('dock-empty')).display;
      const dockAuthDisplay = getComputedStyle(document.getElementById('dock-auth')).display;
      const ctxAuthDisplay = getComputedStyle(document.getElementById('ctx-auth')).display;

      const pop = document.getElementById('pop');
      const authMenu = document.getElementById('auth-menu');
      const lightPopBg = getComputedStyle(pop).backgroundColor;
      const lightAuthBg = getComputedStyle(authMenu).backgroundColor;
      const lightPopBlur = getComputedStyle(pop).backdropFilter;

      document.body.setAttribute('data-ds-dark-theme', '');
      const darkPopBg = getComputedStyle(pop).backgroundColor;
      const darkAuthBg = getComputedStyle(authMenu).backgroundColor;
      const darkPopBlur = getComputedStyle(pop).backdropFilter;

      const right = document.getElementById('right-empty');
      right.innerHTML = '<span data-omx-bot-local-model="true">Local</span>';
      const hiddenWithBotsPill = getComputedStyle(document.querySelector('.omx-cs-root')).display;
      const dockAuthHiddenWithBotsPill = getComputedStyle(document.getElementById('dock-auth')).display;

      return {
        afterContent,
        beforeContent,
        dockEmptyDisplay,
        dockAuthDisplay,
        ctxAuthDisplay,
        lightPopBg,
        lightAuthBg,
        lightPopBlur,
        darkPopBg,
        darkAuthBg,
        darkPopBlur,
        hiddenWithBotsPill,
        dockAuthHiddenWithBotsPill,
      };
    }`,
  })

  assert.equal(probe.afterContent, 'none', 'legacy composer-compact.js ::after "模型" must not hijack switcher trigger')
  assert.equal(probe.beforeContent, 'none', 'legacy composer-compact.js ::before glyph must not hijack switcher trigger')
  assert.equal(probe.dockEmptyDisplay, 'none')
  assert.equal(probe.dockAuthDisplay, 'flex')
  assert.equal(probe.ctxAuthDisplay, 'none')
  assert.equal(probe.lightPopBg, 'rgb(255, 255, 255)')
  assert.equal(probe.lightAuthBg, 'rgb(255, 255, 255)')
  assert.equal(probe.lightPopBlur, 'none')
  assert.equal(probe.darkPopBg, 'rgb(36, 36, 38)')
  assert.equal(probe.darkAuthBg, 'rgb(36, 36, 38)')
  assert.equal(probe.darkPopBlur, 'none')
  assert.equal(probe.hiddenWithBotsPill, 'none')
  assert.equal(probe.dockAuthHiddenWithBotsPill, 'none')
})
