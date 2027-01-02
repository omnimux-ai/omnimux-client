// Generated from @omnimux/generation-capabilities; source-sha256: 8e45fc97f05cad5f9632b2521e4e2003283c5353c54d41a2f3dc2abe835dc5e2

// src/units.js
var BYTES_PER_MB = 1024 * 1024;
function mbToBytes(maxSizeMb) {
  if (typeof maxSizeMb !== "number" || !Number.isFinite(maxSizeMb) || maxSizeMb < 0) {
    throw new TypeError(`maxSizeMb must be a non-negative finite number, got ${maxSizeMb}`);
  }
  return maxSizeMb * BYTES_PER_MB;
}
function isWithinSizeLimit(sizeBytes, maxSizeMb, exclusive = false) {
  if (typeof sizeBytes !== "number" || !Number.isFinite(sizeBytes) || sizeBytes < 0) {
    throw new TypeError(`sizeBytes must be a non-negative finite number, got ${sizeBytes}`);
  }
  return exclusive ? sizeBytes < mbToBytes(maxSizeMb) : sizeBytes <= mbToBytes(maxSizeMb);
}
function isWithinDurationLimit(durationSec, maxDurationSec) {
  if (typeof durationSec !== "number" || !Number.isFinite(durationSec) || durationSec < 0) {
    throw new TypeError(`durationSec must be a non-negative finite number, got ${durationSec}`);
  }
  if (typeof maxDurationSec !== "number" || !Number.isFinite(maxDurationSec) || maxDurationSec < 0) {
    throw new TypeError(`maxDurationSec must be a non-negative finite number, got ${maxDurationSec}`);
  }
  return durationSec <= maxDurationSec;
}

// src/codes.js
var GUARD_CODES = Object.freeze({
  // Catalog / index
  CATALOG_UNAVAILABLE: "catalog_unavailable",
  CATALOG_MALFORMED: "catalog_malformed",
  CONTRACT_MISSING: "contract_missing",
  // Model / operation admission
  UNKNOWN_MODEL: "unknown_model",
  MODEL_NOT_ADMITTED: "model_not_admitted",
  DISPOSITION_FORBIDDEN: "disposition_forbidden",
  OPERATION_REQUIRED: "operation_required",
  UNKNOWN_OPERATION: "unknown_operation",
  OPERATION_NOT_ON_MODEL: "operation_not_on_model",
  NOT_LISTED: "not_listed",
  RESEARCH_NOT_VERIFIED: "research_not_verified",
  IMPLEMENTATION_UNAVAILABLE: "implementation_unavailable",
  EXECUTION_UNAVAILABLE: "execution_unavailable",
  PROFILE_MISSING: "profile_missing",
  PROFILE_INCOMPATIBLE: "profile_incompatible",
  SEAM_MISMATCH: "seam_mismatch",
  // Slots / assets
  PROMPT_REQUIRED: "prompt_required",
  MIN_UNSATISFIED: "min_unsatisfied",
  SLOT_CAPACITY: "slot_capacity",
  ROLE_CONFLICT: "role_conflict",
  MIME_UNSUPPORTED: "mime_unsupported",
  SIZE_EXCEEDED: "size_exceeded",
  DURATION_EXCEEDED: "duration_exceeded",
  METADATA_UNKNOWN: "metadata_unknown",
  OPERATION_INCOMPATIBLE: "operation_incompatible",
  ASSET_TYPE_MISMATCH: "asset_type_mismatch",
  PARAMETER_UNSUPPORTED: "parameter_unsupported",
  // Vendor mapping
  VENDOR_FIELD_FORBIDDEN: "vendor_field_forbidden",
  LOGICAL_FIELD_FORBIDDEN: "logical_field_forbidden",
  MAPPER_INCOMPLETE: "mapper_incomplete",
  // Output
  INVALID_RESPONSE: "invalid_response",
  OUTPUT_TYPE_MISMATCH: "output_type_mismatch",
  OUTPUT_MIME_MISMATCH: "output_mime_mismatch"
});

// src/assets.js
var SLOT_ALIASES = Object.freeze({
  reference_image: Object.freeze(["reference_images"]),
  reference_images: Object.freeze(["reference_image"]),
  first_frame: Object.freeze(["first_frame_image"]),
  first_frame_image: Object.freeze(["first_frame"]),
  last_frame: Object.freeze(["last_frame_image"]),
  last_frame_image: Object.freeze(["last_frame"])
});
var MIME_ALIASES = Object.freeze({
  "audio/mp3": "audio/mpeg",
  "audio/x-wav": "audio/wav",
  "audio/x-m4a": "audio/m4a",
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/tif": "image/tiff",
  "video/mov": "video/quicktime",
  "video/x-quicktime": "video/quicktime",
  "video/m4v": "video/mp4"
});
function canonicalMime(mime) {
  const lower = mime.toLowerCase();
  return Object.prototype.hasOwnProperty.call(MIME_ALIASES, lower) ? MIME_ALIASES[
    /** @type {keyof typeof MIME_ALIASES} */
    lower
  ] : lower;
}
function getSlotAliases(slotName) {
  if (!slotName || typeof slotName !== "string") return [];
  return Object.prototype.hasOwnProperty.call(SLOT_ALIASES, slotName) ? SLOT_ALIASES[
    /** @type {keyof typeof SLOT_ALIASES} */
    slotName
  ] : [];
}
function rejection(code, message, extra) {
  return { code, message, ...extra };
}
function validateAssetAgainstSlot(asset, slot) {
  if (slot.type && asset.type && slot.type !== asset.type) {
    return {
      ok: false,
      rejection: rejection(GUARD_CODES.ASSET_TYPE_MISMATCH, `asset type ${asset.type} does not match slot ${slot.slot} type ${slot.type}`, {
        slot: slot.slot,
        assetType: asset.type,
        slotType: slot.type
      })
    };
  }
  const isTargetSlot = asset.targetSlot === slot.slot || getSlotAliases(asset.targetSlot).includes(slot.slot);
  if (slot.role && asset.role && slot.role !== asset.role && !isTargetSlot) {
    return {
      ok: false,
      rejection: rejection(GUARD_CODES.ROLE_CONFLICT, `asset role ${asset.role} does not match slot role ${slot.role}`, {
        slot: slot.slot,
        role: asset.role
      })
    };
  }
  const allowed = Array.isArray(slot.allowedMimes) ? slot.allowedMimes : null;
  if (allowed && allowed.length > 0 && asset.mime) {
    const normalized = canonicalMime(asset.mime);
    const ok = allowed.some((m) => canonicalMime(String(m)) === normalized);
    if (!ok) {
      return {
        ok: false,
        rejection: rejection(GUARD_CODES.MIME_UNSUPPORTED, `MIME ${asset.mime} not allowed for slot ${slot.slot}`, {
          slot: slot.slot,
          mime: asset.mime,
          allowedMimes: [...allowed]
        })
      };
    }
  }
  if (typeof slot.maxSizeMb === "number" && Number.isFinite(slot.maxSizeMb)) {
    if (asset.sizeBytes === void 0 || asset.sizeBytes === null) {
      return {
        ok: false,
        rejection: rejection(GUARD_CODES.METADATA_UNKNOWN, `sizeBytes unknown for slot ${slot.slot} which declares maxSizeMb=${slot.maxSizeMb}`, {
          slot: slot.slot,
          field: "sizeBytes",
          maxSizeMb: slot.maxSizeMb
        })
      };
    }
    if (!isWithinSizeLimit(asset.sizeBytes, slot.maxSizeMb, slot.maxSizeExclusive === true)) {
      return {
        ok: false,
        rejection: rejection(GUARD_CODES.SIZE_EXCEEDED, `sizeBytes ${asset.sizeBytes} exceeds slot ${slot.slot} maxSizeMb ${slot.maxSizeMb}`, {
          slot: slot.slot,
          sizeBytes: asset.sizeBytes,
          maxSizeMb: slot.maxSizeMb,
          maxSizeExclusive: slot.maxSizeExclusive === true
        })
      };
    }
  }
  if (typeof slot.maxDurationSec === "number" && Number.isFinite(slot.maxDurationSec)) {
    if (asset.durationSec === void 0 || asset.durationSec === null) {
      return {
        ok: false,
        rejection: rejection(GUARD_CODES.METADATA_UNKNOWN, `durationSec unknown for slot ${slot.slot} which declares maxDurationSec=${slot.maxDurationSec}`, {
          slot: slot.slot,
          field: "durationSec",
          maxDurationSec: slot.maxDurationSec
        })
      };
    }
    if (!isWithinDurationLimit(asset.durationSec, slot.maxDurationSec)) {
      return {
        ok: false,
        rejection: rejection(GUARD_CODES.DURATION_EXCEEDED, `durationSec ${asset.durationSec} exceeds slot ${slot.slot} max ${slot.maxDurationSec}`, {
          slot: slot.slot,
          durationSec: asset.durationSec,
          maxDurationSec: slot.maxDurationSec
        })
      };
    }
  }
  if (typeof slot.minDurationSec === "number" && Number.isFinite(slot.minDurationSec)) {
    if (asset.durationSec === void 0 || asset.durationSec === null) {
      return {
        ok: false,
        rejection: rejection(GUARD_CODES.METADATA_UNKNOWN, `durationSec unknown for slot ${slot.slot} which declares minDurationSec=${slot.minDurationSec}`, {
          slot: slot.slot,
          field: "durationSec",
          minDurationSec: slot.minDurationSec
        })
      };
    }
    if (asset.durationSec < slot.minDurationSec) {
      return {
        ok: false,
        rejection: rejection(GUARD_CODES.DURATION_EXCEEDED, `durationSec ${asset.durationSec} is below slot ${slot.slot} minimum ${slot.minDurationSec}`, {
          slot: slot.slot,
          durationSec: asset.durationSec,
          minDurationSec: slot.minDurationSec
        })
      };
    }
  }
  return { ok: true };
}
function solveAssetAssignment(operation, assets, context = {}, policy = {}) {
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) throw new TypeError("invalid assignment policy");
  const strategy = policy.strategy === void 0 ? "legacy" : policy.strategy, mode = policy.mode === void 0 ? "full" : policy.mode, maxStates = policy.maxStates === void 0 ? 1e5 : policy.maxStates;
  if (!["legacy", "strict"].includes(strategy) || !["full", "accept"].includes(mode) || !Number.isSafeInteger(maxStates) || maxStates < 1) throw new TypeError("invalid assignment policy");
  const strict = strategy === "strict";
  const slots = Array.isArray(operation?.inputs) ? operation.inputs : [];
  const groups = operation?.inputGroups ?? [];
  let visitedStates = 0, exhausted = false, seenCompletionUnproven = false;
  let failures = [];
  let ready;
  let savedPending;
  const buckets = slots.map(() => []);
  const counts = slots.map(() => 0);
  const assigned = /* @__PURE__ */ new Map();
  const maxima = slots.map((s) => s?.max === void 0 || s?.max === null ? Infinity : s.max);
  const minima = slots.map((s) => s?.min === void 0 ? 0 : s.min);
  const media2 = (assets ?? []).flatMap((asset, assetIndex) => asset && asset.type && asset.type !== "text" ? [{ asset, assetIndex }] : []);
  const slotIndices = slots.map((_, i) => i);
  const mediaSlots = slotIndices.filter((i) => slots[i]?.type !== "text" && slots[i]?.role !== "prompt");
  function failed(reasons, diagnostic) {
    const common = { bindings: [], buckets: slots.map(() => []), rejections: reasons, pending: (
      /** @type {readonly []} */
      []
    ), visitedStates, uncheckedConstraints: [] };
    return (
      /** @type {import('../types/index.js').AssignmentResult<A>} */
      diagnostic ? { ...common, status: "indeterminate", diagnostic } : { ...common, status: "rejected" }
    );
  }
  const incompatible = (message, extra = (
    /** @type {E} */
    {}
  )) => ({ code: GUARD_CODES.OPERATION_INCOMPATIBLE, message, ...extra });
  const malformed = (message, extra = {}) => failed([incompatible(message, { diagnostic: (
    /** @type {const} */
    "malformed_contract"
  ), ...extra })]);
  const countValid = (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (!Array.isArray(operation?.inputs)) return malformed("operation inputs must be an array", { field: "inputs" });
  const names = /* @__PURE__ */ new Set();
  for (const i of slotIndices) {
    const s = slots[i];
    if (!s || typeof s.slot !== "string" || !s.slot.trim() || names.has(s.slot)) return malformed("slot names must be nonempty and unique", { slotIndex: i, field: "slot" });
    names.add(s.slot);
    if (!countValid(minima[i]) || maxima[i] !== Infinity && !countValid(maxima[i]) || s.max !== void 0 && s.max !== null && !countValid(s.max) || minima[i] > maxima[i]) return malformed(`invalid count range for slot ${s.slot}`, { slotIndex: i, slot: s.slot, field: "min" });
  }
  if (!Array.isArray(groups)) return malformed("inputGroups must be an array", { field: "inputGroups" });
  for (const g of groups) {
    if (!g || !Array.isArray(g.slots) || new Set(g.slots).size !== g.slots.length || g.slots.some((name2) => !names.has(name2)) || !countValid(g.min === void 0 ? 0 : g.min) || !g.slots.length && (g.min ?? 0) > 0) return malformed("invalid input group", { field: "inputGroups" });
    const capacity = mediaSlots.filter((i) => g.slots.includes(slots[i].slot)).reduce((n, i) => n + maxima[i], 0);
    if (capacity < (g.min ?? 0)) return failed([incompatible("input group minimum exceeds available capacity", { slots: [...g.slots], min: g.min, limit: capacity })]);
  }
  function enter() {
    if (visitedStates >= maxStates) {
      exhausted = true;
      return false;
    }
    visitedStates++;
    return true;
  }
  function remember(reasons) {
    if (!failures.length) failures = reasons;
  }
  function domainCheck(asset, assetIndex, slotIndex) {
    const s = slots[slotIndex];
    const pending = [];
    const rejected = [];
    const base = { assetIndex, slotIndex, slot: s.slot };
    let testedAsset = asset;
    let testedSlot = s;
    if (s.maxSizeMb === 0 && s.maxSizeExclusive === true) rejected.push({ code: GUARD_CODES.SIZE_EXCEEDED, message: `no nonnegative size can satisfy slot ${s.slot}`, ...base, maxSizeMb: 0, maxSizeExclusive: true });
    if (s.minDurationSec !== void 0 && s.maxDurationSec !== void 0 && s.minDurationSec > s.maxDurationSec) rejected.push({ code: GUARD_CODES.DURATION_EXCEEDED, message: `slot ${s.slot} duration bounds cannot be satisfied`, ...base, diagnostic: "duration_bounds_conflict" });
    if (strict) {
      for (
        const field of
        /** @type {const} */
        ["sizeBytes", "durationSec"]
      ) {
        const value = asset[field];
        if (value !== void 0 && value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) rejected.push(incompatible(`invalid ${field} for slot ${s.slot}`, { ...base, diagnostic: (
          /** @type {const} */
          "invalid_metadata"
        ), field }));
      }
      if (asset.role && s.role && asset.role !== s.role) rejected.push({ code: GUARD_CODES.ROLE_CONFLICT, message: `asset role ${asset.role} does not match slot role ${s.role}`, ...base, role: asset.role });
      if (!asset.role && !asset.targetSlot && (s.role && s.role !== "reference" || ["first_frame", "first_frame_image", "last_frame", "last_frame_image", "source", "source_image", "source_video", "mask", "audio_track"].includes(s.slot))) pending.push({ code: GUARD_CODES.OPERATION_INCOMPATIBLE, message: `explicit intent required for slot ${s.slot}`, ...base, diagnostic: "intent_required" });
      if (Array.isArray(s.allowedMimes) && s.allowedMimes.length) {
        if (!asset.mime || !asset.mime.trim()) pending.push({ code: GUARD_CODES.METADATA_UNKNOWN, message: `MIME unknown for slot ${s.slot}`, ...base, field: "mime" });
        else testedAsset = /** @type {A} */
        { ...asset, mime: asset.mime.trim().toLowerCase() };
        testedSlot = { ...s, allowedMimes: s.allowedMimes.map((m) => m.trim().toLowerCase()) };
      }
    }
    if (asset.sizeBytes === void 0 || asset.sizeBytes === null) {
      if (typeof s.maxSizeMb === "number" && Number.isFinite(s.maxSizeMb)) {
        const check = validateAssetAgainstSlot({ ...testedAsset, durationSec: void 0 }, { ...testedSlot, minDurationSec: void 0, maxDurationSec: void 0 });
        if (!check.ok && check.rejection.code === GUARD_CODES.METADATA_UNKNOWN) pending.push({ ...check.rejection, ...base });
        testedSlot = { ...testedSlot, maxSizeMb: void 0 };
      }
    }
    if (asset.durationSec === void 0 || asset.durationSec === null) {
      if (typeof s.maxDurationSec === "number" && Number.isFinite(s.maxDurationSec) || typeof s.minDurationSec === "number" && Number.isFinite(s.minDurationSec)) {
        const check = validateAssetAgainstSlot(testedAsset, { ...testedSlot, maxSizeMb: void 0 });
        if (!check.ok && check.rejection.code === GUARD_CODES.METADATA_UNKNOWN) pending.push({ ...check.rejection, ...base });
        testedSlot = { ...testedSlot, minDurationSec: void 0, maxDurationSec: void 0 };
      }
    }
    if (!rejected.length) {
      const check = validateAssetAgainstSlot(testedAsset, testedSlot);
      if (!check.ok) rejected.push({ ...check.rejection, ...base });
    }
    return { pending, rejected };
  }
  const entries = media2.map((entry) => {
    const { asset, assetIndex } = entry;
    let candidates = mediaSlots;
    let rejected = [];
    if (asset.targetSlot) {
      candidates = mediaSlots.filter((i) => slots[i].slot === asset.targetSlot);
      if (!candidates.length) candidates = mediaSlots.filter((i) => getSlotAliases(asset.targetSlot).includes(slots[i].slot));
      if (!candidates.length) rejected.push({ code: GUARD_CODES.ROLE_CONFLICT, message: `explicit targetSlot ${asset.targetSlot} not found`, slot: asset.targetSlot, assetIndex });
    } else if (asset.role) {
      candidates = mediaSlots.filter((i) => slots[i].role === asset.role && (!slots[i].type || slots[i].type === asset.type));
      if (!candidates.length) candidates = strict ? [] : mediaSlots.filter((i) => slots[i].type === asset.type);
    } else candidates = mediaSlots.filter((i) => slots[i].type === asset.type);
    const domains = [];
    for (const i of candidates) {
      const check = domainCheck(asset, assetIndex, i);
      if (check.rejected.length) rejected.push(...check.rejected);
      else domains.push({ slotIndex: i, pending: check.pending });
    }
    if (!domains.length && !rejected.length) {
      if (asset.role) rejected.push({ code: GUARD_CODES.ROLE_CONFLICT, message: `no slot with role ${asset.role} for type ${asset.type}`, assetIndex, role: asset.role, type: (
        /** @type {string} */
        asset.type
      ) });
      else rejected.push(incompatible(`operation has no slot for type ${asset.type}`, { assetIndex, type: asset.type }));
    }
    return { ...entry, domains, rejected };
  });
  for (const e of entries) if (!e.domains.length) return failed(e.rejected);
  function validate(final) {
    const pending = final ? [...assigned.values()].flatMap((d) => d.pending) : [];
    const rejected = [];
    const uncheckedConstraints = [];
    let unproven = false;
    for (const i of mediaSlots) {
      const s = slots[i], bucket = buckets[i], current = counts[i];
      const base = { slotIndex: i, slot: s.slot };
      if (current > maxima[i]) rejected.push({ code: GUARD_CODES.SLOT_CAPACITY, message: `slot ${s.slot} is full (max ${s.max})`, ...base, max: s.max });
      if (final && mode === "full" && current < minima[i]) pending.push({ code: GUARD_CODES.MIN_UNSATISFIED, message: `slot ${s.slot} needs min ${minima[i]}, got ${current}`, ...base, min: minima[i], current });
      if (!bucket.length) continue;
      const timed = s.totalMinDurationSec !== void 0 || s.totalMaxDurationSec !== void 0 || s.combinedOutputMaxDurationSec !== void 0;
      if (!timed) continue;
      let low = 0, high = 0, unknown = false;
      for (const assetIndex of bucket) {
        const value = assets[assetIndex]?.durationSec;
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
          low += value;
          high += value;
        } else {
          unknown = true;
          low += s.minDurationSec ?? 0;
          high += s.maxDurationSec ?? Infinity;
          if (final) pending.push({ code: GUARD_CODES.METADATA_UNKNOWN, message: `durationSec unknown for slot ${s.slot} total-duration validation`, ...base, assetIndex, field: "durationSec" });
        }
      }
      const ceiling = s.totalMaxDurationSec;
      if (ceiling !== void 0 && (s.totalMaxExclusive ? low >= ceiling : low > ceiling)) rejected.push({ code: GUARD_CODES.DURATION_EXCEEDED, message: `slot ${s.slot} total duration ${low}s exceeds the documented maximum`, ...base, ...!unknown ? { totalDurationSec: low, totalMaxDurationSec: ceiling, exclusive: s.totalMaxExclusive === true } : { limit: ceiling } });
      const floor = s.totalMinDurationSec;
      if (mode === "full" && floor !== void 0 && ceiling !== void 0 && (floor > ceiling || floor === ceiling && (s.totalMinExclusive || s.totalMaxExclusive))) rejected.push({ code: GUARD_CODES.DURATION_EXCEEDED, message: `slot ${s.slot} duration bounds cannot be satisfied`, ...base, diagnostic: "duration_bounds_conflict" });
      const output = context.duration;
      const combinedCeiling = s.combinedOutputMaxDurationSec === void 0 ? Infinity : s.combinedOutputMaxDurationSec - (typeof output === "number" && Number.isFinite(output) && output >= 0 ? output : 0);
      if (mode === "full" && floor !== void 0 && (floor > combinedCeiling || s.totalMinExclusive && floor === combinedCeiling)) rejected.push({ code: GUARD_CODES.DURATION_EXCEEDED, message: `slot ${s.slot} combined duration bounds cannot be satisfied`, ...base, diagnostic: "duration_bounds_conflict" });
      if (low > combinedCeiling && !(typeof output === "number" && Number.isFinite(output) && output >= 0)) rejected.push({ code: GUARD_CODES.DURATION_EXCEEDED, message: `slot ${s.slot} input duration ${low}s exceeds the combined maximum`, ...base, limit: s.combinedOutputMaxDurationSec });
      if (final && mode === "full" && floor !== void 0 && (unknown || current < maxima[i])) {
        const remaining = maxima[i] - current;
        const perHigh = typeof s.maxDurationSec === "number" && Number.isFinite(s.maxDurationSec) ? s.maxDurationSec : Infinity;
        const futureHigh = remaining === 0 || perHigh === 0 ? 0 : remaining * perHigh;
        const reachableHigh = high + futureHigh;
        if (s.totalMinExclusive ? reachableHigh <= floor : reachableHigh < floor) rejected.push({ code: GUARD_CODES.DURATION_EXCEEDED, message: `slot ${s.slot} maximum reachable total duration ${reachableHigh}s is below the documented minimum`, ...base, min: floor, limit: reachableHigh });
      }
      if (final && mode === "full" && floor !== void 0 && (s.totalMinExclusive ? high <= floor : high < floor)) {
        if (current >= maxima[i] && !unknown) rejected.push({ code: GUARD_CODES.DURATION_EXCEEDED, message: `slot ${s.slot} total duration ${high}s is below the documented minimum`, ...base, totalDurationSec: high, totalMinDurationSec: floor, exclusive: s.totalMinExclusive === true });
        else unproven = true;
      } else if (final && mode === "full" && floor !== void 0 && unknown && (s.totalMinExclusive ? low <= floor : low < floor)) {
        if (ceiling !== void 0 && (floor > ceiling || floor === ceiling && (s.totalMinExclusive || s.totalMaxExclusive))) rejected.push(incompatible(`slot ${s.slot} duration bounds cannot be satisfied`, base));
      }
      if (s.combinedOutputMaxDurationSec !== void 0) {
        const output2 = context.duration;
        if (typeof output2 === "number" && Number.isFinite(output2) && output2 >= 0) {
          if (low + output2 > s.combinedOutputMaxDurationSec) rejected.push({ code: GUARD_CODES.DURATION_EXCEEDED, message: `slot ${s.slot} input duration ${low}s plus output duration ${output2}s exceeds the documented maximum`, ...base, ...!unknown ? { totalDurationSec: low, outputDurationSec: output2, combinedOutputMaxDurationSec: s.combinedOutputMaxDurationSec } : { limit: s.combinedOutputMaxDurationSec } });
        } else if (final) {
          if (strict && mode === "full") pending.push({ code: GUARD_CODES.METADATA_UNKNOWN, message: `output duration unknown for slot ${s.slot} combined-duration validation`, ...base, field: "outputDurationSec" });
          else uncheckedConstraints.push({ constraint: "combined_output_ceiling", slotIndex: i, field: "outputDurationSec" });
        }
      }
    }
    if (final && mode === "full") {
      for (const g of groups) {
        const current = mediaSlots.filter((i) => g.slots.includes(slots[i].slot)).reduce((n, i) => n + counts[i], 0);
        if (current < (g.min ?? 0)) pending.push({ code: GUARD_CODES.MIN_UNSATISFIED, message: g.hint || `input group needs min ${g.min}, got ${current}`, slots: [...g.slots], min: g.min ?? 0, current });
      }
      const prompt = slots.find((s) => s.role === "prompt" || s.type === "text" && s.source === "node_field");
      if (prompt && (prompt.min ?? 0) >= 1 && !(typeof context.prompt === "string" && context.prompt.trim())) pending.push({ code: GUARD_CODES.PROMPT_REQUIRED, message: "prompt is required for this operation", slot: prompt.slot, slotIndex: slots.indexOf(prompt) });
    }
    return { pending, rejected, uncheckedConstraints, unproven };
  }
  function place(e, d) {
    const i = d.slotIndex;
    assigned.set(e.assetIndex, d);
    buckets[i].push(e.assetIndex);
    counts[i]++;
  }
  function unplace(e) {
    const d = assigned.get(e.assetIndex);
    if (d) {
      const i = d.slotIndex;
      buckets[i].pop();
      counts[i]--;
      assigned.delete(e.assetIndex);
    }
  }
  function witness(pending, uncheckedConstraints) {
    const bindings = entries.map((e) => {
      const slotIndex = (
        /** @type {Domain} */
        assigned.get(e.assetIndex).slotIndex
      );
      const s = slots[slotIndex];
      return { assetIndex: e.assetIndex, slotIndex, slot: s.slot, ...s.role ? { role: s.role } : {}, asset: e.asset };
    });
    return (
      /** @type {import('../types/index.js').AssignmentResult<A>} */
      { status: pending.length ? "pending" : "ready", bindings, buckets: buckets.map((bucket) => [...bucket].sort((a, b) => a - b).map((i) => (
        /** @type {A} */
        assets[i]
      ))), rejections: pending, pending, visitedStates, uncheckedConstraints }
    );
  }
  function completeCounts() {
    const missing = () => mediaSlots.some((i) => counts[i] < minima[i]) || groups.some((g) => mediaSlots.filter((i) => g.slots.includes(slots[i].slot)).reduce((n, i) => n + counts[i], 0) < (g.min ?? 0));
    function fill(position) {
      if (!enter()) return "unproven";
      if (!missing()) return "yes";
      if (position >= mediaSlots.length) return "no";
      const i = mediaSlots[position], s = slots[i], original = counts[i];
      let needed = minima[i] > original ? minima[i] - original : 0;
      for (const g of groups) if (g.slots.includes(s.slot)) {
        const deficit = (g.min ?? 0) - mediaSlots.filter((j) => g.slots.includes(slots[j].slot)).reduce((n, j) => n + counts[j], 0);
        if (deficit > needed) needed = deficit;
      }
      let limit = maxima[i] - original;
      if (needed < limit) limit = needed;
      let uncertain = limit > 0 && (s.totalMinDurationSec !== void 0 || (s.minDurationSec ?? 0) > 0);
      if (uncertain || s.maxSizeMb === 0 && s.maxSizeExclusive || s.totalMaxDurationSec === 0 && s.totalMaxExclusive || s.combinedOutputMaxDurationSec !== void 0 && typeof context.duration === "number" && context.duration > s.combinedOutputMaxDurationSec) limit = 0;
      for (let add = 0; add <= limit; add++) {
        counts[i] = original + add;
        const answer = fill(position + 1);
        counts[i] = original;
        if (answer === "yes") return "yes";
        if (answer === "unproven") uncertain = true;
        if (exhausted) break;
      }
      return uncertain ? "unproven" : "no";
    }
    return fill(0);
  }
  function leaf() {
    if (!enter()) return;
    const check = validate(true);
    if (check.rejected.length) {
      remember(check.rejected);
      return;
    }
    if (check.unproven) {
      seenCompletionUnproven = true;
      return;
    }
    if (check.pending.some((p) => p.code === GUARD_CODES.MIN_UNSATISFIED)) {
      const completion = completeCounts();
      if (completion === "no") {
        remember([incompatible("input minima cannot be completed")]);
        return;
      }
      if (completion === "unproven") {
        seenCompletionUnproven = true;
        return;
      }
    }
    const result = witness(check.pending, check.uncheckedConstraints);
    if (result.status === "ready") ready = result;
    else if (!savedPending) savedPending = result;
  }
  if (!enter()) return failed([incompatible("assignment search budget exceeded")], "search_budget_exceeded");
  if (strategy === "legacy") {
    for (const e of entries) {
      let domains = e.domains;
      if (!e.asset.targetSlot && !e.asset.role) domains = [...domains].sort((a, b) => {
        const rank = (d) => {
          const i = d.slotIndex;
          return counts[i] < minima[i] ? 0 : slots[i].role === "reference" ? 1 : 2;
        };
        return rank(a) - rank(b) || a.slotIndex - b.slotIndex;
      });
      for (const d of domains) {
        const i = d.slotIndex;
        if (counts[i] >= maxima[i]) continue;
        if (!enter()) break;
        place(e, d);
        const check = validate(false);
        if (!check.rejected.length) break;
        unplace(e);
      }
      if (!assigned.has(e.assetIndex) || exhausted) break;
    }
    if (assigned.size === entries.length && !exhausted) leaf();
    if (ready) return ready;
    for (const e of [...entries].reverse()) unplace(e);
  }
  function search(remaining) {
    if (ready || exhausted) return;
    if (!remaining.length) {
      leaf();
      return;
    }
    const available = (e2) => e2.domains.filter((d) => {
      const i = d.slotIndex;
      return counts[i] < maxima[i];
    });
    const ordered = [...remaining].sort((a, b) => Number(Boolean(b.asset.targetSlot)) - Number(Boolean(a.asset.targetSlot)) || available(a).length - available(b).length || a.assetIndex - b.assetIndex);
    const e = ordered[0], domains = available(e);
    if (!domains.length) {
      if (e.domains.length === 1) {
        const i = e.domains[0].slotIndex, s = slots[i];
        remember([{ code: GUARD_CODES.SLOT_CAPACITY, message: `slot ${s.slot} is full (max ${s.max})`, assetIndex: e.assetIndex, slotIndex: i, slot: s.slot, max: s.max }]);
      } else remember([incompatible("no complete assignment satisfies the operation")]);
      return;
    }
    for (const d of domains) {
      if (!enter()) return;
      place(e, d);
      const check = validate(false);
      if (check.rejected.length) remember(check.rejected);
      else search(remaining.filter((item) => item !== e));
      unplace(e);
      if (ready || exhausted) return;
    }
  }
  search(entries);
  const finalReady = (
    /** @type {import('../types/index.js').AssignmentResult<A> | undefined} */
    ready
  );
  if (finalReady) return { ...finalReady, visitedStates };
  if (exhausted) return failed([incompatible("assignment search budget exceeded", { diagnostic: (
    /** @type {const} */
    "search_budget_exceeded"
  ) })], "search_budget_exceeded");
  if (savedPending) return { ...savedPending, visitedStates };
  if (seenCompletionUnproven) return failed([incompatible("future input completion is not proven", { diagnostic: (
    /** @type {const} */
    "completion_unproven"
  ) })], "completion_unproven");
  return failed(failures.length && entries.every((e) => e.domains.length === 1) ? failures : [incompatible("no complete assignment satisfies the operation")]);
}

// src/parameters.js
function plain(value) {
  return typeof value === "object" && value !== null && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function modeOf(policy) {
  if (policy === void 0) return "canonical";
  if (!plain(policy) || Object.getOwnPropertySymbols(policy).length > 0 || Object.getOwnPropertyNames(policy).some((key) => key !== "mode") || policy.mode !== void 0 && policy.mode !== "canonical" && policy.mode !== "legacyGuard") {
    throw new TypeError("parameter policy must be { mode?: canonical | legacyGuard }");
  }
  return policy.mode ?? "canonical";
}
function primitive(value) {
  return value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value);
}
function matches(left, right, fold) {
  return Object.is(left, right) || left === 0 && right === 0 || fold === true && typeof left === "string" && typeof right === "string" && left.toLowerCase() === right.toLowerCase();
}
function decimal(value) {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(value));
  if (!match) return null;
  let digits = (match[2] + (match[3] ?? "")).replace(/^0+/, "") || "0";
  let exponent = Number(match[4] ?? 0) - (match[3]?.length ?? 0);
  while (digits.length > 1 && digits.endsWith("0")) {
    digits = digits.slice(0, -1);
    exponent += 1;
  }
  if (digits.length > 17 || exponent < -324 || exponent > 308 || !Number.isInteger(exponent)) return null;
  return { coefficient: BigInt((match[1] || "") + digits), exponent };
}
function stepped(value, min, step) {
  const parts = [decimal(value), decimal(min), decimal(step)];
  if (parts.some((part) => part === null)) return { status: "indeterminate", diagnostic: "precision_unproven" };
  const valid = (
    /** @type {{ coefficient: bigint, exponent: number }[]} */
    parts
  );
  const exponent = valid.reduce((lowest, part) => part.exponent < lowest ? part.exponent : lowest, 308);
  if (valid.some((part) => part.exponent - exponent > 632)) return { status: "indeterminate", diagnostic: "precision_unproven" };
  const [V, M, S] = valid.map((part) => part.coefficient * 10n ** BigInt(part.exponent - exponent));
  const D = V - M;
  if (D < 0n || S <= 0n) return { status: "indeterminate", diagnostic: "precision_unproven" };
  const Q = D > S ? D : S;
  const scale = 2n ** 49n;
  if (4n * Q >= scale * S) return { status: "indeterminate", diagnostic: "precision_unproven" };
  const remainder = D % S;
  const R = remainder < S - remainder ? remainder : S - remainder;
  return R * scale <= Q ? { status: "member" } : { status: "nonmember", reason: "range" };
}
function checkParameterMember(definition2, value, policy) {
  const mode = modeOf(policy);
  if (!plain(definition2)) return { status: "indeterminate", diagnostic: "malformed_definition" };
  const malformed = { status: (
    /** @type {const} */
    "indeterminate"
  ), diagnostic: (
    /** @type {const} */
    "malformed_definition"
  ) };
  for (
    const flag of
    /** @type {const} */
    ["allowAuto", "supported", "caseInsensitive", "required"]
  ) {
    if (definition2[flag] !== void 0 && typeof definition2[flag] !== "boolean") return malformed;
  }
  for (
    const bound of
    /** @type {const} */
    ["minLength", "maxLength"]
  ) {
    const raw = definition2[bound];
    if (raw !== void 0 && (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw <= 0)) return malformed;
  }
  if (definition2.minLength !== void 0 && definition2.maxLength !== void 0 && definition2.minLength > definition2.maxLength) return malformed;
  if (Object.prototype.hasOwnProperty.call(definition2, "defaultValue") && definition2.defaultValue === void 0) return malformed;
  const known = [
    "type",
    "options",
    "optionsFrom",
    "range",
    "defaultValue",
    "minLength",
    "maxLength",
    "supported",
    "allowAuto",
    "caseInsensitive",
    "required",
    "unit",
    "description",
    "label",
    "help"
  ];
  if (Object.getOwnPropertySymbols(definition2).length > 0 || Object.getOwnPropertyNames(definition2).some((key) => !known.includes(key))) return malformed;
  const range = definition2.range;
  if (range !== void 0) {
    if (!plain(range) || Object.getOwnPropertySymbols(range).length > 0 || Object.getOwnPropertyNames(range).some((key) => !["min", "max", "step"].includes(key))) return malformed;
    for (
      const bound of
      /** @type {const} */
      ["min", "max", "step"]
    ) {
      const raw = range[bound];
      if (raw !== void 0 && (typeof raw !== "number" || !Number.isFinite(raw))) return malformed;
    }
    if (range.step !== void 0 && range.step <= 0 || range.min !== void 0 && range.max !== void 0 && range.min > range.max) return malformed;
  }
  const options = [];
  if (definition2.options !== void 0) {
    if (!Array.isArray(definition2.options)) return malformed;
    for (const item of definition2.options) {
      const option = plain(item) ? (
        /** @type {{ value: unknown }} */
        item.value
      ) : item;
      if (!primitive(option) || options.some((candidate) => matches(candidate, option, definition2.caseInsensitive))) return malformed;
      options.push(option);
    }
  }
  const optionMember = options.some((option) => matches(option, value, definition2.caseInsensitive));
  const inRangeBounds = range !== void 0 && typeof value === "number" && Number.isFinite(value) && (range.min === void 0 || value >= range.min) && (range.max === void 0 || value <= range.max);
  const autoMember = definition2.allowAuto === true && value === -1;
  if (mode === "legacyGuard" && definition2.optionsFrom === void 0 && options.length > 0 && !optionMember && !inRangeBounds && !autoMember) {
    return { status: "nonmember", reason: "domain" };
  }
  if (!primitive(value)) return { status: "nonmember", reason: "domain" };
  if (definition2.supported === true && typeof value !== "boolean") return { status: "nonmember", reason: "boolean" };
  if (definition2.supported === false) return { status: "nonmember", reason: "unsupported" };
  if (definition2.type === "integer" && (typeof value !== "number" || !Number.isSafeInteger(value))) return { status: "nonmember", reason: "integer" };
  if (definition2.type === "number" && typeof value !== "number") return { status: "nonmember", reason: "number" };
  if (definition2.type === "string" && typeof value !== "string") return { status: "nonmember", reason: "string" };
  if (definition2.type === "boolean" && typeof value !== "boolean") return { status: "nonmember", reason: "boolean" };
  if (definition2.type !== void 0 && !["integer", "number", "string", "boolean"].includes(definition2.type)) return { status: "nonmember", reason: "type" };
  if (definition2.minLength !== void 0 || definition2.maxLength !== void 0) {
    if (typeof value !== "string") return { status: "nonmember", reason: "length_type" };
    const length = Array.from(value).length;
    if (definition2.minLength !== void 0 && length < definition2.minLength) return { status: "nonmember", reason: "minLength" };
    if (definition2.maxLength !== void 0 && length > definition2.maxLength) return { status: "nonmember", reason: "maxLength" };
  }
  if (optionMember) return { status: "member" };
  if (autoMember) return { status: "member" };
  let rangeResult;
  if (range !== void 0) {
    rangeResult = typeof value !== "number" ? { status: "nonmember", reason: "number" } : !inRangeBounds ? { status: "nonmember", reason: "range" } : range.step === void 0 ? { status: "member" } : range.min === void 0 ? { status: "indeterminate", diagnostic: "precision_unproven" } : stepped(value, range.min, range.step);
    if (rangeResult.status === "member") return rangeResult;
  }
  if (definition2.optionsFrom !== void 0) return { status: "indeterminate", diagnostic: "unresolved_options" };
  if (rangeResult) {
    if (definition2.options && definition2.options.length > 0 && rangeResult.status === "nonmember" && !inRangeBounds) return { status: "nonmember", reason: "domain" };
    return rangeResult;
  }
  return definition2.options === void 0 && value !== null ? { status: "member" } : { status: "nonmember", reason: "domain" };
}
function evaluateDeclaredParameters(request, operationDefinitions, modelDefinitions, policy) {
  const mode = modeOf(policy);
  if (!plain(request)) throw new TypeError("parameter request must be a plain object");
  if (operationDefinitions !== void 0 && !plain(operationDefinitions) || modelDefinitions !== void 0 && !plain(modelDefinitions)) return {
    ok: false,
    field: "",
    source: "definition",
    result: { status: "indeterminate", diagnostic: "malformed_definition" }
  };
  const definitions = { ...modelDefinitions, ...operationDefinitions };
  if (mode === "canonical") for (const field of Object.keys(request)) {
    if (request[field] !== void 0 && !Object.prototype.hasOwnProperty.call(definitions, field)) return {
      ok: false,
      field,
      source: "request",
      result: { status: "nonmember", reason: "unknown_field" }
    };
  }
  const values = {};
  for (const [field, definition2] of Object.entries(definitions)) {
    if (!plain(definition2)) return { ok: false, field, source: "definition", result: { status: "indeterminate", diagnostic: "malformed_definition" } };
    const supplied = Object.prototype.hasOwnProperty.call(request, field) && request[field] !== void 0 && (mode !== "legacyGuard" || request[field] !== null && request[field] !== "");
    if (!supplied && !Object.prototype.hasOwnProperty.call(definition2, "defaultValue")) {
      if (mode === "canonical" && definition2.required === true) return {
        ok: false,
        field,
        source: "request",
        result: { status: "nonmember", reason: "required" }
      };
      continue;
    }
    const value = supplied ? request[field] : definition2.defaultValue;
    const domain = !supplied && mode === "legacyGuard" && definition2.supported === false ? Object.create(Object.getPrototypeOf(definition2), {
      ...Object.getOwnPropertyDescriptors(definition2),
      supported: { value: void 0, enumerable: true, writable: true, configurable: true }
    }) : definition2;
    const result = checkParameterMember(domain, value, policy);
    if (result.status !== "member") return { ok: false, field, source: supplied ? "request" : "default", result };
    Object.defineProperty(values, field, { value, enumerable: true, writable: true, configurable: true });
  }
  return { ok: true, values };
}

// src/candidate.js
function record(value) {
  return typeof value === "object" && value !== null && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) && Object.getOwnPropertySymbols(value).length === 0 && Object.getOwnPropertyNames(value).every((key) => {
    const property = Object.getOwnPropertyDescriptor(value, key);
    return property !== void 0 && property.enumerable === true && "value" in property;
  });
}
function own(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}
function bounded(value, keys) {
  return Object.getOwnPropertyNames(value).every((key) => keys.includes(key));
}
function array(value) {
  if (!Array.isArray(value) || Object.getOwnPropertySymbols(value).length) return false;
  if (Object.getOwnPropertyNames(value).length !== value.length + 1) return false;
  for (let index = 0; index < value.length; index++) {
    const property = Object.getOwnPropertyDescriptor(value, String(index));
    if (!property || !property.enumerable || !("value" in property)) return false;
  }
  return true;
}
function primitive2(value) {
  return value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value);
}
function count(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function name(value) {
  return typeof value === "string" && value.trim().length > 0;
}
function media(value) {
  return value === "image" || value === "video" || value === "audio";
}
function equal(left, right, fold = false) {
  return Object.is(left, right) || left === 0 && right === 0 || fold && typeof left === "string" && typeof right === "string" && left.toLowerCase() === right.toLowerCase();
}
function put(target, field, value) {
  Object.defineProperty(target, field, { value, enumerable: true, writable: true, configurable: true });
}
function sum(left, right) {
  return left === Infinity || right === Infinity || left > Number.MAX_SAFE_INTEGER - right ? Infinity : left + right;
}
function definition(value) {
  if (!record(value) || !bounded(value, ["type", "options", "optionsFrom", "range", "defaultValue", "minLength", "maxLength", "supported", "allowAuto", "caseInsensitive", "required", "unit", "label", "help", "description"])) return false;
  if (Object.getOwnPropertyNames(value).some((key) => value[key] === void 0)) return false;
  const range = value.range;
  if (own(value, "range") && record(range) && Object.getOwnPropertyNames(range).some((key) => range[key] === void 0)) return false;
  if (own(value, "type") && !["integer", "number", "string", "boolean"].includes(
    /** @type {string} */
    value.type
  )) return false;
  for (const key of ["optionsFrom", "unit", "label", "help", "description"]) if (own(value, key) && typeof value[key] !== "string") return false;
  if (own(value, "range") && (!record(value.range) || !bounded(value.range, ["min", "max", "step"]))) return false;
  if (own(value, "options")) {
    if (!array(value.options)) return false;
    for (const option of value.options) {
      if (primitive2(option)) continue;
      if (!record(option) || !bounded(option, ["value", "label"]) || !own(option, "value") || !primitive2(option.value) || own(option, "label") && typeof option.label !== "string") return false;
    }
  }
  return true;
}
function evaluateCandidateRequest(candidate, snapshot, policy) {
  if (policy !== void 0 && (!record(policy) || !bounded(policy, ["maxStates"]) || own(policy, "maxStates") && (!count(policy.maxStates) || policy.maxStates === 0))) throw new TypeError("candidate policy must contain only a positive safe maxStates");
  const diagnostics = [];
  let hard = false, uncertain = false, pending = false;
  function issue(status, code, indices = {}) {
    diagnostics.push({ code, ...indices });
    if (status === "rejected") hard = true;
    else if (status === "indeterminate") uncertain = true;
    else pending = true;
  }
  const failure = () => ({ status: (
    /** @type {'rejected'|'indeterminate'|'pending'} */
    hard ? "rejected" : uncertain ? "indeterminate" : "pending"
  ), diagnostics });
  if (!record(candidate) || !bounded(candidate, ["operation", "parameters", "constraints", "knownOperationIds", "currentEligibility"]) || !record(snapshot) || !bounded(snapshot, ["assets", "prompt", "logicalParameters", "parameterSources", "parameterAuthority"])) {
    issue("indeterminate", "malformed_input");
    return failure();
  }
  if (!own(candidate, "currentEligibility") || !["eligible", "pending", "rejected"].includes(candidate.currentEligibility)) issue("indeterminate", "malformed_input", { field: "currentEligibility" });
  else if (candidate.currentEligibility === "rejected") issue("rejected", "eligibility_rejected");
  else if (candidate.currentEligibility === "pending") issue("pending", "eligibility_pending");
  if (!own(snapshot, "parameterAuthority") || !["resolved", "unresolved"].includes(snapshot.parameterAuthority)) issue("indeterminate", "malformed_input", { field: "parameterAuthority" });
  else if (snapshot.parameterAuthority === "unresolved") issue("pending", "default_ambiguous");
  const defsOK = record(candidate.parameters);
  const logicalOK = record(snapshot.logicalParameters), sourcesOK = record(snapshot.parameterSources);
  if (!defsOK || !logicalOK || !sourcesOK) issue("indeterminate", "malformed_input");
  const effective = {};
  const origins = {};
  const constraintsOK = record(candidate.constraints) && bounded(candidate.constraints, ["operations", "parameters", "inputs"]);
  if (!constraintsOK) issue("indeterminate", "malformed_constraint");
  const limits = constraintsOK && own(candidate.constraints, "parameters") ? candidate.constraints.parameters : {};
  const limitsOK = record(limits);
  if (!limitsOK) issue("indeterminate", "malformed_constraint", { field: "parameters" });
  if (defsOK && logicalOK && sourcesOK) {
    const values = snapshot.logicalParameters, sources = snapshot.parameterSources, definitions = candidate.parameters;
    const explicitFields = /* @__PURE__ */ new Set();
    for (const field of Object.getOwnPropertyNames(values)) {
      if (!own(definitions, field)) issue("rejected", "unknown_field", { field });
      if (!primitive2(values[field])) issue("indeterminate", "source_mismatch", { field });
      if (!own(sources, field)) issue("indeterminate", "source_mismatch", { field });
    }
    for (const field of Object.getOwnPropertyNames(sources)) {
      const source = sources[field];
      if (!record(source) || !bounded(source, ["source", "value"]) || !own(source, "source") || !["explicit", "definition-default", "absent"].includes(source.source)) {
        issue("indeterminate", "malformed_input", { field });
        continue;
      }
      if (source.source === "absent") {
        if (own(source, "value") || own(values, field)) issue("indeterminate", "source_mismatch", { field });
      } else {
        if (!own(definitions, field)) issue("rejected", "unknown_field", { field });
        if (!own(source, "value") || !primitive2(source.value) || !own(values, field) || !equal(source.value, values[field])) issue("indeterminate", "source_mismatch", { field });
        else if (source.source === "explicit") explicitFields.add(field);
      }
    }
    for (const field of Object.getOwnPropertyNames(definitions)) {
      const def = definitions[field], source = sources[field];
      if (!own(sources, field)) issue("indeterminate", "source_mismatch", { field });
      const limit = limitsOK && own(limits, field) ? limits[field] : {};
      const limitOK = record(limit) && bounded(limit, ["fixed", "only", "supported"]) && (!own(limit, "fixed") || primitive2(limit.fixed)) && (!own(limit, "only") || array(limit.only) && limit.only.every(primitive2)) && (!own(limit, "supported") || typeof limit.supported === "boolean");
      if (!limitOK) issue("indeterminate", "malformed_constraint", { field });
      else {
        if (array(limit.only) && !limit.only.length) issue("rejected", "empty_domain", { field });
        if (limit.supported === false && explicitFields.has(field)) issue("rejected", "disabled", { field });
      }
      if (!definition(def)) {
        issue("indeterminate", "parameter_indeterminate", { field });
        continue;
      }
      const active = own(values, field);
      const value = active ? values[field] : own(def, "defaultValue") ? def.defaultValue : void 0;
      const checked = checkParameterMember(def, value, { mode: "canonical" });
      if (checked.status === "indeterminate") issue("indeterminate", "parameter_indeterminate", { field });
      else if (checked.status === "nonmember" && (active || own(def, "defaultValue"))) issue("rejected", "parameter_nonmember", { field });
      if (!active && def.required === true && !own(def, "defaultValue")) issue("pending", "parameter_required", { field });
      if (!active && !own(def, "defaultValue") && (own(def, "optionsFrom") || def.range !== void 0 && own(def.range, "step") && !own(def.range, "min"))) issue("indeterminate", "parameter_indeterminate", { field });
      if (!limitOK) continue;
      const fixed = own(limit, "fixed") ? checkParameterMember(def, limit.fixed, { mode: "canonical" }) : void 0;
      if (fixed?.status === "nonmember") issue("rejected", "empty_domain", { field });
      else if (fixed?.status === "indeterminate") issue("indeterminate", "parameter_indeterminate", { field });
      const only = (
        /** @type {readonly Primitive[] | undefined} */
        limit.only
      );
      if (only !== void 0) {
        const members = only.map((item) => checkParameterMember(def, item, { mode: "canonical" }));
        if (only.length && members.every((item) => item.status === "nonmember")) issue("rejected", "empty_domain", { field });
        if (members.some((item) => item.status === "indeterminate")) issue("indeterminate", "parameter_indeterminate", { field });
        if (active && checked.status === "member" && !only.some((item, index) => members[index].status === "member" && equal(values[field], item, def.caseInsensitive === true))) {
          issue(members.some((item) => item.status === "indeterminate") ? "indeterminate" : "rejected", "parameter_nonmember", { field });
        }
        if (fixed?.status === "member" && !only.some((item) => equal(limit.fixed, item, def.caseInsensitive === true))) issue("rejected", "fixed_conflict", { field });
      }
      if (active && own(limit, "fixed") && !equal(values[field], limit.fixed, def.caseInsensitive === true)) issue("rejected", "fixed_conflict", { field });
      if (limit.supported === false) {
        if (fixed?.status === "member") issue("rejected", "disabled", { field });
        if (!record(source) || source.source !== "explicit") put(origins, field, "omitted-by-group");
      } else if (record(source) && (source.source === "absent" || source.source === "explicit" || source.source === "definition-default")) {
        put(origins, field, source.source);
        if (active && checked.status === "member") put(effective, field, values[field]);
      }
    }
    if (own(definitions, "prompt")) {
      const active = own(values, "prompt");
      if (own(snapshot, "prompt") !== active || active && !equal(snapshot.prompt, values.prompt)) issue("indeterminate", "source_mismatch", { field: "prompt" });
    }
  }
  if (limitsOK && defsOK) {
    for (const field of Object.getOwnPropertyNames(limits)) if (!own(candidate.parameters, field)) issue("rejected", "unknown_field", { field });
  }
  const operationOK = record(candidate.operation) && bounded(candidate.operation, ["id", "inputs", "inputGroups"]);
  const idsOK = array(candidate.knownOperationIds) && candidate.knownOperationIds.every(name) && new Set(candidate.knownOperationIds).size === candidate.knownOperationIds.length;
  if (!operationOK || !name(candidate.operation.id)) issue("indeterminate", "malformed_input", { field: "operation" });
  if (!idsOK || operationOK && idsOK && !candidate.knownOperationIds.includes(candidate.operation.id)) issue("indeterminate", "unknown_operation");
  if (constraintsOK && own(candidate.constraints, "operations")) {
    const operations = candidate.constraints.operations;
    if (!array(operations) || !operations.every(name)) issue("indeterminate", "malformed_constraint", { field: "operations" });
    else {
      if (!operations.length) issue("rejected", "empty_domain", { field: "operations" });
      if (!idsOK || operations.some((id) => !candidate.knownOperationIds.includes(id))) issue("indeterminate", "unknown_operation");
      else if (operationOK && !operations.includes(candidate.operation.id)) issue("rejected", "disabled", { field: "operations" });
    }
  }
  let slotsOK = operationOK && array(candidate.operation.inputs), groupsOK = operationOK;
  if (!slotsOK) issue("indeterminate", "malformed_input", { field: "inputs" });
  const slots = slotsOK ? candidate.operation.inputs : [];
  const groups = operationOK && own(candidate.operation, "inputGroups") ? candidate.operation.inputGroups : [];
  const slotNames = /* @__PURE__ */ new Set();
  let texts = 0;
  const numeric = ["maxSizeMb", "minDurationSec", "maxDurationSec", "totalMinDurationSec", "totalMaxDurationSec", "combinedOutputMaxDurationSec"];
  for (let slotIndex = 0; slotIndex < slots.length; slotIndex++) {
    const slot = slots[slotIndex];
    if (!record(slot) || !bounded(slot, ["slot", "type", "role", "min", "max", "source", "valueSources", "composition", "allowedMimes", ...numeric, "maxSizeExclusive", "totalMinExclusive", "totalMaxExclusive"])) {
      issue("indeterminate", "malformed_input", { slotIndex });
      slotsOK = false;
      continue;
    }
    if (!name(slot.slot) || slotNames.has(slot.slot)) {
      issue("rejected", "malformed_input", { slotIndex });
      slotsOK = false;
    }
    slotNames.add(slot.slot);
    if (!media(slot.type) && slot.type !== "text") {
      issue("indeterminate", "malformed_input", { slotIndex });
      slotsOK = false;
    }
    if (own(slot, "role") && !name(slot.role) || own(slot, "source") && !["user", "upstream_edge", "node_field"].includes(
      /** @type {string} */
      slot.source
    )) {
      issue("indeterminate", "malformed_input", { slotIndex });
      slotsOK = false;
    }
    const min = slot.min === void 0 && !own(slot, "min") ? 0 : slot.min;
    const max = !own(slot, "max") || slot.max === null ? Infinity : slot.max;
    if (!count(min) || own(slot, "max") && slot.max !== null && !count(slot.max) || /** @type {number} */
    min > /** @type {number} */
    max) {
      issue("rejected", "malformed_input", { slotIndex });
      slotsOK = false;
    }
    for (const field of numeric) if (own(slot, field) && (typeof slot[field] !== "number" || !Number.isFinite(slot[field]) || /** @type {number} */
    slot[field] < 0)) {
      issue("rejected", "malformed_input", { slotIndex });
      slotsOK = false;
    }
    for (const field of ["maxSizeExclusive", "totalMinExclusive", "totalMaxExclusive"]) if (own(slot, field) && typeof slot[field] !== "boolean") {
      issue("rejected", "malformed_input", { slotIndex });
      slotsOK = false;
    }
    if (own(slot, "allowedMimes") && slot.allowedMimes !== null && (!array(slot.allowedMimes) || !slot.allowedMimes.length || !slot.allowedMimes.every(name) || new Set(slot.allowedMimes).size !== slot.allowedMimes.length)) {
      issue("rejected", "malformed_input", { slotIndex });
      slotsOK = false;
    }
    if (typeof slot.minDurationSec === "number" && typeof slot.maxDurationSec === "number" && slot.minDurationSec > slot.maxDurationSec || typeof slot.totalMinDurationSec === "number" && typeof slot.totalMaxDurationSec === "number" && (slot.totalMinDurationSec > slot.totalMaxDurationSec || slot.totalMinDurationSec === slot.totalMaxDurationSec && (slot.totalMinExclusive === true || slot.totalMaxExclusive === true))) issue("rejected", "asset_rejected", { slotIndex });
    const hasTextDeclaration = own(slot, "valueSources") || own(slot, "composition");
    if (hasTextDeclaration) {
      const sources = slot.valueSources, composition = slot.composition;
      if (slot.type !== "text" || !array(sources) || Object.getPrototypeOf(sources) !== Array.prototype || sources.length !== 2 || !(sources[0] === "local_field" && sources[1] === "upstream_output" || sources[0] === "upstream_output" && sources[1] === "local_field") || !record(composition) || !bounded(composition, ["kind", "localRole"]) || composition.kind !== "content_with_instruction" || composition.localRole !== "instruction") {
        issue("indeterminate", "unchecked_constraint", { slotIndex });
        slotsOK = false;
      }
    }
    if (slot.type === "text") {
      if (!bounded(slot, ["slot", "type", "role", "source", "min", "max", "valueSources", "composition"])) issue("indeterminate", "unchecked_constraint", { slotIndex });
      texts++;
      if (texts > 1 || slot.role !== "prompt" || slot.source !== "node_field" || ![0, 1].includes(
        /** @type {number} */
        min
      ) || max !== Infinity && ![0, 1].includes(
        /** @type {number} */
        max
      )) {
        issue("indeterminate", "malformed_input", { slotIndex });
        slotsOK = false;
      }
      const presence = typeof snapshot.prompt === "string" && snapshot.prompt.trim() ? 1 : 0;
      if (presence > /** @type {number} */
      max) issue("rejected", "input_limit", { slotIndex });
      else if (presence < /** @type {number} */
      min) issue("pending", "asset_pending", { slotIndex });
    } else if (slot.role === "prompt") {
      issue("indeterminate", "malformed_input", { slotIndex });
      slotsOK = false;
    }
  }
  if (own(snapshot, "prompt") && typeof snapshot.prompt !== "string") issue("indeterminate", "malformed_input", { field: "prompt" });
  if (!array(groups)) {
    issue("indeterminate", "malformed_input", { field: "inputGroups" });
    groupsOK = false;
  } else for (const group of groups) {
    if (!record(group) || !bounded(group, ["slots", "min", "hint"])) {
      issue("indeterminate", "malformed_input", { field: "inputGroups" });
      groupsOK = false;
      continue;
    }
    if (!array(group.slots) || !group.slots.every(name) || new Set(group.slots).size !== group.slots.length || own(group, "min") && !count(group.min) || !group.slots.length && (group.min ?? 0) > 0 || own(group, "hint") && typeof group.hint !== "string") {
      issue("rejected", "malformed_input", { field: "inputGroups" });
      groupsOK = false;
      continue;
    }
    if (group.slots.some((id) => !slotNames.has(id))) {
      issue("rejected", "malformed_input", { field: "inputGroups" });
      groupsOK = false;
    }
    if (slotsOK && group.slots.some((id) => slots.some((slot) => slot.slot === id && slot.type === "text"))) {
      issue("indeterminate", "malformed_input", { field: "inputGroups" });
      groupsOK = false;
    }
  }
  const caps = constraintsOK && own(candidate.constraints, "inputs") ? candidate.constraints.inputs : {};
  let capsOK = record(caps) && bounded(caps, ["image", "video", "audio"]);
  if (!capsOK) issue("indeterminate", "malformed_constraint", { field: "inputs" });
  const maxima = {};
  if (record(caps) && capsOK) {
    for (
      const type of
      /** @type {const} */
      ["image", "video", "audio"]
    ) if (own(caps, type)) {
      const limit = caps[type];
      if (!record(limit) || !bounded(limit, ["max"]) || own(limit, "max") && !count(limit.max)) {
        issue("indeterminate", "malformed_constraint", { field: type });
        capsOK = false;
      } else if (typeof limit.max === "number") maxima[type] = limit.max;
    }
  }
  let assetsOK = array(snapshot.assets), classified = true;
  const counts = { image: 0, video: 0, audio: 0 };
  if (!assetsOK) issue("rejected", "malformed_input", { field: "assets" });
  else for (let assetIndex = 0; assetIndex < snapshot.assets.length; assetIndex++) {
    const asset = snapshot.assets[assetIndex];
    if (!record(asset) || !Object.getOwnPropertyNames(asset).length) {
      issue("rejected", "malformed_input", { assetIndex });
      assetsOK = false;
      continue;
    }
    if (!own(asset, "type")) {
      issue("indeterminate", "media_unclassified", { assetIndex });
      classified = false;
    } else if (!media(asset.type)) {
      issue("rejected", "malformed_input", { assetIndex });
      assetsOK = false;
    } else {
      const type = asset.type;
      counts[type]++;
    }
    for (const field of ["role", "targetSlot", "mime"]) if (own(asset, field) && !name(asset[field])) {
      issue("rejected", "malformed_input", { assetIndex });
      assetsOK = false;
    }
    for (const field of ["sizeBytes", "durationSec"]) if (own(asset, field) && asset[field] !== null && (typeof asset[field] !== "number" || !Number.isFinite(asset[field]) || /** @type {number} */
    asset[field] < 0)) {
      issue("rejected", "malformed_input", { assetIndex });
      assetsOK = false;
    }
  }
  for (
    const type of
    /** @type {const} */
    ["image", "video", "audio"]
  ) {
    const max = maxima[type];
    if (max !== void 0 && counts[type] > max) issue("rejected", "input_limit", { field: type });
    if (slotsOK && max !== void 0 && slots.filter((slot) => slot.type === type).reduce((n, slot) => sum(n, slot.min ?? 0), 0) > max) issue("rejected", "input_limit", { field: type });
  }
  if (slotsOK && groupsOK && array(groups)) for (const group of groups) {
    let upper = 0;
    for (
      const type of
      /** @type {const} */
      ["image", "video", "audio"]
    ) {
      const slotUpper = slots.filter((slot) => slot.type === type && group.slots.includes(slot.slot)).reduce((n, slot) => sum(n, slot.max ?? Infinity), 0);
      const max = maxima[type] ?? Infinity;
      upper = sum(upper, slotUpper < max ? slotUpper : max);
    }
    if (upper < (group.min ?? 0)) issue("rejected", "input_limit", { field: "inputGroups" });
  }
  let assignment;
  if (slotsOK && groupsOK && assetsOK) {
    const duration = own(effective, "duration") && typeof effective.duration === "number" && Number.isFinite(effective.duration) && effective.duration > 0 ? effective.duration : void 0;
    assignment = solveAssetAssignment(candidate.operation, snapshot.assets, { prompt: snapshot.prompt, duration }, { strategy: "strict", mode: "full", maxStates: (
      /** @type {number} */
      policy?.maxStates ?? 1e5
    ) });
    if (assignment.status === "rejected") {
      const local = assignment.rejections.filter((reason) => reason.assetIndex !== void 0 && reason.code !== "slot_capacity");
      if (classified || assignment.visitedStates === 0 && local.length) {
        for (const reason of classified ? assignment.rejections : local) issue("rejected", "asset_rejected", { ...reason.assetIndex === void 0 ? {} : { assetIndex: reason.assetIndex }, ...reason.slotIndex === void 0 ? {} : { slotIndex: reason.slotIndex } });
      }
    } else if (assignment.status === "indeterminate") issue("indeterminate", assignment.diagnostic === "completion_unproven" ? "completion_unproven" : "asset_indeterminate");
    else {
      if (assignment.uncheckedConstraints.length) issue("indeterminate", "unchecked_constraint");
      if (classified && (assignment.bindings.length !== snapshot.assets.length || new Set(assignment.bindings.map((binding) => binding.assetIndex)).size !== snapshot.assets.length || assignment.bindings.some((binding) => {
        const index = binding.assetIndex;
        return binding.asset !== snapshot.assets[index];
      }))) issue("indeterminate", "asset_indeterminate");
      if (assignment.status === "pending") {
        const limited = Object.getOwnPropertyNames(maxima);
        let certificate = classified && assignment.pending.every((reason) => reason.code === "min_unsatisfied" || reason.code === "prompt_required");
        if (array(groups)) {
          for (const group of groups) if (assignment.bindings.filter((binding) => group.slots.includes(binding.slot)).length < (group.min ?? 0)) certificate = false;
        }
        for (const type of limited) {
          const typed = (
            /** @type {import('../types/index.js').MediaType} */
            type
          );
          const future = slots.filter((slot, index) => slot.type === typed && (slot.max ?? Infinity) > /** @type {import('../types/index.js').AssignmentResult<A>} */
          assignment.buckets[index].length);
          const missing = slots.filter((slot) => slot.type === typed).reduce((n, slot) => sum(n, (slot.min ?? 0) > assignmentBindings(slot.slot) ? (slot.min ?? 0) - assignmentBindings(slot.slot) : 0), 0);
          if (future.length > 1 || missing > /** @type {number} */
          maxima[typed] - counts[typed] || future.some((slot) => ["allowedMimes", ...numeric, "maxSizeExclusive", "totalMinExclusive", "totalMaxExclusive"].some((field) => own(slot, field)))) certificate = false;
        }
        if (limited.length && !certificate) issue("indeterminate", "completion_unproven");
        else issue("pending", "asset_pending");
      }
    }
  }
  function assignmentBindings(slot) {
    return assignment?.bindings.filter((binding) => binding.slot === slot).length ?? 0;
  }
  if (hard || uncertain || pending) return failure();
  if (!assignment || assignment.status !== "ready" || !classified || assignment.uncheckedConstraints.length) {
    issue("indeterminate", "asset_indeterminate");
    return failure();
  }
  return { status: "ready", effectiveParameters: effective, parameterSources: origins, assignment: (
    /** @type {import('../types/index.js').CheckedAssignment<A>} */
    assignment
  ), diagnostics: [] };
}

// src/projection.js
var RANGE_STEP_EPS = 1e-9;
var MAX_RANGE_EXPANSION_STEPS = 120;
var numAbs = (x) => x < 0 ? -x : x;
var numFloor = (x) => {
  if (!Number.isFinite(x)) return x;
  const t = x - x % 1;
  return x < t ? t - 1 : t;
};
var numCeil = (x) => {
  if (!Number.isFinite(x)) return x;
  const f = numFloor(x);
  return f < x ? f + 1 : f;
};
var numRound = (x) => Number.isFinite(x) ? numFloor(x + 0.5) : x;
var numMin = (...values) => {
  let out = Infinity;
  for (const v of values) {
    if (Number.isNaN(v)) return NaN;
    if (v < out) out = v;
  }
  return out;
};
var numMax = (...values) => {
  let out = -Infinity;
  for (const v of values) {
    if (Number.isNaN(v)) return NaN;
    if (v > out) out = v;
  }
  return out;
};
var NO_SYNTHETIC_MIN_DEFAULT_PARAMS = /* @__PURE__ */ new Set(["seed", "resolutionLimit", "fps", "bitrate"]);
var VIDEO_ENUM_FIELDS = Object.freeze(["aspectRatio", "resolution", "outputFormat"]);
var IMAGE_CORE_FIELDS = Object.freeze(["aspectRatio", "resolution", "quality", "background", "outputFormat"]);
var LEGACY_OPERATION_ALIASES = Object.freeze({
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
  t2i: "text_to_image",
  i2i: "image_to_image",
  image_edit: "multi_reference"
});
function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function hasValue(value) {
  return value !== void 0 && value !== null && value !== "";
}
function optionValueOf(option) {
  return isRecord(option) ? option.value : option;
}
function canonicalizeOpId(raw) {
  if (typeof raw !== "string") return "";
  const key = raw.trim();
  if (!key) return "";
  return Object.prototype.hasOwnProperty.call(LEGACY_OPERATION_ALIASES, key) ? LEGACY_OPERATION_ALIASES[key] : key;
}
function roundDurationValue(value) {
  return Number(value.toFixed(6));
}
function isStepAligned(delta, step) {
  const ratio = delta / step;
  return numAbs(ratio - numRound(ratio)) <= RANGE_STEP_EPS;
}
function effectiveRangeMax(min, max, step) {
  const steps = numFloor((max - min + RANGE_STEP_EPS) / step);
  return roundDurationValue(min + numMax(0, steps) * step);
}
function valuesEqual(left, right, caseInsensitive = false) {
  if (Object.is(left, right)) return true;
  if (caseInsensitive && typeof left === "string" && typeof right === "string") {
    return left.toLowerCase() === right.toLowerCase();
  }
  return false;
}
function defaultOptionLabel(field, value) {
  if (field === "aspectRatio") {
    return value === "auto" || value === "adaptive" ? "\u81EA\u9002\u5E94" : String(value);
  }
  if (field === "duration") {
    if (value === -1 || value === "-1" || value === "auto") return "\u81EA\u52A8";
    const raw = String(value).trim();
    return /s$/i.test(raw) ? raw : `${raw}s`;
  }
  if (typeof value === "boolean") return value ? "\u5F00\u542F" : "\u5173\u95ED";
  return String(value);
}
function normalizeOptions(field, options) {
  if (!Array.isArray(options)) return [];
  return options.map((item) => {
    const isObj = isRecord(item);
    const raw = isObj ? item.value : item;
    if (raw === void 0 || raw === null) return null;
    const value = typeof raw === "boolean" || typeof raw === "number" ? raw : String(raw);
    const label = isObj && typeof item.label === "string" && item.label.trim() ? item.label.trim() : defaultOptionLabel(field, value);
    return { value, label };
  }).filter(Boolean);
}
function mergeOperationParameters(modelParameters, operationParameters, options = {}) {
  const opId = typeof options.operationId === "string" ? options.operationId : "";
  const opParams = isRecord(operationParameters) ? operationParameters : void 0;
  if (opId === "image_upscale") {
    return opParams ? { ...opParams } : {};
  }
  const base = isRecord(modelParameters) ? { ...modelParameters } : {};
  if (opParams) {
    Object.assign(base, opParams);
  }
  if (options.operationId !== void 0) {
    if (opParams && Object.prototype.hasOwnProperty.call(opParams, "background")) {
      base.background = opParams.background;
    } else if ((opParams || options.modelDeclaresAnyOpParams) && Object.prototype.hasOwnProperty.call(base, "background")) {
      delete base.background;
    }
  }
  return base;
}
function withinBounds(range, value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  const min = typeof range.min === "number" ? range.min : void 0;
  const max = typeof range.max === "number" ? range.max : void 0;
  if (min !== void 0 && value < min) return false;
  if (max !== void 0 && value > max) return false;
  return true;
}
function applyParameterLineConstraint(field, definition2, constraint) {
  if (constraint.supported === false) return { supported: false, options: [] };
  const options = Array.isArray(definition2.options) ? definition2.options : [];
  const range = isRecord(definition2.range) ? definition2.range : null;
  const fold = definition2.caseInsensitive === true;
  if (constraint.fixed !== void 0) {
    if (options.length > 0) {
      const kept = options.filter((opt) => valuesEqual(optionValueOf(opt), constraint.fixed, fold));
      if (kept.length === 0) return null;
      const matchedVal = optionValueOf(kept[0]);
      return { ...definition2, options: kept, defaultValue: matchedVal, range: void 0, allowAuto: void 0 };
    }
    if (range && !withinBounds(range, constraint.fixed)) return null;
    if (range && range.step !== void 0 && range.min !== void 0) {
      const check = checkParameterMember({ range }, constraint.fixed);
      if (check.status !== "member" && !(definition2.allowAuto === true && constraint.fixed === -1)) return null;
    }
    return {
      ...definition2,
      options: [{ value: constraint.fixed, label: defaultOptionLabel(field, constraint.fixed) }],
      defaultValue: constraint.fixed,
      range: void 0,
      allowAuto: void 0
    };
  }
  if (Array.isArray(constraint.only)) {
    if (options.length === 0) return null;
    const kept = options.filter((opt) => constraint.only.some((candidate) => valuesEqual(optionValueOf(opt), candidate, fold)));
    if (kept.length === 0) return null;
    const keepsDefault = kept.some((opt) => valuesEqual(optionValueOf(opt), definition2.defaultValue, fold));
    return { ...definition2, options: kept, ...keepsDefault ? {} : { defaultValue: optionValueOf(kept[0]) } };
  }
  return null;
}
function narrowParametersByConstraints(parameters, constraints) {
  if (!isRecord(parameters)) return {};
  if (!isRecord(constraints)) return parameters;
  let changed = false;
  const next = { ...parameters };
  for (const [field, constraint] of Object.entries(constraints)) {
    const definition2 = parameters[field];
    if (!isRecord(definition2) || !isRecord(constraint)) continue;
    const applied = applyParameterLineConstraint(field, definition2, constraint);
    if (!applied) continue;
    next[field] = applied;
    changed = true;
  }
  return changed ? next : parameters;
}
function tryMergeContinuousRange(positiveRanges, positiveOptionValues) {
  if (positiveRanges.length === 0) return null;
  const firstStep = positiveRanges[0].step;
  if (positiveRanges.every((range) => numAbs(range.step - firstStep) <= RANGE_STEP_EPS)) {
    const sorted = [...positiveRanges].sort((left, right) => left.min - right.min || left.max - right.max);
    let mergedMin = sorted[0].min;
    let mergedMax = sorted[0].max;
    let sameStepContiguous = true;
    for (let index = 1; index < sorted.length; index += 1) {
      const current = sorted[index];
      if (!isStepAligned(current.min - mergedMin, firstStep) || current.min > mergedMax + firstStep + RANGE_STEP_EPS) {
        sameStepContiguous = false;
        break;
      }
      mergedMax = numMax(mergedMax, current.max);
    }
    if (sameStepContiguous) {
      let remaining = [...positiveOptionValues];
      let absorbed = true;
      while (absorbed && remaining.length > 0) {
        absorbed = false;
        const nextRemaining = [];
        for (const value of remaining) {
          if (value >= mergedMin - RANGE_STEP_EPS && value <= mergedMax + RANGE_STEP_EPS && isStepAligned(value - mergedMin, firstStep)) {
            absorbed = true;
          } else if (numAbs(mergedMin - firstStep - value) <= RANGE_STEP_EPS) {
            mergedMin = value;
            absorbed = true;
          } else if (numAbs(mergedMax + firstStep - value) <= RANGE_STEP_EPS) {
            mergedMax = value;
            absorbed = true;
          } else {
            nextRemaining.push(value);
          }
        }
        remaining = nextRemaining;
      }
      if (remaining.length === 0 && mergedMax > mergedMin + RANGE_STEP_EPS) {
        return { min: mergedMin, max: mergedMax, step: firstStep };
      }
    }
  }
  let minDeclaredStep = Infinity;
  const values = /* @__PURE__ */ new Set();
  for (const range of positiveRanges) {
    minDeclaredStep = numMin(minDeclaredStep, range.step);
    const steps = numFloor((range.max - range.min + RANGE_STEP_EPS) / range.step);
    if (!Number.isFinite(steps) || steps > MAX_RANGE_EXPANSION_STEPS) return null;
    for (let index = 0; index <= steps; index += 1) {
      values.add(roundDurationValue(range.min + index * range.step));
    }
  }
  for (const value of positiveOptionValues) {
    values.add(roundDurationValue(value));
  }
  const sortedValues = [...values].sort((left, right) => left - right);
  if (sortedValues.length < 2) return null;
  const step = roundDurationValue(sortedValues[1] - sortedValues[0]);
  if (step <= RANGE_STEP_EPS || step > minDeclaredStep + RANGE_STEP_EPS) return null;
  for (let index = 2; index < sortedValues.length; index += 1) {
    const prevIdx = index - 1;
    const diff = sortedValues[index] - sortedValues[prevIdx];
    if (numAbs(diff - step) > RANGE_STEP_EPS) return null;
  }
  const lastIdx = sortedValues.length - 1;
  return {
    min: sortedValues[0],
    max: sortedValues[lastIdx],
    step
  };
}
function mergeDurationDefinitions(durations, fallback = {}) {
  const base = { ...fallback };
  delete base.supported;
  delete base.range;
  delete base.options;
  delete base.allowAuto;
  let hasAuto = false;
  let autoOption;
  const positiveRanges = [];
  const positiveOptions = /* @__PURE__ */ new Map();
  for (const definition2 of durations) {
    if (definition2.allowAuto === true) hasAuto = true;
    for (const option of definition2.options ?? []) {
      const numeric = Number(optionValueOf(option));
      if (!Number.isFinite(numeric)) continue;
      const normalizedOpt = isRecord(option) ? option : { value: numeric, label: defaultOptionLabel("duration", numeric) };
      if (numeric === -1) {
        hasAuto = true;
        autoOption ??= normalizedOpt;
      } else if (numeric > 0 && !positiveOptions.has(numeric)) {
        positiveOptions.set(numeric, normalizedOpt);
      }
    }
    const range = definition2.range;
    if (!range) continue;
    if (range.min === -1 && range.max === -1) {
      hasAuto = true;
      autoOption ??= { value: -1, label: "\u81EA\u52A8" };
      continue;
    }
    const step = range.step ?? 1;
    if (Number.isFinite(range.min) && range.min > 0 && Number.isFinite(step) && step > 0 && Number.isFinite(range.max) && range.max >= range.min) {
      positiveRanges.push({
        min: range.min,
        max: effectiveRangeMax(range.min, range.max, step),
        step
      });
    }
  }
  const sortedPositiveOptions = () => [...positiveOptions.values()].sort((left, right) => Number(left.value) - Number(right.value));
  if (positiveRanges.length === 0) {
    const options = sortedPositiveOptions();
    if (options.length > 0) {
      return {
        ...base,
        options,
        ...hasAuto ? { allowAuto: true } : {}
      };
    }
    if (hasAuto) {
      return {
        ...base,
        options: [autoOption ?? { value: -1, label: "\u81EA\u52A8" }]
      };
    }
    return fallback;
  }
  const mergedRange = tryMergeContinuousRange(positiveRanges, [...positiveOptions.keys()]);
  if (mergedRange) {
    return {
      ...base,
      range: mergedRange,
      ...hasAuto ? { allowAuto: true } : {}
    };
  }
  for (const range of positiveRanges) {
    const steps = numFloor((range.max - range.min + RANGE_STEP_EPS) / range.step);
    if (!Number.isFinite(steps) || steps > MAX_RANGE_EXPANSION_STEPS) continue;
    for (let index = 0; index <= steps; index += 1) {
      const value = roundDurationValue(range.min + index * range.step);
      if (!positiveOptions.has(value)) {
        positiveOptions.set(value, { value, label: `${value}s` });
      }
    }
  }
  const expandedOptions = sortedPositiveOptions();
  if (expandedOptions.length > 0) {
    return {
      ...base,
      options: expandedOptions,
      ...hasAuto ? { allowAuto: true } : {}
    };
  }
  return fallback;
}
function resolveSoundDomain(soundDefinitions) {
  let sawTrue = false;
  let sawFalse = false;
  let sawSwitch = false;
  let defaultValue;
  for (const def of soundDefinitions) {
    if (!isRecord(def)) continue;
    if (def.supported === true) {
      sawSwitch = true;
      sawTrue = true;
      sawFalse = true;
      if (defaultValue === void 0 && typeof def.defaultValue === "boolean") defaultValue = def.defaultValue;
      continue;
    }
    const opts = Array.isArray(def.options) ? def.options.map(optionValueOf) : [];
    if (opts.length > 0) {
      if (opts.includes(true)) sawTrue = true;
      if (opts.includes(false)) sawFalse = true;
      if (defaultValue === void 0 && typeof def.defaultValue === "boolean") defaultValue = def.defaultValue;
      continue;
    }
    if (def.supported === false) {
      if (typeof def.fixed === "boolean") {
        if (def.fixed) sawTrue = true;
        else sawFalse = true;
        if (defaultValue === void 0) defaultValue = def.fixed;
      }
      continue;
    }
    if (typeof def.defaultValue === "boolean") {
      if (def.defaultValue) sawTrue = true;
      else sawFalse = true;
      if (defaultValue === void 0) defaultValue = def.defaultValue;
    }
  }
  if (sawSwitch || sawTrue && sawFalse) {
    return { supported: true, defaultValue: defaultValue ?? false };
  }
  if (sawTrue) {
    return { supported: false, fixed: true, defaultValue: true };
  }
  if (sawFalse) {
    return { supported: false, fixed: false, defaultValue: false };
  }
  return { supported: false };
}
function matchingVideoVariants(variants, operationId) {
  if (!Array.isArray(variants)) return [];
  const target = canonicalizeOpId(operationId);
  return variants.filter((variant) => {
    if (!isRecord(variant)) return false;
    if (variant.listed === false) return false;
    if (variant.output?.type && variant.output.type !== "video") return false;
    if (!target) return true;
    if (variant.id === operationId || canonicalizeOpId(variant.id) === target) return true;
    return Array.isArray(variant.aliases) && variant.aliases.some((alias) => alias === operationId || canonicalizeOpId(alias) === target);
  });
}
function mergeEffectiveVideoVariants(variants, operationId) {
  const matched = matchingVideoVariants(variants, operationId);
  if (matched.length === 0) return {};
  if (matched.length === 1) {
    const singleParams = isRecord(matched[0].parameters) ? { ...matched[0].parameters } : {};
    if (singleParams.sound !== void 0) {
      singleParams.sound = resolveSoundDomain([singleParams.sound]);
    }
    return singleParams;
  }
  const merged = {};
  for (const field of VIDEO_ENUM_FIELDS) {
    const defs = matched.map((v) => v.parameters?.[field]).filter((d) => isRecord(d) && Array.isArray(d.options) && d.options.length > 0);
    if (defs.length === 0) continue;
    const seen = /* @__PURE__ */ new Map();
    let defaultValue;
    const caseInsensitive = defs.some((def) => def.caseInsensitive === true);
    for (const def of defs) {
      if (defaultValue === void 0 && hasValue(def.defaultValue)) defaultValue = def.defaultValue;
      for (const opt of normalizeOptions(field, def.options)) {
        const key = caseInsensitive && typeof opt.value === "string" ? opt.value.toLowerCase() : String(opt.value);
        if (!seen.has(key)) seen.set(key, opt);
      }
    }
    const options = [...seen.values()];
    const matchedDefault = defaultValue !== void 0 ? options.find((o) => valuesEqual(o.value, defaultValue, caseInsensitive))?.value : void 0;
    merged[field] = {
      options,
      ...matchedDefault !== void 0 ? { defaultValue: matchedDefault } : options[0] ? { defaultValue: options[0].value } : {},
      ...caseInsensitive ? { caseInsensitive: true } : {}
    };
  }
  const durations = matched.map((v) => v.parameters?.duration).filter(isRecord);
  if (durations.length > 0) {
    merged.duration = mergeDurationDefinitions(durations, durations[0]);
  }
  const sounds = matched.map((v) => v.parameters?.sound).filter(isRecord);
  if (sounds.length > 0) {
    merged.sound = resolveSoundDomain(sounds);
  }
  return merged;
}
function resolveDefaultForDefinition(key, def) {
  if (!isRecord(def) || def.supported === false) return void 0;
  if (hasValue(def.defaultValue)) return def.defaultValue;
  const opts = Array.isArray(def.options) ? def.options : [];
  const range = isRecord(def.range) ? def.range : null;
  if (opts.length === 1 && !range) return optionValueOf(opts[0]);
  if (!NO_SYNTHETIC_MIN_DEFAULT_PARAMS.has(key)) {
    if (range && typeof range.min === "number" && Number.isFinite(range.min)) return range.min;
    if (opts.length > 0) {
      const vals = opts.map(optionValueOf);
      if (vals.every((v) => typeof v === "number" && Number.isFinite(v))) {
        const positives = vals.filter((v) => v > 0);
        return positives.length > 0 ? numMin(...positives) : numMin(...vals);
      }
    }
  }
  return void 0;
}
function valueFitsDefinition(def, value) {
  if (!isRecord(def)) return false;
  if (def.supported === false) {
    if (Array.isArray(def.options) && def.options.length > 0) {
      return def.options.some((o) => valuesEqual(optionValueOf(o), value, def.caseInsensitive === true));
    }
    if (typeof def.fixed === "boolean") return value === def.fixed;
    return false;
  }
  if (def.supported === true && typeof value === "boolean") return true;
  const check = checkParameterMember(def, value, { mode: "legacyGuard" });
  return check.status === "member";
}
function matchEffectiveVideoVariant(variants, operationId, candidateParams = {}, changedKey) {
  const matched = matchingVideoVariants(variants, operationId);
  if (matched.length === 0) {
    return { variant: null, reconciledParams: { ...candidateParams } };
  }
  const params = isRecord(candidateParams) ? candidateParams : {};
  const declaredFields = new Set(matched.flatMap((v) => Object.keys(isRecord(v.parameters) ? v.parameters : {})));
  const fitsAll = (variant) => {
    const defs2 = isRecord(variant.parameters) ? variant.parameters : {};
    for (const field of declaredFields) {
      if (!hasValue(params[field])) continue;
      if (!Object.prototype.hasOwnProperty.call(defs2, field)) return false;
      if (!valueFitsDefinition(defs2[field], params[field])) return false;
    }
    return true;
  };
  let chosen = matched.find(fitsAll) ?? null;
  if (!chosen && changedKey && hasValue(params[changedKey])) {
    chosen = matched.find((variant) => {
      const def = variant.parameters?.[changedKey];
      return isRecord(def) && valueFitsDefinition(def, params[changedKey]);
    }) ?? null;
  }
  if (!chosen) chosen = matched[0];
  const defs = isRecord(chosen.parameters) ? chosen.parameters : {};
  const reconciled = {};
  for (const [key, def] of Object.entries(defs)) {
    if (!isRecord(def)) continue;
    if (key === "sound") {
      const soundDomain = resolveSoundDomain([def]);
      if (soundDomain.supported) {
        reconciled.sound = typeof params.sound === "boolean" ? params.sound : soundDomain.defaultValue ?? false;
      } else if (typeof soundDomain.fixed === "boolean") {
        reconciled.sound = soundDomain.fixed;
      }
      continue;
    }
    if (def.supported === false) continue;
    if (hasValue(params[key]) && valueFitsDefinition(def, params[key])) {
      reconciled[key] = params[key];
      continue;
    }
    const fallback = resolveDefaultForDefinition(key, def);
    if (hasValue(fallback)) {
      reconciled[key] = fallback;
    } else if (Array.isArray(def.options) && def.options.length > 0) {
      reconciled[key] = optionValueOf(def.options[0]);
    }
  }
  return { variant: chosen, reconciledParams: reconciled };
}
function normalizeProjectedDuration(value, domain) {
  if (!domain || domain.declared === false) return void 0;
  const isUnset = value === void 0 || value === null || value === "";
  if (Array.isArray(domain.options)) {
    if (domain.options.length === 0) return void 0;
    if (isUnset) return domain.defaultValue ?? void 0;
    const numeric2 = Number(value);
    if (domain.options.includes(numeric2)) return numeric2;
    if (domain.allowAuto && numeric2 === -1) return -1;
    return domain.defaultValue ?? void 0;
  }
  const min = Number(domain.min);
  const max = Number(domain.max);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return void 0;
  if (isUnset) return domain.defaultValue ?? min;
  const step = Number(domain.step) > 0 ? Number(domain.step) : 1;
  const numeric = Number(value);
  if (domain.allowAuto && numeric === -1) return -1;
  if (!Number.isFinite(numeric)) return domain.defaultValue ?? min;
  const clamped = numMin(max, numMax(min, numeric));
  if (checkParameterMember({ range: { min, max, step } }, clamped).status === "member") return clamped;
  const steps = (clamped - min) / step;
  const snapped = min + numRound(steps) * step;
  return numMin(max, numMax(min, snapped));
}
function computeDurationDomain(durDef, durConstraint) {
  const hasDurDef = isRecord(durDef) && (hasValue(durDef.defaultValue) || hasValue(durDef.default) || isRecord(durDef.range) || Number.isFinite(Number(durDef.min)) || Number.isFinite(Number(durDef.max)) || Array.isArray(durDef.options) && durDef.options.length > 0 || durDef.allowAuto === true);
  const hasDurConstraint = isRecord(durConstraint) && (durConstraint.fixed !== void 0 || Array.isArray(durConstraint.only) || durConstraint.min !== void 0 || durConstraint.max !== void 0 || durConstraint.supported === false);
  if (!hasDurDef && !hasDurConstraint) {
    return { declared: false, min: null, max: null, step: 1, defaultValue: void 0, allowAuto: false, options: [] };
  }
  if (durDef?.supported === false || durConstraint?.supported === false) {
    return { declared: false, min: null, max: null, step: 1, defaultValue: void 0, allowAuto: false, options: [] };
  }
  const def = isRecord(durDef) ? durDef : {};
  const constraint = isRecord(durConstraint) ? durConstraint : {};
  const modelMin = Number(def.range?.min ?? def.min);
  const modelMax = Number(def.range?.max ?? def.max);
  const constraintMin = Number(constraint.min);
  const constraintMax = Number(constraint.max);
  const hasModelMin = Number.isFinite(modelMin);
  const hasModelMax = Number.isFinite(modelMax);
  const hasConstraintMin = Number.isFinite(constraintMin);
  const hasConstraintMax = Number.isFinite(constraintMax);
  const minBound = hasModelMin && hasConstraintMin ? numMax(modelMin, constraintMin) : hasConstraintMin ? constraintMin : hasModelMin ? modelMin : NaN;
  const maxBound = hasModelMax && hasConstraintMax ? numMin(modelMax, constraintMax) : hasConstraintMax ? constraintMax : hasModelMax ? modelMax : NaN;
  const hasMinBound = Number.isFinite(minBound);
  const hasMaxBound = Number.isFinite(maxBound);
  const modelStep = Number(def.range?.step ?? def.step);
  const stepDur = Number.isFinite(modelStep) && modelStep > 0 ? modelStep : 1;
  const rawOptions = Array.isArray(def.options) ? def.options.map((opt) => Number(optionValueOf(opt))) : [];
  const positiveDeclaredOptions = [...new Set(
    rawOptions.filter((n) => Number.isFinite(n) && n > 0)
  )].sort((a, b) => a - b);
  const hasRangeStep = Boolean(
    isRecord(def.range) && Number.isFinite(Number(def.range.step)) && Number(def.range.step) > 0
  );
  const hasDeclaredRange = Boolean(hasModelMin || hasModelMax || hasRangeStep);
  const hasPositiveOptions = positiveDeclaredOptions.length > 0;
  const modelAllowsAuto = def.allowAuto === true || rawOptions.includes(-1);
  const isAutoOnlyWithoutRange = !hasDeclaredRange && !hasMinBound && !hasMaxBound && !hasPositiveOptions && (rawOptions.length > 0 || def.allowAuto === true);
  const fixedNum = constraint.fixed === void 0 || constraint.fixed === null || constraint.fixed === "" ? NaN : Number(constraint.fixed);
  const hasFixed = Number.isFinite(fixedNum);
  const hasOnly = Array.isArray(constraint.only);
  const allowAuto = Boolean(
    modelAllowsAuto && (!hasFixed || fixedNum === -1) && (!hasOnly || constraint.only.some((a) => Number(a) === -1))
  );
  const matchesRangeStep = (n) => {
    if (!hasModelMin || !(stepDur > 0)) return true;
    return checkParameterMember({ range: { min: modelMin, step: stepDur } }, n).status === "member";
  };
  const inModelRange = (n) => hasDeclaredRange && (!hasModelMin || n >= modelMin) && (!hasModelMax || n <= modelMax) && matchesRangeStep(n);
  const inModelOptions = (n) => hasPositiveOptions && positiveDeclaredOptions.includes(n);
  const isModelAdmitted = (n) => {
    if (!Number.isFinite(n)) return false;
    if (n === -1) return modelAllowsAuto;
    if (n <= 0) return false;
    if (!hasDeclaredRange && !hasPositiveOptions) return !isAutoOnlyWithoutRange;
    return inModelRange(n) || inModelOptions(n);
  };
  const hasOffLatticePositiveOption = hasDeclaredRange && positiveDeclaredOptions.some((n) => !inModelRange(n));
  const isDiscreteDuration = hasFixed || hasOnly || isAutoOnlyWithoutRange || hasPositiveOptions && !hasDeclaredRange || hasOffLatticePositiveOption;
  const preferredDur = Number(def.defaultValue ?? def.default);
  const admittedPreferredDur = Number.isFinite(preferredDur) && preferredDur > 0 && isModelAdmitted(preferredDur) && (!hasConstraintMin || preferredDur >= constraintMin) && (!hasConstraintMax || preferredDur <= constraintMax) ? preferredDur : 0;
  let rawCandidates = [];
  if (isDiscreteDuration) {
    if (hasFixed) {
      rawCandidates = [fixedNum];
    } else if (hasOnly) {
      rawCandidates = constraint.only.map((opt) => Number(opt));
    } else if (hasOffLatticePositiveOption) {
      const enumMin = hasMinBound ? minBound : hasMaxBound ? numMin(4, numMax(1, maxBound)) : 4;
      const enumMax = hasMaxBound ? maxBound : numMax(15, enumMin, admittedPreferredDur, ...positiveDeclaredOptions);
      const latticeStart = hasModelMin ? modelMin + numCeil((enumMin - modelMin - 1e-9) / stepDur) * stepDur : enumMin;
      const rangeVals = [];
      if (latticeStart <= enumMax + 1e-9) {
        const count2 = numMin(1e3, numFloor((enumMax - latticeStart + 1e-9) / stepDur));
        for (let i = 0; i <= count2; i += 1) {
          rangeVals.push(latticeStart + i * stepDur);
        }
      }
      rawCandidates = [...allowAuto ? [-1] : [], ...rangeVals, ...positiveDeclaredOptions];
    } else if (hasPositiveOptions && !hasDeclaredRange) {
      rawCandidates = [...allowAuto ? [-1] : [], ...positiveDeclaredOptions];
    } else if (isAutoOnlyWithoutRange && allowAuto) {
      rawCandidates = [-1];
    }
  }
  const durationOptions = isDiscreteDuration ? [...new Set(
    rawCandidates.filter((n) => isModelAdmitted(n)).filter((n) => (!hasFixed || n === fixedNum) && (!hasOnly || constraint.only.some((a) => Number(a) === n)) && (n === -1 || (!hasConstraintMin || n >= constraintMin) && (!hasConstraintMax || n <= constraintMax)))
  )].sort((a, b) => a - b) : [];
  const rawEffectiveMin = hasMinBound ? minBound : hasMaxBound ? numMin(4, numMax(1, maxBound)) : 4;
  const rawEffectiveMax = hasMaxBound ? maxBound : numMax(15, rawEffectiveMin, admittedPreferredDur);
  const effectiveMin = !isDiscreteDuration && hasModelMin && stepDur > 0 ? modelMin + numCeil((rawEffectiveMin - modelMin - 1e-9) / stepDur) * stepDur : rawEffectiveMin;
  const effectiveMax = !isDiscreteDuration && hasModelMin && stepDur > 0 ? modelMin + numFloor((rawEffectiveMax - modelMin + 1e-9) / stepDur) * stepDur : rawEffectiveMax;
  const impossibleContinuousRange = !isDiscreteDuration && effectiveMin > effectiveMax;
  const useDiscreteOutput = isDiscreteDuration || impossibleContinuousRange;
  const effectiveDiscreteOptions = isDiscreteDuration ? durationOptions : impossibleContinuousRange && allowAuto ? [-1] : [];
  const lastDiscreteIdx = effectiveDiscreteOptions.length - 1;
  const minDur = useDiscreteOutput ? effectiveDiscreteOptions.length > 0 ? effectiveDiscreteOptions[0] : null : effectiveMin;
  const maxDur = useDiscreteOutput ? effectiveDiscreteOptions.length > 0 ? effectiveDiscreteOptions[lastDiscreteIdx] : null : effectiveMax;
  let defaultDuration;
  if (useDiscreteOutput) {
    defaultDuration = effectiveDiscreteOptions.length > 0 ? effectiveDiscreteOptions.includes(preferredDur) ? preferredDur : effectiveDiscreteOptions[0] : null;
  } else {
    const continuousDomain = { declared: true, min: effectiveMin, max: effectiveMax, step: stepDur, options: null, allowAuto };
    const candidate = allowAuto && preferredDur === -1 ? -1 : Number.isFinite(preferredDur) && preferredDur > 0 ? preferredDur : effectiveMin;
    defaultDuration = normalizeProjectedDuration(candidate, continuousDomain);
  }
  return {
    declared: true,
    min: minDur,
    max: maxDur,
    step: stepDur,
    defaultValue: defaultDuration,
    allowAuto,
    options: useDiscreteOutput ? effectiveDiscreteOptions : null
  };
}
function projectEnumDomain(field, def, constraint) {
  if (!isRecord(def) || def.supported === false || constraint?.supported === false) {
    return { options: [], defaultValue: void 0, readOnly: false, declared: false };
  }
  const rawList = Array.isArray(def.options) ? def.options : [];
  if (rawList.length === 0) {
    return { options: [], defaultValue: void 0, readOnly: false, declared: false };
  }
  const fold = def.caseInsensitive === true;
  const options = normalizeOptions(field, rawList).map((opt) => {
    const value = String(opt.value);
    return { value, rawVal: value, label: opt.label };
  }).filter(({ value }) => (constraint?.fixed === void 0 || valuesEqual(value, String(constraint.fixed), fold)) && (!Array.isArray(constraint?.only) || constraint.only.some((allowed) => valuesEqual(value, String(allowed), fold))));
  const preferredRaw = def.defaultValue ?? def.default;
  const preferred = preferredRaw !== void 0 && preferredRaw !== null ? String(preferredRaw) : "";
  const defaultValue = options.find((opt) => valuesEqual(opt.value, preferred, fold))?.value ?? options[0]?.value;
  return {
    options,
    defaultValue,
    readOnly: options.length === 1,
    declared: options.length > 0
  };
}
function projectMediaParameterDomains(input) {
  const kind = input?.kind === "video" ? "video" : "image";
  const rawModel = isRecord(input?.model?.raw) ? input.model.raw : isRecord(input?.model) ? input.model : {};
  const channel = isRecord(input?.channel) ? input.channel : {};
  const constraints = isRecord(channel.constraints?.parameters) ? channel.constraints.parameters : {};
  if (kind === "image") {
    const effectiveOps2 = Array.isArray(channel.effectiveOperations) && channel.effectiveOperations.length > 0 ? channel.effectiveOperations.filter((op) => isRecord(op) && op.listed !== false && (!op.output?.type || op.output.type === "image")) : [];
    if (effectiveOps2.length > 0) {
      const requestedOp = input?.operationId ? effectiveOps2.find((op) => op.id === input.operationId || canonicalizeOpId(op.id) === canonicalizeOpId(input.operationId)) : void 0;
      const activeOp3 = requestedOp ?? effectiveOps2[0];
      const opParams = isRecord(activeOp3?.parameters) ? activeOp3.parameters : {};
      const out2 = {
        isGrouped: true,
        operations: [...new Set(effectiveOps2.map((op) => op.id).filter((id) => typeof id === "string" && id))],
        operationId: activeOp3?.id
      };
      for (const field of IMAGE_CORE_FIELDS) {
        out2[field] = projectEnumDomain(field, opParams[field], constraints[field]);
      }
      return out2;
    }
    const modelOps2 = Array.isArray(rawModel.operations) ? rawModel.operations : [];
    const modelDeclaresAnyOpParams = modelOps2.some((op) => isRecord(op?.parameters));
    const activeOp2 = input?.operationId ? modelOps2.find((op) => op?.id === input.operationId || canonicalizeOpId(op?.id) === canonicalizeOpId(input.operationId)) : void 0;
    const mergedParams2 = mergeOperationParameters(
      rawModel.parameters,
      activeOp2?.parameters,
      {
        operationId: input?.operationId,
        modelDeclaresAnyOpParams
      }
    );
    const out = {};
    for (const field of IMAGE_CORE_FIELDS) {
      out[field] = projectEnumDomain(field, mergedParams2[field], constraints[field]);
    }
    return out;
  }
  const effectiveOps = Array.isArray(channel.effectiveOperations) && channel.effectiveOperations.length > 0 ? channel.effectiveOperations.filter((op) => isRecord(op) && op.listed !== false && (!op.output?.type || op.output.type === "video")) : [];
  const isGrouped = effectiveOps.length > 0;
  if (isGrouped) {
    const operationIds2 = [...new Set(effectiveOps.map((op) => op.id).filter((id) => typeof id === "string" && id))];
    const requestedOp = input?.operationId && matchingVideoVariants(effectiveOps, input.operationId).length > 0 ? input.operationId : channel.defaultOperationId && operationIds2.includes(channel.defaultOperationId) ? channel.defaultOperationId : operationIds2[0];
    const choiceSchema = mergeEffectiveVideoVariants(effectiveOps, requestedOp);
    const { variant } = matchEffectiveVideoVariant(effectiveOps, requestedOp, input?.currentParams);
    return {
      isGrouped: true,
      operations: operationIds2,
      operationId: requestedOp,
      effectiveVariant: variant,
      aspectRatio: projectEnumDomain("aspectRatio", choiceSchema.aspectRatio, void 0),
      resolution: projectEnumDomain("resolution", choiceSchema.resolution, void 0),
      outputFormat: projectEnumDomain("outputFormat", choiceSchema.outputFormat, void 0),
      sound: choiceSchema.sound ? resolveSoundDomain([choiceSchema.sound]) : { supported: false },
      duration: computeDurationDomain(choiceSchema.duration, void 0)
    };
  }
  const rawOps = Array.isArray(rawModel.operations) ? rawModel.operations : [];
  const allowedOpIds = Array.isArray(channel.constraints?.operations) ? channel.constraints.operations : null;
  const modelOps = rawOps.filter((op) => {
    if (!isRecord(op) || op.listed === false) return false;
    if (op.output?.type && op.output.type !== "video") return false;
    if (allowedOpIds && !allowedOpIds.includes(op.id)) return false;
    return true;
  });
  const operationIds = [...new Set(modelOps.map((op) => canonicalizeOpId(op.id) || op.id).filter(Boolean))];
  const activeOp = input?.operationId ? modelOps.find((op) => op.id === input.operationId || canonicalizeOpId(op.id) === canonicalizeOpId(input.operationId)) : modelOps[0];
  const mergedParams = mergeOperationParameters(
    rawModel.parameters,
    activeOp?.parameters,
    { operationId: activeOp?.id ?? input?.operationId }
  );
  const soundDef = mergedParams.sound;
  const soundConstraint = constraints.sound;
  const soundDomain = (() => {
    if (soundConstraint?.supported === false) return { supported: false };
    if (typeof soundConstraint?.fixed === "boolean") {
      return { supported: false, fixed: soundConstraint.fixed, defaultValue: soundConstraint.fixed };
    }
    if (Array.isArray(soundConstraint?.only)) {
      const hasT = soundConstraint.only.includes(true);
      const hasF = soundConstraint.only.includes(false);
      if (hasT && hasF) return resolveSoundDomain([soundDef]);
      if (hasT) return { supported: false, fixed: true, defaultValue: true };
      if (hasF) return { supported: false, fixed: false, defaultValue: false };
      return { supported: false };
    }
    return isRecord(soundDef) ? resolveSoundDomain([soundDef]) : { supported: false };
  })();
  return {
    isGrouped: false,
    operations: operationIds,
    operationId: activeOp?.id ?? input?.operationId,
    effectiveVariant: null,
    aspectRatio: projectEnumDomain("aspectRatio", mergedParams.aspectRatio, constraints.aspectRatio),
    resolution: projectEnumDomain("resolution", mergedParams.resolution, constraints.resolution),
    outputFormat: projectEnumDomain("outputFormat", mergedParams.outputFormat, constraints.outputFormat),
    sound: soundDomain,
    duration: computeDurationDomain(mergedParams.duration, constraints.duration)
  };
}
export {
  BYTES_PER_MB,
  GUARD_CODES,
  MIME_ALIASES,
  SLOT_ALIASES,
  applyParameterLineConstraint,
  canonicalMime,
  checkParameterMember,
  computeDurationDomain,
  evaluateCandidateRequest,
  evaluateDeclaredParameters,
  getSlotAliases,
  isWithinDurationLimit,
  isWithinSizeLimit,
  matchEffectiveVideoVariant,
  mbToBytes,
  mergeDurationDefinitions,
  mergeEffectiveVideoVariants,
  mergeOperationParameters,
  narrowParametersByConstraints,
  normalizeProjectedDuration,
  projectMediaParameterDomains,
  resolveSoundDomain,
  solveAssetAssignment,
  validateAssetAgainstSlot
};
