// Generated from @omnimux/host-kit; source-sha256: 054a9479ac2602d1509e264bc80483a82552e90b9e32a2167c355f93ce474dce

// src/ssrf.js
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
var BLOCKED_HOSTNAMES = Object.freeze([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "instance-data",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "0.0.0.0"
]);
var BLOCKED_HOSTNAME_SET = new Set(BLOCKED_HOSTNAMES);
var BLOCKED_HOST_SUFFIXES = Object.freeze([
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa"
]);
var REDIRECT_STATUSES = /* @__PURE__ */ new Set([301, 302, 303, 307, 308]);
var ALLOWED_PUBLIC_PORTS = Object.freeze({
  "http:": 80,
  "https:": 443,
  "ws:": 80,
  "wss:": 443
});
function hostKitError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}
function normalizeHostname(raw) {
  let host = String(raw ?? "").trim().toLowerCase();
  host = host.replace(/^\[/, "").replace(/\]$/, "");
  const zoneIdx = host.indexOf("%");
  if (zoneIdx >= 0) host = host.slice(0, zoneIdx);
  while (host.endsWith(".")) host = host.slice(0, -1);
  return host;
}
function expandIpv6Words(raw) {
  let text = normalizeHostname(raw);
  if (!text || !text.includes(":")) return null;
  const lastColon = text.lastIndexOf(":");
  const tail = lastColon >= 0 ? text.slice(lastColon + 1) : "";
  if (tail.includes(".")) {
    const octets = tail.split(".").map((part) => /^\d{1,3}$/.test(part) ? Number(part) : Number.NaN);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = (octets[0] << 8 | octets[1]).toString(16);
    const lo = (octets[2] << 8 | octets[3]).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side) => {
    if (!side) return [];
    const out = [];
    for (const token of side.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };
  if (halves.length === 1) {
    const words = parseSide(halves[0]);
    return words && words.length === 8 ? words : null;
  }
  const left = parseSide(halves[0]);
  const right = parseSide(halves[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  return missing >= 1 ? [...left, ...new Array(missing).fill(0), ...right] : null;
}
function parseNumericIpv4(host) {
  if (typeof host !== "string" || !host) return null;
  const parts = host.split(".");
  if (parts.length > 4) return null;
  const numbers = [];
  for (const part of parts) {
    if (/^0[xX][0-9a-fA-F]+$/.test(part)) {
      numbers.push(Number.parseInt(part.slice(2), 16));
      continue;
    }
    if (/^0[0-7]+$/.test(part)) {
      numbers.push(Number.parseInt(part.slice(1), 8));
      continue;
    }
    if (/^\d+$/.test(part)) {
      numbers.push(Number.parseInt(part, 10));
      continue;
    }
    return null;
  }
  if (numbers.length === 0 || numbers.some((value) => !Number.isFinite(value) || value < 0)) return null;
  const last = Number(numbers.pop());
  const byteCount = 4 - numbers.length;
  if (numbers.some((value) => value > 255)) return null;
  if (last >= 2 ** (8 * byteCount)) return null;
  const bytes = [...numbers];
  for (let shift = byteCount - 1; shift >= 0; shift -= 1) bytes.push(last >> 8 * shift & 255);
  const canonical = parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && !/^0\d/.test(part));
  return { bytes, canonical };
}
function isAlternativeNumericIpv4(host) {
  if (typeof host !== "string") return false;
  const parsed = parseNumericIpv4(host);
  return parsed !== null && !parsed.canonical;
}
function isBlockedIpv4Bytes(bytes) {
  if (!Array.isArray(bytes) || bytes.length !== 4) return true;
  const [a, b, c] = bytes;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return a >= 224;
}
function isBlockedIpv4(ip) {
  const parsed = typeof ip === "string" ? parseNumericIpv4(ip.trim()) : null;
  if (!parsed || !parsed.canonical) return true;
  return isBlockedIpv4Bytes(parsed.bytes);
}
function isBlockedIpv6(raw) {
  const words = expandIpv6Words(raw);
  if (!words) return true;
  const [w0, w1, w2, w3, w4, w5, w6, w7] = words;
  const zeroPrefix = w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0;
  if (zeroPrefix && w5 === 65535) {
    return isBlockedIpv4Bytes([w6 >> 8 & 255, w6 & 255, w7 >> 8 & 255, w7 & 255]);
  }
  if ((w0 & 57344) !== 8192) return true;
  if (w0 === 8193 && w1 < 512) return true;
  if (w0 === 8193 && w1 === 3512) return true;
  if (w0 === 8194) return true;
  if (w0 === 16383 && w1 < 4096) return true;
  return false;
}
function isBlockedIp(rawIp) {
  const clean = normalizeHostname(rawIp);
  if (!clean) return true;
  const version = isIP(clean);
  if (version === 4) return isBlockedIpv4(clean);
  if (version === 6) return isBlockedIpv6(clean);
  return true;
}
function isSyntheticProxyIpv4(address) {
  if (typeof address !== "string" || isIP(address) !== 4) return false;
  const parsed = parseNumericIpv4(address);
  if (!parsed || !parsed.canonical) return false;
  const [a, b] = parsed.bytes;
  return a === 198 && (b === 18 || b === 19);
}
function isPrivateHostname(hostname, opts = {}) {
  const raw = typeof hostname === "string" ? hostname.trim().toLowerCase() : String(hostname ?? "").trim().toLowerCase();
  if (!raw || raw.includes("..") || raw.startsWith(".")) return true;
  const allowPublicIpv6Literal = opts.allowPublicIpv6Literal !== false;
  const host = normalizeHostname(raw);
  if (!host) return true;
  if (BLOCKED_HOSTNAME_SET.has(host)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  if (raw.startsWith("[") || host.includes(":")) {
    if (!allowPublicIpv6Literal) return true;
    return isBlockedIpv6(host);
  }
  const numeric = parseNumericIpv4(host);
  if (numeric) {
    if (!numeric.canonical) return true;
    return isBlockedIpv4Bytes(numeric.bytes);
  }
  return false;
}
function isAllowedPublicPort(protocol, port) {
  const scheme = String(protocol ?? "").toLowerCase();
  const expected = Object.hasOwn(ALLOWED_PUBLIC_PORTS, scheme) ? ALLOWED_PUBLIC_PORTS[scheme] : 0;
  if (!expected) return false;
  if (port === void 0 || port === null || port === "") return true;
  const raw = String(port).trim();
  if (!/^\d+$/.test(raw)) return false;
  return Number.parseInt(raw, 10) === expected;
}
function isAllowedConnectPort(port) {
  const raw = typeof port === "number" ? String(port) : String(port ?? "").trim();
  if (!/^\d+$/.test(raw)) return false;
  const numeric = Number.parseInt(raw, 10);
  return numeric === 80 || numeric === 443;
}
function createPinnedLookup(addresses) {
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new TypeError("createPinnedLookup requires at least one resolved address");
  }
  return (_hostname, opts, cb) => {
    const callback = typeof opts === "function" ? opts : cb;
    const all = typeof opts === "object" && opts !== null && opts.all === true;
    if (all) {
      callback(null, addresses.map((entry) => ({ address: entry.address, family: entry.family })));
    } else {
      callback(null, addresses[0].address, addresses[0].family);
    }
  };
}
async function resolvePublicHost(rawUrl, opts = {}) {
  const raw = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!raw) throw hostKitError("invalid-url", "target URL must not be empty");
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw hostKitError("invalid-url", `invalid URL: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw hostKitError("disallowed-protocol", `URL must use http(s): ${raw}`);
  }
  if (parsed.username || parsed.password) {
    throw hostKitError("credentials-not-allowed", "URL must not contain embedded credentials");
  }
  if (opts.enforceStandardPort && !isAllowedPublicPort(parsed.protocol, parsed.port)) {
    throw hostKitError("disallowed-port", `disallowed port: ${parsed.port}`);
  }
  const allowPublicIpv6Literal = opts.allowPublicIpv6Literal !== false;
  const rawHost = parsed.hostname.toLowerCase();
  const host = normalizeHostname(rawHost);
  if (!host || isPrivateHostname(rawHost, { allowPublicIpv6Literal })) {
    throw hostKitError("private-host", `host is not allowed: ${host}`, { host });
  }
  const literalVer = isIP(host);
  if (opts.requireDotInHostname && literalVer === 0 && !host.includes(".")) {
    throw hostKitError("private-host", `host is not a public domain: ${host}`, { host });
  }
  if (literalVer === 4 || literalVer === 6) {
    return { url: parsed, host, addresses: [{ address: host, family: literalVer }] };
  }
  const lookup = opts.lookup ?? dnsLookup;
  let answers;
  try {
    answers = await lookup(host, { all: true, verbatim: true });
  } catch (err) {
    throw hostKitError("dns-lookup-failed", `DNS lookup failed for ${host}`, { host, cause: err });
  }
  if (!Array.isArray(answers) || answers.length === 0) {
    throw hostKitError("dns-empty", `DNS returned no addresses for ${host}`, { host });
  }
  const allowProxy = typeof opts.allowSyntheticProxy === "function" ? opts.allowSyntheticProxy(host) === true : opts.allowSyntheticProxy === true;
  const addresses = [];
  for (const entry of answers) {
    const rawAddress = typeof entry === "string" ? entry : entry?.address;
    const rawFamily = typeof entry === "object" && entry !== null && "family" in entry ? entry.family : void 0;
    const clean = normalizeHostname(rawAddress);
    const family = isIP(clean);
    if (family !== 4 && family !== 6 || rawFamily !== void 0 && rawFamily !== family) {
      throw hostKitError("non-public-ip", `resolved address is invalid IP for ${host}`, { host, address: String(rawAddress) });
    }
    const syntheticAllowed = allowProxy && family === 4 && typeof rawAddress === "string" && isSyntheticProxyIpv4(rawAddress);
    if (isBlockedIp(clean) && !syntheticAllowed) {
      throw hostKitError("non-public-ip", `host resolved to non-public IP: ${host} -> ${clean}`, { host, address: clean });
    }
    addresses.push({ address: clean, family });
  }
  return { url: parsed, host, addresses };
}

// src/atomic-write.js
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeSync
} from "node:fs";
import {
  chmod,
  mkdir,
  open as openPromise,
  rename as renamePromise,
  rm
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
var RETRYABLE_RENAME_CODES = /* @__PURE__ */ new Set(["EBUSY", "EPERM", "EACCES"]);
var DEFAULT_RETRIES = 5;
var DEFAULT_RETRY_DELAY_MS = 15;
function sleepSync(ms) {
  if (!(ms > 0)) return;
  const buf = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(buf, 0, 0, ms);
}
function sleepAsync(ms) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve2) => setTimeout(resolve2, ms));
}
function makeTempPath(filePath) {
  const dir = dirname(filePath);
  const base = basename(filePath);
  return join(dir, `.${base}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`);
}
function renameWithRetrySync(fn, tmpPath, filePath, retries, retryDelayMs) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fn(tmpPath, filePath);
      return;
    } catch (error) {
      if (!RETRYABLE_RENAME_CODES.has(error?.code) || attempt >= retries) throw error;
      sleepSync(retryDelayMs * (attempt + 1));
    }
  }
}
async function renameWithRetryAsync(tmpPath, filePath, retries, retryDelayMs) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await renamePromise(tmpPath, filePath);
      return;
    } catch (error) {
      if (!RETRYABLE_RENAME_CODES.has(error?.code) || attempt >= retries) throw error;
      await sleepAsync(retryDelayMs * (attempt + 1));
    }
  }
}
function cleanupTempSync(fsApi, tmpPath) {
  try {
    if (typeof fsApi.rmSync === "function") fsApi.rmSync(tmpPath, { force: true });
    else if (typeof fsApi.unlinkSync === "function") fsApi.unlinkSync(tmpPath);
  } catch {
  }
}
function atomicWriteFileSync(filePath, content, opts = {}) {
  const dir = dirname(filePath);
  const dirMode = opts.dirMode;
  const mode = opts.mode;
  const retries = typeof opts.retries === "number" && opts.retries >= 0 ? opts.retries : DEFAULT_RETRIES;
  const retryDelayMs = typeof opts.retryDelayMs === "number" && opts.retryDelayMs >= 0 ? opts.retryDelayMs : DEFAULT_RETRY_DELAY_MS;
  const tmpPath = makeTempPath(filePath);
  if (opts.fs) {
    const customFs = opts.fs;
    customFs.mkdirSync(dir, dirMode !== void 0 ? { recursive: true, mode: dirMode } : { recursive: true });
    try {
      customFs.writeFileSync(tmpPath, content, mode !== void 0 ? { mode } : void 0);
      if (mode !== void 0 && typeof customFs.chmodSync === "function") {
        try {
          customFs.chmodSync(tmpPath, mode);
        } catch {
        }
      }
      renameWithRetrySync(customFs.renameSync.bind(customFs), tmpPath, filePath, retries, retryDelayMs);
    } catch (error) {
      cleanupTempSync(customFs, tmpPath);
      throw error;
    }
    return;
  }
  mkdirSync(dir, dirMode !== void 0 ? { recursive: true, mode: dirMode } : { recursive: true });
  try {
    const fd = openSync(tmpPath, "w", mode ?? 438);
    try {
      const buffer = Buffer.isBuffer(content) || content instanceof Uint8Array ? content : Buffer.from(String(content), "utf8");
      let offset = 0;
      while (offset < buffer.length) {
        offset += writeSync(fd, buffer, offset, buffer.length - offset);
      }
      if (opts.fsync !== false) fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (mode !== void 0) {
      try {
        chmodSync(tmpPath, mode);
      } catch {
      }
    }
    renameWithRetrySync(renameSync, tmpPath, filePath, retries, retryDelayMs);
  } catch (error) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
    }
    throw error;
  }
}
function atomicWriteJsonSync(filePath, value, opts = {}) {
  const spaces = opts.spaces === void 0 ? 2 : opts.spaces;
  const suffix = opts.trailingNewline === false ? "" : "\n";
  const text = `${JSON.stringify(value, null, spaces)}${suffix}`;
  atomicWriteFileSync(filePath, text, opts);
}
async function atomicWriteFile(filePath, content, opts = {}) {
  const dir = dirname(filePath);
  const dirMode = opts.dirMode;
  const mode = opts.mode;
  const retries = typeof opts.retries === "number" && opts.retries >= 0 ? opts.retries : DEFAULT_RETRIES;
  const retryDelayMs = typeof opts.retryDelayMs === "number" && opts.retryDelayMs >= 0 ? opts.retryDelayMs : DEFAULT_RETRY_DELAY_MS;
  const tmpPath = makeTempPath(filePath);
  await mkdir(dir, dirMode !== void 0 ? { recursive: true, mode: dirMode } : { recursive: true });
  try {
    const handle = await openPromise(tmpPath, "w", mode ?? 438);
    try {
      const buffer = Buffer.isBuffer(content) || content instanceof Uint8Array ? content : Buffer.from(String(content), "utf8");
      await handle.writeFile(buffer);
      if (opts.fsync !== false) await handle.sync();
    } finally {
      await handle.close();
    }
    if (mode !== void 0) {
      try {
        await chmod(tmpPath, mode);
      } catch {
      }
    }
    await renameWithRetryAsync(tmpPath, filePath, retries, retryDelayMs);
  } catch (error) {
    try {
      await rm(tmpPath, { force: true });
    } catch {
    }
    throw error;
  }
}
async function atomicWriteJson(filePath, value, opts = {}) {
  const spaces = opts.spaces === void 0 ? 2 : opts.spaces;
  const suffix = opts.trailingNewline === false ? "" : "\n";
  const text = `${JSON.stringify(value, null, spaces)}${suffix}`;
  await atomicWriteFile(filePath, text, opts);
}

// src/skills.js
import { existsSync, readFileSync } from "node:fs";
import { join as join2 } from "node:path";
var BUNDLED_SKILL_RANK = 600;
function resolvePhysicalDir(dir) {
  const unpacked = dir.replace(/(^|[\\/])([^\\/]*\.asar)(?=[\\/]|$)/iu, "$1$2.unpacked");
  return unpacked !== dir && existsSync(unpacked) ? unpacked : dir;
}
function parseFrontmatterBoolean(raw) {
  if (typeof raw === "boolean") return raw;
  if (raw === void 0 || raw === null) return void 0;
  const value = String(raw).trim().toLowerCase();
  if (value === "true" || value === "yes" || value === "on" || value === "1") return true;
  if (value === "false" || value === "no" || value === "off" || value === "0") return false;
  return void 0;
}
function parseSkillFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { metadata: {}, body: raw.trim() };
  const metadata = {};
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    if (key) metadata[key] = value;
  }
  return { metadata, body: (match[2] ?? "").trim() };
}
function parseInvocationPolicy(metadata) {
  const disableModelInvocation = parseFrontmatterBoolean(metadata?.["disable-model-invocation"]);
  const userInvocable = parseFrontmatterBoolean(metadata?.["user-invocable"]);
  return {
    modelInvocable: disableModelInvocation !== true,
    userInvocable: userInvocable !== false
  };
}
function loadBundledSkills({ skillsRoot, names }) {
  const loaded = [];
  for (const skillName of names) {
    const dir = resolvePhysicalDir(join2(skillsRoot, skillName));
    const file = join2(dir, "SKILL.md");
    if (!existsSync(file)) continue;
    const raw = readFileSync(file, "utf8");
    const { metadata, body } = parseSkillFrontmatter(raw);
    if (!body) continue;
    loaded.push({
      name: metadata.name || skillName,
      description: metadata.description || skillName,
      ...metadata.whenToUse ? { whenToUse: metadata.whenToUse } : {},
      invocation: parseInvocationPolicy(metadata),
      content: body,
      path: file,
      source: "bundled",
      resourceBase: { kind: "directory", path: dir }
    });
  }
  return loaded;
}
function registerBundledSkills(ctx, { provider, rank = BUNDLED_SKILL_RANK, skills, bindEffectDisposer = false }) {
  if (!Array.isArray(skills) || !skills.length || !ctx) return;
  const mountInto = (registry) => {
    if (!registry) return void 0;
    if (typeof registry.registerProvider === "function") {
      const byName = new Map(skills.map((entry) => [entry.name, entry]));
      const candidates = skills.map((entry) => ({
        name: entry.name,
        description: entry.description,
        ...entry.whenToUse ? { whenToUse: entry.whenToUse } : {},
        path: entry.path,
        invocation: entry.invocation,
        source: "bundled",
        provider,
        rank,
        resourceBase: entry.resourceBase,
        locator: entry.name
      }));
      return registry.registerProvider(() => ({
        name: provider,
        list: async () => candidates,
        get: async (candidate) => {
          const entry = candidate?.name ? byName.get(candidate.name) : void 0;
          if (!entry) return void 0;
          return {
            name: entry.name,
            description: entry.description,
            ...entry.whenToUse ? { whenToUse: entry.whenToUse } : {},
            path: entry.path,
            invocation: entry.invocation,
            source: "bundled",
            provider,
            resourceBase: entry.resourceBase,
            content: entry.content
          };
        }
      }));
    }
    if (typeof registry.register === "function") {
      for (const entry of skills) registry.register(entry);
    }
    return void 0;
  };
  if (typeof ctx.inject === "function") {
    ctx.inject(["skills"], (subCtx) => {
      const registry = subCtx?.skills ?? subCtx?.get?.("skills");
      const dispose = mountInto(registry);
      if (bindEffectDisposer && typeof dispose === "function" && typeof subCtx?.effect === "function") {
        subCtx.effect(() => dispose, `${provider}: skills provider`);
      }
    });
    return;
  }
  const direct = typeof ctx.get === "function" ? ctx.get("skills") : ctx.skills;
  mountInto(direct);
}

// src/dsh-home.js
import { homedir } from "node:os";
import { join as join3 } from "node:path";
function resolveDshHome(homeDir, env = process.env) {
  if (typeof homeDir === "string" && homeDir.trim() !== "") {
    return homeDir.trim();
  }
  if (typeof env?.DSH_HOME === "string" && env.DSH_HOME.trim() !== "") {
    return env.DSH_HOME.trim();
  }
  return join3(homedir(), ".dsh");
}

// src/http.js
function hostRequestRejection(req, getConnection, peer, opts = {}) {
  if (peer !== void 0 && peer !== null && typeof peer === "object") return void 0;
  try {
    const connection = getConnection?.();
    if (typeof connection?.requestRejection !== "function") return 503;
    const raw = connection.requestRejection(req);
    if (raw === void 0) return void 0;
    const status = typeof raw === "number" ? raw : raw?.status;
    return typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599 ? status : 403;
  } catch (err) {
    opts.onError?.(err);
    return 503;
  }
}
function requestRejection(req, getConnection, peer, opts = {}) {
  try {
    const headers = req?.headers || {};
    if (headers["sec-fetch-site"] === "cross-site" || headers["sec-fetch-site"] === "same-site") return 403;
    const source = headers.origin ?? headers.referer;
    if (source !== void 0) {
      if (typeof source !== "string" || !source || source === "null") return 403;
      if (typeof headers.host !== "string" || !headers.host.trim()) return 403;
      const actual = new URL(source);
      const expected = new URL(`${req?.socket?.encrypted ? "https" : "http"}://${headers.host.trim()}`);
      if (!["http:", "https:"].includes(actual.protocol) || actual.username || actual.password || actual.origin !== expected.origin) {
        return 403;
      }
      if (headers.origin !== void 0 && (actual.pathname !== "/" || actual.search || actual.hash)) return 403;
    } else if (headers["sec-fetch-site"] !== void 0) {
      const method = String(req?.method || "GET").toUpperCase();
      if (!["GET", "HEAD"].includes(method)) return 403;
    }
  } catch {
    return 403;
  }
  return hostRequestRejection(req, getConnection, peer, opts);
}
function parseByteRange(rangeHeader, totalSize, opts = {}) {
  if (typeof rangeHeader !== "string" || rangeHeader === "") return null;
  const strict = opts.strict === true;
  const trimmed = rangeHeader.trim();
  if (!/^bytes=/i.test(trimmed)) return strict ? { invalid: true } : null;
  const spec = trimmed.slice(6).trim();
  if (spec === "") return { invalid: true };
  if (spec.includes(",")) return strict ? { invalid: true } : null;
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match || match[1] === "" && match[2] === "") return { invalid: true };
  if (!Number.isFinite(totalSize) || totalSize <= 0) return { invalid: true };
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { invalid: true };
    return { start: Math.max(0, totalSize - suffix), end: totalSize - 1 };
  }
  const start = Number(match[1]);
  const rawEnd = match[2] === "" ? totalSize - 1 : Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(rawEnd) || start < 0 || start >= totalSize || rawEnd < start) {
    return { invalid: true };
  }
  return { start, end: Math.min(rawEnd, totalSize - 1) };
}
function sendJson(res, status, body, opts = {}) {
  const omitBodyOn204 = opts.omitBodyOn204 === true;
  const text = omitBodyOn204 && status === 204 ? "" : JSON.stringify(body);
  if (!(omitBodyOn204 && status === 204) && typeof opts.secretGuard === "function" && opts.secretGuard(text)) {
    opts.onSecretBlocked?.({ status, text });
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(opts.secretErrorBody ?? { error: "refused to emit a secret" }));
    return false;
  }
  const resHeaders = {
    "Content-Type": "application/json; charset=utf-8",
    ...opts.contentLength ? { "Content-Length": Buffer.byteLength(text) } : {},
    ...opts.headers
  };
  res.writeHead(status, resHeaders);
  res.end(text);
  return true;
}
var HttpBodyError = class extends Error {
  /**
   * @param {'payload-too-large' | 'invalid-json'} code
   * @param {string} message
   * @param {number} [limit]
   */
  constructor(code, message, limit) {
    super(message);
    this.name = "HttpBodyError";
    this.code = code;
    if (limit !== void 0) this.limit = limit;
  }
};
async function readRawBody(req, opts = {}) {
  const maxBytes = typeof opts.maxBytes === "number" && opts.maxBytes >= 0 ? opts.maxBytes : 1024 * 1024;
  const keepOpen = opts.keepOpen === true;
  const drainOnOverflow = opts.drainOnOverflow === true;
  const destroyOnOverflow = opts.destroyOnOverflow === true;
  if (opts.checkContentLength) {
    const rawHeader = req?.headers?.["content-length"];
    const firstHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (firstHeader !== void 0) {
      const declared = Number(firstHeader);
      if (Number.isFinite(declared) && declared > maxBytes) {
        if (keepOpen) req?.resume?.();
        throw new HttpBodyError("payload-too-large", `request body exceeds ${maxBytes} bytes`, maxBytes);
      }
    }
  }
  const input = keepOpen && typeof req?.iterator === "function" ? req.iterator({ destroyOnReturn: false }) : req;
  const chunks = [];
  let total = 0;
  let overflow = false;
  for await (const chunk of input) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      if (drainOnOverflow) {
        overflow = true;
        chunks.length = 0;
        continue;
      }
      if (destroyOnOverflow) req?.destroy?.();
      else if (keepOpen) req?.resume?.();
      throw new HttpBodyError("payload-too-large", `request body exceeds ${maxBytes} bytes`, maxBytes);
    }
    chunks.push(buf);
  }
  if (overflow) {
    throw new HttpBodyError("payload-too-large", `request body exceeds ${maxBytes} bytes`, maxBytes);
  }
  return Buffer.concat(chunks, total);
}
async function readJsonBody(req, opts = {}) {
  const raw = await readRawBody(req, opts);
  if (raw.length === 0) {
    return opts.emptyValue !== void 0 ? opts.emptyValue : {};
  }
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch (err) {
    if (opts.onInvalidJson === "throw") {
      const msg = err instanceof Error ? err.message : String(err);
      throw new HttpBodyError("invalid-json", `Malformed JSON request body: ${msg}`);
    }
    return null;
  }
}

// src/tools.js
function hasPlainObjectPrototype(value) {
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}
function hasPlainArrayPrototype(value) {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype;
}
function objectParams(fields, opts = void 0) {
  let additionalProperties = false;
  if (opts !== void 0) {
    if (typeof opts !== "object" || opts === null || Array.isArray(opts)) {
      throw new TypeError("objectParams options must be a plain object ({ additionalProperties?: boolean }); mark required fields with required: true on each field");
    }
    for (const key of Object.keys(opts)) {
      if (key !== "additionalProperties") {
        throw new TypeError(`objectParams does not support option "${key}"; mark required fields with required: true on each field`);
      }
    }
    if (opts.additionalProperties !== void 0) {
      if (typeof opts.additionalProperties !== "boolean") {
        throw new TypeError("objectParams additionalProperties option must be a boolean");
      }
      additionalProperties = opts.additionalProperties;
    }
  }
  const properties = {};
  const required = [];
  for (const [key, spec] of Object.entries(fields ?? {})) {
    const { required: isRequired, ...rest } = spec ?? {};
    if (Array.isArray(isRequired)) {
      properties[key] = { ...rest, required: isRequired };
    } else {
      properties[key] = rest;
      if (isRequired === true) required.push(key);
    }
  }
  return {
    type: "object",
    properties,
    ...required.length > 0 ? { required } : {},
    additionalProperties
  };
}
var JSON_TOOL_OUTPUT = Object.freeze({
  schema: Object.freeze({ type: "object", additionalProperties: true }),
  render: (_args, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }]
});
function isLosslessJson(value, seen = /* @__PURE__ */ new WeakSet()) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (!hasPlainArrayPrototype(value)) return false;
      if (Reflect.ownKeys(value).length !== value.length + 1) return false;
      for (let i = 0; i < value.length; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(value, i)) return false;
        if (!isLosslessJson(value[i], seen)) return false;
      }
      return true;
    }
    if (!hasPlainObjectPrototype(value)) return false;
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string" || !Object.prototype.propertyIsEnumerable.call(value, key)) {
        return false;
      }
      if (!isLosslessJson(value[key], seen)) return false;
    }
    return true;
  } finally {
    seen.delete(value);
  }
}
function sanitizeArray(arr, seen, undefinedProperty) {
  const plainProto = hasPlainArrayPrototype(arr);
  const ownKeysClean = plainProto && Reflect.ownKeys(arr).length === arr.length + 1;
  let changed = !ownKeysClean;
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(arr, i)) {
      changed = true;
      out[i] = null;
      continue;
    }
    const raw = arr[i];
    const next = sanitizeValue(raw, seen, undefinedProperty);
    const normalized = next === void 0 ? null : next;
    if (!Object.is(normalized, raw)) changed = true;
    out[i] = normalized;
  }
  return changed ? out : arr;
}
function sanitizeObject(obj, seen, undefinedProperty) {
  const plainProto = hasPlainObjectPrototype(obj);
  const rawOwnKeys = Reflect.ownKeys(obj);
  const hasBadOwnKey = rawOwnKeys.some(
    (key) => typeof key !== "string" || !Object.prototype.propertyIsEnumerable.call(obj, key)
  );
  let changed = !plainProto || hasBadOwnKey;
  const out = {};
  for (const key of Object.keys(obj)) {
    const raw = obj[key];
    let next = sanitizeValue(raw, seen, undefinedProperty);
    if (next === void 0) {
      if (undefinedProperty === "null") {
        next = null;
        changed = true;
      } else {
        changed = true;
        continue;
      }
    } else if (!Object.is(next, raw)) {
      changed = true;
    }
    Object.defineProperty(out, key, {
      value: next,
      enumerable: true,
      configurable: true,
      writable: true
    });
  }
  return changed ? out : obj;
}
function sanitizeValue(value, seen, undefinedProperty) {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    if (Object.is(value, -0)) return 0;
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value !== "object") {
    return void 0;
  }
  if (seen.has(value)) {
    return null;
  }
  seen.add(value);
  try {
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }
    return Array.isArray(value) ? sanitizeArray(value, seen, undefinedProperty) : sanitizeObject(value, seen, undefinedProperty);
  } finally {
    seen.delete(value);
  }
}
function sanitizeLosslessJson(value, opts = {}) {
  const fallback = Object.hasOwn(opts, "nullishFallback") ? opts.nullishFallback : null;
  if (value === void 0 || value === null) return fallback;
  const undefinedProperty = opts.undefinedProperty === "null" ? "null" : "omit";
  const result = sanitizeValue(value, /* @__PURE__ */ new WeakSet(), undefinedProperty);
  return result === void 0 ? fallback : result;
}
function requireConfirm(confirm, actionLabel, opts = {}) {
  if (confirm === true) return null;
  const custom = typeof opts?.message === "string" ? opts.message.trim() : "";
  const label = typeof actionLabel === "string" && actionLabel.trim() ? actionLabel.trim() : "operation";
  return {
    ok: false,
    error: "confirmation-required",
    message: custom || `Destructive operation "${label}" requires explicit confirm: true`
  };
}
function createDomainGatedPromptText(ctx, domain, text) {
  const render = typeof text === "function" ? text : () => String(text ?? "");
  const provider = (assemble) => {
    const service = typeof ctx?.get === "function" ? ctx.get("omnimuxToolDomains") : void 0;
    if (!service || typeof service.isDomainActive !== "function") {
      return render(assemble);
    }
    const scope = assemble?.agent ?? assemble?.scope;
    if (scope === void 0) {
      return render(assemble);
    }
    return service.isDomainActive(scope, domain) ? render(assemble) : "";
  };
  Object.defineProperty(provider, "__omnimuxDomainGated", { value: domain });
  return provider;
}

// src/social-cdn.js
import { isIP as isIP2 } from "node:net";
var REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES = Object.freeze([
  "tiktokcdn.com",
  "tiktokcdn-us.com",
  "tiktokcdn-eu.com",
  "ttcdn-us.com",
  "tiktokv.com",
  "tiktokv.us",
  "ibyteimg.com",
  "byteimg.com",
  "ibytedtos.com",
  "muscdn.com",
  "cdninstagram.com",
  "fbcdn.net",
  "twimg.com",
  "googlevideo.com",
  "ytimg.com",
  "ggpht.com",
  "douyinpic.com",
  "douyinvod.com",
  "douyincdn.com",
  "xhscdn.com",
  "omnimux.ai"
]);
var TIKTOK_SHOP_CDN_SUFFIXES = Object.freeze([
  "ttcdn-us.com",
  "tiktokcdn.com",
  "tiktokcdn-us.com",
  "tiktokcdn-eu.com",
  "ibyteimg.com",
  "byteimg.com",
  "ibytedtos.com"
]);
var SHOP_HOST_RE = /(?:^|\.)shop\.tiktok\.com$/i;
var SHOP_PRODUCT_PATH_RE = /\/(?:pdp|product)(?:\/[^/?#]+)?\/(\d{5,})/i;
function matchesReviewedCdnSuffixes(hostname, suffixes) {
  if (typeof hostname !== "string") return false;
  const raw = hostname.trim().toLowerCase();
  if (!raw || /[\[\]%]/.test(raw) || raw.startsWith(".") || raw.includes("..") || /\.{2,}$/.test(raw)) return false;
  const host = normalizeHostname(raw);
  if (!host || isIP2(host) !== 0 || isPrivateHostname(host, { allowPublicIpv6Literal: true })) {
    return false;
  }
  return suffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}
function isReviewedSocialMediaCdnHost(hostname) {
  return matchesReviewedCdnSuffixes(hostname, REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES);
}
function isTikTokShopCdnHost(hostname) {
  return matchesReviewedCdnSuffixes(hostname, TIKTOK_SHOP_CDN_SUFFIXES);
}
function isTikTokShopProductUrl(url) {
  const raw = String(url ?? "").trim();
  if (!raw) return false;
  try {
    const parsed = new URL(raw.includes("://") ? raw : `https://${raw}`);
    if (!SHOP_HOST_RE.test(parsed.hostname)) return false;
    return SHOP_PRODUCT_PATH_RE.test(parsed.pathname) || /\/view\/product\//i.test(parsed.pathname);
  } catch {
    return SHOP_HOST_RE.test(raw) && SHOP_PRODUCT_PATH_RE.test(raw);
  }
}
function extractTikTokShopProductId(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  if (/^\d{5,}$/.test(raw)) return raw;
  const match = raw.match(SHOP_PRODUCT_PATH_RE);
  return match?.[1] || "";
}
function extractTikTokShopRegion(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw.includes("://") ? raw : `https://${raw}`);
    const q = parsed.searchParams.get("region");
    if (q && /^[a-zA-Z]{2}$/.test(q)) return q.toUpperCase();
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts[0] && /^[a-z]{2}$/i.test(parts[0]) && (parts[1] === "pdp" || parts[1] === "view")) {
      return parts[0].toUpperCase();
    }
  } catch {
    const qMatch = raw.match(/[?&]region=([a-zA-Z]{2})\b/);
    if (qMatch) return qMatch[1].toUpperCase();
    const pMatch = raw.match(/shop\.tiktok\.com\/([a-z]{2})\//i);
    if (pMatch) return pMatch[1].toUpperCase();
  }
  return "";
}

// src/chrome.js
import { existsSync as existsSync2, readdirSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir as homedir2 } from "node:os";
import { join as join4 } from "node:path";
var CHROME_OVERRIDE_ENV_VARS = Object.freeze([
  "OMNIMUX_CHROME_PATH",
  "CHROME_PATH",
  "CHROME_BIN"
]);
var MAC_CHROME_BINARIES = Object.freeze([
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
]);
var LINUX_CHROME_BINARIES = Object.freeze([
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
  "/opt/google/chrome/chrome"
]);
var WINDOWS_CHROME_RELATIVE = Object.freeze([
  "Google/Chrome/Application/chrome.exe",
  "Google/Chrome Beta/Application/chrome.exe",
  "Chromium/Application/chrome.exe",
  "Microsoft/Edge/Application/msedge.exe"
]);
var CHROME_PATH_COMMANDS = Object.freeze([
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "chrome"
]);
function dedupeStrings(values) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}
function collectOverrideCandidates(env) {
  const out = [];
  for (const key of CHROME_OVERRIDE_ENV_VARS) {
    const value = String(env?.[key] ?? "").trim();
    if (value) out.push(value);
  }
  return out;
}
function collectWindowsInstallCandidates(env) {
  const out = [];
  for (const base of [
    env?.PROGRAMFILES,
    env?.["PROGRAMFILES(X86)"],
    env?.LOCALAPPDATA
  ]) {
    const value = String(base ?? "").trim();
    if (!value) continue;
    for (const rel of WINDOWS_CHROME_RELATIVE) {
      out.push(join4(value, ...rel.split("/")));
    }
  }
  return out;
}
function collectPathCandidates(env, platform, pathDelimiter) {
  const out = [];
  const sepChar = pathDelimiter ?? (platform === "win32" ? ";" : ":");
  const rawPath = String(env?.PATH ?? "");
  for (const command of CHROME_PATH_COMMANDS) {
    const binary = platform === "win32" ? `${command}.exe` : command;
    for (const dir of rawPath.split(sepChar)) {
      if (dir) out.push(join4(dir, binary));
    }
  }
  return out;
}
function bundleBinaryPaths(base, product, platform, arch = process.arch) {
  if (platform === "darwin") {
    const archTags = arch === "x64" ? ["mac-x64", "mac-arm64"] : ["mac-arm64", "mac-x64"];
    const paths = [];
    for (const tag of archTags) {
      if (product === "chrome") {
        const app = "Google Chrome for Testing";
        paths.push(join4(base, `chrome-${tag}`, `${app}.app`, "Contents", "MacOS", app));
      } else {
        paths.push(join4(base, `chrome-headless-shell-${tag}`, "chrome-headless-shell.app", "Contents", "MacOS", "chrome-headless-shell"));
        paths.push(join4(base, `chrome-headless-shell-${tag}`, "chrome-headless-shell"));
      }
    }
    return paths;
  }
  if (platform === "win32") {
    return [join4(base, `${product}-win64`, product === "chrome" ? "chrome.exe" : "chrome-headless-shell.exe")];
  }
  return [join4(base, `${product}-linux64`, product)];
}
function sortDirEntriesDesc(entries) {
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
}
function listDirSyncSafe(dir) {
  try {
    return sortDirEntriesDesc(readdirSync(dir, { withFileTypes: true }));
  } catch {
    return [];
  }
}
async function listDirAsyncSafe(dir, onWarning) {
  try {
    return sortDirEntriesDesc(await readdir(dir, { withFileTypes: true }));
  } catch (err) {
    if (err?.code !== "ENOENT") onWarning?.(err, dir);
    return [];
  }
}
function appendBundleVersions(out, baseDir, platform, arch) {
  out.push(...bundleBinaryPaths(baseDir, "chrome", platform, arch));
  out.push(...bundleBinaryPaths(baseDir, "chrome-headless-shell", platform, arch));
}
function cacheCandidatesSync(cacheRoot, platform, arch) {
  const out = [];
  const puppeteerRoot = join4(cacheRoot, "puppeteer", "chrome");
  for (const version of listDirSyncSafe(puppeteerRoot)) {
    const dir = join4(puppeteerRoot, version);
    for (const entryArch of listDirSyncSafe(dir)) {
      appendBundleVersions(out, join4(dir, entryArch), platform, arch);
    }
  }
  const playwrightRoot = join4(cacheRoot, "ms-playwright");
  for (const build of listDirSyncSafe(playwrightRoot)) {
    if (!build.startsWith("chromium")) continue;
    const dir = join4(playwrightRoot, build);
    for (const entryArch of listDirSyncSafe(dir)) {
      appendBundleVersions(out, join4(dir, entryArch), platform, arch);
    }
  }
  return out;
}
async function cacheCandidatesAsync(cacheRoot, platform, arch, onWarning) {
  const out = [];
  const puppeteerRoot = join4(cacheRoot, "puppeteer", "chrome");
  for (const version of await listDirAsyncSafe(puppeteerRoot, onWarning)) {
    const dir = join4(puppeteerRoot, version);
    for (const entryArch of await listDirAsyncSafe(dir, onWarning)) {
      appendBundleVersions(out, join4(dir, entryArch), platform, arch);
    }
  }
  const playwrightRoot = join4(cacheRoot, "ms-playwright");
  for (const build of await listDirAsyncSafe(playwrightRoot, onWarning)) {
    if (!build.startsWith("chromium")) continue;
    const dir = join4(playwrightRoot, build);
    for (const entryArch of await listDirAsyncSafe(dir, onWarning)) {
      appendBundleVersions(out, join4(dir, entryArch), platform, arch);
    }
  }
  return out;
}
function candidateChromePaths(env = process.env, platform = process.platform, opts = {}) {
  const root = opts.homeDir ?? homedir2();
  const arch = opts.arch ?? process.arch;
  const out = [...collectOverrideCandidates(env)];
  if (platform === "darwin") {
    out.push(...MAC_CHROME_BINARIES);
    out.push(...cacheCandidatesSync(join4(root, "Library", "Caches"), "darwin", arch));
    out.push(...cacheCandidatesSync(join4(root, ".cache"), "darwin", arch));
  } else if (platform === "win32") {
    out.push(...collectWindowsInstallCandidates(env));
  } else {
    out.push(...LINUX_CHROME_BINARIES);
    out.push(...cacheCandidatesSync(join4(root, ".cache"), "linux", arch));
  }
  out.push(...collectPathCandidates(env, platform, opts.pathDelimiter));
  return dedupeStrings(out);
}
function locateChromeBrowser(env = process.env, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const strictOverride = opts.strictOverride === true;
  const isFile = opts.isFile ?? ((candidate) => existsSync2(candidate));
  const onWarning = opts.onWarning;
  const probe = (candidates) => {
    for (const candidate of candidates) {
      try {
        if (isFile(candidate)) return candidate;
      } catch (err) {
        onWarning?.(err, candidate);
      }
    }
    return null;
  };
  if (strictOverride) {
    const overrides = dedupeStrings(collectOverrideCandidates(env));
    if (overrides.length > 0) return probe(overrides);
  }
  return probe(candidateChromePaths(env, platform, opts));
}
async function locateChromeBrowserAsync(env = process.env, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const root = opts.homeDir ?? homedir2();
  const arch = opts.arch ?? process.arch;
  const strictOverride = opts.strictOverride !== false;
  const onWarning = opts.onWarning;
  const isFile = opts.isFile ?? (async (candidate) => {
    try {
      return (await stat(candidate)).isFile();
    } catch (err) {
      if (err?.code !== "ENOENT") onWarning?.(err, candidate);
      return false;
    }
  });
  const probeAsync = async (candidates) => {
    for (const candidate of candidates) {
      try {
        if (await isFile(candidate)) return candidate;
      } catch (err) {
        onWarning?.(err, candidate);
      }
    }
    return null;
  };
  const overrides = dedupeStrings(collectOverrideCandidates(env));
  if (strictOverride && overrides.length > 0) {
    return probeAsync(overrides);
  }
  const rawCandidates = [...overrides];
  if (platform === "darwin") {
    rawCandidates.push(...MAC_CHROME_BINARIES);
    rawCandidates.push(...await cacheCandidatesAsync(join4(root, "Library", "Caches"), "darwin", arch, onWarning));
    rawCandidates.push(...await cacheCandidatesAsync(join4(root, ".cache"), "darwin", arch, onWarning));
  } else if (platform === "win32") {
    rawCandidates.push(...collectWindowsInstallCandidates(env));
  } else {
    rawCandidates.push(...LINUX_CHROME_BINARIES);
    rawCandidates.push(...await cacheCandidatesAsync(join4(root, ".cache"), "linux", arch, onWarning));
  }
  rawCandidates.push(...collectPathCandidates(env, platform, opts.pathDelimiter));
  return probeAsync(dedupeStrings(rawCandidates));
}
function buildHeadlessChromeArgs(userDataDir, opts = {}) {
  const width = opts.width ?? 1440;
  const height = opts.height ?? 900;
  const webgl = opts.webgl === true;
  const disableDevShmUsage = opts.disableDevShmUsage === true;
  const disableNonProxiedUdp = opts.disableNonProxiedUdp === true;
  const proxyServer = typeof opts.proxyServer === "string" && opts.proxyServer.trim() ? opts.proxyServer.trim() : null;
  const args = [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--use-mock-keychain",
    "--password-store=basic",
    "--disable-extensions",
    "--disable-sync",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-client-side-phishing-detection",
    "--disable-default-apps"
  ];
  if (disableDevShmUsage) {
    args.push("--disable-dev-shm-usage");
  }
  args.push(
    "--hide-scrollbars",
    "--mute-audio",
    `--window-size=${width},${height}`
  );
  if (webgl) {
    args.push("--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader");
  } else {
    args.push("--disable-gpu");
  }
  if (proxyServer) {
    args.push(
      `--proxy-server=${proxyServer}`,
      "--proxy-bypass-list=<-loopback>",
      "--disable-quic",
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"
    );
  }
  if (disableNonProxiedUdp) {
    args.push("--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
  }
  if (Array.isArray(opts.extraArgs) && opts.extraArgs.length > 0) {
    args.push(...opts.extraArgs);
  }
  args.push("about:blank");
  return args;
}

// src/cdp.js
import { readFile } from "node:fs/promises";
var LOOPBACK_CDP_HOSTS = Object.freeze(["127.0.0.1", "localhost", "::1", "[::1]"]);
var LOOPBACK_CDP_HOST_SET = new Set(LOOPBACK_CDP_HOSTS);
function defaultCreateError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
function defaultSleep(ms) {
  return new Promise((resolve2) => {
    const timer = setTimeout(resolve2, ms);
    if (typeof timer.unref === "function") timer.unref();
  });
}
async function sleepWithAbort(sleep, ms, signal, makeError, onAbortWarning) {
  if (signal?.aborted) {
    throw makeError("aborted", "DevTools port discovery aborted", { signal });
  }
  const waiting = Promise.resolve(sleep(ms));
  if (!signal) {
    await waiting;
    return;
  }
  let abortedFlag = false;
  let onAbort = null;
  const aborted = new Promise((_, reject) => {
    onAbort = () => {
      abortedFlag = true;
      reject(makeError("aborted", "DevTools port discovery aborted", { signal }));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener?.("abort", onAbort, { once: true });
  });
  waiting.catch((err) => {
    if (abortedFlag) onAbortWarning?.(err);
  });
  try {
    await Promise.race([waiting, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener?.("abort", onAbort);
  }
  if (signal.aborted) {
    throw makeError("aborted", "DevTools port discovery aborted", { signal });
  }
}
function assertLoopbackWsUrl(rawUrl, opts = {}) {
  const makeError = opts.createError ?? defaultCreateError;
  let parsed;
  try {
    parsed = new URL(String(rawUrl ?? "").trim());
  } catch {
    throw makeError("invalid-input", "CDP ws_endpoint must be a valid ws:// loopback URL");
  }
  if (parsed.protocol !== "ws:") {
    throw makeError("insecure-endpoint", `Refusing non-ws CDP protocol "${parsed.protocol}"`);
  }
  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_CDP_HOST_SET.has(host)) {
    throw makeError("insecure-endpoint", `Refusing non-loopback CDP host "${host}"`);
  }
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw makeError("invalid-input", "CDP ws_endpoint must include an explicit TCP port");
  }
  return parsed.toString();
}
function parseDevToolsActivePort(rawText, opts = {}) {
  const lines = String(rawText ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const port = Number(lines[0]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  const rawWsPath = lines[1];
  if (opts.requireWsPath === true) {
    if (typeof rawWsPath !== "string" || !rawWsPath.startsWith("/")) {
      return null;
    }
  }
  const wsPath = typeof rawWsPath === "string" && rawWsPath ? rawWsPath : "/devtools/browser";
  const normalizedPath = wsPath.startsWith("/") ? wsPath : `/${wsPath}`;
  return {
    port,
    wsPath,
    wsUrl: `ws://127.0.0.1:${port}${normalizedPath}`
  };
}
async function readDevToolsActivePort(portFile, opts = {}) {
  const requireWsPath = opts.requireWsPath ?? true;
  const readFileImpl = opts.readFileImpl ?? readFile;
  try {
    const raw = await readFileImpl(portFile, "utf8");
    return parseDevToolsActivePort(raw, { requireWsPath });
  } catch (err) {
    if (err?.code !== "ENOENT") opts.onWarning?.(err);
    return null;
  }
}
async function waitForDevToolsActivePort(portFile, opts = {}) {
  const budgetMs = Number.isFinite(opts.budgetMs) ? Number(opts.budgetMs) : 15e3;
  const pollMs = Number.isFinite(opts.pollMs) && opts.pollMs > 0 ? Number(opts.pollMs) : 40;
  const requireWsPath = opts.requireWsPath === true;
  const read = opts.read ?? ((file) => readFile(file, "utf8"));
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const signal = opts.signal ?? null;
  const child = opts.child ?? null;
  const makeError = opts.createError ?? defaultCreateError;
  const deadline = now() + budgetMs;
  const checkGuards = () => {
    if (signal?.aborted) {
      throw makeError("aborted", "DevTools port discovery aborted", { signal });
    }
    if (child && child.exitCode !== null && child.exitCode !== void 0) {
      throw makeError("child-exited", `Headless Chromium exited unexpectedly (code=${child.exitCode}).`, { exitCode: child.exitCode });
    }
  };
  for (; ; ) {
    checkGuards();
    try {
      const text = await read(portFile);
      const parsed = parseDevToolsActivePort(text, { requireWsPath });
      if (parsed) return parsed;
    } catch (err) {
      if (err?.code !== "ENOENT") opts.onReadWarning?.(err);
    }
    checkGuards();
    if (now() >= deadline) {
      throw makeError("timeout", "the browser never reported a debugging port", { budgetMs });
    }
    await sleepWithAbort(sleep, pollMs, signal, makeError, opts.onAbortWarning);
  }
}
function createLoopbackCdpClient(wsOrUrl, opts = {}) {
  const makeError = opts.createError ?? defaultCreateError;
  const onWarning = opts.onWarning;
  const defaultTimeoutMs = Number.isFinite(opts.defaultTimeoutMs) && opts.defaultTimeoutMs > 0 ? Number(opts.defaultTimeoutMs) : 0;
  const forbiddenSet = new Set(Array.isArray(opts.forbiddenMethods) ? opts.forbiddenMethods : []);
  let safeUrl = null;
  let ws;
  if (typeof wsOrUrl === "string") {
    safeUrl = assertLoopbackWsUrl(wsOrUrl, {
      createError: (code, message) => makeError(code, message)
    });
    const WebSocketImpl = opts.WebSocketImpl ?? globalThis.WebSocket;
    if (typeof WebSocketImpl !== "function") {
      throw makeError("runtime-unavailable", "WebSocket client is unavailable in this runtime");
    }
    ws = new WebSocketImpl(safeUrl);
  } else {
    ws = wsOrUrl;
    safeUrl = typeof ws?.url === "string" ? ws.url : null;
  }
  let nextId = 1;
  let opened = ws.readyState === 1;
  let closed = false;
  let closeReason = null;
  let openFailure = null;
  const openWaiters = /* @__PURE__ */ new Set();
  const pending = /* @__PURE__ */ new Map();
  const listeners = /* @__PURE__ */ new Map();
  const closeListeners = /* @__PURE__ */ new Set();
  const resolveOpenWaiters = () => {
    for (const waiter of [...openWaiters]) {
      openWaiters.delete(waiter);
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.resolve();
    }
  };
  const rejectOpenWaiters = (err) => {
    for (const waiter of [...openWaiters]) {
      openWaiters.delete(waiter);
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(err);
    }
  };
  const failAll = (kind, reason, detail) => {
    if (closed) return;
    closed = true;
    closeReason = reason;
    try {
      ws.removeEventListener?.("message", onMessage);
      ws.removeEventListener?.("close", onSocketClose);
      ws.removeEventListener?.("error", onSocketError);
      ws.removeEventListener?.("open", onSocketOpen);
    } catch {
    }
    const err = makeError(kind, reason, detail);
    for (const waiter of pending.values()) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    pending.clear();
    for (const cb of [...closeListeners]) {
      try {
        cb(reason);
      } catch {
      }
    }
    closeListeners.clear();
    listeners.clear();
  };
  const onSocketOpen = () => {
    opened = true;
    resolveOpenWaiters();
  };
  const onSocketError = (event) => {
    if (!opened && !openFailure) {
      openFailure = makeError("open-failed", event?.message || "CDP WebSocket connection failed", { event });
      rejectOpenWaiters(openFailure);
    }
    failAll("socket-error", "CDP connection error", { event });
  };
  const onSocketClose = () => {
    if (!opened) {
      rejectOpenWaiters(makeError("closed", "CDP WebSocket closed before open"));
    }
    failAll("closed", "CDP connection closed");
  };
  const onMessage = (event) => {
    const raw = typeof event === "string" ? event : event?.data;
    let payload = null;
    try {
      payload = JSON.parse(String(raw ?? ""));
    } catch (err) {
      onWarning?.("parse", err);
      return;
    }
    if (payload?.id != null && pending.has(payload.id)) {
      const waiter = pending.get(payload.id);
      pending.delete(payload.id);
      if (waiter.timer) clearTimeout(waiter.timer);
      if (payload.error) {
        const protocolMessage = String(payload.error.message ?? "CDP error");
        waiter.reject(
          makeError("protocol-error", protocolMessage, {
            method: waiter.method,
            protocolMessage,
            protocolCode: payload.error.code
          })
        );
      } else {
        waiter.resolve(payload.result);
      }
      return;
    }
    if (payload?.method) {
      const set = listeners.get(payload.method);
      if (!set) return;
      for (const handler of [...set]) {
        try {
          handler(payload);
        } catch (err) {
          onWarning?.("listener", err);
        }
      }
    }
  };
  ws.addEventListener("message", onMessage);
  ws.addEventListener("close", onSocketClose);
  ws.addEventListener("error", onSocketError);
  if (!opened) {
    ws.addEventListener("open", onSocketOpen, { once: true });
  }
  return {
    wsUrl: safeUrl,
    ws,
    open(timeoutMs = 0) {
      if (openFailure) return Promise.reject(openFailure);
      if (closed || typeof ws.readyState === "number" && ws.readyState >= 2) {
        return Promise.reject(makeError("closed", "CDP WebSocket is already closed"));
      }
      if (opened || ws.readyState === 1) return Promise.resolve();
      return new Promise((resolve2, reject) => {
        const waiter = { resolve: resolve2, reject, timer: null };
        openWaiters.add(waiter);
        if (timeoutMs > 0) {
          waiter.timer = setTimeout(() => {
            openWaiters.delete(waiter);
            reject(makeError("open-timeout", "Timed out connecting to loopback CDP WebSocket", { timeoutMs }));
          }, timeoutMs);
          if (typeof waiter.timer.unref === "function") waiter.timer.unref();
        }
      });
    },
    send(method, params = {}, sessionId = void 0, timeoutMs = defaultTimeoutMs) {
      if (forbiddenSet.has(method)) {
        return Promise.reject(makeError("forbidden-method", `${method} is forbidden`, { method }));
      }
      if (closed || typeof ws.readyState === "number" && ws.readyState >= 2) {
        return Promise.reject(makeError("closed", "CDP connection closed", { method }));
      }
      const id = nextId++;
      const message = { id, method, params, ...sessionId ? { sessionId } : {} };
      return new Promise((resolve2, reject) => {
        const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Number(timeoutMs) : 0;
        const timer = effectiveTimeout > 0 ? setTimeout(() => {
          pending.delete(id);
          reject(makeError("timeout", `CDP command ${method} timed out after ${effectiveTimeout}ms`, { method, timeoutMs: effectiveTimeout }));
        }, effectiveTimeout) : null;
        if (timer && typeof timer.unref === "function") timer.unref();
        pending.set(id, { method, resolve: resolve2, reject, timer });
        try {
          ws.send(JSON.stringify(message));
        } catch (err) {
          if (timer) clearTimeout(timer);
          pending.delete(id);
          reject(makeError("send-failed", err instanceof Error ? err.message : String(err), { cause: err, method }));
        }
      });
    },
    on(method, handler) {
      if (closed || !method || typeof handler !== "function") return () => {
      };
      let set = listeners.get(method);
      if (!set) {
        set = /* @__PURE__ */ new Set();
        listeners.set(method, set);
      }
      set.add(handler);
      return () => {
        set.delete(handler);
        if (set.size === 0) listeners.delete(method);
      };
    },
    onClose(handler) {
      if (typeof handler !== "function") return () => {
      };
      if (closed) {
        try {
          handler(closeReason || "CDP connection closed");
        } catch {
        }
        return () => {
        };
      }
      closeListeners.add(handler);
      return () => closeListeners.delete(handler);
    },
    close(reason = "CDP connection closed") {
      rejectOpenWaiters(makeError("closed-by-caller", reason));
      failAll("closed-by-caller", reason);
      try {
        ws.close();
      } catch (err) {
        onWarning?.("close", err);
      }
    }
  };
}

// src/managed-media-provider.js
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, open, realpath, stat as stat2 } from "node:fs/promises";
import { basename as basename2, extname, isAbsolute, join as join5, parse as parsePath, relative, resolve, sep } from "node:path";
var BLOCK_BYTES = 256 * 1024;
var INTEGRITY_CACHE_CAPACITY = 128;
var CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/u;
var DARWIN_OS_ROOT_SYMLINKS = /* @__PURE__ */ new Map([
  ["/var", "/private/var"],
  ["/tmp", "/private/tmp"]
]);
var ALLOWED_MANAGED_MEDIA_MIME_BY_EXT = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".flv": "video/x-flv",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".aiff": "audio/aiff"
});
function mediaError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}
function fileIdentity(info) {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs ?? 0n}`;
}
function extOf(filePath) {
  return extname(String(filePath || "")).toLowerCase();
}
function isOutside(rel) {
  return !rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}
function isStrictlyInside(root, target) {
  const rel = relative(root, target);
  return !isOutside(rel);
}
function isSafeRelativePosixPath(value) {
  if (typeof value !== "string" || !value || value.length > 2048) return false;
  if (value.startsWith("/") || value.includes("\\") || CONTROL_CHAR_RE.test(value)) return false;
  const parts = value.split("/");
  return parts.every((part) => part && part !== "." && part !== ".." && !part.includes(":"));
}
function toPosixRel(rel) {
  return rel.split(sep).join("/");
}
async function hasOsOnlySymlinkRoot(configuredRoot) {
  const { root } = parsePath(configuredRoot);
  const parts = configuredRoot.slice(root.length).split(sep).filter(Boolean);
  let current = root;
  for (let i = 0; i < parts.length; i += 1) {
    current = join5(current, parts[i]);
    const st = await lstat(current);
    if (st.isSymbolicLink()) {
      if (process.platform === "darwin" && i === 0 && current !== configuredRoot && DARWIN_OS_ROOT_SYMLINKS.has(current)) {
        if (await realpath(current) === DARWIN_OS_ROOT_SYMLINKS.get(current)) continue;
      }
      return false;
    }
    if (!st.isDirectory()) return false;
  }
  return true;
}
function sniffManagedMediaMime(head, fileName) {
  if (!Buffer.isBuffer(head) || head.length < 4) return null;
  const ext = extOf(fileName);
  if (!Object.hasOwn(ALLOWED_MANAGED_MEDIA_MIME_BY_EXT, ext)) return null;
  const expectedMime = ALLOWED_MANAGED_MEDIA_MIME_BY_EXT[ext];
  const headText = head.subarray(0, 64).toString("utf8").replace(/^\uFEFF/, "").trimStart().toLowerCase();
  if (headText.startsWith("<svg") || headText.startsWith("<?xml") || headText.startsWith("<!doctype") || headText.startsWith("<html") || headText.startsWith("<script") || headText.startsWith("-----begin")) {
    return null;
  }
  let detected = null;
  if (head.length >= 8 && head[0] === 137 && head[1] === 80 && head[2] === 78 && head[3] === 71 && head[4] === 13 && head[5] === 10 && head[6] === 26 && head[7] === 10) {
    detected = "image/png";
  } else if (head[0] === 255 && head[1] === 216 && head[2] === 255) {
    detected = "image/jpeg";
  } else if (head.length >= 6) {
    const ascii6 = head.subarray(0, 6).toString("ascii");
    if (ascii6 === "GIF87a" || ascii6 === "GIF89a") {
      detected = "image/gif";
    }
  }
  if (!detected && head.length >= 12) {
    const ascii4 = head.subarray(0, 4).toString("ascii");
    const form = head.subarray(8, 12).toString("ascii");
    if (ascii4 === "RIFF" && form === "WEBP") detected = "image/webp";
    else if (ascii4 === "RIFF" && form === "AVI ") detected = "video/x-msvideo";
    else if (ascii4 === "RIFF" && form === "WAVE") detected = "audio/wav";
    else if (head.subarray(4, 8).toString("ascii") === "ftyp") {
      const majorBrand = form.toLowerCase();
      const brands = [majorBrand];
      const limit = Math.min(head.length, 64);
      for (let off = 16; off + 4 <= limit; off += 4) {
        brands.push(head.subarray(off, off + 4).toString("ascii").toLowerCase());
      }
      if (brands.some((b) => b === "avif" || b === "avis")) {
        detected = "image/avif";
      } else if (brands.some((b) => b === "heic" || b === "heix" || b === "hevc" || b === "hevx")) {
        detected = "image/heic";
      } else if (brands.some((b) => b === "heif" || b === "mif1" || b === "msf1")) {
        detected = ext === ".heic" ? "image/heic" : "image/heif";
      } else if (majorBrand === "qt  ") {
        detected = "video/quicktime";
      } else if (majorBrand === "m4v ") {
        detected = "video/mp4";
      } else if (ext === ".m4a" && ["m4a ", "m4b ", "isom", "iso2", "mp42"].includes(majorBrand)) {
        detected = "audio/mp4";
      } else if (["isom", "iso2", "mp41", "mp42", "avc1", "dash", "mp4v", "f4v "].includes(majorBrand)) {
        detected = ext === ".m4a" ? "audio/mp4" : "video/mp4";
      }
    }
  }
  if (!detected) {
    if (head[0] === 73 && head[1] === 73 && head[2] === 42 && head[3] === 0 || head[0] === 77 && head[1] === 77 && head[2] === 0 && head[3] === 42) {
      detected = "image/tiff";
    } else if (head.length >= 14 && head[0] === 66 && head[1] === 77) {
      if (head.readUInt16LE(6) === 0 && head.readUInt16LE(8) === 0) {
        detected = "image/bmp";
      }
    } else if (head[0] === 26 && head[1] === 69 && head[2] === 223 && head[3] === 163) {
      detected = ext === ".mkv" ? "video/x-matroska" : "video/webm";
    } else if (ext === ".flac" && head.length >= 8 && head.subarray(0, 4).toString("ascii") === "fLaC" && (head[4] & 127) === 0) {
      detected = "audio/flac";
    } else if ((ext === ".ogg" || ext === ".opus") && head.length >= 6 && head.subarray(0, 4).toString("ascii") === "OggS" && head[4] === 0 && (head[5] & 248) === 0) {
      detected = "audio/ogg";
    } else if (ext === ".mp3") {
      const isId3v2 = head.length >= 10 && head.subarray(0, 3).toString("ascii") === "ID3" && head[3] >= 2 && head[3] <= 4 && head[4] === 0 && (head[5] & 15) === 0 && ((head[6] | head[7] | head[8] | head[9]) & 128) === 0;
      const isMpegFrame = head.length >= 4 && head[0] === 255 && (head[1] & 224) === 224 && head[1] !== 254 && head[1] !== 255 && (head[1] >> 3 & 3) !== 1 && (head[1] >> 1 & 3) !== 0 && (head[2] >> 4 & 15) !== 15 && (head[2] >> 2 & 3) !== 3;
      if (isId3v2 || isMpegFrame) detected = "audio/mpeg";
    } else if (ext === ".aac") {
      const isAdts = head.length >= 7 && head[0] === 255 && (head[1] & 246) === 240 && (head[2] >> 2 & 15) !== 15;
      if (isAdts) detected = "audio/aac";
    } else if (ext === ".flv" && head.length >= 9) {
      if (head.subarray(0, 3).toString("ascii") === "FLV" && head[3] === 1 && (head[4] & 250) === 0 && head.readUInt32BE(5) >= 9) {
        detected = "video/x-flv";
      }
    } else if (ext === ".aiff" && head.length >= 12) {
      const form = head.subarray(8, 12).toString("ascii");
      if (head.subarray(0, 4).toString("ascii") === "FORM" && (form === "AIFF" || form === "AIFC")) {
        detected = "audio/aiff";
      }
    }
  }
  return detected === expectedMime ? detected : null;
}
async function verifyContainedFile(candidate, rootDir) {
  if (typeof rootDir !== "string" || !rootDir.trim()) {
    return { ok: false, reason: "path-denied", message: "managed media directory is not configured" };
  }
  if (typeof candidate !== "string" || !candidate.trim() || CONTROL_CHAR_RE.test(candidate) || !isAbsolute(candidate)) {
    return { ok: false, reason: "path-denied", message: "managed media path must be absolute" };
  }
  const configuredRoot = resolve(rootDir);
  let realRoot;
  try {
    realRoot = await realpath(configuredRoot);
  } catch (error) {
    if (error?.code !== "ENOENT") {
      console.debug("[host-kit] managed media root realpath failed:", error?.code ?? "unknown");
    }
    return { ok: false, reason: "not-found", message: "managed media directory unavailable" };
  }
  const normalizedCandidate = resolve(candidate);
  let rel = relative(configuredRoot, normalizedCandidate);
  if (isOutside(rel)) {
    rel = relative(realRoot, normalizedCandidate);
  }
  if (isOutside(rel)) {
    return { ok: false, reason: "not-managed", message: "path is outside managed media directory" };
  }
  const parts = rel.split(sep).filter(Boolean);
  if (parts.length === 0) {
    return { ok: false, reason: "path-denied", message: "managed media path must point to a file" };
  }
  try {
    if (!await hasOsOnlySymlinkRoot(configuredRoot)) {
      return { ok: false, reason: "path-denied", message: "symlinked managed media root is not allowed" };
    }
    let current = realRoot;
    for (let i = 0; i < parts.length; i += 1) {
      current = join5(current, parts[i]);
      const st = await lstat(current);
      if (st.isSymbolicLink()) {
        return { ok: false, reason: "path-denied", message: "symlinked managed media path is not allowed" };
      }
      if (i < parts.length - 1 && !st.isDirectory()) {
        return { ok: false, reason: "path-denied", message: "managed media ancestor is not a directory" };
      }
      if (i === parts.length - 1 && (!st.isFile() || st.size <= 0)) {
        return { ok: false, reason: "path-denied", message: "managed media target is not a readable regular file" };
      }
    }
    const realTarget = await realpath(current);
    if (!isStrictlyInside(realRoot, realTarget)) {
      return { ok: false, reason: "path-denied", message: "resolved managed media path escapes root" };
    }
    return { ok: true, path: realTarget, rel: toPosixRel(parts.join(sep)) };
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { ok: false, reason: "not-found", message: "managed media file was not found" };
    }
    console.debug("[host-kit] managed media path verification failed:", error?.code ?? "unknown");
    return { ok: false, reason: "path-denied", message: "managed media path verification failed" };
  }
}
async function readBlock(handle, start, size, signal) {
  const bytes = Buffer.allocUnsafe(Math.min(BLOCK_BYTES, size - start));
  let offset = 0;
  while (offset < bytes.length) {
    signal?.throwIfAborted();
    const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, start + offset);
    if (!bytesRead) throw mediaError("media-changed", "Managed media file changed while reading.");
    offset += bytesRead;
  }
  signal?.throwIfAborted();
  return bytes;
}
async function readFileIntegrity(realPath, cache, signal) {
  signal?.throwIfAborted();
  const info = await stat2(realPath, { bigint: true });
  signal?.throwIfAborted();
  if (!info.isFile()) throw mediaError("unsupported-media", "Managed media target is not a regular file.");
  const identity = fileIdentity(info);
  const cached = info.ino ? cache.get(identity) : void 0;
  if (cached) return cached;
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  const fh = await open(realPath, flags);
  try {
    const opened = await fh.stat({ bigint: true });
    if (!opened.isFile() || fileIdentity(opened) !== identity) {
      throw mediaError("media-changed", "Managed media file changed before digest completed.");
    }
    const size = Number(opened.size);
    const hash = createHash("sha256");
    const blocks = [];
    let head = Buffer.alloc(0);
    for (let start = 0; start < size; start += BLOCK_BYTES) {
      const block = await readBlock(fh, start, size, signal);
      if (start === 0) head = Buffer.from(block.subarray(0, 64));
      blocks.push(sha256Hex(block));
      hash.update(block);
    }
    if (fileIdentity(await fh.stat({ bigint: true })) !== identity) {
      throw mediaError("media-changed", "Managed media file changed during digest calculation.");
    }
    const result = { digest: hash.digest("hex"), size, blocks, identity, head };
    if (info.ino) {
      if (cache.size >= INTEGRITY_CACHE_CAPACITY) {
        cache.delete(cache.keys().next().value);
      }
      cache.set(identity, result);
    }
    return result;
  } finally {
    await fh.close();
  }
}
async function* streamVerifiedBlocks(realPath, integrity, start, end, signal) {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  const fh = await open(realPath, flags);
  try {
    const opened = await fh.stat({ bigint: true });
    if (!opened.isFile() || fileIdentity(opened) !== integrity.identity) {
      throw mediaError("media-changed", "Managed media file changed before streaming.");
    }
    if (integrity.size === 0 || start > end) return;
    for (let index = Math.floor(start / BLOCK_BYTES); index * BLOCK_BYTES <= end; index += 1) {
      const blockStart = index * BLOCK_BYTES;
      const block = await readBlock(fh, blockStart, integrity.size, signal);
      if (sha256Hex(block) !== integrity.blocks[index]) {
        throw mediaError("media-changed", "Managed media file changed mid-stream.");
      }
      yield block.subarray(Math.max(start - blockStart, 0), end - blockStart + 1);
    }
  } finally {
    await fh.close();
  }
}
function normalizeBucketMap(roots, buckets) {
  if (buckets && typeof buckets === "object" && !Array.isArray(buckets)) {
    const entries = Object.entries(buckets).filter(([, dir]) => typeof dir === "string" && dir.trim());
    if (entries.length > 0) return Object.fromEntries(entries);
  }
  if (typeof roots === "string" && roots.trim()) {
    return { default: roots };
  }
  if (roots && typeof roots === "object" && !Array.isArray(roots)) {
    const entries = Object.entries(roots).filter(([, dir]) => typeof dir === "string" && dir.trim());
    if (entries.length > 0) return Object.fromEntries(entries);
  }
  throw new TypeError("createManagedMediaDirProvider requires roots or buckets");
}
function extractUrlRel(candidate, urlPrefix) {
  if (!urlPrefix || typeof candidate !== "string") return null;
  const trimmed = candidate.trim();
  let rest = "";
  if (trimmed.startsWith(urlPrefix)) {
    rest = trimmed.slice(urlPrefix.length);
  } else if (/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const pathAndSearch = `${parsed.pathname}${parsed.search}`;
      if (pathAndSearch.startsWith(urlPrefix)) {
        rest = pathAndSearch.slice(urlPrefix.length);
      } else {
        return null;
      }
    } catch {
      return null;
    }
  } else {
    return null;
  }
  const ampIdx = rest.indexOf("&");
  if (ampIdx !== -1) rest = rest.slice(0, ampIdx);
  const hashIdx = rest.indexOf("#");
  if (hashIdx !== -1) rest = rest.slice(0, hashIdx);
  let decoded;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    return { invalid: true };
  }
  if (!isSafeRelativePosixPath(decoded)) {
    return { invalid: true };
  }
  return { rel: decoded };
}
function createManagedMediaDirProvider(options) {
  if (!options || typeof options !== "object" || typeof options.scope !== "string" || !options.scope.trim()) {
    throw new TypeError("createManagedMediaDirProvider requires a non-empty scope");
  }
  const scope = options.scope.trim();
  const bucketMap = normalizeBucketMap(options.roots, options.buckets);
  const bucketNames = Object.keys(bucketMap);
  const bucketField = typeof options.bucketField === "string" && options.bucketField.trim() ? options.bucketField.trim() : null;
  const urlPrefix = typeof options.urlPrefix === "string" && options.urlPrefix.trim() ? options.urlPrefix.trim() : null;
  const displayNameOf = typeof options.displayNameOf === "function" ? options.displayNameOf : (_rel, realPath) => basename2(realPath);
  const integrityCache = /* @__PURE__ */ new Map();
  function resolveBucketAndRel(handle) {
    if (!handle || typeof handle !== "object") return null;
    const rel = handle.rel;
    if (!isSafeRelativePosixPath(rel)) return null;
    const bucketName = bucketField ? handle[bucketField] : bucketNames[0];
    if (typeof bucketName !== "string" || !Object.hasOwn(bucketMap, bucketName)) return null;
    return { bucketName, rootDir: bucketMap[bucketName], rel };
  }
  function buildCanonicalHandle(bucketName, rel, digest) {
    return {
      v: 1,
      scope,
      ...bucketField ? { [bucketField]: bucketName } : {},
      rel,
      sha256: digest
    };
  }
  async function inspectTarget(handle, signal) {
    const target = resolveBucketAndRel(handle);
    if (!target) {
      return { status: "access_denied", error: mediaError("invalid-media-handle", "Managed media handle is invalid.") };
    }
    const candidate = join5(resolve(target.rootDir), ...target.rel.split("/"));
    const verified = await verifyContainedFile(candidate, target.rootDir);
    if (!verified.ok) {
      if (verified.reason === "not-found") {
        return { status: "not_found", error: mediaError("media-not-found", "Managed media file was not found.") };
      }
      return { status: "access_denied", error: mediaError("access-denied", "Access to managed media file was denied.") };
    }
    if (!Object.hasOwn(ALLOWED_MANAGED_MEDIA_MIME_BY_EXT, extOf(verified.path))) {
      return { status: "unsupported", error: mediaError("unsupported-media", "Unsupported managed media file type.") };
    }
    const displayName = String(displayNameOf(verified.rel, verified.path, target.bucketName) || basename2(verified.path));
    let integrity;
    try {
      integrity = await readFileIntegrity(verified.path, integrityCache, signal);
    } catch (error) {
      if (error?.code === "ENOENT") {
        return { status: "not_found", error: mediaError("media-not-found", "Managed media file was not found.") };
      }
      if (error?.code === "ELOOP" || error?.code === "EACCES" || error?.code === "EPERM") {
        return { status: "access_denied", error: mediaError("access-denied", "Access to managed media file was denied.") };
      }
      throw error;
    }
    const mimeType = sniffManagedMediaMime(integrity.head, verified.path);
    if (!mimeType) {
      return { status: "unsupported", error: mediaError("unsupported-media", "Managed media bytes do not match a supported format.") };
    }
    const canonicalHandle = buildCanonicalHandle(target.bucketName, verified.rel, integrity.digest);
    if (handle.sha256 && handle.sha256 !== integrity.digest) {
      return {
        status: "digest_mismatch",
        exists: true,
        canonicalHandle,
        currentSha256: integrity.digest,
        size: integrity.size,
        mimeType,
        displayName,
        error: mediaError("media-version-mismatch", "Managed media content no longer matches the recorded digest.")
      };
    }
    return {
      status: "ok",
      exists: true,
      canonicalHandle,
      currentSha256: integrity.digest,
      size: integrity.size,
      mimeType,
      displayName,
      realPath: verified.path,
      integrity
    };
  }
  return {
    scope,
    async stat(handle, _auth, signal) {
      const inspected = await inspectTarget(handle, signal);
      if (inspected.status !== "ok") {
        return {
          status: inspected.status,
          exists: inspected.exists ?? false,
          ...inspected.canonicalHandle ? { canonicalHandle: inspected.canonicalHandle } : {},
          ...inspected.currentSha256 ? { currentSha256: inspected.currentSha256 } : {},
          ...inspected.size !== void 0 ? { size: inspected.size } : {},
          ...inspected.mimeType ? { mimeType: inspected.mimeType } : {},
          ...inspected.displayName ? { displayName: inspected.displayName } : {}
        };
      }
      return {
        status: "ok",
        exists: true,
        canonicalHandle: inspected.canonicalHandle,
        currentSha256: inspected.currentSha256,
        size: inspected.size,
        mimeType: inspected.mimeType,
        displayName: inspected.displayName
      };
    },
    async open(handle, _auth, signal) {
      const inspected = await inspectTarget(handle, signal);
      if (inspected.status !== "ok") {
        throw inspected.error ?? mediaError("media-not-found", "Managed media file could not be opened.");
      }
      const { realPath, integrity, canonicalHandle, currentSha256, size, mimeType, displayName } = inspected;
      return {
        canonicalHandle,
        sha256: currentSha256,
        size,
        mimeType,
        displayName,
        openRange(start = 0, end = size - 1, rangeSignal) {
          const rawStart = Number(start);
          const rawEnd = Number(end);
          const safeStart = Number.isFinite(rawStart) ? Math.max(0, Math.min(rawStart, size)) : 0;
          const safeEnd = Number.isFinite(rawEnd) ? Math.max(safeStart - 1, Math.min(rawEnd, size - 1)) : size - 1;
          const effectiveSignal = rangeSignal && signal ? AbortSignal.any([signal, rangeSignal]) : rangeSignal ?? signal;
          return streamVerifiedBlocks(realPath, integrity, safeStart, safeEnd, effectiveSignal);
        }
      };
    },
    async resolvePath(absPathOrUrl, _auth, signal) {
      const raw = typeof absPathOrUrl === "string" ? absPathOrUrl.trim() : "";
      if (!raw || CONTROL_CHAR_RE.test(raw)) {
        return { ok: false, reason: "invalid-ref", message: "managed media reference is invalid" };
      }
      const matchedUrl = extractUrlRel(raw, urlPrefix);
      if (matchedUrl?.invalid) {
        return { ok: false, reason: "path-denied", message: "managed media URL path is invalid" };
      }
      const candidates = matchedUrl?.rel ? bucketNames.map((bucketName) => ({
        bucketName,
        rootDir: bucketMap[bucketName],
        absPath: join5(resolve(bucketMap[bucketName]), ...matchedUrl.rel.split("/"))
      })) : isAbsolute(raw) ? bucketNames.map((bucketName) => ({
        bucketName,
        rootDir: bucketMap[bucketName],
        absPath: raw
      })) : [];
      if (candidates.length === 0) {
        return { ok: false, reason: "not-managed", message: "path is not managed by this provider" };
      }
      let denial = null;
      for (const item of candidates) {
        const verified = await verifyContainedFile(item.absPath, item.rootDir);
        if (!verified.ok) {
          if (verified.reason === "path-denied") {
            if (matchedUrl?.rel) return verified;
            denial = verified;
          }
          continue;
        }
        if (!Object.hasOwn(ALLOWED_MANAGED_MEDIA_MIME_BY_EXT, extOf(verified.path))) {
          return { ok: false, reason: "unsupported-media", message: "managed media file type is unsupported" };
        }
        const inspected = await inspectTarget({
          v: 1,
          scope,
          ...bucketField ? { [bucketField]: item.bucketName } : {},
          rel: verified.rel
        }, signal);
        if (inspected.status === "ok") {
          return {
            ok: true,
            scope,
            handle: inspected.canonicalHandle,
            path: inspected.realPath,
            mimeType: inspected.mimeType,
            displayName: inspected.displayName
          };
        }
        if (inspected.status === "unsupported") {
          return { ok: false, reason: "unsupported-media", message: "managed media bytes do not match a supported format" };
        }
        return { ok: false, reason: "path-denied", message: "managed media file is not accessible" };
      }
      return denial ?? { ok: false, reason: "not-managed", message: "path is not managed by this provider" };
    }
  };
}
export {
  ALLOWED_MANAGED_MEDIA_MIME_BY_EXT,
  ALLOWED_PUBLIC_PORTS,
  BLOCKED_HOSTNAMES,
  BLOCKED_HOST_SUFFIXES,
  BUNDLED_SKILL_RANK,
  CHROME_OVERRIDE_ENV_VARS,
  CHROME_PATH_COMMANDS,
  HttpBodyError,
  JSON_TOOL_OUTPUT,
  LINUX_CHROME_BINARIES,
  LOOPBACK_CDP_HOSTS,
  MAC_CHROME_BINARIES,
  REDIRECT_STATUSES,
  REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES,
  TIKTOK_SHOP_CDN_SUFFIXES,
  WINDOWS_CHROME_RELATIVE,
  assertLoopbackWsUrl,
  atomicWriteFile,
  atomicWriteFileSync,
  atomicWriteJson,
  atomicWriteJsonSync,
  buildHeadlessChromeArgs,
  candidateChromePaths,
  createDomainGatedPromptText,
  createLoopbackCdpClient,
  createManagedMediaDirProvider,
  createPinnedLookup,
  expandIpv6Words,
  extractTikTokShopProductId,
  extractTikTokShopRegion,
  hostRequestRejection,
  isAllowedConnectPort,
  isAllowedPublicPort,
  isAlternativeNumericIpv4,
  isBlockedIp,
  isBlockedIpv4,
  isBlockedIpv4Bytes,
  isBlockedIpv6,
  isLosslessJson,
  isPrivateHostname,
  isReviewedSocialMediaCdnHost,
  isSyntheticProxyIpv4,
  isTikTokShopCdnHost,
  isTikTokShopProductUrl,
  loadBundledSkills,
  locateChromeBrowser,
  locateChromeBrowserAsync,
  normalizeHostname,
  objectParams,
  parseByteRange,
  parseDevToolsActivePort,
  parseFrontmatterBoolean,
  parseInvocationPolicy,
  parseNumericIpv4,
  parseSkillFrontmatter,
  readDevToolsActivePort,
  readJsonBody,
  readRawBody,
  registerBundledSkills,
  requestRejection,
  requireConfirm,
  resolveDshHome,
  resolvePhysicalDir,
  resolvePublicHost,
  sanitizeLosslessJson,
  sendJson,
  sniffManagedMediaMime,
  waitForDevToolsActivePort
};
