export interface NodeSpatialInfo {
  id?: string;
  position: { x: number; y: number };
  width?: number;
  height?: number;
  measured?: { width?: number; height?: number };
  data?: Record<string, unknown>;
  type?: string;
  style?: unknown;
}

export const DEFAULT_NODE_FALLBACK_WIDTH = 350;
export const DEFAULT_NODE_FALLBACK_HEIGHT = 280;

export const GROUP_HEADER_HEIGHT = 28;
export const GROUP_HEADER_EXTERNAL_GAP = 8;
export const GROUP_CHROME_INSET = 12;

/**
 * 解析节点的真实可视尺寸与外挂标题栏偏移高度
 */
export function resolveNodeDimensions(node: NodeSpatialInfo): {
  width: number;
  height: number;
  headerOffset: number;
} {
  const data = (node.data || {}) as Record<string, unknown>;
  const materialType = (data.materialType as string) || (node.type === 'material' ? 'text' : undefined);

  // 默认规格对齐 nodeSizeConfig.ts（先判非 material 专属节点类型，避免 table.data.materialType 遮蔽）
  let defaultWidth = DEFAULT_NODE_FALLBACK_WIDTH;
  let defaultHeight = DEFAULT_NODE_FALLBACK_HEIGHT;
  let headerOffset = 0;

  if (node.type === 'table') {
    headerOffset = 28;
    defaultWidth = 380;
    defaultHeight = 280;
  } else if (node.type === 'video_composition') {
    headerOffset = 28;
    defaultWidth = 350;
    defaultHeight = 440;
  } else if (node.type === 'director') {
    headerOffset = 28;
    defaultWidth = 350;
    defaultHeight = 374;
  } else if (node.type === 'comfy-page') {
    headerOffset = 28;
    defaultWidth = 420;
    defaultHeight = 360;
  } else if (node.type === 'group') {
    const isCollapsed = Boolean(data.isCollapsed);
    defaultWidth = isCollapsed ? COLLAPSED_GROUP_WIDTH : 400;
    defaultHeight = isCollapsed ? COLLAPSED_GROUP_HEIGHT : 300;
    headerOffset = 0;
  } else if (node.type === 'material' || materialType) {
    headerOffset = 28; // NodeHeader 约 24px + 4px gap
    if (materialType === 'text') {
      defaultWidth = 350;
      defaultHeight = 500;
    } else if (materialType === 'image') {
      defaultWidth = 350;
      defaultHeight = 350;
    } else if (materialType === 'video') {
      defaultWidth = 350;
      defaultHeight = 280;
    } else if (materialType === 'audio') {
      defaultWidth = 350;
      defaultHeight = 150;
    } else {
      // Aligns with nodeSizeConfig.ts default ('square') for 'document' and other material subtypes.
      defaultWidth = 350;
      defaultHeight = 350;
    }
  }

  const rawStyle = node.style && typeof node.style === 'object' ? (node.style as Record<string, unknown>) : undefined;
  const styleWidth = rawStyle && typeof rawStyle.width === 'number' && Number.isFinite(rawStyle.width) && rawStyle.width > 0
    ? rawStyle.width
    : undefined;
  const styleHeight = rawStyle && typeof rawStyle.height === 'number' && Number.isFinite(rawStyle.height) && rawStyle.height > 0
    ? rawStyle.height
    : undefined;

  // 优先级：node.measured (真实 DOM 测量) > node.width/height > style.width/height > data.nodeWidth/nodeHeight > 默认几何规格
  const width =
    (typeof node.measured?.width === 'number' && Number.isFinite(node.measured.width) && node.measured.width > 0)
      ? node.measured.width
      : (typeof node.width === 'number' && Number.isFinite(node.width) && node.width > 0)
        ? node.width
        : styleWidth !== undefined
          ? styleWidth
          : (typeof data.nodeWidth === 'number' && Number.isFinite(data.nodeWidth as number) && (data.nodeWidth as number) > 0)
            ? (data.nodeWidth as number)
            : defaultWidth;

  const height =
    (typeof node.measured?.height === 'number' && Number.isFinite(node.measured.height) && node.measured.height > 0)
      ? node.measured.height
      : (typeof node.height === 'number' && Number.isFinite(node.height) && node.height > 0)
        ? node.height
        : styleHeight !== undefined
          ? styleHeight
          : (typeof data.nodeHeight === 'number' && Number.isFinite(data.nodeHeight as number) && (data.nodeHeight as number) > 0)
            ? (data.nodeHeight as number)
            : defaultHeight;

  return { width, height, headerOffset };
}

/**
 * 将组内局部相对坐标还原为绝对画布坐标。
 */
export function toAbsoluteCoordinates(
  relativePosition: { x: number; y: number },
  groupPosition: { x: number; y: number },
): { x: number; y: number } {
  const rx = typeof relativePosition?.x === 'number' && Number.isFinite(relativePosition.x) ? relativePosition.x : 0;
  const ry = typeof relativePosition?.y === 'number' && Number.isFinite(relativePosition.y) ? relativePosition.y : 0;
  const gx = typeof groupPosition?.x === 'number' && Number.isFinite(groupPosition.x) ? groupPosition.x : 0;
  const gy = typeof groupPosition?.y === 'number' && Number.isFinite(groupPosition.y) ? groupPosition.y : 0;
  return {
    x: rx + gx,
    y: ry + gy,
  };
}

export const COLLAPSED_GROUP_WIDTH = 220;
export const COLLAPSED_GROUP_HEIGHT = 44;

/** React Flow lays out the group wrapper at its declared size but gives its
 * contents and bounds the measured size first. Use the declared axes there
 * too, since a fold/expand or history restore may retain the old measurement.
 */
export function projectGroupDimensions<T extends Pick<NodeSpatialInfo, 'type' | 'width' | 'height' | 'measured'>>(node: T): T {
  const measured = node.measured;
  if (node.type !== 'group' || !measured) return node;
  const width = node.width ?? measured.width;
  const height = node.height ?? measured.height;
  if (width === measured.width && height === measured.height) return node;
  return { ...node, measured: { width, height } };
}
