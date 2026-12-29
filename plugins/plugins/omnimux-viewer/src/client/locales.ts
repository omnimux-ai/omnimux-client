/**
 * Card copy. Two dictionaries with identical key sets — the locale service
 * fails a namespace whose dictionaries disagree, so a key added here has to be
 * added to both.
 */

/** Dictionary key domain of this plugin's namespace. */
export type ViewerKey =
  | 'title.image' | 'title.video' | 'title.audio' | 'title.pdf' | 'title.document' | 'title.html' | 'title.file'
  | 'title.readImage'
  | 'state.running' | 'state.loading' | 'state.loadFailed' | 'state.retry'
  | 'state.unavailable' | 'state.unsupported'
  | 'badge.inContext' | 'badge.screenOnly'
  | 'action.open' | 'action.openNew' | 'action.close' | 'action.expand' | 'action.collapse'
  | 'media.noVideo' | 'media.noAudio'
  | 'mediaViewer.tabTitle'
  | 'mediaViewer.history.title' | 'mediaViewer.history.empty' | 'mediaViewer.history.toggle'
  | 'mediaViewer.history.close' | 'mediaViewer.history.reusePrompt' | 'mediaViewer.history.download'
  | 'mediaViewer.history.noPrompt' | 'mediaViewer.history.failed' | 'mediaViewer.history.generating'
  | 'mediaViewer.history.partialFailed'
  | 'mediaViewer.kind.image' | 'mediaViewer.kind.video'
  | 'mediaViewer.cost.estimated' | 'mediaViewer.cost.unit' | 'mediaViewer.cost.hint'
  | 'mediaViewer.view.canvas' | 'mediaViewer.view.highlights'
  | 'mediaViewer.filter.all' | 'mediaViewer.filter.image' | 'mediaViewer.filter.video'
  | 'mediaViewer.lineage.toggle' | 'mediaViewer.lineage.title'
  | 'mediaViewer.lineage.prompt' | 'mediaViewer.lineage.noPrompt'
  | 'mediaViewer.lineage.params' | 'mediaViewer.lineage.references' | 'mediaViewer.lineage.noReferences'
  | 'mediaViewer.lineage.noGenerationInfo'
  | 'mediaViewer.lineage.copyPrompt' | 'mediaViewer.lineage.copied'
  | 'mediaViewer.lineage.reusePrompt' | 'mediaViewer.lineage.viewInChat'
  | 'mediaViewer.lineage.viewInChatUnavailable' | 'mediaViewer.lineage.viewInChatNotFound'
  | 'mediaViewer.previewUnavailable' | 'mediaViewer.action.openCanvas'
  | 'mediaViewer.meta.name' | 'mediaViewer.meta.source'
  | 'mediaViewer.meta.sourceChat' | 'mediaViewer.meta.sourceLocal'
  | 'mediaViewer.meta.type' | 'mediaViewer.meta.dimensions' | 'mediaViewer.meta.turn'
  | 'mediaViewer.share.export' | 'mediaViewer.share.empty'
  | 'mediaViewer.fullscreen.dialog' | 'mediaViewer.fullscreen.enter'
  | 'mediaViewer.fullscreen.fitWindow' | 'mediaViewer.fullscreen.zoom'
  | 'mediaViewer.fullscreen.openOriginal' | 'mediaViewer.fullscreen.download'
  | 'mediaViewer.fullscreen.openInTab' | 'mediaViewer.fullscreen.versions'
  | 'mediaViewer.fullscreen.reload' | 'mediaViewer.fullscreen.toolbar'
  | 'mediaViewer.fullscreen.annotate' | 'mediaViewer.fullscreen.addComment'
  | 'mediaViewer.fullscreen.commentPlaceholder' | 'mediaViewer.fullscreen.commitComment'
  | 'mediaViewer.fullscreen.clearComments' | 'mediaViewer.fullscreen.brush'
  | 'mediaViewer.fullscreen.rect' | 'mediaViewer.fullscreen.undo'
  | 'mediaViewer.fullscreen.clear' | 'mediaViewer.fullscreen.resetView'
  | 'mediaViewer.fullscreen.sendToChat' | 'mediaViewer.fullscreen.videoDialog'
  | 'mediaViewer.fullscreen.videoToolbar' | 'mediaViewer.fullscreen.downloadVideo'
  | 'mediaViewer.fullscreen.annotateVideo'

/** Simplified Chinese copy. */
export const zh: Record<ViewerKey, string> = {
  'title.image': '图片',
  'title.video': '视频',
  'title.audio': '音频',
  'title.pdf': 'PDF',
  'title.document': '文档',
  'title.html': '网页',
  'title.file': '文件',
  'title.readImage': '读入图片',
  'state.running': '读取中',
  'state.loading': '加载中',
  'state.loadFailed': '加载失败，点击重试',
  'state.retry': '重试',
  'state.unavailable': '当前工作区不支持本地路径预览',
  'state.unsupported': '没有可用的预览内容',
  'badge.inContext': '模型可见',
  'badge.screenOnly': '仅本地预览',
  'action.open': '查看原图',
  'action.openNew': '在新标签打开',
  'action.close': '关闭',
  'action.expand': '展开',
  'action.collapse': '收起',
  'media.noVideo': '当前浏览器无法播放该视频格式',
  'media.noAudio': '当前浏览器无法播放该音频格式',
  'mediaViewer.tabTitle': '图像生成',
  'mediaViewer.history.title': '历史',
  'mediaViewer.history.empty': '暂无历史',
  'mediaViewer.history.toggle': '历史',
  'mediaViewer.history.close': '关闭',
  'mediaViewer.history.reusePrompt': '复用提示词',
  'mediaViewer.history.download': '下载',
  'mediaViewer.history.noPrompt': '无提示词',
  'mediaViewer.history.failed': '生成失败',
  'mediaViewer.history.generating': '生成中',
  'mediaViewer.history.partialFailed': '部分失败',
  'mediaViewer.kind.image': '图片',
  'mediaViewer.kind.video': '视频',
  'mediaViewer.cost.estimated': '预估消耗',
  'mediaViewer.cost.unit': '积分',
  'mediaViewer.cost.hint': '仅供参考，实际消耗以结算为准',
  'mediaViewer.view.canvas': '画布',
  'mediaViewer.view.highlights': '画廊',
  'mediaViewer.filter.all': '全部',
  'mediaViewer.filter.image': '图片',
  'mediaViewer.filter.video': '视频',
  'mediaViewer.lineage.toggle': '素材详情',
  'mediaViewer.lineage.title': '素材详情',
  'mediaViewer.lineage.prompt': '提示词',
  'mediaViewer.lineage.noPrompt': '未记录生成提示词',
  'mediaViewer.lineage.params': '生成参数',
  'mediaViewer.lineage.references': '输入参考',
  'mediaViewer.lineage.noReferences': '无输入参考',
  'mediaViewer.lineage.noGenerationInfo': '未记录生成提示词与参数',
  'mediaViewer.lineage.copyPrompt': '复制提示词',
  'mediaViewer.lineage.copied': '已复制',
  'mediaViewer.lineage.reusePrompt': '复用提示词',
  'mediaViewer.lineage.viewInChat': '定位到对话',
  'mediaViewer.lineage.viewInChatUnavailable': '无关联对话轮次',
  'mediaViewer.lineage.viewInChatNotFound': '未在当前对话视图中找到对应消息',
  'mediaViewer.previewUnavailable': '预览不可用',
  'mediaViewer.action.openCanvas': '在画布查看',
  'mediaViewer.meta.name': '名称',
  'mediaViewer.meta.source': '来源',
  'mediaViewer.meta.sourceChat': '对话产物',
  'mediaViewer.meta.sourceLocal': '本地素材',
  'mediaViewer.meta.type': '类型',
  'mediaViewer.meta.dimensions': '尺寸',
  'mediaViewer.meta.turn': '轮次',
  'mediaViewer.share.export': '导出分享页',
  'mediaViewer.share.empty': '当前会话暂无素材',
  'mediaViewer.fullscreen.dialog': '全屏图片预览',
  'mediaViewer.fullscreen.enter': '全屏预览',
  'mediaViewer.fullscreen.fitWindow': '适应窗口',
  'mediaViewer.fullscreen.zoom': '缩放比例',
  'mediaViewer.fullscreen.openOriginal': '打开',
  'mediaViewer.fullscreen.download': '下载原图',
  'mediaViewer.fullscreen.openInTab': '在图像生成面板打开',
  'mediaViewer.fullscreen.versions': '版本与图集',
  'mediaViewer.fullscreen.reload': '重新加载',
  'mediaViewer.fullscreen.toolbar': '图片编辑工具',
  'mediaViewer.fullscreen.annotate': '标注',
  'mediaViewer.fullscreen.addComment': '添加评论',
  'mediaViewer.fullscreen.commentPlaceholder': '添加评论',
  'mediaViewer.fullscreen.commitComment': '保存评论',
  'mediaViewer.fullscreen.clearComments': '清空评论',
  'mediaViewer.fullscreen.brush': '画笔',
  'mediaViewer.fullscreen.rect': '框选',
  'mediaViewer.fullscreen.undo': '撤销',
  'mediaViewer.fullscreen.clear': '清空',
  'mediaViewer.fullscreen.resetView': '还原视角',
  'mediaViewer.fullscreen.sendToChat': '回传到对话',
  'mediaViewer.fullscreen.videoDialog': '全屏视频批注预览',
  'mediaViewer.fullscreen.videoToolbar': '视频批注工具',
  'mediaViewer.fullscreen.downloadVideo': '下载视频',
  'mediaViewer.fullscreen.annotateVideo': '多帧批注',
}

/** English copy. */
export const en: Record<ViewerKey, string> = {
  'title.image': 'Image',
  'title.video': 'Video',
  'title.audio': 'Audio',
  'title.pdf': 'PDF',
  'title.document': 'Document',
  'title.html': 'Page',
  'title.file': 'File',
  'title.readImage': 'Image read',
  'state.running': 'Reading',
  'state.loading': 'Loading',
  'state.loadFailed': 'Failed to load. Click to retry',
  'state.retry': 'Retry',
  'state.unavailable': 'Local file preview is unavailable in this workspace',
  'state.unsupported': 'Nothing to preview',
  'badge.inContext': 'Visible to model',
  'badge.screenOnly': 'Preview only',
  'action.open': 'View full size',
  'action.openNew': 'Open in a new tab',
  'action.close': 'Close',
  'action.expand': 'Expand',
  'action.collapse': 'Collapse',
  'media.noVideo': 'This browser cannot play that video format',
  'media.noAudio': 'This browser cannot play that audio format',
  'mediaViewer.tabTitle': 'Image Generation',
  'mediaViewer.history.title': 'History',
  'mediaViewer.history.empty': 'No history yet',
  'mediaViewer.history.toggle': 'History',
  'mediaViewer.history.close': 'Close',
  'mediaViewer.history.reusePrompt': 'Reuse prompt',
  'mediaViewer.history.download': 'Download',
  'mediaViewer.history.noPrompt': 'No prompt',
  'mediaViewer.history.failed': 'Generation failed',
  'mediaViewer.history.generating': 'Generating',
  'mediaViewer.history.partialFailed': 'Partially failed',
  'mediaViewer.kind.image': 'Image',
  'mediaViewer.kind.video': 'Video',
  'mediaViewer.cost.estimated': 'Estimated',
  'mediaViewer.cost.unit': 'credits',
  'mediaViewer.cost.hint': 'Estimate only; final charge is settled at billing',
  'mediaViewer.view.canvas': 'Canvas',
  'mediaViewer.view.highlights': 'Highlights',
  'mediaViewer.filter.all': 'All',
  'mediaViewer.filter.image': 'Images',
  'mediaViewer.filter.video': 'Videos',
  'mediaViewer.lineage.toggle': 'Details',
  'mediaViewer.lineage.title': 'Asset Details',
  'mediaViewer.lineage.prompt': 'Prompt',
  'mediaViewer.lineage.noPrompt': 'No prompt recorded',
  'mediaViewer.lineage.params': 'Parameters',
  'mediaViewer.lineage.references': 'Input References',
  'mediaViewer.lineage.noReferences': 'No input references',
  'mediaViewer.lineage.noGenerationInfo': 'No generation prompt or parameters recorded',
  'mediaViewer.lineage.copyPrompt': 'Copy prompt',
  'mediaViewer.lineage.copied': 'Copied',
  'mediaViewer.lineage.reusePrompt': 'Reuse prompt',
  'mediaViewer.lineage.viewInChat': 'View in chat',
  'mediaViewer.lineage.viewInChatUnavailable': 'No linked chat turn',
  'mediaViewer.lineage.viewInChatNotFound': 'Linked message not found in current chat view',
  'mediaViewer.previewUnavailable': 'Preview unavailable',
  'mediaViewer.action.openCanvas': 'Open in canvas',
  'mediaViewer.meta.name': 'Name',
  'mediaViewer.meta.source': 'Source',
  'mediaViewer.meta.sourceChat': 'Chat output',
  'mediaViewer.meta.sourceLocal': 'Local asset',
  'mediaViewer.meta.type': 'Type',
  'mediaViewer.meta.dimensions': 'Dimensions',
  'mediaViewer.meta.turn': 'Turn',
  'mediaViewer.share.export': 'Export share page',
  'mediaViewer.share.empty': 'No media assets in this session yet',
  'mediaViewer.fullscreen.dialog': 'Fullscreen image preview',
  'mediaViewer.fullscreen.enter': 'Fullscreen preview',
  'mediaViewer.fullscreen.fitWindow': 'Fit window',
  'mediaViewer.fullscreen.zoom': 'Zoom level',
  'mediaViewer.fullscreen.openOriginal': 'Open',
  'mediaViewer.fullscreen.download': 'Download image',
  'mediaViewer.fullscreen.openInTab': 'Open in Image Generation',
  'mediaViewer.fullscreen.versions': 'Versions and gallery',
  'mediaViewer.fullscreen.reload': 'Reload',
  'mediaViewer.fullscreen.toolbar': 'Image edit tools',
  'mediaViewer.fullscreen.annotate': 'Annotate',
  'mediaViewer.fullscreen.addComment': 'Add comment',
  'mediaViewer.fullscreen.commentPlaceholder': 'Add a comment',
  'mediaViewer.fullscreen.commitComment': 'Save comment',
  'mediaViewer.fullscreen.clearComments': 'Clear comments',
  'mediaViewer.fullscreen.brush': 'Brush',
  'mediaViewer.fullscreen.rect': 'Box',
  'mediaViewer.fullscreen.undo': 'Undo',
  'mediaViewer.fullscreen.clear': 'Clear',
  'mediaViewer.fullscreen.resetView': 'Reset view',
  'mediaViewer.fullscreen.sendToChat': 'Send to chat',
  'mediaViewer.fullscreen.videoDialog': 'Fullscreen video annotation preview',
  'mediaViewer.fullscreen.videoToolbar': 'Video annotation tools',
  'mediaViewer.fullscreen.downloadVideo': 'Download video',
  'mediaViewer.fullscreen.annotateVideo': 'Annotate frames',
}
