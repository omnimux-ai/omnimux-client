// ../../packages/dsh-ui-kit/src/pixel-avatar-constants.js
var PIXEL_AVATAR_GRID = 16;
var PIXEL_AVATAR_DEFAULT_RENDER_SIZE = 96;
var PIXEL_AVATAR_SKIN_TONES = [
  { base: "#f8dcc0", shade: "#e3b899", blush: "#efa394" },
  { base: "#f2cda6", shade: "#d9ab84", blush: "#e5998d" },
  { base: "#e6b98c", shade: "#c99a6c", blush: "#d98679" },
  { base: "#d3a171", shade: "#b48454", blush: "#c97668" },
  { base: "#bb8355", shade: "#9b6740", blush: "#b06a58" },
  { base: "#96603a", shade: "#774924", blush: "#8f5340" },
  { base: "#6f4529", shade: "#553219", blush: "#6d4030" }
];
var PIXEL_AVATAR_HAIR_COLORS = [
  { base: "#33303a", shade: "#211f27", highlight: "#4d4a58" },
  { base: "#4a3526", shade: "#33241a", highlight: "#6d563c" },
  { base: "#7c4a28", shade: "#5c351b", highlight: "#a76d3c" },
  { base: "#d9ab4c", shade: "#b4882f", highlight: "#f2d07c" },
  { base: "#a8442c", shade: "#832f1e", highlight: "#cd6b4a" },
  { base: "#9aa2ab", shade: "#767d86", highlight: "#c6ccd3" },
  { base: "#e9e7e2", shade: "#c2bfb9", highlight: "#ffffff" },
  { base: "#3d5fa8", shade: "#2c4680", highlight: "#6f8dd2" },
  { base: "#8a5ab0", shade: "#6a4190", highlight: "#ac81d0" },
  { base: "#3f8f6a", shade: "#2d6b4e", highlight: "#66b58e" },
  { base: "#c85a8a", shade: "#a03f6b", highlight: "#e28fb4" }
];
var PIXEL_AVATAR_CLOTHING = [
  { base: "#3b5b8c", shade: "#2c4570", collar: "#e8eef7" },
  { base: "#2f8f8a", shade: "#206e6a", collar: "#eaf6f5" },
  { base: "#b8443c", shade: "#8f322c", collar: "#f8ece9" },
  { base: "#d9a03c", shade: "#b07d26", collar: "#fdf3e0" },
  { base: "#3f7d52", shade: "#2d5f3c", collar: "#ecf5ee" },
  { base: "#6b4f9e", shade: "#513a7a", collar: "#f0ecf8" },
  { base: "#4c5566", shade: "#383f4d", collar: "#eef1f5" },
  { base: "#d4708f", shade: "#b05470", collar: "#fdeef3" },
  { base: "#7a8b3f", shade: "#5d6b2c", collar: "#f5f8e9" },
  { base: "#7a5a3f", shade: "#5d422c", collar: "#f7f0e9" },
  { base: "#3f8fb0", shade: "#2c6c88", collar: "#eaf5fa" },
  { base: "#d97a3c", shade: "#ad5c26", collar: "#fdf0e6" }
];
var PIXEL_AVATAR_BACKGROUNDS = [
  { base: "#eef2f7", accent: "#dbe3ee" },
  { base: "#f7f0e8", accent: "#ebdfd2" },
  { base: "#eaf4ee", accent: "#d7e8df" },
  { base: "#f4ecf6", accent: "#e5d7ea" },
  { base: "#eaf3f8", accent: "#d5e6f1" },
  { base: "#fdf3de", accent: "#f1e2c3" },
  { base: "#f8ecf1", accent: "#ecd8e2" },
  { base: "#eff1e5", accent: "#dee2ce" },
  { base: "#edeff7", accent: "#d9ddf0" },
  { base: "#f1f5ea", accent: "#e0e9d2" }
];
var PIXEL_AVATAR_EYE_COLORS = [
  { eye: "#2b2f3a", glint: "#ffffff" },
  { eye: "#43301f", glint: "#fdf6e3" },
  { eye: "#2f4a63", glint: "#eaf4ff" },
  { eye: "#3c2b3f", glint: "#f6e9f7" },
  { eye: "#26402f", glint: "#ecf7ee" }
];
var PIXEL_AVATAR_ACCESSORY_COLORS = {
  frame: "#3a3f4a",
  lens: "#2b3040",
  gold: "#e7b73f"
};
var PIXEL_AVATAR_TOOTH_COLOR = "#fdfdfd";
var PIXEL_AVATAR_HAIR_STYLES = {
  short: {
    base: [[6, 9, 2], [5, 10, 3], [4, 11, 4], [4, 4, 5], [11, 11, 5], [4, 4, 6], [11, 11, 6]],
    shade: [[4, 4, 4], [11, 11, 4], [4, 4, 5], [11, 11, 5], [4, 4, 6], [11, 11, 6], [5, 5, 2], [10, 10, 2]],
    highlight: [[6, 7, 3]]
  },
  buzz: {
    base: [[6, 9, 2], [5, 10, 3], [4, 11, 4]],
    shade: [[5, 5, 3], [10, 10, 3], [4, 4, 4], [11, 11, 4], [4, 4, 5], [11, 11, 5]],
    highlight: [[7, 8, 2]]
  },
  slick: {
    base: [[7, 8, 1], [6, 9, 2], [5, 10, 3], [4, 11, 4], [4, 4, 5], [11, 11, 5]],
    shade: [[4, 4, 4], [11, 11, 4], [7, 7, 2], [7, 7, 3], [7, 7, 4]],
    highlight: [[6, 8, 1], [5, 6, 2]]
  },
  curly: {
    base: [[6, 7, 1], [9, 10, 1], [5, 6, 2], [8, 11, 2], [4, 5, 3], [9, 11, 3], [4, 11, 4], [3, 4, 5], [11, 12, 5], [3, 4, 6], [11, 12, 6]],
    shade: [[3, 3, 5], [3, 3, 6], [12, 12, 5], [12, 12, 6], [4, 4, 4]],
    highlight: [[6, 7, 1]]
  },
  bangs: {
    base: [[6, 9, 2], [5, 10, 3], [4, 11, 4], [4, 11, 5], [4, 5, 6], [7, 8, 6], [10, 11, 6]],
    shade: [[4, 4, 4], [11, 11, 4], [4, 4, 5], [11, 11, 5], [4, 4, 6], [11, 11, 6]],
    highlight: [[6, 8, 3]]
  },
  long: {
    base: [[6, 9, 2], [5, 10, 3], [4, 11, 4], [4, 11, 5], [4, 5, 6], [7, 8, 6], [10, 11, 6], [3, 3, 7], [3, 3, 8], [3, 3, 9], [3, 3, 10], [12, 12, 7], [12, 12, 8], [12, 12, 9], [12, 12, 10]],
    shade: [[3, 3, 7], [3, 3, 8], [3, 3, 9], [3, 3, 10], [12, 12, 7], [12, 12, 8], [12, 12, 9], [12, 12, 10], [4, 4, 5], [11, 11, 5]],
    highlight: [[6, 8, 3]]
  },
  ponytail: {
    base: [[6, 9, 2], [5, 10, 3], [4, 11, 4], [4, 4, 5], [11, 11, 5], [12, 13, 4], [13, 14, 5], [13, 14, 6], [12, 12, 7]],
    shade: [[13, 13, 5], [13, 13, 6], [12, 12, 7], [4, 4, 4], [11, 11, 4]],
    highlight: [[6, 8, 3], [12, 13, 4]]
  },
  bun: {
    base: [[6, 9, 2], [5, 10, 3], [4, 11, 4], [4, 4, 5], [11, 11, 5], [6, 9, 0], [7, 8, 1]],
    shade: [[7, 7, 1], [6, 6, 0], [9, 9, 0], [4, 4, 4], [11, 11, 4]],
    highlight: [[7, 8, 0]]
  },
  mohawk: {
    base: [[7, 8, 0], [7, 8, 1], [6, 9, 2], [6, 9, 3]],
    shade: [[6, 6, 2], [6, 6, 3], [9, 9, 2], [9, 9, 3], [4, 5, 4], [10, 11, 4]],
    highlight: [[7, 7, 0]]
  },
  cap: {
    hat: true,
    base: [[6, 9, 1], [5, 10, 2], [4, 11, 3]],
    shade: [[4, 4, 3], [11, 11, 3], [5, 5, 2], [10, 10, 2]],
    highlight: [[6, 8, 1]],
    brim: [[3, 12, 4]],
    hair: [[4, 4, 5], [11, 11, 5], [5, 10, 5]]
  },
  beanie: {
    hat: true,
    base: [[6, 9, 0], [5, 10, 1], [4, 11, 2]],
    shade: [[4, 4, 2], [11, 11, 2]],
    highlight: [[6, 8, 0]],
    brim: [[4, 11, 3]],
    hair: [[4, 11, 4], [4, 4, 5], [11, 11, 5]]
  },
  bucket: {
    hat: true,
    base: [[5, 10, 1], [4, 11, 2]],
    shade: [[4, 4, 2], [11, 11, 2]],
    highlight: [[6, 9, 1]],
    brim: [[2, 13, 3]],
    hair: [[4, 11, 4], [4, 4, 5], [11, 11, 5]]
  }
};
var PIXEL_AVATAR_EYE_STYLES = {
  round: {
    eye: [[5, 6, 7], [5, 6, 8], [9, 10, 7], [9, 10, 8]],
    glint: [[5, 7], [9, 7]]
  },
  happy: {
    pixel: [[5, 8], [6, 7], [9, 7], [10, 8]]
  },
  sleepy: {
    eye: [[5, 6, 8], [9, 10, 8]]
  },
  wink: {
    eye: [[5, 6, 7], [5, 6, 8], [9, 10, 8]],
    glint: [[5, 7]]
  }
};
var PIXEL_AVATAR_MOUTH_STYLES = {
  smile: {
    line: [[7, 8, 10]],
    pixel: [[6, 11], [9, 11]]
  },
  grin: {
    line: [[6, 9, 10]],
    tooth: [[7, 10]]
  },
  neutral: {
    line: [[7, 8, 10]]
  },
  smirk: {
    pixel: [[8, 10], [9, 9]]
  }
};
var PIXEL_AVATAR_FACIAL_HAIR = {
  none: {},
  mustache: {
    base: [[5, 6, 9], [9, 10, 9]]
  },
  beard: {
    base: [[5, 6, 9], [9, 10, 9], [5, 5, 10], [10, 10, 10], [6, 9, 11]],
    shade: [[4, 4, 10], [11, 11, 10]]
  },
  stubble: {
    shade: [[5, 5, 10], [9, 9, 10], [6, 6, 11], [7, 7, 11], [8, 8, 11]]
  }
};
var PIXEL_AVATAR_ACCESSORIES = {
  none: {},
  glasses: {
    frame: [[4, 7, 6], [8, 11, 6], [4, 7, 9], [8, 11, 9], [4, 4, 7], [4, 4, 8], [7, 7, 7], [7, 7, 8], [8, 8, 7], [8, 8, 8], [11, 11, 7], [11, 11, 8]]
  },
  sunglasses: {
    frame: [[4, 11, 7], [4, 11, 8], [3, 3, 7], [12, 12, 7]],
    lens: [[5, 10, 7]]
  },
  headphones: {
    frame: [[2, 3, 6], [2, 3, 7], [2, 3, 8], [12, 13, 6], [12, 13, 7], [12, 13, 8], [5, 10, 1]],
    lens: [[2, 2, 7], [13, 13, 7]]
  },
  earring: {
    frame: [[3, 3, 9], [12, 12, 9]]
  }
};
var PIXEL_AVATAR_EYE_COVERING_ACCESSORIES = ["sunglasses", "headphones"];

// ../../packages/dsh-ui-kit/src/pixel-avatar.js
var HAIR_STYLE_KEYS = Object.keys(PIXEL_AVATAR_HAIR_STYLES);
var EYE_STYLE_KEYS = Object.keys(PIXEL_AVATAR_EYE_STYLES);
var MOUTH_STYLE_KEYS = Object.keys(PIXEL_AVATAR_MOUTH_STYLES);
var FACIAL_HAIR_KEYS = Object.keys(PIXEL_AVATAR_FACIAL_HAIR);
var ACCESSORY_KEYS = Object.keys(PIXEL_AVATAR_ACCESSORIES);
function hashPixelAvatarSeed(text) {
  const source = text === null || text === void 0 ? "" : String(text);
  let hash = 2166136261;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}
function createPixelAvatarRandom(seedValue) {
  let state = seedValue >>> 0;
  return function next() {
    state = state + 1831565813 >>> 0;
    let t = state;
    t = Math.imul(t ^ t >>> 15, t | 1) >>> 0;
    t = (t ^ t + Math.imul(t ^ t >>> 7, t | 61)) >>> 0;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function pickFrom(random, list) {
  const index = Math.floor(random() * list.length);
  return list[Math.min(Math.max(index, 0), list.length - 1)];
}
function createCells(fill) {
  const cells = [];
  for (let y = 0; y < PIXEL_AVATAR_GRID; y += 1) cells.push(new Array(PIXEL_AVATAR_GRID).fill(fill));
  return cells;
}
function paintRun(cells, x0, x1, y, color) {
  if (!color || y < 0 || y >= PIXEL_AVATAR_GRID) return;
  const from = Math.max(0, Math.min(x0, x1));
  const to = Math.min(PIXEL_AVATAR_GRID - 1, Math.max(x0, x1));
  const row = cells[y];
  for (let x = from; x <= to; x += 1) row[x] = color;
}
function paintPixel(cells, x, y, color) {
  paintRun(cells, x, x, y, color);
}
function paintRuns(cells, runs, color) {
  if (!runs || !color) return;
  for (const run of runs) paintRun(cells, run[0], run[1], run[2], color);
}
function paintPixels(cells, pixels, color) {
  if (!pixels || !color) return;
  for (const pixel of pixels) paintPixel(cells, pixel[0], pixel[1], color);
}
function paintBackdrop(cells, background, random) {
  for (let y = 0; y < PIXEL_AVATAR_GRID; y += 1) {
    for (let x = 0; x < PIXEL_AVATAR_GRID; x += 1) cells[y][x] = background.base;
  }
  const leftSide = random() < 0.5;
  const column = leftSide ? 1 : 14;
  const sparkleY = 2 + (random() < 0.5 ? 0 : 1);
  paintPixel(cells, column, sparkleY, background.accent);
  paintPixel(cells, column, sparkleY + 1, background.accent);
  if (random() < 0.5) paintPixel(cells, leftSide ? 2 : 13, sparkleY + 2, background.accent);
}
function paintHead(cells, skin) {
  paintRun(cells, 5, 10, 2, skin.base);
  for (let y = 3; y <= 10; y += 1) paintRun(cells, 4, 11, y, skin.base);
  paintRun(cells, 5, 10, 11, skin.base);
  for (let y = 6; y <= 8; y += 1) {
    paintPixel(cells, 3, y, skin.shade);
    paintPixel(cells, 12, y, skin.shade);
  }
  paintRun(cells, 5, 6, 11, skin.shade);
  paintRun(cells, 9, 10, 11, skin.shade);
}
function paintBody(cells, skin, clothes) {
  paintRun(cells, 4, 11, 12, clothes.base);
  for (let y = 13; y <= 15; y += 1) paintRun(cells, 3, 12, y, clothes.base);
  for (let y = 13; y <= 15; y += 1) {
    paintPixel(cells, 3, y, clothes.shade);
    paintPixel(cells, 12, y, clothes.shade);
  }
  paintRun(cells, 5, 10, 15, clothes.shade);
  paintRun(cells, 7, 8, 12, skin.shade);
  paintPixel(cells, 6, 12, clothes.collar);
  paintPixel(cells, 9, 12, clothes.collar);
  paintRun(cells, 6, 9, 13, clothes.collar);
}
function paintHair(cells, styleKey, hairColor, hatColor) {
  const style = PIXEL_AVATAR_HAIR_STYLES[styleKey] || PIXEL_AVATAR_HAIR_STYLES.short;
  const tone = style.hat ? hatColor : hairColor;
  paintRuns(cells, style.base, tone.base);
  paintRuns(cells, style.shade, tone.shade);
  paintRuns(cells, style.highlight, tone.highlight);
  paintRuns(cells, style.brim, tone.shade);
  if (style.hat) paintRuns(cells, style.hair, hairColor.base);
}
function paintFacialHair(cells, styleKey, hairColor) {
  const style = PIXEL_AVATAR_FACIAL_HAIR[styleKey];
  if (!style || styleKey === "none") return;
  paintRuns(cells, style.base, hairColor.base);
  paintRuns(cells, style.shade, hairColor.shade);
}
function paintEyes(cells, styleKey, tone) {
  const style = PIXEL_AVATAR_EYE_STYLES[styleKey] || PIXEL_AVATAR_EYE_STYLES.round;
  paintRuns(cells, style.eye, tone.eye);
  paintPixels(cells, style.pixel, tone.eye);
  paintPixels(cells, style.glint, tone.glint);
}
function paintMouth(cells, styleKey, color) {
  const style = PIXEL_AVATAR_MOUTH_STYLES[styleKey] || PIXEL_AVATAR_MOUTH_STYLES.smile;
  paintRuns(cells, style.line, color);
  paintPixels(cells, style.pixel, color);
  paintPixels(cells, style.tooth, PIXEL_AVATAR_TOOTH_COLOR);
}
function paintAccessory(cells, accessoryKey) {
  const accessory = PIXEL_AVATAR_ACCESSORIES[accessoryKey];
  if (!accessory || accessoryKey === "none") return;
  const frameColor = accessoryKey === "earring" ? PIXEL_AVATAR_ACCESSORY_COLORS.gold : PIXEL_AVATAR_ACCESSORY_COLORS.frame;
  paintRuns(cells, accessory.frame, frameColor);
  paintRuns(cells, accessory.lens, PIXEL_AVATAR_ACCESSORY_COLORS.lens);
}
function alignPixelAvatarEyes(accessoryKey, eyeStyleKey) {
  if (PIXEL_AVATAR_EYE_COVERING_ACCESSORIES.includes(accessoryKey) && (eyeStyleKey === "sleepy" || eyeStyleKey === "wink")) {
    return "round";
  }
  return eyeStyleKey;
}
function resolveRenderSize(options) {
  const candidate = options && typeof options === "object" ? Number(options.size) : NaN;
  if (Number.isFinite(candidate) && candidate > 0) return Math.round(candidate);
  return PIXEL_AVATAR_DEFAULT_RENDER_SIZE;
}
function renderCellsToSvg(cells, size) {
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"`,
    ` viewBox="0 0 ${PIXEL_AVATAR_GRID} ${PIXEL_AVATAR_GRID}"`,
    ' shape-rendering="crispEdges" role="img" aria-label="pixel avatar" focusable="false">'
  ];
  for (let y = 0; y < PIXEL_AVATAR_GRID; y += 1) {
    const row = cells[y];
    let x = 0;
    while (x < PIXEL_AVATAR_GRID) {
      const color = row[x];
      let runLength = 1;
      while (x + runLength < PIXEL_AVATAR_GRID && row[x + runLength] === color) runLength += 1;
      parts.push(`<rect x="${x}" y="${y}" width="${runLength}" height="1" fill="${color}"/>`);
      x += runLength;
    }
  }
  parts.push("</svg>");
  return parts.join("");
}
var SVG_CACHE = /* @__PURE__ */ new Map();
var SVG_CACHE_LIMIT = 256;
function rememberSvg(cacheKey, svg) {
  if (SVG_CACHE.size >= SVG_CACHE_LIMIT) SVG_CACHE.clear();
  SVG_CACHE.set(cacheKey, svg);
}
function generatePixelAvatarSvg(seed, options) {
  const size = resolveRenderSize(options);
  const seedKey = seed === null || seed === void 0 ? "" : String(seed);
  const cacheKey = `${seedKey}#${size}`;
  const cached = SVG_CACHE.get(cacheKey);
  if (cached) return cached;
  const random = createPixelAvatarRandom(hashPixelAvatarSeed(seedKey));
  const skin = pickFrom(random, PIXEL_AVATAR_SKIN_TONES);
  const hairColor = pickFrom(random, PIXEL_AVATAR_HAIR_COLORS);
  const clothes = pickFrom(random, PIXEL_AVATAR_CLOTHING);
  const background = pickFrom(random, PIXEL_AVATAR_BACKGROUNDS);
  const hairStyleKey = pickFrom(random, HAIR_STYLE_KEYS);
  const eyeTone = pickFrom(random, PIXEL_AVATAR_EYE_COLORS);
  const eyeStyleKey = pickFrom(random, EYE_STYLE_KEYS);
  const mouthStyleKey = pickFrom(random, MOUTH_STYLE_KEYS);
  const facialHairKey = pickFrom(random, FACIAL_HAIR_KEYS);
  const accessoryKey = pickFrom(random, ACCESSORY_KEYS);
  const hatColor = pickFrom(random, PIXEL_AVATAR_CLOTHING.filter((c) => c.base !== clothes.base));
  const cells = createCells(background.base);
  paintBackdrop(cells, background, random);
  paintBody(cells, skin, clothes);
  paintHead(cells, skin);
  paintHair(cells, hairStyleKey, hairColor, hatColor);
  paintFacialHair(cells, facialHairKey, hairColor);
  paintEyes(cells, alignPixelAvatarEyes(accessoryKey, eyeStyleKey), eyeTone);
  paintPixel(cells, 7, 9, skin.shade);
  paintMouth(cells, mouthStyleKey, skin.shade);
  paintPixel(cells, 4, 9, skin.blush);
  paintPixel(cells, 11, 9, skin.blush);
  paintAccessory(cells, accessoryKey);
  const svg = renderCellsToSvg(cells, size);
  rememberSvg(cacheKey, svg);
  return svg;
}
function generatePixelAvatarDataUrl(seed, options) {
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(generatePixelAvatarSvg(seed, options));
}
export {
  generatePixelAvatarDataUrl
};
/**
 * 开源风格像素头像生成器（Pixel Art Avatar Generator）。
 *
 * 开源声明：本文件遵循开源 MIT License 发布，算法规范适配 DiceBear Pixel-Art
 * （像素艺术）开源头像规范——对称像素网格、有限调色板、游程合并矢量输出与
 * 种子确定性随机。DiceBear 项目同样以 MIT License 开源，特此致谢。
 *
 * @license MIT
 * SPDX-License-Identifier: MIT
 *
 * 设计约束：
 * - 自包含、零依赖：只用标准 JavaScript，浏览器与 Node 均可直接运行（便于单测）。
 * - 确定性：同一 seed 永远得到同一头像。哈希用 FNV-1a 32bit，随机流用 mulberry32，
 *   全程不出现 Date / Math.random / 环境相关输入。
 * - 纯矢量：16x16 像素网格按「横向同色游程」合并后输出矩形，根节点带
 *   shape-rendering="crispEdges"，在任意分辨率与高分屏下都是锐利的像素块。
 * - 特征丰富：肤色、发型（含帽子）、发色、眼睛与微表情、眼镜/墨镜/耳机/耳饰、
 *   胡须、衣服领口与配色、柔和背景色，全部由 seed 决定。
 *
 * 调色板与像素几何数据在 pixel-avatar-constants.js（数据与逻辑分家）。
 *
 * 用法：
 *   generatePixelAvatarSvg('standard')      -> SVG 源码字符串
 *   generatePixelAvatarDataUrl('standard')  -> 可直接用于 img src 的 data URL
 */
