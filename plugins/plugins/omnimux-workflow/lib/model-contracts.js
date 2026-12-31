// Generated from @omnimux/client-shared; source-sha256: f2c61ad8eeec87156183183ac73af378903edabe062784fe3498cb96eccdb361

// src/model-contracts/parameter-policy.js
var CORE_CURATED_MEDIA_PARAMS = Object.freeze({
  image: Object.freeze(["aspectRatio", "resolution", "quality", "background", "outputFormat"]),
  video: Object.freeze(["aspectRatio", "resolution", "sound", "duration", "outputFormat"])
});
var KNOWN_DEFERRED_ADVANCED_PARAMS = Object.freeze({
  image: Object.freeze(["prompt", "seed", "n", "size", "version", "complexity"]),
  video: Object.freeze([
    "prompt",
    "seed",
    "watermark",
    "fps",
    "bitrate",
    "bitrateLevel",
    "resolutionLimit",
    "scene",
    "enhanceStyle",
    "returnLastFrame",
    "webSearch",
    "nsfwCheck",
    "referenceTaskType",
    "generationType",
    "fileUrl",
    "linkUrl"
  ])
});
var IMAGE_QUALITY_POPOVER_LABELS = Object.freeze({
  auto: "\u81EA\u52A8",
  low: "\u4F4E",
  medium: "\u4E2D",
  standard: "\u6807\u51C6",
  high: "\u9AD8",
  hd: "\u9AD8\u6E05",
  xhigh: "\u8D85\u9AD8",
  ultra: "\u8D85\u9AD8",
  max: "\u6781\u81F4"
});
var IMAGE_QUALITY_SUMMARY_LABELS = Object.freeze({
  ...IMAGE_QUALITY_POPOVER_LABELS,
  hd: "\u9AD8"
});
function formatImageQualityLabel(value, rawLabel, mode = "popover") {
  const val = String(value ?? "").trim();
  const valKey = val.toLowerCase();
  const lbl = String(rawLabel ?? "").trim();
  const lblKey = lbl.toLowerCase();
  const dict = mode === "summary" ? IMAGE_QUALITY_SUMMARY_LABELS : IMAGE_QUALITY_POPOVER_LABELS;
  if (!lbl || lblKey === valKey) {
    return dict[valKey] ?? (lbl || val);
  }
  if (dict[lblKey]) {
    return dict[lblKey];
  }
  if (mode === "summary") {
    if (dict[valKey]) return dict[valKey];
    if (/高清|hd/i.test(lbl)) return "\u9AD8";
    if (/标准|standard/i.test(lbl)) return "\u6807\u51C6";
  }
  return lbl;
}
var IMAGE_BACKGROUND_LABELS = Object.freeze({
  opaque: "\u4E0D\u900F\u660E",
  transparent: "\u900F\u660E"
});
function formatImageBackgroundLabel(value, rawLabel) {
  const val = String(value ?? "").trim();
  const valKey = val.toLowerCase();
  const lbl = String(rawLabel ?? "").trim();
  const lblKey = lbl.toLowerCase();
  if (!lbl || lblKey === valKey) {
    return IMAGE_BACKGROUND_LABELS[valKey] ?? (lbl || val);
  }
  return IMAGE_BACKGROUND_LABELS[lblKey] ?? lbl;
}
function formatOutputFormatLabel(value) {
  const trimmed = String(value ?? "").trim();
  return trimmed ? trimmed.toUpperCase() : "";
}

// src/model-contracts/aspect-geometry.js
var DEFAULT_VIEWBOX = "0 0 24 24";
var DEFAULT_RX = 2;
var DEFAULT_RY = 2;
var DEFAULT_STROKE_WIDTH = 1.5;
var DEFAULT_ASPECT_RATIO_GEOMETRY = Object.freeze({
  ratio: "16:9",
  label: "16:9",
  width: 22,
  height: 12.4,
  rectWidth: 22,
  rectHeight: 12.4,
  x: 1,
  y: 5.8,
  rx: DEFAULT_RX,
  ry: DEFAULT_RY,
  strokeWidth: DEFAULT_STROKE_WIDTH,
  isDashed: false,
  viewBox: DEFAULT_VIEWBOX
});
var ASPECT_RATIO_GEOMETRIES = Object.freeze({
  "16:9": DEFAULT_ASPECT_RATIO_GEOMETRY,
  "9:16": Object.freeze({
    ratio: "9:16",
    label: "9:16",
    width: 12.4,
    height: 22,
    rectWidth: 12.4,
    rectHeight: 22,
    x: 5.8,
    y: 1,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX
  }),
  "1:1": Object.freeze({
    ratio: "1:1",
    label: "1:1",
    width: 18,
    height: 18,
    rectWidth: 18,
    rectHeight: 18,
    x: 3,
    y: 3,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX
  }),
  "4:3": Object.freeze({
    ratio: "4:3",
    label: "4:3",
    width: 20,
    height: 15,
    rectWidth: 20,
    rectHeight: 15,
    x: 2,
    y: 4.5,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX
  }),
  "3:4": Object.freeze({
    ratio: "3:4",
    label: "3:4",
    width: 15,
    height: 20,
    rectWidth: 15,
    rectHeight: 20,
    x: 4.5,
    y: 2,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX
  }),
  "3:2": Object.freeze({
    ratio: "3:2",
    label: "3:2",
    width: 21,
    height: 14,
    rectWidth: 21,
    rectHeight: 14,
    x: 1.5,
    y: 5,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX
  }),
  "2:3": Object.freeze({
    ratio: "2:3",
    label: "2:3",
    width: 14,
    height: 21,
    rectWidth: 14,
    rectHeight: 21,
    x: 5,
    y: 1.5,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX
  }),
  "5:4": Object.freeze({
    ratio: "5:4",
    label: "5:4",
    width: 19.5,
    height: 15.6,
    rectWidth: 19.5,
    rectHeight: 15.6,
    x: 2.25,
    y: 4.2,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX
  }),
  "4:5": Object.freeze({
    ratio: "4:5",
    label: "4:5",
    width: 15.6,
    height: 19.5,
    rectWidth: 15.6,
    rectHeight: 19.5,
    x: 4.2,
    y: 2.25,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX
  }),
  "2:1": Object.freeze({
    ratio: "2:1",
    label: "2:1",
    width: 22,
    height: 11,
    rectWidth: 22,
    rectHeight: 11,
    x: 1,
    y: 6.5,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX
  }),
  "1:2": Object.freeze({
    ratio: "1:2",
    label: "1:2",
    width: 11,
    height: 22,
    rectWidth: 11,
    rectHeight: 22,
    x: 6.5,
    y: 1,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX
  }),
  "21:9": Object.freeze({
    ratio: "21:9",
    label: "21:9",
    width: 22,
    height: 9.4,
    rectWidth: 22,
    rectHeight: 9.4,
    x: 1,
    y: 7.3,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX
  }),
  "9:21": Object.freeze({
    ratio: "9:21",
    label: "9:21",
    width: 9.4,
    height: 22,
    rectWidth: 9.4,
    rectHeight: 22,
    x: 7.3,
    y: 1,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX
  }),
  auto: Object.freeze({
    ratio: "auto",
    label: "\u81EA\u9002\u5E94",
    width: 18,
    height: 18,
    rectWidth: 18,
    rectHeight: 18,
    x: 3,
    y: 3,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    strokeDasharray: "2 2",
    isDashed: true,
    viewBox: DEFAULT_VIEWBOX
  }),
  adaptive: Object.freeze({
    ratio: "adaptive",
    label: "\u81EA\u9002\u5E94",
    width: 18,
    height: 18,
    rectWidth: 18,
    rectHeight: 18,
    x: 3,
    y: 3,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    strokeDasharray: "2 2",
    isDashed: true,
    viewBox: DEFAULT_VIEWBOX
  })
});
var SUPPORTED_ASPECT_RATIOS = Object.freeze(Object.keys(ASPECT_RATIO_GEOMETRIES));
var NUMERIC_RATIO_RE = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/;
function round1(value) {
  return Math.round(value * 10) / 10;
}
function getAspectRatioGeometry(ratio) {
  if (!ratio) return DEFAULT_ASPECT_RATIO_GEOMETRY;
  const normalized = String(ratio).trim().toLowerCase();
  if (normalized === "auto" || normalized === "adaptive" || normalized === "\u81EA\u9002\u5E94") {
    return ASPECT_RATIO_GEOMETRIES.auto;
  }
  const preset = (Object.prototype.hasOwnProperty.call(ASPECT_RATIO_GEOMETRIES, ratio) ? ASPECT_RATIO_GEOMETRIES[ratio] : void 0) ?? (Object.prototype.hasOwnProperty.call(ASPECT_RATIO_GEOMETRIES, normalized) ? ASPECT_RATIO_GEOMETRIES[normalized] : void 0);
  if (preset) return preset;
  const match = NUMERIC_RATIO_RE.exec(String(ratio));
  if (match) {
    const rawW = Number(match[1]);
    const rawH = Number(match[2]);
    if (Number.isFinite(rawW) && Number.isFinite(rawH) && rawW > 0 && rawH > 0) {
      const clampedRatio = Math.min(3, Math.max(1 / 3, rawW / rawH));
      const isSquare = Math.abs(clampedRatio - 1) < 1e-6;
      const maxSide = isSquare ? 18 : 22;
      const width = isSquare ? 18 : clampedRatio > 1 ? maxSide : Math.max(6, round1(maxSide * clampedRatio));
      const height = isSquare ? 18 : clampedRatio > 1 ? Math.max(6, round1(maxSide / clampedRatio)) : maxSide;
      return {
        ratio: String(ratio).trim(),
        label: String(ratio).trim(),
        width,
        height,
        rectWidth: width,
        rectHeight: height,
        x: round1((24 - width) / 2),
        y: round1((24 - height) / 2),
        rx: DEFAULT_RX,
        ry: DEFAULT_RY,
        strokeWidth: DEFAULT_STROKE_WIDTH,
        isDashed: false,
        viewBox: DEFAULT_VIEWBOX
      };
    }
  }
  return DEFAULT_ASPECT_RATIO_GEOMETRY;
}
function getAspectRatioCssBox(ratio, boxSize = 20) {
  const geo = getAspectRatioGeometry(ratio);
  if (geo.isDashed) {
    return {
      width: Math.round(boxSize * 0.8),
      height: Math.round(boxSize * 0.6),
      isDashed: true
    };
  }
  const scale = boxSize / 22;
  return {
    width: Math.max(6, Math.round(geo.width * scale)),
    height: Math.max(6, Math.round(geo.height * scale)),
    isDashed: false
  };
}

// src/model-contracts/pricing-estimate.js
var USD_TO_POINTS_RATE = 10;
var POINTS_REFERENCE_SECONDS = 5;
function formatEstimatedPoints(points) {
  const value = Number(points);
  if (!Number.isFinite(value) || value < 0) return "";
  if (value >= 10) return String(Math.round(value));
  if (value >= 1) return Number(value.toFixed(1)).toString();
  return Number(value.toFixed(2)).toString();
}
function roundDisplayPoints(raw) {
  if (raw >= 10) return Math.round(raw);
  if (raw >= 1) return Math.round(raw * 10) / 10;
  return Math.round(raw * 100) / 100;
}
function formatScaledPoints(raw) {
  const rounded = roundDisplayPoints(raw);
  const text = rounded === 0 && raw > 0 ? "<0.01" : formatEstimatedPoints(rounded);
  return { points: rounded, text };
}
function clampImageBatch(count) {
  const batch = Number.parseInt(String(count ?? 1), 10);
  return Math.min(4, Math.max(1, Number.isFinite(batch) && batch > 0 ? batch : 1));
}
function tierMatchesDimensions(tierWhen, dimensions) {
  if (!tierWhen || typeof tierWhen !== "object") return false;
  for (const [key, expectedRaw] of Object.entries(dimensions)) {
    if (expectedRaw === void 0 || expectedRaw === null || expectedRaw === "") continue;
    if (!Object.prototype.hasOwnProperty.call(tierWhen, key)) continue;
    const actualRaw = tierWhen[key];
    if (actualRaw === void 0 || actualRaw === null || actualRaw === "") return false;
    const actual = String(actualRaw).trim().toLowerCase();
    const expected = String(expectedRaw).trim().toLowerCase();
    if (actual === expected) continue;
    if (key === "sound") {
      const norm = (v) => v === "true" || v === "on" || v === "1" || v === "yes" ? "true" : v === "false" || v === "off" || v === "0" || v === "no" ? "false" : v;
      if (norm(actual) === norm(expected)) continue;
    }
    return false;
  }
  return true;
}
function estimateChannelMediaCost(input = {}) {
  const kind = input?.kind === "video" ? "video" : "image";
  const pricing = input?.pricing && typeof input.pricing === "object" ? input.pricing : null;
  const dimensions = input?.dimensions && typeof input.dimensions === "object" ? input.dimensions : {};
  const batch = kind === "image" ? clampImageBatch(input?.count) : 1;
  const numericDuration = input?.duration === void 0 || input?.duration === null || input?.duration === "" ? NaN : Number(input.duration);
  const hasPositiveDuration = Number.isFinite(numericDuration) && numericDuration > 0;
  const isPerSecond = Boolean(pricing && (pricing.quoteUnit === "second" || pricing.billingMode === "per_second"));
  if (!pricing) {
    if (typeof input?.points !== "number" || !Number.isFinite(input.points) || input.points < 0) return null;
    const scaled = formatScaledPoints(input.points * batch);
    return { mode: "exact", points: scaled.points, text: scaled.text };
  }
  if (Array.isArray(pricing.tiers) && pricing.tiers.length > 0) {
    const matched = pricing.tiers.filter((tier) => tierMatchesDimensions(tier?.when, dimensions));
    if (matched.length === 0) return null;
    const rawValues = matched.map((tier) => {
      if (kind === "video" && isPerSecond) {
        if (hasPositiveDuration) {
          if (typeof tier.unitUsd === "number" && Number.isFinite(tier.unitUsd) && tier.unitUsd >= 0) {
            return tier.unitUsd * numericDuration * USD_TO_POINTS_RATE;
          }
          if (typeof tier.points === "number" && Number.isFinite(tier.points) && tier.points >= 0) {
            return tier.points / POINTS_REFERENCE_SECONDS * numericDuration;
          }
          return NaN;
        }
        if (typeof tier.points === "number" && Number.isFinite(tier.points) && tier.points >= 0) return tier.points;
        return typeof tier.unitUsd === "number" && Number.isFinite(tier.unitUsd) && tier.unitUsd >= 0 ? tier.unitUsd * POINTS_REFERENCE_SECONDS * USD_TO_POINTS_RATE : NaN;
      }
      return typeof tier.points === "number" && Number.isFinite(tier.points) && tier.points >= 0 ? tier.points * batch : NaN;
    }).filter((v) => Number.isFinite(v));
    if (rawValues.length === 0) return null;
    const minRaw = Math.min(...rawValues);
    const maxRaw = Math.max(...rawValues);
    const minScaled = formatScaledPoints(minRaw);
    const maxScaled = formatScaledPoints(maxRaw);
    const suffix = kind === "video" && isPerSecond && !hasPositiveDuration ? "/5\u79D2" : void 0;
    if (minScaled.points === maxScaled.points) {
      return {
        mode: suffix ? "rate" : "exact",
        points: minScaled.points,
        text: minScaled.text,
        ...suffix ? { suffix } : {}
      };
    }
    return {
      mode: "range",
      min: minScaled.points,
      max: maxScaled.points,
      text: `${minScaled.text}\u2013${maxScaled.text}`,
      ...suffix ? { suffix } : {}
    };
  }
  if (kind === "video" && isPerSecond) {
    if (hasPositiveDuration) {
      const unitUsd = pricing.effectiveUnitPriceUsd;
      const est5s = pricing.pointsEstimate;
      let raw = NaN;
      if (typeof unitUsd === "number" && Number.isFinite(unitUsd) && unitUsd >= 0) {
        raw = unitUsd * numericDuration * USD_TO_POINTS_RATE;
      } else if (typeof est5s === "number" && Number.isFinite(est5s) && est5s >= 0) {
        raw = est5s / POINTS_REFERENCE_SECONDS * numericDuration;
      }
      if (Number.isFinite(raw)) {
        const scaled = formatScaledPoints(raw);
        return { mode: "exact", points: scaled.points, text: scaled.text };
      }
    }
    if (pricing.pointsRange && typeof pricing.pointsRange.min === "number" && Number.isFinite(pricing.pointsRange.min) && typeof pricing.pointsRange.max === "number" && Number.isFinite(pricing.pointsRange.max)) {
      const minScaled = formatScaledPoints(pricing.pointsRange.min);
      const maxScaled = formatScaledPoints(pricing.pointsRange.max);
      return {
        mode: "range",
        min: minScaled.points,
        max: maxScaled.points,
        text: minScaled.points === maxScaled.points ? minScaled.text : `${minScaled.text}\u2013${maxScaled.text}`,
        suffix: "/5\u79D2"
      };
    }
    if (typeof pricing.pointsEstimate === "number" && Number.isFinite(pricing.pointsEstimate) && pricing.pointsEstimate >= 0) {
      const scaled = formatScaledPoints(pricing.pointsEstimate);
      return { mode: "rate", points: scaled.points, text: scaled.text, suffix: "/5\u79D2" };
    }
    return {
      mode: "note",
      text: typeof pricing.pointsNote === "string" && pricing.pointsNote.trim() ? pricing.pointsNote.trim() : "\u6309\u79D2\u8BA1\u8D39"
    };
  }
  if (typeof pricing.pointsEstimate === "number" && Number.isFinite(pricing.pointsEstimate) && pricing.pointsEstimate >= 0) {
    const scaled = formatScaledPoints(pricing.pointsEstimate * batch);
    return { mode: "exact", points: scaled.points, text: scaled.text };
  }
  if (pricing.pointsRange && typeof pricing.pointsRange.min === "number" && Number.isFinite(pricing.pointsRange.min) && typeof pricing.pointsRange.max === "number" && Number.isFinite(pricing.pointsRange.max)) {
    const minScaled = formatScaledPoints(pricing.pointsRange.min * batch);
    const maxScaled = formatScaledPoints(pricing.pointsRange.max * batch);
    return {
      mode: minScaled.points === maxScaled.points ? "exact" : "range",
      min: minScaled.points,
      max: maxScaled.points,
      ...minScaled.points === maxScaled.points ? { points: minScaled.points } : {},
      text: minScaled.points === maxScaled.points ? minScaled.text : `${minScaled.text}\u2013${maxScaled.text}`
    };
  }
  if (typeof pricing.pointsNote === "string" && pricing.pointsNote.trim()) {
    return { mode: "note", text: pricing.pointsNote.trim() };
  }
  if (pricing.quoteKind === "token" || pricing.billingMode === "per_token") {
    return { mode: "note", text: "\u6309\u8BCD\u5143\u8BA1\u8D39" };
  }
  if (pricing.quoteKind === "dynamic") {
    return { mode: "note", text: "\u52A8\u6001\u8BA1\u4EF7" };
  }
  if (typeof input?.points === "number" && Number.isFinite(input.points) && input.points >= 0) {
    const scaled = formatScaledPoints(input.points * batch);
    return { mode: "exact", points: scaled.points, text: scaled.text };
  }
  return null;
}

// src/model-contracts/reference-duration.js
var REFERENCE_DURATION_EXCLUDED_OPERATIONS = /* @__PURE__ */ new Set([
  "video_extend",
  "digital_human",
  "avatar",
  "video_upscale"
]);
var DURATION_ALIGN_EPS = 1e-9;
var DURATION_ROUND_TOLERANCE = 0.05;
function formatCompactVideoDuration(durationSec) {
  if (typeof durationSec !== "number" || !Number.isFinite(durationSec) || durationSec <= 0) {
    return null;
  }
  if (durationSec < 60) {
    const rounded = Math.round(durationSec);
    if (Math.abs(durationSec - rounded) < DURATION_ROUND_TOLERANCE) {
      return `${Math.max(1, rounded)}s`;
    }
    return `${Number(durationSec.toFixed(1))}s`;
  }
  const totalSec = Math.round(durationSec);
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
function resolveReferenceDurationAlignment(input = {}) {
  const opId = typeof input?.operationId === "string" ? input.operationId.trim() : "";
  if (opId && REFERENCE_DURATION_EXCLUDED_OPERATIONS.has(opId)) {
    return { available: false, reason: "operation_excluded" };
  }
  const rawDurations = Array.isArray(input?.referenceDurations) ? input.referenceDurations : [];
  const valid = rawDurations.filter((d) => typeof d === "number" && Number.isFinite(d) && d > 0);
  if (valid.length === 0) {
    return { available: false, reason: "no_reference_video" };
  }
  const maxRefDurationSec = Math.max(...valid);
  const totalRefDurationSec = valid.reduce((sum, d) => sum + d, 0);
  const combinedMax = typeof input?.combinedOutputMaxDurationSec === "number" && Number.isFinite(input.combinedOutputMaxDurationSec) ? input.combinedOutputMaxDurationSec : Number.POSITIVE_INFINITY;
  const combinedRemaining = Number.isFinite(combinedMax) ? combinedMax - totalRefDurationSec : Number.POSITIVE_INFINITY;
  const schema = input?.durationSchema && typeof input.durationSchema === "object" ? input.durationSchema : null;
  if (!schema) {
    return { available: false, reason: "no_numeric_duration" };
  }
  const rawRange = schema.range && typeof schema.range === "object" ? schema.range : null;
  const rangeMin = Number(rawRange?.min);
  const rangeMax = Number(rawRange?.max);
  const rangeStep = Number(rawRange?.step) > 0 ? Number(rawRange.step) : 1;
  const hasRange = Boolean(rawRange && Number.isFinite(rangeMin) && Number.isFinite(rangeMax) && rangeMin > 0 && rangeMax >= rangeMin);
  const currentNumeric = input?.currentDuration === void 0 || input?.currentDuration === null || input?.currentDuration === "" ? Number.NaN : Number(input.currentDuration);
  if (hasRange) {
    if (rangeMin === rangeMax) {
      return { available: false, reason: "fixed_duration" };
    }
    const effectiveMax = Math.min(rangeMax, combinedRemaining);
    const maxLattice = rangeMin + Math.floor((effectiveMax - rangeMin + DURATION_ALIGN_EPS) / rangeStep) * rangeStep;
    if (effectiveMax < rangeMin - DURATION_ALIGN_EPS || maxLattice < rangeMin - DURATION_ALIGN_EPS) {
      return {
        available: true,
        disabled: true,
        targetDuration: null,
        maxRefDurationSec,
        clamped: true,
        clampedBy: "combined_limit",
        label: `\u81EA\u52A8 (${Math.max(1, Math.ceil(Math.max(0, maxRefDurationSec - DURATION_ROUND_TOLERANCE)))}s)`,
        alreadyAligned: false,
        reason: "combined_limit_exceeded",
        message: "\u53C2\u8003\u89C6\u9891\u603B\u65F6\u957F\u5DF2\u8D85\u51FA\u6A21\u578B\u8054\u5408\u4E0A\u9650"
      };
    }
    const desired = Math.ceil(Math.max(0, maxRefDurationSec - DURATION_ROUND_TOLERANCE));
    const snappedUp = desired <= rangeMin ? rangeMin : rangeMin + Math.ceil((desired - rangeMin - DURATION_ALIGN_EPS) / rangeStep) * rangeStep;
    const alignedDuration2 = Number(Math.min(maxLattice, Math.max(rangeMin, snappedUp)).toFixed(6));
    const clamped2 = alignedDuration2 < maxRefDurationSec - DURATION_ROUND_TOLERANCE;
    const clampedBy2 = !clamped2 ? null : combinedRemaining < rangeMax - DURATION_ALIGN_EPS ? "combined_limit" : "model_max";
    return {
      available: true,
      disabled: false,
      targetDuration: alignedDuration2,
      maxRefDurationSec,
      clamped: clamped2,
      clampedBy: clampedBy2,
      label: `\u81EA\u52A8 (${alignedDuration2}s)`,
      alreadyAligned: Number.isFinite(currentNumeric) && currentNumeric === alignedDuration2
    };
  }
  const rawOptions = Array.isArray(schema.options) ? schema.options : [];
  const positiveOptions = [...new Set(
    rawOptions.map((item) => Number(item && typeof item === "object" ? item.value : item)).filter((val) => Number.isFinite(val) && val > 0)
  )].sort((a, b) => a - b);
  if (positiveOptions.length === 0) {
    return { available: false, reason: "no_numeric_duration" };
  }
  if (positiveOptions.length <= 1) {
    return { available: false, reason: "fixed_duration" };
  }
  const admissible = positiveOptions.filter((val) => val <= combinedRemaining + DURATION_ALIGN_EPS);
  if (admissible.length === 0) {
    return {
      available: true,
      disabled: true,
      targetDuration: null,
      maxRefDurationSec,
      clamped: true,
      clampedBy: "combined_limit",
      label: `\u81EA\u52A8 (${Math.max(1, Math.ceil(Math.max(0, maxRefDurationSec - DURATION_ROUND_TOLERANCE)))}s)`,
      alreadyAligned: false,
      reason: "combined_limit_exceeded",
      message: "\u53C2\u8003\u89C6\u9891\u603B\u65F6\u957F\u5DF2\u8D85\u51FA\u6A21\u578B\u8054\u5408\u4E0A\u9650"
    };
  }
  const modelMax = positiveOptions[positiveOptions.length - 1];
  const alignedDuration = admissible.find((val) => val >= maxRefDurationSec - DURATION_ROUND_TOLERANCE) ?? admissible[admissible.length - 1];
  const clamped = alignedDuration < maxRefDurationSec - DURATION_ROUND_TOLERANCE;
  const clampedBy = !clamped ? null : combinedRemaining < modelMax - DURATION_ALIGN_EPS ? "combined_limit" : "model_max";
  return {
    available: true,
    disabled: false,
    targetDuration: alignedDuration,
    maxRefDurationSec,
    clamped,
    clampedBy,
    label: `\u81EA\u52A8 (${alignedDuration}s)`,
    alreadyAligned: Number.isFinite(currentNumeric) && currentNumeric === alignedDuration
  };
}

// src/model-contracts.js
var LEGACY_OPERATION_MAP = Object.freeze({
  reference: "video_multi_ref",
  first_last_frame: "first_last_frame",
  first_frame: "first_frame",
  end_frame: "end_frame",
  endframe: "end_frame",
  "end-frame": "end_frame",
  text_to_video: "text_to_video",
  i2v: "first_frame",
  t2v: "text_to_video",
  flf: "first_last_frame",
  avatar: "digital_human",
  digital_human: "digital_human",
  tts: "text_to_speech",
  asr: "speech_to_text",
  stt: "speech_to_text",
  music: "text_to_music",
  t2i: "text_to_image",
  i2i: "image_to_image",
  image_edit: "multi_reference"
});
function mapLegacyOperation(raw) {
  const key = String(raw ?? "").trim();
  if (!key) return "";
  return Object.prototype.hasOwnProperty.call(LEGACY_OPERATION_MAP, key) ? LEGACY_OPERATION_MAP[key] : key;
}
var BYOK_DEFAULT_BADGE = "\u81EA\u5907 API Key / \u76F4\u8FDE\u4E13\u7EBF";
var BYOK_PROVIDER_DISPLAY_MAP = Object.freeze({
  fal: Object.freeze({
    id: "byok-fal",
    label: "\u6211\u7684 fal.ai",
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: "\u6309\u9700\u81EA\u4ED8",
    provider: "fal-ai"
  }),
  openai: Object.freeze({
    id: "byok-openai",
    label: "\u6211\u7684 OpenAI",
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: "\u6309\u9700\u81EA\u4ED8",
    provider: "openai"
  }),
  openrouter: Object.freeze({
    id: "byok-openrouter",
    label: "\u6211\u7684 OpenRouter",
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: "\u6309\u9700\u81EA\u4ED8",
    provider: "custom-http"
  }),
  siliconflow: Object.freeze({
    id: "byok-siliconflow",
    label: "\u6211\u7684 SiliconFlow",
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: "\u6309\u9700\u81EA\u4ED8",
    provider: "custom-http"
  }),
  custom: Object.freeze({
    id: "byok-custom",
    label: "\u6211\u7684 \u81EA\u5EFA\u7AEF\u70B9",
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: "\u5185\u90E8\u4E13\u7EBF",
    provider: "custom-http"
  })
});
function parseModelAndGroup(input, options = {}) {
  if (typeof input !== "string") return { modelId: "", group: null };
  const trimmed = input.trim();
  if (!trimmed) return { modelId: "", group: null };
  const normalize = typeof options?.normalizeModelId === "function" ? options.normalizeModelId : (id) => id;
  const strictSingleAt = options?.strictSingleAt === true;
  const atIndex = trimmed.indexOf("@");
  if (atIndex < 0) {
    return { modelId: normalize(trimmed), group: null };
  }
  if (strictSingleAt && atIndex !== trimmed.lastIndexOf("@")) {
    return { modelId: "", group: null };
  }
  const rawModel = trimmed.slice(0, atIndex).trim();
  const rawGroup = trimmed.slice(atIndex + 1).trim();
  const modelId = rawModel ? normalize(rawModel) : "";
  if (strictSingleAt && !modelId) {
    return { modelId: "", group: null };
  }
  return {
    modelId,
    group: rawGroup || null
  };
}
function normalizedGroupId(value) {
  const id = typeof value === "string" ? value.trim() : "";
  return id && id !== "auto" ? id : void 0;
}
function readChannelRouting(routing, inlineGroup) {
  const row = routing && typeof routing === "object" && !Array.isArray(routing) ? routing : void 0;
  const channelGroupId = normalizedGroupId(row?.channelGroupId);
  const legacyGroup = normalizedGroupId(row?.group);
  const modelGroup = normalizedGroupId(inlineGroup);
  const allowedGroups = (Array.isArray(row?.allowedGroups) ? row.allowedGroups : []).map(normalizedGroupId).filter((id) => id !== void 0);
  const requestedGroups = [
    ...new Set(
      [channelGroupId, ...allowedGroups, legacyGroup, modelGroup].filter((id) => id !== void 0)
    )
  ];
  const rawStrategy = row?.strategy;
  const strategy = rawStrategy === "auto" || rawStrategy === "cost_first" || rawStrategy === "stability_first" ? rawStrategy : void 0;
  return {
    channelGroupId,
    allowedGroups,
    requestedGroups,
    strategy,
    sourceType: row?.sourceType,
    pinnedGroup: channelGroupId ?? legacyGroup ?? modelGroup
  };
}
function isByokGroup(groupOrId) {
  if (typeof groupOrId === "string") return groupOrId.startsWith("byok-");
  return Boolean(
    groupOrId && (groupOrId.category === "byok" || groupOrId.sourceType === "byok" || groupOrId.id?.startsWith("byok-"))
  );
}
function isChannelGroupAvailable(group) {
  return group.enabled !== false && group.isAvailable !== false;
}
function findDefaultChannelGroup(groups) {
  const defaults = groups.filter(
    (group) => group.default === true && isChannelGroupAvailable(group) && !isByokGroup(group)
  );
  return defaults.length === 1 ? defaults[0] : void 0;
}
function findSelectedChannelGroup(groups, routing, inlineGroup, requireConsistentSelection = false) {
  const { requestedGroups, sourceType } = readChannelRouting(routing, inlineGroup);
  if (!requestedGroups.length) return void 0;
  const available = groups.filter(
    (group) => isChannelGroupAvailable(group) && (sourceType !== "byok" || isByokGroup(group))
  );
  const matches = requestedGroups.map((id) => {
    const exact = groups.find((group) => group.id === id);
    return exact ? available.filter((group) => group === exact) : available.filter((group) => group.wireGroup === id);
  });
  if (!requireConsistentSelection) {
    return matches.find((candidates) => candidates.length)?.[0];
  }
  const consistent = available.filter(
    (group) => matches.every((candidates) => candidates.includes(group))
  );
  return consistent.length === 1 ? consistent[0] : void 0;
}
var MAX_GENERATION_ERROR_OPERATIONS = 20;
var MAX_GENERATION_ERROR_SUGGESTED_GROUPS = 12;
var MAX_GENERATION_ERROR_DEPTH = 3;
var IGNORED_GENERATION_WRAPPER_CODES = /* @__PURE__ */ new Set(["ADAPTER_FAILED", "adapter-failed"]);
var ALLOWED_QUOTE_KINDS = /* @__PURE__ */ new Set(["fixed", "linear", "tiered", "token", "dynamic"]);
function readTrimmedText(value) {
  if (typeof value !== "string") return void 0;
  const trimmed = value.trim();
  return trimmed ? trimmed : void 0;
}
function asPlainRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function parseJsonEnvelope(value) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed || trimmed[0] !== "{" && trimmed[0] !== "[") return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}
function sanitizeNumericRange(raw) {
  const row = asPlainRecord(raw);
  if (!row) return void 0;
  if (typeof row.min === "number" && Number.isFinite(row.min) && typeof row.max === "number" && Number.isFinite(row.max)) {
    return { min: row.min, max: row.max };
  }
  return void 0;
}
function sanitizePricingTiers(raw) {
  if (!Array.isArray(raw)) return void 0;
  const out = [];
  for (const item of raw) {
    if (out.length >= 16) break;
    const rec = asPlainRecord(item);
    const unitUsd = rec?.unitUsd ?? rec?.unit_usd;
    const points = rec?.points;
    if (!rec || typeof unitUsd !== "number" || !Number.isFinite(unitUsd) || typeof points !== "number" || !Number.isFinite(points)) {
      continue;
    }
    const whenRow = asPlainRecord(rec.when);
    const when = {};
    if (whenRow) {
      for (const [k, v] of Object.entries(whenRow)) {
        if (typeof v === "string" && v.trim()) when[k] = v.trim();
        else if (typeof v === "boolean" || typeof v === "number" && Number.isFinite(v)) when[k] = v;
      }
    }
    const tier = readTrimmedText(rec.tier);
    out.push({ ...tier ? { tier } : {}, when, unitUsd, points });
  }
  return out.length > 0 ? out : void 0;
}
function sanitizeNumberMap(raw) {
  const row = asPlainRecord(raw);
  if (!row) return void 0;
  const out = {};
  for (const [key, val] of Object.entries(row)) {
    if (Object.keys(out).length >= 16) break;
    if (typeof val === "number" && Number.isFinite(val)) out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : void 0;
}
var PRICING_NUMERIC_KEYS = Object.freeze([
  ["unitPriceUsd", "unit_price_usd"],
  ["groupRatio", "group_ratio"],
  ["pointsEstimate", "points_estimate"],
  ["effectiveUnitPriceUsd", "effective_unit_price_usd"],
  ["discountRate", "discount_rate"],
  ["priceRatio", "price_ratio"],
  ["sortWeight", "sort_weight"]
]);
function sanitizeGenerationPricing(raw) {
  const row = asPlainRecord(raw);
  if (!row) return void 0;
  const out = {};
  const billingMode = readTrimmedText(row.billingMode ?? row.billing_mode);
  if (billingMode) out.billingMode = billingMode;
  for (const [camel, snake] of PRICING_NUMERIC_KEYS) {
    const val = Object.prototype.hasOwnProperty.call(row, camel) ? row[camel] : row[snake];
    if (val === null) {
      out[camel] = null;
    } else if (typeof val === "number" && Number.isFinite(val)) {
      out[camel] = val;
    }
  }
  const pointsNote = readTrimmedText(row.pointsNote ?? row.points_note);
  if (pointsNote) out.pointsNote = pointsNote;
  const quoteKind = readTrimmedText(row.quoteKind ?? row.quote_kind);
  if (quoteKind && ALLOWED_QUOTE_KINDS.has(quoteKind)) out.quoteKind = quoteKind;
  const quoteUnit = readTrimmedText(row.quoteUnit ?? row.quote_unit);
  if (quoteUnit) out.quoteUnit = quoteUnit;
  const pointsRange = sanitizeNumericRange(row.pointsRange ?? row.points_range);
  if (pointsRange) out.pointsRange = pointsRange;
  const unitPriceRangeUsd = sanitizeNumericRange(row.unitPriceRangeUsd ?? row.unit_price_range_usd);
  if (unitPriceRangeUsd) out.unitPriceRangeUsd = unitPriceRangeUsd;
  const tiers = sanitizePricingTiers(row.tiers);
  if (tiers) out.tiers = tiers;
  const tokenRates = sanitizeNumberMap(row.tokenRates ?? row.token_rates);
  if (tokenRates) out.tokenRates = tokenRates;
  return Object.keys(out).length > 0 ? out : void 0;
}
function buildOperationEntry(id, rawLabel, rawLabelEn, options) {
  const approved = typeof options?.resolveLabel === "function" ? options.resolveLabel(id) : void 0;
  const label = rawLabel || approved || id;
  const resolvedEn = rawLabelEn || (typeof options?.resolveLabelEn === "function" ? options.resolveLabelEn(id, label) : void 0);
  return {
    id,
    label,
    ...resolvedEn && resolvedEn !== label ? { labelEn: resolvedEn } : {}
  };
}
function parseGenerationOperationsList(raw, options) {
  if (!Array.isArray(raw)) return void 0;
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of raw) {
    if (out.length >= MAX_GENERATION_ERROR_OPERATIONS) break;
    if (typeof item === "string") {
      const id2 = readTrimmedText(item);
      if (!id2 || seen.has(id2)) continue;
      seen.add(id2);
      out.push(buildOperationEntry(id2, void 0, void 0, options));
      continue;
    }
    const row = asPlainRecord(item);
    if (!row) continue;
    const id = readTrimmedText(row.id ?? row.operation ?? row.operation_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(
      buildOperationEntry(
        id,
        readTrimmedText(row.label),
        readTrimmedText(row.labelEn ?? row.label_en),
        options
      )
    );
  }
  return out.length > 0 ? out : void 0;
}
function parseGenerationSuggestedGroups(raw, options) {
  if (!Array.isArray(raw)) return void 0;
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of raw) {
    if (out.length >= MAX_GENERATION_ERROR_SUGGESTED_GROUPS) break;
    if (typeof item === "string") {
      const id2 = readTrimmedText(item);
      if (!id2 || seen.has(id2)) continue;
      seen.add(id2);
      out.push({ id: id2, label: id2 });
      continue;
    }
    const row = asPlainRecord(item);
    if (!row) continue;
    const id = readTrimmedText(
      row.id ?? row.group ?? row.groupId ?? row.group_id ?? row.wireGroup ?? row.wire_group
    );
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = readTrimmedText(row.label ?? row.groupLabel ?? row.group_label) || id;
    const wireGroup = readTrimmedText(row.wireGroup ?? row.wire_group);
    const badge = readTrimmedText(row.badge);
    const pricing = sanitizeGenerationPricing(row.pricing);
    const supportedOperations = parseGenerationOperationsList(
      row.supportedOperations ?? row.supported_operations,
      options
    );
    out.push({
      id,
      label,
      ...wireGroup ? { wireGroup } : {},
      ...badge ? { badge } : {},
      ...row.default === true ? { default: true } : {},
      ...pricing ? { pricing } : {},
      ...supportedOperations ? { supportedOperations } : {}
    });
  }
  return out.length > 0 ? out : void 0;
}
function extractGenerationErrorRecord(raw, options) {
  const parsed = parseJsonEnvelope(raw);
  const src = asPlainRecord(parsed);
  if (!src || src instanceof Error) return void 0;
  const rawCode = readTrimmedText(src.code ?? src.errorCode ?? src.error_code);
  const code = rawCode && !IGNORED_GENERATION_WRAPPER_CODES.has(rawCode) && !/\s/.test(rawCode) ? rawCode.slice(0, 80) : void 0;
  const model = readTrimmedText(src.model ?? src.modelId ?? src.model_id);
  const group = readTrimmedText(
    src.group ?? src.groupId ?? src.group_id ?? src.channelGroup ?? src.channel_group
  );
  const groupLabel = readTrimmedText(src.groupLabel ?? src.group_label);
  const rawOperation = readTrimmedText(src.operation ?? src.operationId ?? src.operation_id);
  const operation = rawOperation ? mapLegacyOperation(rawOperation) || rawOperation : void 0;
  const opLabelLookup = options?.resolveOperationLabel ?? options?.resolveLabel;
  const operationLabel = readTrimmedText(src.operationLabel ?? src.operation_label) ?? (operation && typeof opLabelLookup === "function" ? opLabelLookup(operation) : void 0);
  const supportedOperations = parseGenerationOperationsList(
    src.supportedOperations ?? src.supported_operations,
    options
  );
  const suggestedGroups = parseGenerationSuggestedGroups(
    src.suggestedGroups ?? src.suggested_groups,
    options
  );
  const pricing = sanitizeGenerationPricing(src.pricing);
  const hasStructuredSignal = Boolean(
    model || group || groupLabel || operation || operationLabel || supportedOperations || suggestedGroups || pricing
  );
  if (!hasStructuredSignal) return void 0;
  return {
    ...code ? { code } : {},
    ...model ? { model } : {},
    ...group ? { group } : {},
    ...groupLabel ? { groupLabel } : {},
    ...operation ? { operation } : {},
    ...operationLabel ? { operationLabel } : {},
    ...supportedOperations ? { supportedOperations } : {},
    ...suggestedGroups ? { suggestedGroups } : {},
    ...pricing ? { pricing } : {}
  };
}
function formatChannelGroupDisplayLabel(label, modelContext) {
  const raw = typeof label === "string" ? label.trim() : "";
  if (!raw) return "";
  let compact = raw;
  let previous = "";
  while (compact !== previous) {
    previous = compact;
    compact = compact.replace(/\s*[（(]([^（）()]*)[）)]\s*$/u, (whole, inner) => {
      if (inner.trim().length <= 5) return whole;
      return "";
    }).trim();
  }
  if (!compact) return raw;
  if (modelContext && typeof modelContext === "object") {
    const fullPrefixes = [];
    const partialPrefixes = [];
    const addCandidate = (target, value) => {
      const cleaned = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
      if (cleaned && !target.includes(cleaned)) target.push(cleaned);
    };
    const rawName = typeof modelContext.modelName === "string" ? modelContext.modelName.trim() : "";
    const rawId = typeof modelContext.modelId === "string" ? modelContext.modelId.trim() : "";
    const idSpaced = rawId.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
    if (rawName) {
      addCandidate(fullPrefixes, rawName);
      const tokens = rawName.split(/\s+/).filter(Boolean);
      if (tokens.length >= 3) addCandidate(partialPrefixes, `${tokens[0]} ${tokens[1]}`);
      if (tokens.length >= 2 && /[a-z]/i.test(tokens[0]) && tokens[0].length >= 2) {
        addCandidate(partialPrefixes, tokens[0]);
      }
    }
    if (idSpaced) {
      addCandidate(fullPrefixes, idSpaced);
      const tokens = idSpaced.split(/\s+/).filter(Boolean);
      if (tokens.length >= 3) addCandidate(partialPrefixes, `${tokens[0]} ${tokens[1]}`);
      if (tokens.length >= 2 && /[a-z]/i.test(tokens[0]) && tokens[0].length >= 2) {
        addCandidate(partialPrefixes, tokens[0]);
      }
    }
    if (/\bh3\b/i.test(`${rawName} ${idSpaced}`)) {
      addCandidate(partialPrefixes, "H3 \u89C6\u9891");
      addCandidate(partialPrefixes, "H3");
    }
    const candidates = [
      ...fullPrefixes.map((text) => ({ text, allowAnyRemainder: true })),
      ...partialPrefixes.map((text) => ({ text, allowAnyRemainder: false }))
    ].sort((a, b) => b.text.length - a.text.length);
    for (const candidate of candidates) {
      const escaped = candidate.text.split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
      const pattern = new RegExp(`^${escaped}\\s+(.+)$`, "i");
      const match = compact.match(pattern);
      if (!match) continue;
      const remainder = match[1].trim();
      if (!remainder || /^[（()）、，,;；·・/\-]/.test(remainder)) continue;
      if (candidate.allowAnyRemainder || /^(?:\d+[pPkK]\b|[\u4e00-\u9fff])/.test(remainder)) {
        compact = remainder;
        break;
      }
    }
  }
  return compact || raw;
}
function formatOptionLabel(name, value) {
  if (name === "aspectRatio") {
    return value === "adaptive" || value === "auto" ? "\u81EA\u9002\u5E94" : String(value);
  }
  if (name === "duration") {
    if (value === -1 || value === "-1" || value === "auto") return "\u81EA\u52A8";
    const raw = String(value).trim();
    return /s$/i.test(raw) ? raw : `${raw}s`;
  }
  if (typeof value === "boolean") return value ? "\u5F00\u542F" : "\u5173\u95ED";
  return String(value);
}
function formatPriceChip(rate) {
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate === 1) return "";
  if (rate < 1) return `${Math.round(rate * 100) / 10}\u6298`;
  return `\xD7${Math.round(rate * 100) / 100}`;
}
function formatPriceLabel(pricing, options) {
  const emptyLabel = typeof options?.emptyLabel === "string" ? options.emptyLabel : "\u5F53\u524D\u53C2\u6570\u4E0D\u652F\u6301\u62A5\u4EF7";
  const value = pricing?.pointsEstimate;
  if (typeof value === "number" && Number.isFinite(value)) return `\u2248${value} \u79EF\u5206`;
  const bounds = pricing?.pointsRange;
  if (bounds && typeof bounds.min === "number" && Number.isFinite(bounds.min) && typeof bounds.max === "number" && Number.isFinite(bounds.max)) {
    return bounds.min === bounds.max ? `\u2248${bounds.min} \u79EF\u5206` : `\u2248${bounds.min}\u2013${bounds.max} \u79EF\u5206`;
  }
  const note = pricing?.pointsNote;
  if (typeof note === "string" && note.trim()) return note.trim();
  const ratio = pricing?.priceRatio;
  if (typeof ratio === "number" && Number.isFinite(ratio)) {
    return `\xD7${Math.round(ratio * 100) / 100} \u500D\u7387`;
  }
  return emptyLabel;
}
function formatBillingLabel(billingMode) {
  if (billingMode === "per_second") return "\u6309\u79D2\u8BA1\u8D39";
  if (billingMode === "per_task") return "\u6309\u6761\u8BA1\u8D39";
  if (billingMode === "per_token") return "\u6309\u91CF\u8BA1\u8D39";
  return "";
}
function formatPointsLabel(pointsEstimate) {
  return typeof pointsEstimate === "number" && Number.isFinite(pointsEstimate) ? `\u2248${pointsEstimate} \u79EF\u5206` : "\u5F53\u524D\u53C2\u6570\u4E0D\u652F\u6301\u62A5\u4EF7";
}
export {
  ALLOWED_QUOTE_KINDS,
  ASPECT_RATIO_GEOMETRIES,
  BYOK_DEFAULT_BADGE,
  BYOK_PROVIDER_DISPLAY_MAP,
  CORE_CURATED_MEDIA_PARAMS,
  DEFAULT_ASPECT_RATIO_GEOMETRY,
  IGNORED_GENERATION_WRAPPER_CODES,
  IMAGE_BACKGROUND_LABELS,
  IMAGE_QUALITY_POPOVER_LABELS,
  IMAGE_QUALITY_SUMMARY_LABELS,
  KNOWN_DEFERRED_ADVANCED_PARAMS,
  LEGACY_OPERATION_MAP,
  MAX_GENERATION_ERROR_DEPTH,
  MAX_GENERATION_ERROR_OPERATIONS,
  MAX_GENERATION_ERROR_SUGGESTED_GROUPS,
  POINTS_REFERENCE_SECONDS,
  SUPPORTED_ASPECT_RATIOS,
  USD_TO_POINTS_RATE,
  estimateChannelMediaCost,
  extractGenerationErrorRecord,
  findDefaultChannelGroup,
  findSelectedChannelGroup,
  formatBillingLabel,
  formatChannelGroupDisplayLabel,
  formatCompactVideoDuration,
  formatEstimatedPoints,
  formatImageBackgroundLabel,
  formatImageQualityLabel,
  formatOptionLabel,
  formatOutputFormatLabel,
  formatPointsLabel,
  formatPriceChip,
  formatPriceLabel,
  getAspectRatioCssBox,
  getAspectRatioGeometry,
  isByokGroup,
  isChannelGroupAvailable,
  mapLegacyOperation,
  parseGenerationOperationsList,
  parseGenerationSuggestedGroups,
  parseJsonEnvelope,
  parseModelAndGroup,
  readChannelRouting,
  resolveReferenceDurationAlignment,
  sanitizeGenerationPricing
};
