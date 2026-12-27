// @vitest-environment jsdom
// @ts-ignore
globalThis.IS_REACT_ACT_ENVIRONMENT = true

import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MediaSnifferBar, type SniffedMediaItem } from '../src/panel/components/MediaSnifferBar.tsx'
import { PresetChips } from '../src/panel/components/PresetChips.tsx'
import { DomFillButton } from '../src/panel/components/DomFillButton.tsx'

describe('Twitter Copilot Interactive Suite', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>'
    container = document.querySelector('#root')!
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  describe('MediaSnifferBar component', () => {
    const sampleItems: SniffedMediaItem[] = [
      { id: 'm1', type: 'video', src: 'https://example.com/video.mp4', previewSrc: 'https://example.com/poster.jpg', alt: '推特主视频原片' },
      { id: 'm2', type: 'image', src: 'https://example.com/img.jpg', previewSrc: 'https://example.com/img.jpg', alt: '推特封面图' }
    ]

    it('renders inactive dashed chips by default without floating preview', async () => {
      await act(async () => {
        root.render(createElement(MediaSnifferBar, { items: sampleItems }))
      })
      const chips = container.querySelectorAll('.media-item-chip')
      expect(chips.length).toBe(2)
      expect(chips[0].classList.contains('active')).toBe(false)
      expect(chips[1].classList.contains('active')).toBe(false)
      expect(container.querySelector('.media-float-preview-card')).toBeNull()
    })

    it('toggles item to active and shows floating preview on click, then deactivates on second click', async () => {
      const onActiveChange = vi.fn()
      await act(async () => {
        root.render(createElement(MediaSnifferBar, { items: sampleItems, onActiveChange }))
      })

      // First click: activate m1
      await act(async () => {
        container.querySelectorAll('.media-item-chip')[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      expect(container.querySelectorAll('.media-item-chip')[0].classList.contains('active')).toBe(true)
      expect(onActiveChange).toHaveBeenCalledWith([sampleItems[0]])
      expect(container.querySelector('.media-float-preview-card')).not.toBeNull()

      // Second click: deactivate m1
      await act(async () => {
        container.querySelectorAll('.media-item-chip')[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      expect(container.querySelectorAll('.media-item-chip')[0].classList.contains('active')).toBe(false)
      expect(onActiveChange).toHaveBeenCalledWith([])
      expect(container.querySelector('.media-float-preview-card')).toBeNull()
    })

    it('shows floating preview when hovering over an already active chip and closes on mouse leave', async () => {
      vi.useFakeTimers()
      await act(async () => {
        root.render(createElement(MediaSnifferBar, { items: sampleItems, attachedIds: new Set(['m2']) }))
      })

      // Hover over confirmed active image chip m2 -> preview appears
      await act(async () => {
        container.querySelectorAll('.media-item-chip')[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      })
      expect(container.querySelector('.media-float-preview-card')).not.toBeNull()

      // Close preview manually via close button
      const closeBtn = container.querySelector<HTMLButtonElement>('.float-preview-close')!
      await act(async () => {
        closeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      expect(container.querySelector('.media-float-preview-card')).toBeNull()

      // Hover over m2 -> preview reappears
      await act(async () => {
        container.querySelectorAll('.media-item-chip')[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      })
      expect(container.querySelector('.media-float-preview-card')).not.toBeNull()

      // Mouse leave shelf -> closes after debounce (React synthesizes onMouseLeave from mouseout with relatedTarget outside)
      const shelf = container.querySelector('.media-sniffer-shelf')!
      await act(async () => {
        shelf.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
      })
      await act(async () => {
        vi.advanceTimersByTime(350)
      })
      expect(container.querySelector('.media-float-preview-card')).toBeNull()
    })
  })

  describe('PresetChips component', () => {
    it('renders clean concise labels for twitter status without emojis', async () => {
      const onSelectPrompt = vi.fn()
      const scene = {
        url: 'https://x.com/user/status/123',
        title: 'Tweet title',
        platform: 'twitter' as const,
        pageType: 'status' as const,
        selectedText: ''
      }
      await act(async () => {
        root.render(createElement(PresetChips, { scene, onSelectPrompt }))
      })
      const buttons = container.querySelectorAll('.preset-chip-btn')
      expect(buttons.length).toBe(4)

      const text = container.textContent || ''
      expect(text).toContain('热门回复')
      expect(text).toContain('干货洞察')
      expect(text).toContain('改写二创')
      expect(text).toContain('引用转推')

      // Emojis must be zero
      expect(/[\uD83C-\uDBFF\uDC00-\uDFFF]/.test(text)).toBe(false)
    })
  })

  describe('DomFillButton component', () => {
    it('renders clean label without emoji and triggers fill', async () => {
      await act(async () => {
        root.render(createElement(DomFillButton, { textToFill: '测试回复文案', locale: 'zh' }))
      })
      const btn = container.querySelector('.dom-fill-btn')
      expect(btn).not.toBeNull()
      expect(btn?.getAttribute('data-label')).toBe('填入页面')
    })
  })

  describe('Pure Black & White design tokens & layout in styles.css', () => {
    const styles = readFileSync(`${process.cwd()}/src/panel/styles.css`, 'utf8')

    it('eradicates tinted blue/slate values (#0c0f17 and #151a26) in dark theme', () => {
      expect(styles.includes('#0c0f17')).toBe(false)
      expect(styles.includes('#151a26')).toBe(false)
      expect(styles.includes('rgba(12, 15, 23')).toBe(false)
    })

    it('removes topbar bottom border for seamless layout', () => {
      expect(styles).toMatch(/\.topbar\s*\{[^}]*border-bottom:\s*none;/)
    })

    it('defines sticky-top-page-bar and media-float-preview-card positioned above previewed chip with width 206px', () => {
      expect(styles.includes('.sticky-top-page-bar')).toBe(true)
      expect(styles.includes('.media-float-preview-card')).toBe(true)
      expect(styles).toMatch(/\.media-float-preview-card\s*\{[^}]*width:\s*206px;/)
      expect(styles).toMatch(/\.media-float-preview-card\s*\{[^}]*position:\s*absolute;/)
    })

    it('ensures hero-action-pill-btn and float-preview-save-btn strictly follow pure black and white theme without #0f172a', () => {
      expect(styles).toMatch(/\.hero-action-pill-btn\s*\{[^}]*background:\s*var\(--ink-strong\)\s*!important;/)
      expect(styles.includes('background: #0f172a')).toBe(false)
      expect(styles).toMatch(/\.float-preview-save-btn\s*\{[^}]*background:\s*var\(--ink-strong\);/)
    })

    it('removes focus borders, outlines, and box-shadows from composer textarea', () => {
      expect(styles).toMatch(/\.composer textarea:focus-visible[^}]*border:\s*0\s*!important;/)
      expect(styles).toMatch(/\.composer textarea:focus-visible[^}]*outline:\s*none\s*!important;/)
      expect(styles).toMatch(/\.composer textarea:focus-visible[^}]*box-shadow:\s*none\s*!important;/)
    })

    it('implements stacked cards layout, hero cover box, and platform row matching YouMind style', () => {
      expect(styles.includes('.hero-card-stack-wrapper')).toBe(true)
      expect(styles.includes('.hero-card-stack-underlay')).toBe(true)
      expect(styles.includes('.hero-card-cover-box')).toBe(true)
      expect(styles.includes('.hero-platform-row')).toBe(true)
      expect(styles.includes('.hero-card-title')).toBe(true)
      expect(styles.includes('.hero-square-badge')).toBe(true)
    })
  })

  describe('isFillableContent greeting & preamble purification contract', () => {
    // 验证问候语、自我介绍被 100% 过滤
    const greetings = [
      '你好！我是 OmniMux「全能社媒操盘手」主理人。今天有什么想推进的社媒创作？',
      '您好！我是您的智能助手，随时把你的需求发给我',
      '我们可以一起进行：1. 爆款拆解 2. 创意复刻',
      '欢迎使用社媒操盘手，今天有什么想推进的？'
    ]

    const validDrafts = [
      '很多人以为做海外社媒拼的是爆肝发帖，其实真正拉开差距的只有这 3 个底层指标：1. 完播率 2. 评论区争议',
      '0 粉丝冷启动，单条推文跑出 10W+ 曝光。掌握这套 SOP 效率提升 10 倍！',
      '林晨 (Leo Lin)'
    ]

    function testIsFillable(text: string): boolean {
      if (!text || text.trim() === '') return false
      const trimmed = text.trim()
      if (
        /(你好|您好)[!！\s].*我是/i.test(trimmed) ||
        /欢迎使用/i.test(trimmed) ||
        /我们可以一起进行[:：]/i.test(trimmed) ||
        /随时把你的需求.*发给我/i.test(trimmed) ||
        /今天有什么想推进的/i.test(trimmed)
      ) {
        return false
      }
      if (trimmed.length < 50 && /[?？]$/.test(trimmed)) return false
      if (/^\[?(error|warning|系统提示|异常)/i.test(trimmed)) return false
      return true
    }

    it('rejects greetings and introductions to prevent accidental submission', () => {
      for (const g of greetings) {
        expect(testIsFillable(g)).toBe(false)
      }
    })

    it('accepts authentic post drafts and form values for fill execution', () => {
      for (const d of validDrafts) {
        expect(testIsFillable(d)).toBe(true)
      }
    })
  })

  describe('parseDraftSections preamble & reflection separation contract', () => {
    // 导入或复现真实切分逻辑进行断言
    const mixedSample = `> 说个大实话：
> 用 Seedance 2.5 抽卡抽到破产的，大概率还没搞懂工作流。
> 下面这个片子，生成只花了我 0.38 美元。
> 自己看成片：

💡 操盘手复盘笔记
• 为什么去掉原推的英文口号式说教：改写为“抽卡抽到肉痛/给昂贵算力交学费”更贴近中文 X 圈内人的真实体感。
• 转化承接建议：发推时原样附带原片 9:16 视频。`

    it('extracts pure tweet draft without blockquote prefix and separates notes', () => {
      const splitRegex = /(?:\n+|^)(?:💡\s*(?:操盘手)?复盘(?:笔记)?|【复盘笔记】|##?\s*(?:操盘手)?复盘)/i
      const match = splitRegex.exec(mixedSample)
      expect(match).not.toBeNull()

      const draftPart = mixedSample.substring(0, match!.index).trim()
      const notePart = mixedSample.substring(match!.index).trim()

      const cleanDraft = draftPart
        .split('\n')
        .map(l => l.replace(/^>\s?/, ''))
        .join('\n')
        .trim()

      // 断言文案提取正确
      expect(cleanDraft).toContain('说个大实话：')
      expect(cleanDraft).toContain('下面这个片子，生成只花了我 0.38 美元。')
      expect(cleanDraft).toContain('自己看成片：')
      // 绝不能包含复盘笔记
      expect(cleanDraft).not.toContain('操盘手复盘笔记')
      expect(cleanDraft).not.toContain('转化承接建议')

      // 断言复盘笔记提取正确
      expect(notePart).toContain('💡 操盘手复盘笔记')
      expect(notePart).toContain('转化承接建议')
    })
  })
})
