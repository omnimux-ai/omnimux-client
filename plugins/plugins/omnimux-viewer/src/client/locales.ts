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
  | 'mediaViewer.view.canvas' | 'mediaViewer.view.highlights' | 'mediaViewer.view.inspiration'
  | 'mediaViewer.filter.all' | 'mediaViewer.filter.image' | 'mediaViewer.filter.video'
  | 'mediaViewer.promptLibrary.search' | 'mediaViewer.promptLibrary.style'
  | 'mediaViewer.promptLibrary.subject' | 'mediaViewer.promptLibrary.reset'
  | 'mediaViewer.promptLibrary.quickFill' | 'mediaViewer.promptLibrary.usePrompt'
  | 'mediaViewer.promptLibrary.copyPrompt' | 'mediaViewer.promptLibrary.copied'
  | 'mediaViewer.promptLibrary.openSource' | 'mediaViewer.promptLibrary.promptLabel'
  | 'mediaViewer.promptLibrary.loadMore' | 'mediaViewer.promptLibrary.loading'
  | 'mediaViewer.promptLibrary.loadFailed' | 'mediaViewer.promptLibrary.loadFailedDesc'
  | 'mediaViewer.promptLibrary.retry' | 'mediaViewer.promptLibrary.empty'
  | 'mediaViewer.promptLibrary.emptyDesc' | 'mediaViewer.promptLibrary.browse'
  | 'mediaViewer.promptLibrary.prev' | 'mediaViewer.promptLibrary.next'
  | 'mediaViewer.promptLibrary.previewLabel'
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
  | 'sidebar.title.video' | 'sidebar.title.audio' | 'sidebar.title.image'
  | 'sidebar.title.opendoc' | 'sidebar.title.archive' | 'sidebar.title.sqlite'
  | 'sidebar.title.font' | 'sidebar.title.editor'
  | 'sidebar.loading' | 'sidebar.loadFailed' | 'sidebar.truncated'
  | 'sidebar.decoderUnavailable' | 'sidebar.converterUnavailable' | 'sidebar.remoteUnsupported'
  | 'sidebar.videoCodecError' | 'sidebar.audioCodecError' | 'sidebar.audioLoop'
  | 'sidebar.zoomFit' | 'sidebar.convertedPng' | 'sidebar.rtfTextFallback'
  | 'sidebar.sendToClip' | 'sidebar.search' | 'sidebar.prevPage' | 'sidebar.nextPage'
  | 'sidebar.colPath' | 'sidebar.colSize' | 'sidebar.colStatus' | 'sidebar.colName' | 'sidebar.colType'
  | 'sidebar.archiveReadOnly' | 'sidebar.archiveItems' | 'sidebar.archiveUnsafeWarning'
  | 'sidebar.archiveFilterPlaceholder' | 'sidebar.archivePathTraversal'
  | 'sidebar.archiveEncrypted' | 'sidebar.archiveSafe' | 'sidebar.archiveUnavailable'
  | 'sidebar.sqliteData' | 'sidebar.sqliteSchema' | 'sidebar.sqliteEmpty'
  | 'sidebar.sqliteInvalid' | 'sidebar.sqliteSearchPlaceholder' | 'sidebar.sqlitePageInfo'
  | 'sidebar.fontSamplePlaceholder'
  | 'sidebar.editorTitle' | 'sidebar.editorOpen' | 'sidebar.editorSave' | 'sidebar.editorSaving'
  | 'sidebar.editorSaved' | 'sidebar.editorSaveFailed' | 'sidebar.editorRevert'
  | 'sidebar.editorDirty' | 'sidebar.editorReadOnly' | 'sidebar.editorConflict'
  | 'sidebar.editorLoadLatest' | 'sidebar.editorOverwrite'
  | 'sidebar.editorModeEdit' | 'sidebar.editorModeSplit' | 'sidebar.editorModePreview'
  | 'sidebar.jsonValid' | 'sidebar.jsonInvalid'
  | 'sidebar.csvGrid' | 'sidebar.csvSource' | 'sidebar.csvAddRow' | 'sidebar.csvAddCol' | 'sidebar.csvDeleteRow'
  | 'sidebar.unpreviewable.label' | 'sidebar.unpreviewable.executable'
  | 'sidebar.unpreviewable.diskImage' | 'sidebar.unpreviewable.design'
  | 'sidebar.unpreviewable.iwork' | 'sidebar.unpreviewable.fontLegacy'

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
  'mediaViewer.view.inspiration': '灵感',
  'mediaViewer.filter.all': '全部',
  'mediaViewer.filter.image': '图片',
  'mediaViewer.filter.video': '视频',
  'mediaViewer.promptLibrary.search': '搜索提示词',
  'mediaViewer.promptLibrary.style': '风格',
  'mediaViewer.promptLibrary.subject': '题材',
  'mediaViewer.promptLibrary.reset': '重置',
  'mediaViewer.promptLibrary.quickFill': '填入输入框',
  'mediaViewer.promptLibrary.usePrompt': '使用此提示词',
  'mediaViewer.promptLibrary.copyPrompt': '复制提示词',
  'mediaViewer.promptLibrary.copied': '已复制',
  'mediaViewer.promptLibrary.openSource': '查看原帖',
  'mediaViewer.promptLibrary.promptLabel': '提示词',
  'mediaViewer.promptLibrary.loadMore': '加载更多',
  'mediaViewer.promptLibrary.loading': '正在加载提示词库',
  'mediaViewer.promptLibrary.loadFailed': '云端提示词库加载失败',
  'mediaViewer.promptLibrary.loadFailedDesc': '暂时无法连接云端目录，你仍可在下方输入框直接输入描述提交任务',
  'mediaViewer.promptLibrary.retry': '重试',
  'mediaViewer.promptLibrary.empty': '暂无匹配的提示词',
  'mediaViewer.promptLibrary.emptyDesc': '当前筛选条件下没有结果，可以调整条件或重置查看全部内容',
  'mediaViewer.promptLibrary.browse': '浏览提示词库',
  'mediaViewer.promptLibrary.prev': '上一条',
  'mediaViewer.promptLibrary.next': '下一条',
  'mediaViewer.promptLibrary.previewLabel': '提示词预览',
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
  'sidebar.title.video': '视频预览',
  'sidebar.title.audio': '音频预览',
  'sidebar.title.image': '图像预览',
  'sidebar.title.opendoc': '文档预览',
  'sidebar.title.archive': '压缩包目录',
  'sidebar.title.sqlite': '数据库浏览',
  'sidebar.title.font': '字体样例',
  'sidebar.title.editor': '编辑',
  'sidebar.loading': '正在加载内容',
  'sidebar.loadFailed': '无法加载该文件预览',
  'sidebar.truncated': '内容已按上限截断',
  'sidebar.decoderUnavailable': '当前系统缺少该图片格式的解码器，请点击打开使用外部应用查看',
  'sidebar.converterUnavailable': '当前环境缺少 LibreOffice 转换组件，请点击打开使用外部应用查看',
  'sidebar.remoteUnsupported': '暂不支持在右侧直接预览或编辑远程主机文件',
  'sidebar.videoCodecError': '当前浏览器内核不支持此视频编码，请点击右上角打开使用系统播放器查看',
  'sidebar.audioCodecError': '当前浏览器内核不支持此音频编码，请点击右上角打开使用系统播放器查看',
  'sidebar.audioLoop': '循环播放',
  'sidebar.zoomFit': '适应',
  'sidebar.convertedPng': '已转换预览',
  'sidebar.rtfTextFallback': '纯文本提取视图',
  'sidebar.sendToClip': '发送到剪辑',
  'sidebar.search': '搜索',
  'sidebar.prevPage': '上一页',
  'sidebar.nextPage': '下一页',
  'sidebar.colPath': '路径',
  'sidebar.colSize': '大小',
  'sidebar.colStatus': '状态',
  'sidebar.colName': '列名',
  'sidebar.colType': '类型',
  'sidebar.archiveReadOnly': '只读目录（不解压落盘）',
  'sidebar.archiveItems': '个条目',
  'sidebar.archiveUnsafeWarning': '发现路径穿越风险',
  'sidebar.archiveFilterPlaceholder': '按文件名筛选条目',
  'sidebar.archivePathTraversal': '路径穿越',
  'sidebar.archiveEncrypted': '已加密',
  'sidebar.archiveSafe': '安全',
  'sidebar.archiveUnavailable': '当前系统缺少该压缩格式的只读检视工具',
  'sidebar.sqliteData': '数据',
  'sidebar.sqliteSchema': '结构',
  'sidebar.sqliteEmpty': '该数据库暂无表或视图',
  'sidebar.sqliteInvalid': '该文件不是有效的 SQLite 3 数据库',
  'sidebar.sqliteSearchPlaceholder': '在当前表中搜索关键词',
  'sidebar.sqlitePageInfo': '显示第',
  'sidebar.fontSamplePlaceholder': '输入自定义排版样例文字',
  'sidebar.editorTitle': '文件编辑',
  'sidebar.editorOpen': '编辑',
  'sidebar.editorSave': '保存',
  'sidebar.editorSaving': '保存中',
  'sidebar.editorSaved': '已保存',
  'sidebar.editorSaveFailed': '保存失败',
  'sidebar.editorRevert': '还原',
  'sidebar.editorDirty': '有未保存更改',
  'sidebar.editorReadOnly': '该文件位于工作区根目录外，当前为只读模式',
  'sidebar.editorConflict': '文件已在外部更新，直接保存会覆盖最新内容',
  'sidebar.editorLoadLatest': '加载最新',
  'sidebar.editorOverwrite': '强制覆盖保存',
  'sidebar.editorModeEdit': '编辑',
  'sidebar.editorModeSplit': '分栏',
  'sidebar.editorModePreview': '预览',
  'sidebar.jsonValid': 'JSON 有效',
  'sidebar.jsonInvalid': 'JSON 语法错误',
  'sidebar.csvGrid': '表格',
  'sidebar.csvSource': '源码',
  'sidebar.csvAddRow': '新增行',
  'sidebar.csvAddCol': '新增列',
  'sidebar.csvDeleteRow': '删除',
  'sidebar.unpreviewable.label': '格式说明',
  'sidebar.unpreviewable.executable': '可执行程序或编译产物不支持应用内预览',
  'sidebar.unpreviewable.diskImage': '磁盘镜像文件不支持应用内预览，请使用系统工具打开',
  'sidebar.unpreviewable.design': '专有设计稿文件不支持直接预览，请使用对应设计软件打开',
  'sidebar.unpreviewable.iwork': '苹果办公文档格式暂不支持内嵌预览，请使用对应应用打开',
  'sidebar.unpreviewable.fontLegacy': '该旧版字体格式不支持浏览器直接渲染',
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
  'mediaViewer.view.inspiration': 'Prompts',
  'mediaViewer.filter.all': 'All',
  'mediaViewer.filter.image': 'Images',
  'mediaViewer.filter.video': 'Videos',
  'mediaViewer.promptLibrary.search': 'Search prompts',
  'mediaViewer.promptLibrary.style': 'Style',
  'mediaViewer.promptLibrary.subject': 'Subject',
  'mediaViewer.promptLibrary.reset': 'Reset',
  'mediaViewer.promptLibrary.quickFill': 'Use prompt',
  'mediaViewer.promptLibrary.usePrompt': 'Use this prompt',
  'mediaViewer.promptLibrary.copyPrompt': 'Copy prompt',
  'mediaViewer.promptLibrary.copied': 'Copied',
  'mediaViewer.promptLibrary.openSource': 'Original post',
  'mediaViewer.promptLibrary.promptLabel': 'Prompt',
  'mediaViewer.promptLibrary.loadMore': 'Load more',
  'mediaViewer.promptLibrary.loading': 'Loading prompt library',
  'mediaViewer.promptLibrary.loadFailed': 'Unable to load cloud prompt library',
  'mediaViewer.promptLibrary.loadFailedDesc': 'The cloud catalog is unreachable right now. You can still type a prompt below to submit a task.',
  'mediaViewer.promptLibrary.retry': 'Retry',
  'mediaViewer.promptLibrary.empty': 'No matching prompts',
  'mediaViewer.promptLibrary.emptyDesc': 'Try widening your filters or reset to browse everything.',
  'mediaViewer.promptLibrary.browse': 'Browse prompts',
  'mediaViewer.promptLibrary.prev': 'Previous',
  'mediaViewer.promptLibrary.next': 'Next',
  'mediaViewer.promptLibrary.previewLabel': 'Prompt preview',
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
  'sidebar.title.video': 'Video preview',
  'sidebar.title.audio': 'Audio preview',
  'sidebar.title.image': 'Image preview',
  'sidebar.title.opendoc': 'Document preview',
  'sidebar.title.archive': 'Archive contents',
  'sidebar.title.sqlite': 'SQLite browser',
  'sidebar.title.font': 'Font specimen',
  'sidebar.title.editor': 'Edit',
  'sidebar.loading': 'Loading content',
  'sidebar.loadFailed': 'Unable to load preview',
  'sidebar.truncated': 'Output truncated at limit',
  'sidebar.decoderUnavailable': 'No local decoder is available for this image format. Open it in an external app.',
  'sidebar.converterUnavailable': 'LibreOffice converter is unavailable. Open this file in an external app.',
  'sidebar.remoteUnsupported': 'Remote host preview and editing are not supported here.',
  'sidebar.videoCodecError': 'This browser engine cannot decode the video codec. Open it with a system player.',
  'sidebar.audioCodecError': 'This browser engine cannot decode the audio codec. Open it with a system player.',
  'sidebar.audioLoop': 'Loop',
  'sidebar.zoomFit': 'Fit',
  'sidebar.convertedPng': 'Converted preview',
  'sidebar.rtfTextFallback': 'Extracted text view',
  'sidebar.sendToClip': 'Send to Clip',
  'sidebar.search': 'Search',
  'sidebar.prevPage': 'Previous',
  'sidebar.nextPage': 'Next',
  'sidebar.colPath': 'Path',
  'sidebar.colSize': 'Size',
  'sidebar.colStatus': 'Status',
  'sidebar.colName': 'Column',
  'sidebar.colType': 'Type',
  'sidebar.archiveReadOnly': 'Read-only listing (never extracts)',
  'sidebar.archiveItems': 'entries',
  'sidebar.archiveUnsafeWarning': 'Unsafe traversal entries detected',
  'sidebar.archiveFilterPlaceholder': 'Filter entries by filename',
  'sidebar.archivePathTraversal': 'Traversal',
  'sidebar.archiveEncrypted': 'Encrypted',
  'sidebar.archiveSafe': 'Safe',
  'sidebar.archiveUnavailable': 'No list-only inspector is available for this archive format.',
  'sidebar.sqliteData': 'Data',
  'sidebar.sqliteSchema': 'Schema',
  'sidebar.sqliteEmpty': 'No tables or views in this database',
  'sidebar.sqliteInvalid': 'This file is not a valid SQLite 3 database.',
  'sidebar.sqliteSearchPlaceholder': 'Search current table',
  'sidebar.sqlitePageInfo': 'Rows',
  'sidebar.fontSamplePlaceholder': 'Type custom specimen text',
  'sidebar.editorTitle': 'File editor',
  'sidebar.editorOpen': 'Edit',
  'sidebar.editorSave': 'Save',
  'sidebar.editorSaving': 'Saving',
  'sidebar.editorSaved': 'Saved',
  'sidebar.editorSaveFailed': 'Save failed',
  'sidebar.editorRevert': 'Revert',
  'sidebar.editorDirty': 'Unsaved changes',
  'sidebar.editorReadOnly': 'This file is outside the workspace root and is read-only.',
  'sidebar.editorConflict': 'File changed externally. Saving now would overwrite newer changes.',
  'sidebar.editorLoadLatest': 'Load latest',
  'sidebar.editorOverwrite': 'Overwrite anyway',
  'sidebar.editorModeEdit': 'Edit',
  'sidebar.editorModeSplit': 'Split',
  'sidebar.editorModePreview': 'Preview',
  'sidebar.jsonValid': 'Valid JSON',
  'sidebar.jsonInvalid': 'Invalid JSON',
  'sidebar.csvGrid': 'Table',
  'sidebar.csvSource': 'Source',
  'sidebar.csvAddRow': 'Add row',
  'sidebar.csvAddCol': 'Add column',
  'sidebar.csvDeleteRow': 'Delete',
  'sidebar.unpreviewable.label': 'Format note',
  'sidebar.unpreviewable.executable': 'Executable or compiled binary files cannot be previewed inline.',
  'sidebar.unpreviewable.diskImage': 'Disk image files cannot be previewed inline. Open with a system utility.',
  'sidebar.unpreviewable.design': 'Proprietary design files require their native editor.',
  'sidebar.unpreviewable.iwork': 'Apple iWork documents are not supported inline. Open with the native app.',
  'sidebar.unpreviewable.fontLegacy': 'Legacy font format is not supported by the browser renderer.',
}
