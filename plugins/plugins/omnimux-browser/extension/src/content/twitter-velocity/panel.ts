import { formatMetricNumber } from './algorithm.ts'
import type { TweetVelocityData } from './types.ts'

let activePanel: HTMLElement | null = null

export function closeActivePanel(): void {
  if (activePanel) {
    activePanel.hidden = true
    activePanel = null
  }
}

const handleDocClick = (e: MouseEvent): void => {
  const target = e.target as HTMLElement | null
  if (!target?.closest('.omnimux-velocity-panel') && !target?.closest('.omnimux-velocity-badge')) {
    closeActivePanel()
  }
}

const handleWindowScroll = (): void => {
  closeActivePanel()
}

document.addEventListener('click', handleDocClick)
window.addEventListener('scroll', handleWindowScroll, { passive: true })

export function unsubscribeVelocityListeners(): void {
  document.removeEventListener('click', handleDocClick)
  window.removeEventListener('scroll', handleWindowScroll)
}

export function showVelocityPanel(badgeEl: HTMLElement, data: TweetVelocityData, tweetEl: HTMLElement): void {
  let panel = document.getElementById('omnimux-velocity-panel')
  if (!panel) {
    panel = document.createElement('div')
    panel.id = 'omnimux-velocity-panel'
    panel.className = 'omnimux-velocity-panel'
    document.body.appendChild(panel)
  }

  const isEn = !document.documentElement.lang.toLowerCase().startsWith('zh')
    && !(navigator.language || '').toLowerCase().startsWith('zh')
  const tierLabel = isEn
    ? (data.tier === 'viral' ? 'Viral' : data.tier === 'surging' ? 'Surging' : 'Steady')
    : (data.tier === 'viral' ? '爆款' : data.tier === 'surging' ? '飙升' : '正常')
  const tierMod = data.tier === 'viral' ? 'viral' : data.tier === 'surging' ? 'surging' : 'normal'
  const paceStr = `${formatMetricNumber(data.pace)}/h`
  const viewsStr = formatMetricNumber(data.views)
  const hoursVal = data.hoursAlive >= 24
    ? (data.hoursAlive / 24).toFixed(1).replace(/\.0$/, '')
    : data.hoursAlive.toFixed(data.hoursAlive >= 10 ? 0 : 1).replace(/\.0$/, '')
  const hoursStr = isEn
    ? (data.hoursAlive >= 24 ? `${hoursVal}d ago` : `${hoursVal}h ago`)
    : (data.hoursAlive >= 24 ? `${hoursVal} 天前` : `${hoursVal} 小时前`)

  panel.innerHTML = `
    <div class="omnimux-velocity-panel__header">
      <div class="omnimux-velocity-panel__title">${isEn ? 'Post velocity' : '热度增速'}</div>
      ${data.tier === 'normal'
        ? `<span class="omnimux-velocity-panel__tier-text">${tierLabel}</span>`
        : `<div class="omnimux-velocity-panel__tag omnimux-velocity-panel__tag--${tierMod}">${tierLabel}</div>`}
    </div>
    <div class="omnimux-velocity-panel__metric">
      <div class="omnimux-velocity-panel__pace">${paceStr}</div>
      <div class="omnimux-velocity-panel__meta">
        <span>${isEn ? `Views ${viewsStr}` : `浏览 ${viewsStr}`}</span>
        <span>${hoursStr}</span>
      </div>
    </div>
    <div class="omnimux-velocity-panel__exposure-box">
      <span class="omnimux-velocity-panel__exposure-label">${isEn ? 'Estimated reach' : '预估回复曝光'}</span>
      <span class="omnimux-velocity-panel__exposure-val">${isEn ? data.predictedExposure.toLocaleString() : `${data.predictedExposure.toLocaleString()} 次`}</span>
    </div>
    <div class="omnimux-velocity-panel__actions">
      <button type="button" class="omnimux-velocity-btn omnimux-velocity-btn--primary" id="omnimux-velocity-comment-btn">
        ${isEn ? 'Quick reply' : '快速回复'}
      </button>
      <button type="button" class="omnimux-velocity-btn omnimux-velocity-btn--secondary" id="omnimux-velocity-quote-btn">
        ${isEn ? 'Quote post' : '引用转发'}
      </button>
    </div>
  `

  // Position panel relative to badge
  const rect = badgeEl.getBoundingClientRect()
  panel.style.top = `${Math.min(window.innerHeight - 200, rect.bottom + 6)}px`
  panel.style.left = `${Math.max(12, Math.min(window.innerWidth - 280, rect.right - 260))}px`
  panel.hidden = false
  activePanel = panel

  // Bind Actions
  const commentBtn = panel.querySelector('#omnimux-velocity-comment-btn')
  commentBtn?.addEventListener('click', async (e) => {
    e.stopPropagation()
    closeActivePanel()
    await handleOneClickComment(tweetEl, data)
  })

  const quoteBtn = panel.querySelector('#omnimux-velocity-quote-btn')
  quoteBtn?.addEventListener('click', async (e) => {
    e.stopPropagation()
    closeActivePanel()
    await handleQuoteTweet(tweetEl, data)
  })
}

async function handleOneClickComment(tweetEl: HTMLElement, _data: TweetVelocityData): Promise<void> {
  const replyBtn = tweetEl.querySelector('button[data-testid="reply"], div[data-testid="reply"]') as HTMLElement | null
  if (replyBtn) {
    replyBtn.click()
  }

  await new Promise((r) => setTimeout(r, 400))

  const replyBox = document.querySelector('[data-testid="tweetTextarea_0"]') as HTMLElement | null
  replyBox?.focus()
}

async function handleQuoteTweet(tweetEl: HTMLElement, _data: TweetVelocityData): Promise<void> {
  const retweetBtn = tweetEl.querySelector('button[data-testid="retweet"], div[data-testid="retweet"]') as HTMLElement | null
  if (retweetBtn) {
    retweetBtn.click()
  }
}
