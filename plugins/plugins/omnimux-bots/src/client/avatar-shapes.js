// Minimal-silhouette geometry for the 8 OmniMux ghost variants.
// Anchors position eyes, accessories, and outfits; bounds drive tight square viewBoxes.

export const AVATAR_VIEWBOX = '10 2 100 100'
export const AVATAR_VIEWBOX_PAD = 2

const DEFAULT_BOUNDS = Object.freeze({ minX: 21.5, maxX: 98.5, minY: 14.0, maxY: 100.5 })
const fix = n => Number(n.toFixed(1))

export const AVATAR_SHAPES = Object.freeze({
  classic: Object.freeze({
    bounds: Object.freeze({ minX: 22.8, maxX: 97.2, minY: 16.0, maxY: 99.5 }),
    anchors: Object.freeze({ eyeY: 57, eyeSpread: 12.8, crownX: 60, crownY: 22, earLeftX: 29.5, earRightX: 90.5, earY: 56, neckY: 75 }),
    path: 'M 58.0 16.5 C 67.0 19.5, 69 27, 68 30.5 C 83 34, 92 46, 91.5 60 C 91 73, 94.5 81, 96 87.5 C 97.2 93, 93 98.5, 87 98.5 C 81 98.5, 78.5 93, 73 93 C 67.5 93, 66 99.5, 60 99.5 C 54 99.5, 52.5 93, 47 93 C 41.5 93, 39 98.5, 33 98.5 C 27 98.5, 22.8 93, 24 87.5 C 25.5 81, 29 73, 28.5 60 C 28 46, 36.5 34.5, 51 30.5 C 56 29, 59 23.5, 55.5 18.5 C 54.5 17, 56.2 16, 58.0 16.5 Z',
  }),
  chubby: Object.freeze({
    bounds: Object.freeze({ minX: 22.5, maxX: 97.5, minY: 20.5, maxY: 99.0 }),
    anchors: Object.freeze({ eyeY: 58, eyeSpread: 14, crownX: 60, crownY: 25, earLeftX: 25, earRightX: 95, earY: 59, neckY: 76 }),
    path: 'M 59.0 21 C 65.0 22.5, 67 27, 67 30 C 85 32.5, 96 45, 96 62 C 96 76, 97.5 85, 95 91.5 C 92.5 97.5, 86 98.5, 81 95.5 C 76 92.5, 73 98, 67 98.5 C 62 99, 60 93.5, 60 93.5 C 60 93.5, 58 99, 53 98.5 C 47 98, 44 92.5, 39 95.5 C 34 98.5, 27.5 97.5, 25 91.5 C 22.5 85, 24 76, 24 62 C 24 45, 35 32.5, 52.5 30 C 56 29.5, 58 25, 56.0 22 C 55.0 20.8, 57.0 20.5, 59.0 21 Z',
  }),
  cat: Object.freeze({
    bounds: Object.freeze({ minX: 23.0, maxX: 97.0, minY: 18.5, maxY: 99.0 }),
    anchors: Object.freeze({ eyeY: 59, eyeSpread: 13.2, crownX: 60, crownY: 31, earLeftX: 29, earRightX: 91, earY: 58, neckY: 76 }),
    path: 'M 59.5 25.5 C 63 26.5, 64 29.5, 64 31.5 C 68 32, 71 32.8, 74 34 C 77.5 24, 83.5 18.5, 86.5 20.5 C 89.5 22.5, 90.5 32, 88.5 41.5 C 91.5 47.5, 92.5 54, 92 61 C 91.5 73, 94.5 81, 96 87.5 C 97 93, 93 98.5, 87 98.5 C 81 98.5, 78.5 93, 73 93 C 67.5 93, 66 99.0, 60 99.0 C 54 99.0, 52.5 93, 47 93 C 41.5 93, 39 98.5, 33 98.5 C 27 98.5, 23 93, 24 87.5 C 25.5 81, 28.5 73, 28 61 C 27.5 54, 28.5 47.5, 31.5 41.5 C 29.5 32, 30.5 22.5, 33.5 20.5 C 36.5 18.5, 42.5 24, 46 34 C 49.5 32.8, 52.5 32, 56 31.5 C 57.5 29.5, 57.5 27, 57.5 26 C 58.0 25.2, 58.8 25.2, 59.5 25.5 Z',
  }),
  cloud: Object.freeze({
    bounds: Object.freeze({ minX: 21.5, maxX: 98.5, minY: 19.8, maxY: 99.5 }),
    anchors: Object.freeze({ eyeY: 59, eyeSpread: 13.5, crownX: 60, crownY: 24, earLeftX: 25.5, earRightX: 94.5, earY: 59, neckY: 76 }),
    path: 'M 58.0 20 C 66.0 20.5, 70 26, 71 31 C 81 29.5, 90 36, 89 45.5 C 96.5 49, 98.5 59, 94.5 67.5 C 97 75.5, 95 85.5, 89.5 91 C 85 95.5, 78 96.5, 73 93.5 C 68.5 98, 63 99.5, 60 99.5 C 57 99.5, 51.5 98, 47 93.5 C 42 96.5, 35 95.5, 30.5 91 C 25 85.5, 23 75.5, 25.5 67.5 C 21.5 59, 23.5 49, 31 45.5 C 30 36, 39 29.5, 49 31 C 51 25, 54.5 19.8, 58.0 20 Z',
  }),
  mecha: Object.freeze({
    bounds: Object.freeze({ minX: 27.0, maxX: 93.0, minY: 19.0, maxY: 100.5 }),
    anchors: Object.freeze({ eyeY: 57, eyeSpread: 13.4, crownX: 60, crownY: 22, earLeftX: 27, earRightX: 93, earY: 57, neckY: 75 }),
    path: 'M 56.0 19.5 L 65.0 23 L 67.5 31 L 79 31 Q 93 31, 93 45 L 93 77 Q 93 90, 88 95.5 Q 85 98, 81 95.5 L 75 91.5 L 67 97.5 Q 60 100.5, 53 97.5 L 45 91.5 L 39 95.5 Q 35 98, 32 95.5 Q 27 90, 27 77 L 27 45 Q 27 31, 41 31 L 52.5 31 L 54.0 20.5 Q 54.8 19, 56.0 19.5 Z',
  }),
  flame: Object.freeze({
    bounds: Object.freeze({ minX: 25.0, maxX: 95.0, minY: 14.0, maxY: 99.5 }),
    anchors: Object.freeze({ eyeY: 60, eyeSpread: 12.6, crownX: 60, crownY: 16, earLeftX: 29, earRightX: 91, earY: 59, neckY: 77 }),
    path: 'M 60.0 14 C 68.0 22, 74 30, 79 38 C 88 45, 93 56, 92 68 C 91.5 76, 95 83, 95 89.5 C 95 95, 89 98.5, 83.5 96.5 C 78.5 94.5, 76 91, 72 92.5 C 67.5 94, 65 99.5, 60 99.5 C 55 99.5, 52.5 94, 48 92.5 C 44 91, 41.5 94.5, 36.5 96.5 C 31 98.5, 25 95, 25 89.5 C 25 83, 28.5 76, 28 68 C 27 54, 34 42, 45 34 C 51 28, 54.0 20, 60.0 14 Z',
  }),
  octo: Object.freeze({
    bounds: Object.freeze({ minX: 22.0, maxX: 98.0, minY: 16.5, maxY: 100.0 }),
    anchors: Object.freeze({ eyeY: 56, eyeSpread: 13, crownX: 60, crownY: 22, earLeftX: 29, earRightX: 91, earY: 54, neckY: 74 }),
    path: 'M 58.0 17 C 66.0 19.5, 68 27, 67.5 30.5 C 82 33.5, 92 45, 91.5 60 C 91 69, 93 77, 96 86 C 98 93, 93 99, 87 98 C 81 97, 81 89, 77.5 89 C 74 89, 75 100, 68.5 100 C 62 100, 63 90, 60 90 C 57 90, 58 100, 51.5 100 C 45 100, 46 89, 42.5 89 C 39 89, 39 97, 33 98 C 27 99, 22 93, 24 86 C 27 77, 29 69, 28.5 60 C 28 45, 38 33.5, 52 30.5 C 56 29.5, 58 23.5, 55.5 19 C 54.5 17.5, 56.2 16.5, 58.0 17 Z',
  }),
  horn: Object.freeze({
    bounds: Object.freeze({ minX: 23.0, maxX: 97.0, minY: 19.5, maxY: 99.0 }),
    anchors: Object.freeze({ eyeY: 59, eyeSpread: 13.2, crownX: 60, crownY: 31, earLeftX: 29, earRightX: 91, earY: 58, neckY: 76 }),
    path: 'M 59.5 26 C 62.5 27, 63.5 30, 63.5 31.5 C 68 32, 71.5 33, 75 34.5 C 77 25, 84 19.5, 88 21.5 C 91 23, 88.5 34, 86.5 41.5 C 90.5 47.5, 92.5 54, 92 61 C 91.5 73, 94.5 81, 96 87.5 C 97 93, 93 98.5, 87 98.5 C 81 98.5, 78.5 93, 73 93 C 67.5 93, 66 99.0, 60 99.0 C 54 99.0, 52.5 93, 47 93 C 41.5 93, 39 98.5, 33 98.5 C 27 98.5, 23 93, 24 87.5 C 25.5 81, 28.5 73, 28 61 C 27.5 54, 29.5 47.5, 33.5 41.5 C 31.5 34, 29 23, 32 21.5 C 36 19.5, 43 25, 45 34.5 C 48.5 33, 52 32, 56.5 31.5 C 57.5 29.5, 57.5 27, 57.5 26.2 C 58.0 25.6, 58.8 25.6, 59.5 26 Z',
  }),
})

export function computeAvatarViewBox(shape, accessory = 'none', outfit = 'none') {
  const b = shape?.bounds ?? DEFAULT_BOUNDS
  let { minX, maxX, minY, maxY } = b
  const anchors = shape?.anchors ?? AVATAR_SHAPES.classic.anchors
  const { crownX, crownY, earLeftX, earRightX, earY } = anchors

  if (accessory === 'halo') {
    const hy = Math.max(8.5, crownY - 9)
    minX = Math.min(minX, crownX - 16.6)
    maxX = Math.max(maxX, crownX + 16.6)
    minY = Math.min(minY, hy - 5.8)
  } else if (accessory === 'antenna') {
    const tipY = Math.max(9, crownY - 12)
    minX = Math.min(minX, crownX - 2)
    maxX = Math.max(maxX, crownX + 8)
    minY = Math.min(minY, tipY - 5)
  } else if (accessory === 'crown') {
    minX = Math.min(minX, crownX - 14)
    maxX = Math.max(maxX, crownX + 14)
    minY = Math.min(minY, crownY - 15)
  } else if (accessory === 'sprout') {
    const sy = crownY + 2
    minX = Math.min(minX, crownX - 14.5)
    maxX = Math.max(maxX, crownX + 16.5)
    minY = Math.min(minY, sy - 20.5)
  } else if (accessory === 'headphones') {
    const peak = Math.min(crownY - 12, 10)
    const curveTopY = 0.25 * (earY - 4) + 0.75 * peak - 2.5
    minX = Math.min(minX, earLeftX - 5)
    maxX = Math.max(maxX, earRightX + 5)
    minY = Math.min(minY, curveTopY)
  }

  if (outfit === 'cape') {
    minX = Math.min(minX, 14.5)
    maxX = Math.max(maxX, 105.5)
    maxY = Math.max(maxY, 102.5)
  }

  minX -= AVATAR_VIEWBOX_PAD
  maxX += AVATAR_VIEWBOX_PAD
  minY -= AVATAR_VIEWBOX_PAD
  maxY += AVATAR_VIEWBOX_PAD

  const side = Math.max(maxX - minX, maxY - minY)
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  return `${fix(cx - side / 2)} ${fix(cy - side / 2)} ${fix(side)} ${fix(side)}`
}
