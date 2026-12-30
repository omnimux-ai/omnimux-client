import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives') {
      return { url: 'data:text/javascript,export const Tooltip = ({children}) => children; export const IconLoadingOutline16 = () => null; export const IconLoadingOutlineRegular = () => null;', shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const { ChecklistActionCardBody } = await import('../../lib/action-card.js')

describe('ChecklistActionCardBody', () => {
  it('renders selectable, locked, error, and action controls without native raw button violations or middots', () => {
    const html = renderToStaticMarkup(
      createElement(ChecklistActionCardBody, {
        summary: createElement('strong', null, '批量入库确认'),
        headerMeta: createElement('span', null, '共 2 项'),
        selectionCountLabel: '已选 1 / 1 项',
        selectAllLabel: '全选',
        clearAllLabel: '取消全选',
        items: [
          {
            id: 'a',
            title: '防晒霜',
            subtitle: '卖点已提取',
            checked: true,
            detail: createElement('input', { defaultValue: '防晒霜', 'aria-label': '商品名称' }),
          },
          {
            id: 'b',
            title: 'X 平台',
            subtitle: '尚未连接',
            locked: true,
            error: '授权已失效',
            extra: createElement('span', null, '连接账号'),
          },
        ],
        onToggle: () => {},
        onToggleAll: () => {},
        dismissLabel: '暂不处理',
        onDismiss: () => {},
        secondaryAction: { label: '重新检测', onClick: () => {} },
        primaryLabel: '确认执行',
        onPrimary: () => {},
      }),
    )

    assert.match(html, /role="checkbox"/)
    assert.match(html, /aria-checked="true"/)
    assert.match(html, /aria-disabled="true"/)
    assert.match(html, /data-checklist-stop-toggle="true"/)
    assert.match(html, /授权已失效/)
    assert.match(html, /暂不处理/)
    assert.match(html, /重新检测/)
    assert.match(html, /确认执行/)
    assert.equal(html.includes('\u00b7'), false)
  })

  it('renders receipt banner and hides checklist controls when settled', () => {
    const html = renderToStaticMarkup(
      createElement(ChecklistActionCardBody, {
        summary: createElement('strong', null, '已入库'),
        statusMessage: '已成功入库 2 项',
        statusTone: 'success',
        receiptContent: createElement('ul', null, createElement('li', null, '@产品/防晒霜')),
        errorMessage: '部分项跳过',
        items: [{ id: 'a', title: '防晒霜', checked: true }],
        settled: true,
        primaryLabel: '不应该出现',
        onPrimary: () => {},
      }),
    )

    assert.match(html, /role="status"/)
    assert.match(html, /role="alert"/)
    assert.match(html, /@产品\/防晒霜/)
    assert.equal(html.includes('不应该出现'), false)
    assert.equal(html.includes('role="checkbox"'), false)
    assert.equal(html.includes('\u00b7'), false)
  })

  it('renders square and circular thumbnail slots without middots', () => {
    const html = renderToStaticMarkup(
      createElement(ChecklistActionCardBody, {
        summary: createElement('strong', null, '带缩略图列表'),
        items: [
          {
            id: 'prod-1',
            title: '冰感防晒霜',
            checked: true,
            thumbnailShape: 'square',
            thumbnail: createElement('img', { src: 'https://cdn.example.com/sunscreen.jpg', alt: '' }),
          },
          {
            id: 'acc-1',
            title: 'TikTok 主号',
            checked: false,
            thumbnailShape: 'circle',
            thumbnail: createElement('span', null, 'TT'),
          },
        ],
        onToggle: () => {},
      }),
    )

    assert.match(html, /data-checklist-thumb="square"/)
    assert.match(html, /data-checklist-thumb="circle"/)
    assert.match(html, /https:\/\/cdn\.example\.com\/sunscreen\.jpg/)
    assert.equal(html.includes('\u00b7'), false)
  })
})
