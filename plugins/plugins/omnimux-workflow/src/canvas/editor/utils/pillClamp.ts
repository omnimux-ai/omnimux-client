/**
 * 悬浮胶囊视口上沿裁切修正（Issue #3604）。
 *
 * 胶囊按 `topOffset / zoom` 上浮，低缩放下会离节点很远；节点靠近画布视口
 * 上沿时，胶囊整块落到 `.react-flow`（overflow: hidden）之外，被裁掉且无法命中。
 * 这里计算需要把胶囊向下平移多少（React Flow 本地像素，屏幕偏移 = 本地 * zoom）。
 */
export function computePillClampShift(input: {
  /** 胶囊当前顶部（屏幕坐标） */
  pillTop: number;
  /** 画布视口顶部（屏幕坐标） */
  boundaryTop: number;
  /** React Flow 当前缩放 */
  zoom?: number;
  /** 距视口上沿保留的安全边距（屏幕像素） */
  margin?: number;
}): number {
  const { pillTop, boundaryTop, zoom, margin = 4 } = input;
  if (!Number.isFinite(pillTop) || !Number.isFinite(boundaryTop)) return 0;
  const overflow = boundaryTop + margin - pillTop;
  if (!(overflow > 0)) return 0;
  const z = Number.isFinite(zoom) && (zoom as number) > 0 ? (zoom as number) : 1;
  return overflow / z;
}

/**
 * 悬浮胶囊视口左右边界裁切修正（Issue #1510）。
 *
 * 胶囊默认相对节点居中；节点靠近 `.react-flow` 左右边缘时，居中悬浮栏会伸出
 * 画布裁剪区域。返回需要附加到 `left: 50%` 的本地像素偏移（屏幕偏移 = 本地 * zoom）。
 */
export function computePillHorizontalClampShift(input: {
  /** 胶囊未加水平偏移时的左沿（屏幕坐标） */
  pillLeft: number;
  /** 胶囊未加水平偏移时的右沿（屏幕坐标） */
  pillRight: number;
  /** 画布视口左沿（屏幕坐标） */
  boundaryLeft: number;
  /** 画布视口右沿（屏幕坐标） */
  boundaryRight: number;
  /** 所属节点左沿（屏幕坐标），用于跳过完全离屏节点 */
  nodeLeft?: number;
  /** 所属节点右沿（屏幕坐标），用于跳过完全离屏节点 */
  nodeRight?: number;
  /** React Flow 当前缩放 */
  zoom?: number;
  /** 距视口左右边界保留的安全边距（屏幕像素） */
  margin?: number;
}): number {
  const {
    pillLeft,
    pillRight,
    boundaryLeft,
    boundaryRight,
    nodeLeft,
    nodeRight,
    zoom,
    margin = 8,
  } = input;
  if (
    !Number.isFinite(pillLeft)
    || !Number.isFinite(pillRight)
    || !Number.isFinite(boundaryLeft)
    || !Number.isFinite(boundaryRight)
  ) {
    return 0;
  }
  const pillWidth = pillRight - pillLeft;
  const boundaryWidth = boundaryRight - boundaryLeft;
  if (!(pillWidth > 0) || !(boundaryWidth > 0)) return 0;

  if (
    Number.isFinite(nodeLeft)
    && Number.isFinite(nodeRight)
    && (nodeRight as number) > (nodeLeft as number)
    && ((nodeRight as number) <= boundaryLeft || (nodeLeft as number) >= boundaryRight)
  ) {
    return 0;
  }

  const safeMargin = Number.isFinite(margin) && margin >= 0 ? margin : 0;
  const minLeft = boundaryLeft + safeMargin;
  const maxRight = boundaryRight - safeMargin;
  const availableWidth = maxRight - minLeft;
  const z = Number.isFinite(zoom) && (zoom as number) > 0 ? (zoom as number) : 1;

  if (pillWidth >= availableWidth) {
    const delta = minLeft - pillLeft;
    return delta === 0 ? 0 : delta / z;
  }
  if (pillLeft < minLeft) {
    return (minLeft - pillLeft) / z;
  }
  if (pillRight > maxRight) {
    return (maxRight - pillRight) / z;
  }
  return 0;
}
