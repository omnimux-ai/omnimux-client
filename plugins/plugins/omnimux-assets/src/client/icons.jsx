/**
 * Inline SVG icon set: 14px linear strokes following `currentColor`, so the
 * icons track the active theme instead of the OS emoji font. Sizes and stroke
 * width follow the sidebar-extra-entries contract (14×14 box).
 */

/**
 * @param {{ size?: number, children: any }} props
 */
function Icon({ size = 14, children }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="omnimux-assets-icon"
    >
      {children}
    </svg>
  )
}

/** @param {{ size?: number }} props */
export function FolderIcon(props) {
  return (
    <Icon {...props}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function FileIcon(props) {
  return (
    <Icon {...props}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
      <path d="M14 3v5h5" />
    </Icon>
  )
}

/** Stacked layers icon for multi-product batch replication. @param {{ size?: number }} props */
export function BatchIcon(props) {
  return (
    <Icon {...props}>
      <path d="m12 3 9 4.5-9 4.5-9-4.5Z" />
      <path d="m3 12 9 4.5 9-4.5" />
      <path d="m3 16.5 9 4.5 9-4.5" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function AlertIcon(props) {
  return (
    <Icon {...props}>
      <path d="M12 4 2.8 20h18.4Z" />
      <path d="M12 10v4" />
      <path d="M12 17.5h.01" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function BotIcon(props) {
  return (
    <Icon {...props}>
      <rect x="5" y="8" width="14" height="11" rx="2" />
      <path d="M12 8V4" />
      <path d="M9 4h6" />
      <path d="M9.5 13h.01" />
      <path d="M14.5 13h.01" />
      <path d="M9 16.5h6" />
    </Icon>
  )
}

/** Folder with a check mark — local artifacts group icon. */
export function FolderCheckIcon(props) {
  return (
    <Icon {...props}>
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
      <path d="m9 13 2 2 4-4" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function PlusIcon(props) {
  return (
    <Icon {...props}>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function DotsIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function CheckIcon(props) {
  return (
    <Icon {...props}>
      <path d="m5 12 5 5 9-10" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function CloseIcon(props) {
  return (
    <Icon {...props}>
      <path d="M6 6l12 12" />
      <path d="M18 6 6 18" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function RefreshIcon(props) {
  return (
    <Icon {...props}>
      <path d="M20 11a8 8 0 0 0-14.9-3" />
      <path d="M4 5v4h4" />
      <path d="M4 13a8 8 0 0 0 14.9 3" />
      <path d="M20 19v-4h-4" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function ImportIcon(props) {
  return (
    <Icon {...props}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function GridIcon(props) {
  return (
    <Icon {...props}>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function ListIcon(props) {
  return (
    <Icon {...props}>
      <line x1="8" y1="6" x2="21" y2="6" />
      <line x1="8" y1="12" x2="21" y2="12" />
      <line x1="8" y1="18" x2="21" y2="18" />
      <line x1="3" y1="6" x2="3.01" y2="6" />
      <line x1="3" y1="12" x2="3.01" y2="12" />
      <line x1="3" y1="18" x2="3.01" y2="18" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function ChevronRightIcon(props) {
  return (
    <Icon {...props}>
      <path d="m9 6 6 6-6 6" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function ChevronLeftIcon(props) {
  return (
    <Icon {...props}>
      <path d="m15 18-6-6 6-6" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function ArrowRightIcon(props) {
  return (
    <Icon {...props}>
      <path d="M5 12h14" />
      <path d="m12 5 7 7-7 7" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function ImageIcon(props) {
  return (
    <Icon {...props}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m21 15-5-5L5 21" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function VideoIcon(props) {
  return (
    <Icon {...props}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m10 9 5 3-5 3z" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function AudioIcon(props) {
  return (
    <Icon {...props}>
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </Icon>
  )
}

/** Filled triangle: the audition control's idle state. @param {{ size?: number }} props */
export function PlayIcon(props) {
  return (
    <Icon {...props}>
      <path d="M7 5.5v13l11-6.5z" fill="currentColor" stroke="none" />
    </Icon>
  )
}

/** Two bars: the audition control's playing state. @param {{ size?: number }} props */
export function PauseIcon(props) {
  return (
    <Icon {...props}>
      <rect x="7" y="5" width="3.5" height="14" rx="1" fill="currentColor" stroke="none" />
      <rect x="13.5" y="5" width="3.5" height="14" rx="1" fill="currentColor" stroke="none" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function DocIcon(props) {
  return (
    <Icon {...props}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
      <path d="M14 3v5h5" />
      <path d="M9 13h6" />
      <path d="M9 17h6" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function CodeIcon(props) {
  return (
    <Icon {...props}>
      <path d="m8 6-6 6 6 6" />
      <path d="m16 6 6 6-6 6" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function BracesIcon(props) {
  return (
    <Icon {...props}>
      <path d="M8 3c-1.5 0-2 .8-2 2v3c0 1.5-.8 2-2 2 1.2 0 2 .8 2 2v3c0 1.2.5 2 2 2" />
      <path d="M16 3c1.5 0 2 .8 2 2v3c0 1.5.8 2 2 2-1.2 0-2 .8-2 2v3c0 1.2-.5 2-2 2" />
    </Icon>
  )
}

const TYPE_ICONS = {
  image: ImageIcon,
  video: VideoIcon,
  audio: AudioIcon,
  document: DocIcon,
  html: CodeIcon,
  json: BracesIcon,
}

/**
 * File-type icon for table rows: picks a bucket icon, falls back to FileIcon.
 * @param {{ type?: string, size?: number }} props
 */
export function TypeIcon({ type, size = 14 }) {
  const Component = TYPE_ICONS[type] ?? FileIcon
  return <Component size={size} />
}

/** @param {{ size?: number }} props */
export function EyeIcon(props) {
  return (
    <Icon {...props}>
      <path d="M2.062 12.348a1 1 0 0 1 0-.696A10.75 10.75 0 0 1 21.938 12.348a1 1 0 0 1 0 .696A10.75 10.75 0 0 1 2.062 12.348" />
      <circle cx="12" cy="12" r="3" />
    </Icon>
  )
}

/** @param {{ size?: number }} props */
export function ChatIcon(props) {
  return (
    <Icon {...props}>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </Icon>
  )
}

/** Alias MessageIcon for convenience */
export const MessageIcon = ChatIcon

/** 下拉浮层的展开指示：矢量折角 */
export function ChevronDownIcon(props) {
  return (
    <Icon {...props}>
      <path d="m6 9 6 6 6-6" />
    </Icon>
  )
}

/** 实物产品：带盖的包装盒轮廓 */
export function BoxIcon(props) {
  return (
    <Icon {...props}>
      <path d="M21 8 12 3 3 8v8l9 5 9-5z" />
      <path d="m3 8 9 5 9-5" />
      <path d="M12 13v8" />
    </Icon>
  )
}

/** 数字产品：发光点 */
export function SparkIcon(props) {
  return (
    <Icon {...props}>
      <path d="M12 3v4" />
      <path d="M12 17v4" />
      <path d="M3 12h4" />
      <path d="M17 12h4" />
      <path d="M12 8.5 13.6 12 12 15.5 10.4 12z" />
    </Icon>
  )
}

/** 编辑图标：铅笔轮廓 */
export function EditIcon(props) {
  return (
    <Icon {...props}>
      <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
      <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
    </Icon>
  )
}

/** 打开文件位置图标：打开的文件夹轮廓，用于在文件管理器中定位条目 */
export function RevealLocationIcon(props) {
  return (
    <Icon {...props}>
      <path d="M2 5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v2" />
      <path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2v-3.5" />
    </Icon>
  )
}

/** 复制图标：双层矩形轮廓 */
export function CopyIcon(props) {
  return (
    <Icon {...props}>
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </Icon>
  )
}

/** 角色语义图标：人物轮廓 */
export function CharacterIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="8" r="4" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </Icon>
  )
}

/** 场景语义图标：画框山水 */
export function SceneIcon(props) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="m21 16-5-5-6 6-2-2-5 5" />
    </Icon>
  )
}

/** 风格语义图标：调色盘轮廓 */
export function StyleIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="13.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="17.5" cy="10.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="8.5" cy="7.5" r="1" fill="currentColor" stroke="none" />
      <path d="M12 2a10 10 0 1 0 0 20 2 2 0 0 0 2-2v-.5a1.5 1.5 0 0 1 1.5-1.5H18a4 4 0 0 0 4-4c0-6.6-4.5-12-10-12Z" />
    </Icon>
  )
}

/** 提示词语义图标：书册轮廓 */
export function KnowledgeIcon(props) {
  return (
    <Icon {...props}>
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z" />
    </Icon>
  )
}

/** 服饰语义图标 */
export function CostumeIcon(props) {
  return (
    <Icon {...props}>
      <path d="M8 4 4 7l2 3 2-1v11h8V9l2 1 2-3-4-3a4 4 0 0 1-8 0Z" />
    </Icon>
  )
}

/** 灯光语义图标 */
export function LightingIcon(props) {
  return (
    <Icon {...props}>
      <path d="M9 18h6" />
      <path d="M10 21h4" />
      <path d="M12 3a6 6 0 0 0-3.8 10.6c.7.6 1.3 1.4 1.5 2.4h4.6c.2-1 .8-1.8 1.5-2.4A6 6 0 0 0 12 3Z" />
    </Icon>
  )
}

/** 自定义资产语义图标：叠层轮廓 */
export function CustomAssetIcon(props) {
  return (
    <Icon {...props}>
      <path d="m12 2 9 4.5-9 4.5-9-4.5Z" />
      <path d="m3 12 9 4.5 9-4.5" />
      <path d="m3 17.5 9 4.5 9-4.5" />
    </Icon>
  )
}

/** 删除/移除图标：回收桶轮廓 */
export function TrashIcon(props) {
  return (
    <Icon {...props}>
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M6 6l1 14h10l1-14" />
    </Icon>
  )
}

/** 撤销图标 */
export function UndoIcon(props) {
  return (
    <Icon {...props}>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" />
    </Icon>
  )
}

/** 重做图标 */
export function RedoIcon(props) {
  return (
    <Icon {...props}>
      <path d="m15 14 5-5-5-5" />
      <path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13" />
    </Icon>
  )
}

/** 历史版本图标 */
export function HistoryIcon(props) {
  return (
    <Icon {...props}>
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l4 2" />
    </Icon>
  )
}

/** 保存图标 */
export function SaveIcon(props) {
  return (
    <Icon {...props}>
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
      <polyline points="17 21 17 13 7 13 7 21" />
      <polyline points="7 3 7 8 15 8" />
    </Icon>
  )
}

/** 查找图标 */
export function SearchIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </Icon>
  )
}

/** 向上折叠/上一匹配箭头 */
export function ChevronUpIcon(props) {
  return (
    <Icon {...props}>
      <path d="m18 15-6-6-6 6" />
    </Icon>
  )
}

/** 差异对比图标 */
export function GitCompareIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="18" cy="18" r="3" />
      <circle cx="6" cy="6" r="3" />
      <path d="M13 6h3a2 2 0 0 1 2 2v7" />
      <path d="M11 18H8a2 2 0 0 1-2-2V9" />
    </Icon>
  )
}

/** 回滚恢复图标 */
export function RotateCcwIcon(props) {
  return (
    <Icon {...props}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </Icon>
  )
}

/** 时钟空态图标 */
export function ClockIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </Icon>
  )
}

/** 标签图标 */
export function TagIcon(props) {
  return (
    <Icon {...props}>
      <path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z" />
      <circle cx="7.5" cy="7.5" r=".5" fill="currentColor" />
    </Icon>
  )
}

/** 收藏星标图标（空心未收藏 / 实心已收藏） @param {{ size?: number, filled?: boolean }} props */
export function StarIcon({ size = 14, filled = false }) {
  return (
    <Icon size={size}>
      <path
        d="M12 2.75 14.9 8.6l6.45.95-4.67 4.55 1.1 6.42L12 17.5l-5.78 3.02 1.1-6.42-4.67-4.55 6.45-.95Z"
        fill={filled ? 'currentColor' : 'none'}
      />
    </Icon>
  )
}

const ASSET_TYPE_ICONS = {
  character: CharacterIcon,
  scene: SceneIcon,
  prop: BoxIcon,
  material: SparkIcon,
  style: StyleIcon,
  audio: AudioIcon,
  costume: CostumeIcon,
  pose: CharacterIcon,
  accessory: TagIcon,
  furniture: BoxIcon,
  animal: SparkIcon,
  lighting: LightingIcon,
  knowledge: KnowledgeIcon,
  custom: CustomAssetIcon,
}

/**
 * Semantic asset-type icon for list rows without a cover thumbnail.
 * @param {{ type?: string, size?: number }} props
 */
export function AssetTypeIcon({ type, size = 15 }) {
  const Component = (typeof type === 'string' && Object.hasOwn(ASSET_TYPE_ICONS, type))
    ? ASSET_TYPE_ICONS[type]
    : (typeof type === 'string' && type.startsWith('cat_') ? TagIcon : FileIcon)
  return <Component size={size} />
}


