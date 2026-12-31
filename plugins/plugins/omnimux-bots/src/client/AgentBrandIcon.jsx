/**
 * Cohesive monochrome/token-safe SVG brand marks for OmniMux Bots agents.
 *
 * Official third-party marks for Claude, OpenAI (Codex), Google Gemini,
 * GitHub Copilot, Cursor, MiniMax, Mistral AI, Xiaomi (MiMo), and JetBrains
 * (Junie) incorporate vector paths from simple-icons (CC0-1.0,
 * https://github.com/simple-icons/simple-icons). DeepSeek Harness reuses the
 * host FishLogo primitive. Remaining marks are original monochrome vector
 * silhouettes rendered solely with currentColor for visual consistency in
 * light and dark themes. All trademarks belong to their respective owners;
 * marks identify external agents only and imply no affiliation or endorsement.
 *
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */

import { FishLogo } from '@deepseek-ai/dsh-client-ui-primitives'

export const AGENT_BRAND_MARK_IDS = Object.freeze([
  'cloud',
  'local-claude-code',
  'local-codex-cli',
  'local-antigravity',
  'local-grok-cli',
  'local-opencode',
  'local-omp',
  'local-cursor-cli',
  'local-hermes',
  'local-copilot-cli',
  'local-opencode2',
  'local-kimi-cli',
  'local-kiro-cli',
  'local-auggie',
  'local-goose',
  'local-kilo',
  'local-mimo-code',
  'local-minimax-code',
  'local-gemini-cli',
  'local-factory-droid',
  'local-qwen-code',
  'local-cline',
  'local-devin-cli',
  'local-codebuddy',
  'local-dsh-cli',
  'local-qoder',
  'local-glm-cli',
  'local-mistral-vibe',
  'local-junie',
  'local-iflow',
  'local-pi',
  'local-muse',
  'local-zcode',
])

// simple-icons (CC0-1.0) monochrome paths, 24x24 canonical grid.
const SI_PATHS = Object.freeze({
  'local-claude-code': { vb: '-1 -1 26 26', d: "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" },
  'local-codex-cli': { vb: '-1 -1 26 26', d: "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z" },
  'local-gemini-cli': { vb: '-1 -1 26 26', d: "M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81" },
  'local-copilot-cli': { vb: '-1 -1 26 26', d: "M23.922 16.997C23.061 18.492 18.063 22.02 12 22.02 5.937 22.02.939 18.492.078 16.997A.641.641 0 0 1 0 16.741v-2.869a.883.883 0 0 1 .053-.22c.372-.935 1.347-2.292 2.605-2.656.167-.429.414-1.055.644-1.517a10.098 10.098 0 0 1-.052-1.086c0-1.331.282-2.499 1.132-3.368.397-.406.89-.717 1.474-.952C7.255 2.937 9.248 1.98 11.978 1.98c2.731 0 4.767.957 6.166 2.093.584.235 1.077.546 1.474.952.85.869 1.132 2.037 1.132 3.368 0 .368-.014.733-.052 1.086.23.462.477 1.088.644 1.517 1.258.364 2.233 1.721 2.605 2.656a.841.841 0 0 1 .053.22v2.869a.641.641 0 0 1-.078.256Zm-11.75-5.992h-.344a4.359 4.359 0 0 1-.355.508c-.77.947-1.918 1.492-3.508 1.492-1.725 0-2.989-.359-3.782-1.259a2.137 2.137 0 0 1-.085-.104L4 11.746v6.585c1.435.779 4.514 2.179 8 2.179 3.486 0 6.565-1.4 8-2.179v-6.585l-.098-.104s-.033.045-.085.104c-.793.9-2.057 1.259-3.782 1.259-1.59 0-2.738-.545-3.508-1.492a4.359 4.359 0 0 1-.355-.508Zm2.328 3.25c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm-5 0c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm3.313-6.185c.136 1.057.403 1.913.878 2.497.442.544 1.134.938 2.344.938 1.573 0 2.292-.337 2.657-.751.384-.435.558-1.15.558-2.361 0-1.14-.243-1.847-.705-2.319-.477-.488-1.319-.862-2.824-1.025-1.487-.161-2.192.138-2.533.529-.269.307-.437.808-.438 1.578v.021c0 .265.021.562.063.893Zm-1.626 0c.042-.331.063-.628.063-.894v-.02c-.001-.77-.169-1.271-.438-1.578-.341-.391-1.046-.69-2.533-.529-1.505.163-2.347.537-2.824 1.025-.462.472-.705 1.179-.705 2.319 0 1.211.175 1.926.558 2.361.365.414 1.084.751 2.657.751 1.21 0 1.902-.394 2.344-.938.475-.584.742-1.44.878-2.497Z" },
  'local-cursor-cli': { vb: '-1 -1 26 26', d: "M11.503.131 1.891 5.678a.84.84 0 0 0-.42.726v11.188c0 .3.162.575.42.724l9.609 5.55a1 1 0 0 0 .998 0l9.61-5.55a.84.84 0 0 0 .42-.724V6.404a.84.84 0 0 0-.42-.726L12.497.131a1.01 1.01 0 0 0-.996 0M2.657 6.338h18.55c.263 0 .43.287.297.515L12.23 22.918c-.062.107-.229.064-.229-.06V12.335a.59.59 0 0 0-.295-.51l-9.11-5.257c-.109-.063-.064-.23.061-.23" },
  'local-minimax-code': { vb: '-1 -1 26 26', d: "M11.43 3.92a.86.86 0 1 0-1.718 0v14.236a1.999 1.999 0 0 1-3.997 0V9.022a.86.86 0 1 0-1.718 0v3.87a1.999 1.999 0 0 1-3.997 0V11.49a.57.57 0 0 1 1.139 0v1.404a.86.86 0 0 0 1.719 0V9.022a1.999 1.999 0 0 1 3.997 0v9.134a.86.86 0 0 0 1.719 0V3.92a1.998 1.998 0 1 1 3.996 0v11.788a.57.57 0 1 1-1.139 0zm10.572 3.105a2 2 0 0 0-1.999 1.997v7.63a.86.86 0 0 1-1.718 0V3.923a1.999 1.999 0 0 0-3.997 0v16.16a.86.86 0 0 1-1.719 0V18.08a.57.57 0 1 0-1.138 0v2a1.998 1.998 0 0 0 3.996 0V3.92a.86.86 0 0 1 1.719 0v12.73a1.999 1.999 0 0 0 3.996 0V9.023a.86.86 0 1 1 1.72 0v6.686a.57.57 0 0 0 1.138 0V9.022a2 2 0 0 0-1.998-1.997" },
  'local-mistral-vibe': { vb: '-1.5 -1.5 27 27', d: "M17.143 3.429v3.428h-3.429v3.429h-3.428V6.857H6.857V3.43H3.43v13.714H0v3.428h10.286v-3.428H6.857v-3.429h3.429v3.429h3.429v-3.429h3.428v3.429h-3.428v3.428H24v-3.428h-3.43V3.429z" },
  'local-mimo-code': { vb: '-1.5 -1.5 27 27', d: "M12 0C8.016 0 4.756.255 2.493 2.516.23 4.776 0 8.033 0 12.012c0 3.98.23 7.235 2.494 9.497C4.757 23.77 8.017 24 12 24c3.983 0 7.243-.23 9.506-2.491C23.77 19.247 24 15.99 24 12.012c0-3.984-.233-7.243-2.502-9.504C19.234.252 15.978 0 12 0zM4.906 7.405h5.624c1.47 0 3.007.068 3.764.827.746.746.827 2.233.83 3.676v4.54a.15.15 0 0 1-.152.147h-1.947a.15.15 0 0 1-.152-.148V11.83c-.002-.806-.048-1.634-.464-2.051-.358-.36-1.026-.441-1.72-.458H7.158a.15.15 0 0 0-.151.147v6.98a.15.15 0 0 1-.152.148H4.906a.15.15 0 0 1-.15-.148V7.554a.15.15 0 0 1 .15-.149zm12.131 0h1.949a.15.15 0 0 1 .15.15v8.892a.15.15 0 0 1-.15.148h-1.949a.15.15 0 0 1-.151-.148V7.554a.15.15 0 0 1 .151-.149zM8.92 10.948h2.046c.083 0 .15.066.15.147v5.352a.15.15 0 0 1-.15.148H8.92a.15.15 0 0 1-.152-.148v-5.352a.15.15 0 0 1 .152-.147Z" },
  'local-junie': { vb: '-1.5 -1.5 27 27', d: "M2.345 23.997A2.347 2.347 0 0 1 0 21.652V10.988C0 9.665.535 8.37 1.473 7.433l5.965-5.961A5.01 5.01 0 0 1 10.989 0h10.666A2.347 2.347 0 0 1 24 2.345v10.664a5.056 5.056 0 0 1-1.473 3.554l-5.965 5.965A5.017 5.017 0 0 1 13.007 24v-.003H2.345Zm8.969-6.854H5.486v1.371h5.828v-1.371ZM3.963 6.514h13.523v13.519l4.257-4.257a3.936 3.936 0 0 0 1.146-2.767V2.345c0-.678-.552-1.234-1.234-1.234H10.989a3.897 3.897 0 0 0-2.767 1.145L3.963 6.514Zm-.192.192L2.256 8.22a3.944 3.944 0 0 0-1.145 2.768v10.664c0 .678.552 1.234 1.234 1.234h10.666a3.9 3.9 0 0 0 2.767-1.146l1.512-1.511H3.771V6.706Z" },
})

function svgProps(size, className, viewBox = '0 0 24 24') {
  return {
    width: size,
    height: size,
    viewBox,
    fill: 'none',
    'aria-hidden': true,
    focusable: 'false',
    className: ['omx-agent-brand-svg', className].filter(Boolean).join(' '),
  }
}

function baseOf(agentId) {
  if (!agentId) return 'cloud'
  const raw = String(agentId)
  const at = raw.indexOf('@')
  return at > 0 ? raw.slice(0, at) : raw
}

function monogramOf(agentId) {
  const clean = baseOf(agentId)
    .replace(/^local-(?:acp-)?/u, '')
    .trim()
  if (!clean) return '?'
  const parts = clean.split(/[-_\s]+/u).filter(Boolean)
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
  return clean.slice(0, 2).toUpperCase()
}

function renderCustomGlyph(base, size, className) {
  const props = svgProps(size, className)
  switch (base) {
    case 'cloud':
      return (
        <svg {...props}>
          <path
            fill="currentColor"
            fillRule="evenodd"
            clipRule="evenodd"
            d="M7.2 18.4h10.2a4.3 4.3 0 0 0 .85-8.52A5.8 5.8 0 0 0 6.84 8.7a4.85 4.85 0 0 0 .36 9.7Zm5.2-7.15a1.45 1.45 0 1 0 0 2.9 1.45 1.45 0 0 0 0-2.9Z"
          />
        </svg>
      )
    case 'local-antigravity':
      // Smooth solid parabolic arch matching the signature tapered curve silhouette.
      return (
        <svg {...props}>
          <path
            fill="currentColor"
            d="M12 2.9c2.75 0 4.68 3.25 6.45 8.1 1.05 2.88 1.98 5.5 2.75 7.46.46 1.17-.22 2.24-1.28 2.24-.88 0-1.58-.62-2.25-1.54C15.96 16.82 14.3 15.1 12 15.1s-3.96 1.72-5.67 4.06c-.67.92-1.37 1.54-2.25 1.54-1.06 0-1.74-1.07-1.28-2.24.77-1.96 1.7-4.58 2.75-7.46C7.32 6.15 9.25 2.9 12 2.9Z"
          />
        </svg>
      )
    case 'local-grok-cli':
      // Crescent eclipse ring intersected by a crisp rising diagonal slash.
      return (
        <svg {...props} viewBox="0 0 35 33">
          <path
            fill="currentColor"
            d="M13.24 21.04 24.32 12.85c.54-.4 1.32-.24 1.58.38 1.36 3.29.75 7.24-1.96 9.96-2.71 2.71-6.48 3.31-9.93 1.95l-3.77 1.75c5.4 3.69 11.96 2.78 16.06-1.33 3.25-3.25 4.26-7.69 3.32-11.69l.01.01C28.26 8 29.96 5.65 33.45.84L33.7.5l-4.59 4.59L13.23 21.04Z"
          />
          <path
            fill="currentColor"
            d="M10.95 23.03C7.07 19.32 7.74 13.59 11.05 10.28c2.45-2.45 6.45-3.45 9.95-1.98l3.76-1.74c-.68-.49-1.54-1.02-2.54-1.39-4.5-1.85-9.89-.93-13.55 2.73-3.52 3.52-4.62 8.94-2.72 13.56 1.42 3.46-.91 5.9-3.25 8.37L.36 32.5l10.59-9.47Z"
          />
        </svg>
      )
    case 'local-opencode2':
      return (
        <svg {...props} viewBox="0 0 24 24">
          <path fill="currentColor" fillOpacity="0.28" d="M7.6 11h6.6v6.2H7.6z" />
          <path
            fill="currentColor"
            fillRule="evenodd"
            clipRule="evenodd"
            d="M17.2 20.2H4.6V4.6h12.6v15.6Zm-3-12.6H7.6v9.6h6.6V7.6Z"
          />
          <circle cx="19.6" cy="4.4" r="2.2" fill="currentColor" />
        </svg>
      )
    case 'local-opencode':
      return (
        <svg {...props} viewBox="0 0 24 24">
          <path fill="currentColor" fillOpacity="0.28" d="M8.4 10.4h7.2v6.8H8.4z" />
          <path
            fill="currentColor"
            fillRule="evenodd"
            clipRule="evenodd"
            d="M18.6 20.4H5.4V3.6h13.2v16.8Zm-3-13.6H8.4v10.4h7.2V6.8Z"
          />
        </svg>
      )
    case 'local-omp':
      // Bold three-column geometric crown mark.
      return (
        <svg {...props} viewBox="0 0 64 64">
          <path
            fill="currentColor"
            d="M8 12h48v10H45v32h-9V22h-8v22h-9V22H8V12Z"
          />
        </svg>
      )
    case 'local-hermes':
      // Symmetrical winged emblem with central crest (distinct from Antigravity arch).
      return (
        <svg {...props}>
          <path
            fill="currentColor"
            d="M12 3.2c.9 0 1.5.7 1.5 1.5v1.3c3.1-.5 6.4-1.5 8.8-2.8-.6 2.5-2.6 4.7-5.3 5.7 1.5.2 3.1.1 4.4-.2-.9 2-3.1 3.4-5.6 3.7.9.3 1.8.4 2.7.4-1.1 1.6-2.9 2.5-5 2.7v3.9c0 .8-.7 1.4-1.5 1.4s-1.5-.6-1.5-1.4v-3.9c-2.1-.2-3.9-1.1-5-2.7.9 0 1.8-.1 2.7-.4-2.5-.3-4.7-1.7-5.6-3.7 1.3.3 2.9.4 4.4.2C4.3 7.9 2.3 5.7 1.7 3.2c2.4 1.3 5.7 2.3 8.8 2.8V4.7c0-.8.6-1.5 1.5-1.5Z"
          />
        </svg>
      )
    case 'local-kimi-cli':
      // Banded sphere with horizontal wavy ridges breaking out on the right side.
      return (
        <svg {...props}>
          <path
            fill="currentColor"
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12 2.4a9.6 9.6 0 1 0 0 19.2 9.6 9.6 0 0 0 0-19.2Zm-3.1 3.7c3.1.5 6.4 0 9.4-.6a8.2 8.2 0 0 1 1.4 1.5c-3.5.7-7.1 1-10.7.5l-.1-1.4Zm-2 3.1c4 .7 8.4.3 12.6-.6a8.6 8.6 0 0 1 .5 1.7c-4.3.9-8.8 1.2-13.2.4l.1-1.5Zm-.1 3.4c4.3.8 8.9.4 13.3-.6a8.3 8.3 0 0 1-.4 1.8c-4.2.9-8.6 1.2-12.8.4l-.1-1.6Zm1.3 3.4c3.3.6 6.8.3 10.2-.4a8.2 8.2 0 0 1-1.7 1.6c-2.6.5-5.3.6-8 .2l-.5-1.4Z"
          />
        </svg>
      )
    case 'local-kiro-cli':
      // Friendly leaning ghost silhouette with two vertical pill eyes.
      return (
        <svg {...props}>
          <path
            fill="currentColor"
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12.6 2.8c4.2 0 7.1 3 7.1 7.6 0 4-.6 7.4-2.1 9.5-.7.9-1.7 1.3-2.6.8-.7-.4-1.1-1.2-1.8-1.2-.8 0-1.3 1.4-2.5 1.8-1.3.4-2.8-.2-3.3-1.6-.4-.9-.9-1.2-1.7-1.6-1.1-.6-1.6-1.6-1.3-2.8.2-.9.9-1.8 1.1-3 .5-5.6 3-9.5 7.1-9.5Zm-.8 6.2c-.8 0-1.3.8-1.3 2.1s.5 2.1 1.3 2.1 1.3-.8 1.3-2.1-.5-2.1-1.3-2.1Zm4.1 0c-.8 0-1.3.8-1.3 2.1s.5 2.1 1.3 2.1 1.3-.8 1.3-2.1-.5-2.1-1.3-2.1Z"
          />
        </svg>
      )
    case 'local-auggie':
      // Curly-brace bot face with twin vertical antenna ticks.
      return (
        <svg {...props}>
          <path
            d="M9.6 3v3M14.4 3v3M7.4 7.2H6c-1.1 0-1.7.7-1.7 1.9v2.2c0 1-.5 1.6-1.5 1.9 1 .3 1.5.9 1.5 1.9v2.2c0 1.2.6 1.9 1.7 1.9h1.4M16.6 7.2H18c1.1 0 1.7.7 1.7 1.9v2.2c0 1 .5 1.6 1.5 1.9-1 .3-1.5.9-1.5 1.9v2.2c0 1.2-.6 1.9-1.7 1.9h-1.4"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="9.2" cy="13.2" r="1.7" fill="currentColor" />
          <circle cx="14.8" cy="13.2" r="1.7" fill="currentColor" />
        </svg>
      )
    case 'local-goose':
      // Soaring goose silhouette with long outstretched neck and swept feathered wings.
      return (
        <svg {...props}>
          <path
            fill="currentColor"
            d="M21 6.2c.6 0 .9.7.4 1.1-.7.5-1.6.7-2.4.8l-3.9 3.5c1.7 1.3 3.9 2.9 5.5 4.4.4.4.2 1.1-.4 1.2-1 .1-2.2-.1-3.3-.5-.4.2-.8.3-1.3.1-1-.3-2.1-.9-3.1-1.5l-4.2 4.1c-.4.4-1.1.3-1.4-.2-.2-.4-.2-.9.1-1.2l2.9-3.8c-1.8-1.4-3.7-3.4-5.1-5.6-.4-.7.1-1.5.9-1.5 2.4.2 4.9 1.6 6.8 3.6l4.6-3.7c1.1-.9 2.6-1.1 3.9-.8Z"
          />
        </svg>
      )
    case 'local-kilo':
      // Stepped geometric block K emblem.
      return (
        <svg {...props}>
          <path
            fill="currentColor"
            fillRule="evenodd"
            clipRule="evenodd"
            d="M4.2 3.2h4.2v6.6l4.6-6.6h5.2l-5.8 7.8 6.4 9.8h-5.4L8.4 13v7.8H4.2V3.2Zm13.2 0h2.8v3.4h-2.8V3.2Zm0 14.2h2.8v3.4h-2.8v-3.4Z"
          />
        </svg>
      )
    case 'local-factory-droid':
      // Eight-blade radial orbital starburst around an open center ring.
      return (
        <svg {...props}>
          <g fill="currentColor">
            {[0, 45, 90, 135, 180, 225, 270, 315].map(deg => (
              <ellipse key={deg} cx="12" cy="5.2" rx="1.75" ry="3.35" transform={`rotate(${deg} 12 12)`} />
            ))}
          </g>
        </svg>
      )
    case 'local-qwen-code':
      // Clean 3-arm interlocking hexagonal pinwheel with bold center triangle cutout.
      return (
        <svg {...props}>
          <path
            fill="currentColor"
            fillRule="evenodd"
            clipRule="evenodd"
            d="M9.6 2.8h4.8l1.6 2.9h3.3l2.2 3.9-2.2 3.9 1.6 2.9-2.4 4.1h-3.3L13.6 23.2h-3.2L8.8 20.5H5.5l-2.4-4.1 1.6-2.9L2.5 9.6l2.2-3.9H8l1.6-2.9Zm-1.9 6.6L6 12.2l4.4 7.4h3.2l-5.9-10.2Zm1.7-3h5.2l-2.6 4.5-2.6-4.5Zm9.1 5.8-1.7-2.8-5.9 10.2h3.2l4.4-7.4Z"
          />
        </svg>
      )
    case 'local-cline':
      // Rounded curly-brace robot head with top nub and pill eyes.
      return (
        <svg {...props}>
          <path
            fill="currentColor"
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12 2.8c1.1 0 1.9.8 1.9 1.9v.9h1.3c2.4 0 3.7 1.3 3.7 3.7v1.1c0 .9.5 1.4 1.3 1.8-.8.4-1.3.9-1.3 1.8v1.1c0 2.4-1.3 3.7-3.7 3.7H8.8c-2.4 0-3.7-1.3-3.7-3.7V14c0-.9-.5-1.4-1.3-1.8.8-.4 1.3-.9 1.3-1.8V9.3c0-2.4 1.3-3.7 3.7-3.7h1.3v-.9c0-1.1.8-1.9 1.9-1.9Zm-2.5 7.4c-.9 0-1.5.8-1.5 2.2s.6 2.2 1.5 2.2 1.5-.8 1.5-2.2-.6-2.2-1.5-2.2Zm5 0c-.9 0-1.5.8-1.5 2.2s.6 2.2 1.5 2.2 1.5-.8 1.5-2.2-.6-2.2-1.5-2.2Z"
          />
        </svg>
      )
    case 'local-devin-cli':
      // Three-hexagon trefoil cluster.
      return (
        <svg {...props}>
          <path
            fill="currentColor"
            d="M8.8 3.2 12.6 5.4v4.4L8.8 12 5 9.8V5.4l3.8-2.2ZM15.2 7.8 19 10v4.4l-3.8 2.2-3.8-2.2V10l3.8-2.2ZM8.8 12.4l3.8 2.2V19l-3.8 2.2L5 19v-4.4l3.8-2.2Z"
          />
        </svg>
      )
    case 'local-codebuddy':
      // Tilted circular visor bot badge with clean diagonal stripe and wide capsule eyes.
      return (
        <svg {...props}>
          <g transform="rotate(-16 12 12)">
            <path
              fill="currentColor"
              fillRule="evenodd"
              clipRule="evenodd"
              d="M12 2.6a9.4 9.4 0 1 0 0 18.8 9.4 9.4 0 0 0 0-18.8ZM5 10.1c4.4-1.6 9.6-1.6 14 0v1.6c-4.4-1.5-9.6-1.5-14 0v-1.6Zm4.2 3.1c1 0 1.6.8 1.6 2.1s-.6 2.1-1.6 2.1-1.6-.8-1.6-2.1.6-2.1 1.6-2.1Zm5.6 0c1 0 1.6.8 1.6 2.1s-.6 2.1-1.6 2.1-1.6-.8-1.6-2.1.6-2.1 1.6-2.1Z"
            />
          </g>
        </svg>
      )
    case 'local-qoder':
      // Overlapping rounded-D geometric ribbon loops.
      return (
        <svg {...props}>
          <path
            d="M4.8 10.6c0-3.2 2.2-5.4 5.4-5.4h2.2c2.2 0 3.7 1.3 3.7 3.7 0 3.2-2.2 5.4-5.4 5.4H8.5c-2.2 0-3.7-1.3-3.7-3.7Z"
            stroke="currentColor"
            strokeWidth="2.15"
            strokeLinejoin="round"
          />
          <path
            d="M9.6 15.2c0-3.2 2.2-5.4 5.4-5.4h1c2.2 0 3.4 1.3 3.4 3.5v4.3c0 1-.8 1.6-1.8 1.2l-1.4-.6H13c-2.2 0-3.4-1.1-3.4-3Z"
            stroke="currentColor"
            strokeWidth="2.15"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'local-glm-cli':
      // Bold angled Z-prism geometric mark.
      return (
        <svg {...props}>
          <path
            fill="currentColor"
            d="M4.5 4.2h15v3.6L9.8 16.4h9.7v3.4h-15v-3.6l9.7-8.6H4.5V4.2Z"
          />
        </svg>
      )
    case 'local-iflow':
      // Flowing diagonal wave ribbon paired with a crisp spark dot.
      return (
        <svg {...props}>
          <path
            fill="currentColor"
            d="M3.6 15.6c2.2-4.6 5.4-6.9 9.5-6.9 2.3 0 4.3.7 6.1 2l1.4-2.3c-2.2-1.7-4.7-2.6-7.5-2.6-5.3 0-9.6 3.1-12.2 8.7l2.7 1.1Zm2.6 2.8c1.9-3.1 4.4-4.7 7.6-4.7 1.9 0 3.6.6 5.1 1.7l1.5-2.4c-1.9-1.4-4.1-2.2-6.6-2.2-4.3 0-7.7 2.2-10.1 6.2l2.5 1.4Z"
          />
          <circle cx="18.2" cy="5.2" r="2.2" fill="currentColor" />
        </svg>
      )
    case 'local-pi':
      // Crisp geometric pi symbol with clean rounded hook stem.
      return (
        <svg {...props}>
          <path
            d="M4.6 6.4h14.8M8.8 6.4v11.6M15.4 6.4v8.7c0 1.6.9 2.7 2.4 2.7"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'local-muse':
      // Clean geometric M-arch with central pulse dot.
      return (
        <svg {...props}>
          <path
            d="M4 18V7.2c0-1.3 1.5-1.9 2.4-.9L12 12.6l5.6-6.3c.9-1 2.4-.4 2.4.9V18"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="12" cy="17.4" r="1.6" fill="currentColor" />
        </svg>
      )
    case 'local-zcode':
      // Angled Z stroke paired with a right code chevron (distinct from GLM Z-prism).
      return (
        <svg {...props}>
          <path
            d="M4.2 6.2h9.2L4.2 17.8h9.2"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="m16.2 8.6 3.6 3.4-3.6 3.4"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    default:
      return null
  }
}

export function AgentBrandIcon({ agentId = 'cloud', size = 18, className = '' }) {
  const raw = String(agentId ?? 'cloud')
  const isProfile = raw.includes('@')
  const base = baseOf(raw)
  const siEntry = Object.hasOwn(SI_PATHS, base) ? SI_PATHS[base] : null

  let glyph
  if (siEntry) {
    glyph = (
      <svg {...svgProps(size, className, siEntry.vb)}>
        <path fill="currentColor" d={siEntry.d} />
      </svg>
    )
  } else if (base === 'local-dsh-cli') {
    glyph = (
      <FishLogo
        size={size}
        className={['omx-agent-brand-svg', className].filter(Boolean).join(' ')}
      />
    )
  } else {
    glyph = renderCustomGlyph(base, size, className) ?? (
      <span className="omx-agent-brand-mono" aria-hidden="true">
        {monogramOf(base)}
      </span>
    )
  }

  return (
    <span className="omx-agent-brand-wrap" data-profile={isProfile ? 'true' : undefined}>
      {glyph}
      {isProfile && <span className="omx-agent-brand-profile-dot" aria-hidden="true" />}
    </span>
  )
}
