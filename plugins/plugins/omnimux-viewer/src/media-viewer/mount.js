// 媒体查看器 Tab 挂载：hub 拆分 Issue 2938；跨束共享状态走 @omnimux/client-shared，
// Tab 与画布实现归属本插件，工作台/会话协同走 window.__omnimuxWorkbench 与 host seam。
import { MediaViewerTab, MEDIA_VIEWER_TAB_ID } from './MediaViewerTab.jsx'
import { mountMediaViewerTabWith } from './mount-registration.js'

/**
 * @param {{ inject?: Function, get?: Function, effect?: Function, locale?: { bind?: Function } }} ctx
 */
export function mountMediaViewerTab(ctx) {
  return mountMediaViewerTabWith(ctx, {
    tabId: MEDIA_VIEWER_TAB_ID,
    MediaViewerComponent: MediaViewerTab,
  })
}
