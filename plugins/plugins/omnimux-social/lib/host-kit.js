// Generated from @omnimux/host-kit; source-sha256: 0e4ce75f2582385b4bb59abba674aa215afda0317a28ead154873e612e7ea261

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
  return new Promise((resolve3) => setTimeout(resolve3, ms));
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
function buildPreviewEtag(stream) {
  if (typeof stream?.etag === "string" && stream.etag.trim() !== "") {
    return stream.etag.trim();
  }
  if (Number.isFinite(stream?.size) && Number.isFinite(stream?.mtimeMs)) {
    const sizePart = Math.max(0, Math.floor(Number(stream.size))).toString(36);
    const mtimePart = Math.max(0, Math.floor(Number(stream.mtimeMs))).toString(36);
    return `W/"${sizePart}-${mtimePart}"`;
  }
  return null;
}
function normalizeEtagValue(raw) {
  const trimmed = String(raw ?? "").trim();
  if (trimmed === "") return "";
  return trimmed.startsWith("W/") ? trimmed.slice(2).trim() : trimmed;
}
function isPreviewNotModified(req, etag) {
  if (typeof etag !== "string" || etag.trim() === "") return false;
  const method = String(req?.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return false;
  const headers = req?.headers;
  if (!headers || typeof headers !== "object") return false;
  const rawRange = headers.range;
  if (rawRange !== void 0 && String(Array.isArray(rawRange) ? rawRange[0] : rawRange).trim() !== "") {
    return false;
  }
  const rawMatch = headers["if-none-match"];
  if (rawMatch === void 0) return false;
  const candidate = Array.isArray(rawMatch) ? rawMatch.join(",") : String(rawMatch);
  if (candidate.trim() === "") return false;
  const expected = normalizeEtagValue(etag);
  if (!expected) return false;
  for (const part of candidate.split(",")) {
    const token = part.trim();
    if (token === "*") return true;
    if (normalizeEtagValue(token) === expected) return true;
  }
  return false;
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
  return new Promise((resolve3) => {
    const timer = setTimeout(resolve3, ms);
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
      return new Promise((resolve3, reject) => {
        const waiter = { resolve: resolve3, reject, timer: null };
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
      return new Promise((resolve3, reject) => {
        const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Number(timeoutMs) : 0;
        const timer = effectiveTimeout > 0 ? setTimeout(() => {
          pending.delete(id);
          reject(makeError("timeout", `CDP command ${method} timed out after ${effectiveTimeout}ms`, { method, timeoutMs: effectiveTimeout }));
        }, effectiveTimeout) : null;
        if (timer && typeof timer.unref === "function") timer.unref();
        pending.set(id, { method, resolve: resolve3, reject, timer });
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

// src/catalog-search.js
var BILINGUAL_SYNONYM_GROUPS = Object.freeze([
  // Content formats & hooks
  Object.freeze(["\u53E3\u64AD", "\u5E26\u8D27", "\u79CD\u8349", "\u6D4B\u8BC4", "\u8BC4\u6D4B", "\u5B9E\u6D4B", "\u771F\u5B9E\u79CD\u8349", "ugc", "review", "testimonial", "unboxing", "\u5F00\u7BB1", "\u63A8\u8350"]),
  Object.freeze(["\u94A9\u5B50", "\u5F00\u5934", "\u5F00\u573A", "\u9EC4\u91D1\u524D3\u79D2", "\u524D3\u79D2", "\u5438\u775B", "\u75DB\u70B9\u53CD\u8F6C", "hook", "intro", "opening", "scroll-stopper", "reveal", "\u53CD\u8F6C"]),
  Object.freeze(["\u75DB\u70B9", "\u89E3\u51B3\u65B9\u6848", "\u5BF9\u6BD4", "\u524D\u540E\u5BF9\u6BD4", "\u524D\u540E\u53CD\u5DEE", "\u53CD\u5DEE", "before", "after", "problem", "solution", "comparison", "transformation"]),
  Object.freeze(["\u91C7\u8BBF", "\u8857\u91C7", "\u8857\u5934\u91C7\u8BBF", "\u8BBF\u8C08", "interview", "street interview", "vox-pop", "podcast"]),
  Object.freeze(["\u8F6F\u4EF6", "\u5E94\u7528", "\u6F14\u793A", "\u5F55\u5C4F", "\u754C\u9762", "saas", "app", "software", "demo", "ui", "screen", "dashboard"]),
  Object.freeze(["\u7279\u6548", "\u5927\u7247", "\u89C6\u6548", "\u7535\u5F71\u611F", "\u7535\u5F71", "3d", "vfx", "cinematic", "cgi", "billboard", "\u5E7F\u544A\u724C", "\u7279\u6548\u5927\u7247"]),
  Object.freeze(["\u6297\u6454", "\u9632\u6454", "\u8010\u7528", "\u786C\u6838", "\u66B4\u529B\u6D4B\u8BD5", "\u6781\u9650\u6D4B\u8BD5", "\u8DCC\u843D", "\u6454\u843D", "durability", "durable", "drop", "crash", "tough", "impact"]),
  Object.freeze(["\u5FAE\u8DDD", "\u7279\u5199", "\u7EC6\u8282", "\u8D28\u611F", "macro", "close-up", "closeup", "asmr", "texture", "detail"]),
  Object.freeze(["\u9759\u7269", "\u9759\u7269\u6444\u5F71", "\u68DA\u62CD", "\u684C\u9762", "\u6446\u62CD", "\u4EA7\u54C1\u7279\u5199", "still life", "tabletop", "product shot"]),
  // Beauty & personal care
  Object.freeze(["\u7F8E\u5986", "\u62A4\u80A4", "\u53E3\u7EA2", "\u5F69\u5986", "\u62A4\u80A4\u54C1", "\u9762\u819C", "\u7CBE\u534E", "\u7CBE\u534E\u6DB2", "\u73BB\u5C3F\u9178", "\u654F\u611F\u808C", "\u6D01\u9762", "\u6D17\u9762\u5976", "\u6155\u65AF", "\u9762\u971C", "\u4E73\u6DB2", "\u9632\u6652", "\u9632\u6652\u971C", "\u7C89\u5E95", "\u7C89\u5E95\u6DB2", "\u6C14\u57AB", "\u773C\u5F71", "\u816E\u7EA2", "\u7709\u7B14", "\u5378\u5986", "\u723D\u80A4\u6C34", "\u6C34\u4E73", "\u8865\u6C34", "\u4FDD\u6E7F", "\u4FEE\u62A4", "\u6297\u8001", "\u7F8E\u767D", "\u7D20\u989C\u971C", "\u62A4\u624B\u971C", "skincare", "beauty", "cosmetic", "makeup", "lipstick", "serum", "cream", "lotion", "cleanser", "moisturizer", "sunscreen", "hyaluronic", "mask", "foundation", "toner"]),
  Object.freeze(["\u53E3\u8154", "\u7259\u5237", "\u7535\u52A8\u7259\u5237", "\u7259\u818F", "\u51B2\u7259\u5668", "\u6F31\u53E3\u6C34", "dental", "oral", "toothbrush"]),
  Object.freeze(["\u62A4\u53D1", "\u6D17\u53D1\u6C34", "\u62A4\u53D1\u7D20", "\u6C90\u6D74\u9732", "\u8EAB\u4F53\u4E73", "\u4E2A\u62A4", "\u7F8E\u5BB9\u4EEA", "\u6309\u6469\u4EEA", "hair", "shampoo", "conditioner", "body wash", "personal care", "massage"]),
  // Fragrance & candle (separated so 蜡烛/香薰 fallback to candle while 香水/香氛 fallback to perfume)
  Object.freeze(["\u8721\u70DB", "\u9999\u85B0\u8721\u70DB", "\u9999\u85B0", "candle", "scented", "aromatherapy", "incense"]),
  Object.freeze(["\u9999\u6C34", "\u9999\u6C1B", "\u7CBE\u6CB9", "\u6269\u9999", "\u65E0\u706B\u9999\u85B0", "perfume", "fragrance", "scent", "aroma"]),
  // Fashion, footwear & accessories
  Object.freeze(["\u7A7F\u642D", "\u8BD5\u7A7F", "\u670D\u88C5", "\u670D\u9970", "\u5973\u88C5", "\u7537\u88C5", "\u6A21\u7279", "\u65F6\u5C1A", "\u6362\u88C5", "\u53D8\u88C5", "\u98CE\u8863", "\u5916\u5957", "\u5927\u8863", "\u5939\u514B", "\u8FDE\u8863\u88D9", "\u88D9\u5B50", "\u536B\u8863", "\u6BDB\u8863", "\u9488\u7EC7\u886B", "\u886C\u886B", "\u725B\u4ED4\u88E4", "\u88E4\u5B50", "\u5185\u8863", "\u6CF3\u8863", "fashion", "try-on", "outfit", "clothing", "apparel", "garment", "hoodie", "dress", "coat", "trench", "jacket", "shirt", "sweater", "jeans", "pants", "skirt", "lookbook"]),
  Object.freeze(["\u8DD1\u978B", "\u7403\u978B", "\u8FD0\u52A8\u978B", "\u978B", "\u978B\u9774", "\u5E06\u5E03\u978B", "\u677F\u978B", "\u9AD8\u8DDF\u978B", "\u9774\u5B50", "\u51C9\u978B", "\u62D6\u978B", "\u78B3\u677F", "sneaker", "shoe", "footwear", "running", "heel", "boot", "sandal", "loafer"]),
  Object.freeze(["\u5305\u5305", "\u624B\u63D0\u5305", "\u5355\u80A9\u5305", "\u659C\u630E\u5305", "\u80CC\u5305", "\u53CC\u80A9\u5305", "\u94B1\u5305", "\u7BB1\u5305", "\u884C\u674E\u7BB1", "bag", "handbag", "backpack", "luggage"]),
  Object.freeze(["\u58A8\u955C", "\u592A\u9633\u955C", "\u773C\u955C", "sunglasses", "eyewear", "glasses"]),
  Object.freeze(["\u9996\u9970", "\u9970\u54C1", "\u9879\u94FE", "\u8033\u73AF", "\u624B\u94FE", "\u6212\u6307", "\u914D\u9970", "jewelry", "necklace", "earring", "bracelet", "ring", "accessory"]),
  // 3C digital, watches & gaming (deliberately omit bare verb "watch")
  Object.freeze(["\u8033\u673A", "\u84DD\u7259\u8033\u673A", "\u964D\u566A", "\u97F3\u7BB1", "\u97F3\u54CD", "headphone", "earbud", "earphone", "speaker"]),
  Object.freeze(["\u6570\u7801", "\u624B\u673A", "\u624B\u673A\u58F3", "\u7535\u8111", "\u7B14\u8BB0\u672C", "\u5E73\u677F", "\u76F8\u673A", "\u952E\u76D8", "\u9F20\u6807", "\u5145\u7535\u5B9D", "\u5145\u7535\u5668", "phone", "smartphone", "laptop", "tablet", "camera", "keyboard", "charger", "tech", "gadget", "electronics"]),
  Object.freeze(["\u624B\u8868", "\u667A\u80FD\u624B\u8868", "\u8155\u8868", "smartwatch", "wristwatch", "timepiece"]),
  Object.freeze(["\u6E38\u620F", "\u7535\u7ADE", "gaming", "game"]),
  // Food, beverage & tea
  Object.freeze(["\u996E\u54C1", "\u996E\u6599", "\u679C\u8336", "\u5976\u8336", "\u8336\u996E", "\u6C14\u6CE1", "\u6C14\u6CE1\u6C34", "\u6C7D\u6C34", "\u679C\u6C41", "\u51B0\u996E", "\u51B0\u5757", "\u5496\u5561", "\u62B9\u8336", "drink", "beverage", "coffee", "matcha", "juice", "soda", "sparkling", "ice", "wine"]),
  Object.freeze(["\u7F8E\u98DF", "\u98DF\u54C1", "\u96F6\u98DF", "\u725B\u5976", "\u9178\u5976", "\u5DE7\u514B\u529B", "\u751C\u54C1", "\u86CB\u7CD5", "\u70D8\u7119", "\u8FA3\u5473", "fruit", "food", "milk", "snack", "chocolate", "cake", "spicy"]),
  // Home, kitchen appliances, drinkware & furnishings
  Object.freeze(["\u5BB6\u7535", "\u5C0F\u5BB6\u7535", "\u53A8\u7535", "\u69A8\u6C41\u676F", "\u69A8\u6C41\u673A", "\u7834\u58C1\u673A", "\u5496\u5561\u673A", "\u7A7A\u6C14\u70B8\u9505", "\u7535\u996D\u7172", "\u5439\u98CE\u673A", "\u5438\u5C18\u5668", "\u626B\u5730\u673A", "\u52A0\u6E7F\u5668", "\u7A7A\u6C14\u51C0\u5316\u5668", "\u53A8\u5177", "kitchen", "appliance", "blender", "juicer"]),
  Object.freeze(["\u53F0\u706F", "\u706F\u5177", "\u6C99\u53D1", "\u5BB6\u5177", "furniture", "lamp", "sofa"]),
  Object.freeze(["\u4FDD\u6E29\u676F", "\u6C34\u676F", "\u676F\u5B50", "\u74F6\u5B50", "cup", "mug", "bottle"]),
  // Pets, fitness, outdoor, auto & baby
  Object.freeze(["\u5BA0\u7269", "\u732B", "\u72D7", "\u732B\u54AA", "\u72D7\u72D7", "\u732B\u7CAE", "\u72D7\u7CAE", "\u5BA0\u7CAE", "\u732B\u7802", "\u5BA0\u7269\u7528\u54C1", "pet", "cat", "dog", "puppy", "kitten"]),
  Object.freeze(["\u5065\u8EAB", "\u8FD0\u52A8", "\u745C\u4F3D", "\u8DD1\u6B65", "\u9A91\u884C", "fitness", "workout", "gym", "sport", "yoga"]),
  Object.freeze(["\u6237\u5916", "\u9732\u8425", "\u767B\u5C71", "\u65C5\u884C", "\u51FA\u6E38", "outdoor", "camping", "travel"]),
  Object.freeze(["\u6C7D\u8F66", "\u8F66\u8F7D", "car", "automotive"]),
  Object.freeze(["\u6BCD\u5A74", "\u5B9D\u5B9D", "\u5A74\u513F", "\u513F\u7AE5", "\u7AE5\u88C5", "\u7EB8\u5C3F\u88E4", "\u5976\u74F6", "\u73A9\u5177", "baby", "kids", "toddler", "mom", "maternity", "toy"]),
  // Scenes & rooms (kept separate per room so bedroom/kitchen/living room do not match every category="scene" row)
  Object.freeze(["\u8336\u5BA4", "\u8336\u5E2D", "\u8336\u53F6", "\u8336\u5177", "\u7EFF\u8336", "\u7EA2\u8336", "\u4E4C\u9F99\u8336", "\u7985\u610F", "\u4E2D\u5F0F", "\u4E1C\u65B9", "tea", "zen", "teahouse"]),
  Object.freeze(["\u5BA2\u5385", "\u8D77\u5C45\u5BA4", "living room"]),
  Object.freeze(["\u5367\u5BA4", "\u5E8A\u54C1", "bedroom", "bed"]),
  Object.freeze(["\u6D74\u5BA4", "\u536B\u751F\u95F4", "bathroom"]),
  Object.freeze(["\u9633\u53F0", "\u9732\u53F0", "terrace", "balcony"]),
  Object.freeze(["\u5496\u5561\u9986", "\u5496\u5561\u5385", "cafe", "coffee shop"]),
  Object.freeze(["\u9910\u5385", "\u996D\u5E97", "\u9910\u684C", "\u897F\u9910\u5385", "restaurant", "dining room", "dining", "bistro"]),
  Object.freeze(["\u4E66\u623F", "\u4E66\u684C", "\u5C45\u5BB6\u529E\u516C", "study", "study room", "home office", "desk", "library"]),
  Object.freeze(["\u6696\u5149", "\u6696\u8C03", "\u6696\u8272", "\u6696\u8272\u8C03", "\u6696\u9EC4", "\u67D4\u5149", "\u6C1B\u56F4\u5149", "\u70DB\u5149", "warm light", "warm lighting", "warm tone", "warm glow", "soft light", "golden hour", "amber", "candlelight"]),
  Object.freeze(["\u6D77\u8FB9", "beach"]),
  Object.freeze(["\u8857\u5934", "street"]),
  Object.freeze(["\u573A\u666F", "\u80CC\u666F", "\u5BA4\u5185", "\u6444\u5F71\u68DA", "\u5C45\u5BB6", "\u5BB6\u5C45", "\u5BB6\u88C5", "scene", "background", "studio", "indoor", "interior"]),
  Object.freeze(["\u4E3B\u64AD", "\u4EBA\u7269", "\u89D2\u8272", "\u8FBE\u4EBA", "\u7F51\u7EA2", "\u5973\u751F", "\u5973\u6027", "\u7537\u751F", "\u7537\u6027", "character", "influencer", "host", "avatar", "female", "male", "woman", "man"]),
  Object.freeze(["\u914D\u97F3", "\u65C1\u767D", "\u97F3\u4E50", "\u97F3\u6548", "\u80CC\u666F\u97F3\u4E50", "bgm", "audio", "music", "voice", "voiceover", "sound"]),
  Object.freeze(["\u7EFF\u5E55", "\u62A0\u50CF", "\u7D20\u6750", "\u8D34\u7EB8", "\u8F6C\u573A", "green-screen", "greenscreen", "chroma", "overlay", "transition", "material"]),
  Object.freeze(["\u8D5B\u535A\u670B\u514B", "\u9713\u8679", "\u672A\u6765\u611F", "\u79D1\u5E7B", "cyberpunk", "neon", "futuristic", "sci-fi"]),
  Object.freeze(["\u5361\u901A", "\u52A8\u6F2B", "\u4E8C\u6B21\u5143", "\u77E2\u91CF", "\u624B\u7ED8", "\u6F2B\u753B", "cartoon", "anime", "vector", "2d", "illustration", "comic"]),
  Object.freeze(["\u591A\u5DF4\u80FA", "\u9AD8\u9971\u548C", "\u6781\u7B80", "\u9AD8\u7EA7\u611F", "\u8F7B\u5962", "\u5962\u534E", "\u590D\u53E4", "\u80F6\u7247", "\u6CD5\u5F0F", "\u65E5\u7CFB", "\u56FD\u98CE", "\u6E05\u51C9", "\u6E05\u723D", "\u590F\u65E5", "\u79CB\u5B63", "\u51AC\u5B63", "dopamine", "minimalist", "minimal", "luxury", "vintage", "retro", "film", "aesthetic", "summer", "autumn", "winter", "fresh", "cool"]),
  // Promo, poster & campaign (pure alphabetic English peers after Chinese; explicit fallback map avoids '618')
  Object.freeze(["\u5927\u4FC3", "\u4FC3\u9500", "\u6298\u6263", "\u9650\u65F6\u6298\u6263", "\u79D2\u6740", "\u6EE1\u51CF", "\u4F18\u60E0", "\u7279\u60E0", "\u53CC11", "\u53CC\u5341\u4E00", "618", "\u9ED1\u4E94", "promo", "promotion", "promotional", "sale", "flash sale", "discount", "deal"]),
  Object.freeze(["\u4E3B\u56FE", "\u6D77\u62A5", "\u5C01\u9762", "\u8F6E\u64AD", "\u56FE\u6587", "\u79CD\u8349\u56FE\u6587", "poster", "banner", "carousel"]),
  Object.freeze(["\u793C\u76D2", "\u9001\u793C", "\u8282\u65E5", "gift", "holiday"])
]);
var FALLBACK_TERM_MAP = /* @__PURE__ */ new Map([
  ["\u5927\u4FC3", "promo"],
  ["\u4FC3\u9500", "promo"],
  ["\u6298\u6263", "discount"],
  ["\u9650\u65F6\u6298\u6263", "sale"],
  ["\u79D2\u6740", "flash sale"],
  ["\u6EE1\u51CF", "promo"],
  ["\u4F18\u60E0", "promo"],
  ["\u7279\u60E0", "promo"],
  ["\u53CC11", "sale"],
  ["\u53CC\u5341\u4E00", "sale"],
  ["618", "sale"],
  ["\u9ED1\u4E94", "sale"],
  ["\u6D77\u62A5", "poster"],
  ["\u4E3B\u56FE", "poster"],
  ["\u5C01\u9762", "poster"],
  ["\u8F6E\u64AD", "carousel"],
  ["\u56FE\u6587", "carousel"],
  ["\u793C\u76D2", "gift"],
  ["\u9001\u793C", "gift"],
  ["\u8282\u65E5", "holiday"],
  ["\u9999\u6C34", "perfume"],
  ["\u9999\u6C1B", "fragrance"],
  ["\u8721\u70DB", "candle"],
  ["\u9999\u85B0\u8721\u70DB", "candle"],
  ["\u9999\u85B0", "candle"],
  ["\u73BB\u5C3F\u9178", "skincare"],
  ["\u8DD1\u978B", "sneaker"],
  ["\u8336\u5BA4", "tea"],
  ["\u9759\u7269", "still life"],
  ["\u624B\u8868", "wristwatch"],
  ["\u667A\u80FD\u624B\u8868", "smartwatch"],
  ["\u8155\u8868", "wristwatch"],
  ["\u624B\u673A\u58F3", "phone"],
  ["\u76F8\u673A", "camera"],
  ["\u952E\u76D8", "keyboard"],
  ["\u7535\u7ADE", "gaming"],
  ["\u97F3\u7BB1", "speaker"],
  ["\u97F3\u54CD", "speaker"],
  ["\u53F0\u706F", "lamp"],
  ["\u6C99\u53D1", "sofa"],
  ["\u5E8A\u54C1", "bed"],
  ["\u74F6\u5B50", "bottle"],
  ["\u676F\u5B50", "cup"],
  ["\u4FDD\u6E29\u676F", "mug"],
  ["\u6D17\u53D1\u6C34", "shampoo"],
  ["\u6C90\u6D74\u9732", "body wash"],
  ["\u7259\u5237", "toothbrush"],
  ["\u53E3\u8154", "dental"],
  ["\u6C7D\u8F66", "car"],
  ["\u8F66\u8F7D", "car"],
  ["\u58A8\u955C", "sunglasses"],
  ["\u6212\u6307", "jewelry"],
  ["\u9879\u94FE", "necklace"],
  ["\u6D77\u8FB9", "beach"],
  ["\u5BA2\u5385", "living room"],
  ["\u5367\u5BA4", "bedroom"],
  ["\u6D74\u5BA4", "bathroom"],
  ["\u5496\u5561\u9986", "cafe"],
  ["\u5496\u5561\u5385", "cafe"],
  ["\u9910\u5385", "restaurant"],
  ["\u996D\u5E97", "restaurant"],
  ["\u9910\u684C", "dining room"],
  ["\u897F\u9910\u5385", "restaurant"],
  ["\u4E66\u623F", "study"],
  ["\u4E66\u684C", "desk"],
  ["\u5C45\u5BB6\u529E\u516C", "home office"],
  ["\u6696\u5149", "warm light"],
  ["\u6696\u8C03", "warm light"],
  ["\u6696\u8272", "warm light"],
  ["\u6696\u8272\u8C03", "warm light"],
  ["\u6696\u9EC4", "warm light"],
  ["\u67D4\u5149", "soft light"],
  ["\u6C1B\u56F4\u5149", "warm lighting"],
  ["\u70DB\u5149", "candlelight"],
  ["\u591A\u5DF4\u80FA", "dopamine"],
  ["\u51AC\u5B63", "winter"],
  ["\u590F\u65E5", "summer"],
  ["\u79CB\u5B63", "autumn"]
]);
var CJK_RE = /[\u4e00-\u9fff]/;
var HAS_CJK_RE = /[\u4e00-\u9fff]+/g;
var ASCII_TOKEN_RE = /[a-z0-9]+(?:-[a-z0-9]+)*/g;
var PUNCT_STRIP_RE = /[^\p{L}\p{N}\s-]+/gu;
var WHITESPACE_RE = /\s+/g;
var SOFT_STOP_TERMS = /* @__PURE__ */ new Set([
  "\u7684",
  "\u4E86",
  "\u548C",
  "\u4E0E",
  "\u6216",
  "\u7528",
  "\u505A",
  "\u6761",
  "\u4E2A",
  "\u6B3E",
  "\u7C7B",
  "\u98CE",
  "\u8981",
  "\u60F3",
  "\u7ED9",
  "\u627E",
  "\u5728",
  "\u5230",
  "\u4E00\u4E2A",
  "\u4E00\u6761",
  "\u4E00\u6B3E",
  "\u5E2E\u6211",
  "\u505A\u4E00\u6761",
  "\u505A\u4E00\u4E2A",
  "\u505A\u4E2A",
  "\u751F\u6210",
  "\u5236\u4F5C",
  "\u521B\u5EFA",
  "\u89C6\u9891",
  "\u77ED\u89C6\u9891",
  "\u56FE\u7247",
  "\u6A21\u677F",
  "\u811A\u672C",
  "\u98CE\u683C",
  "\u753B\u9762",
  "\u5C55\u793A",
  "\u6548\u679C",
  "\u4EA7\u54C1",
  "\u5546\u54C1",
  "video",
  "videos",
  "short",
  "shorts",
  "image",
  "images",
  "template",
  "templates",
  "script",
  "style",
  "styles",
  "the",
  "for",
  "and",
  "with"
]);
var CJK_SPLIT_RE = /[的和与或用做条个款类风要想给找在到]+/;
var NORMALIZED_GROUPS = BILINGUAL_SYNONYM_GROUPS.map(
  (group) => group.map((entry) => normalizeSearchText(entry)).filter(Boolean)
);
var SYNONYM_INDEX = /* @__PURE__ */ new Map();
var SYNONYM_CLUSTERS = /* @__PURE__ */ new Map();
NORMALIZED_GROUPS.forEach((group, clusterId) => {
  for (const term of group) {
    let bucket = SYNONYM_INDEX.get(term);
    if (!bucket) {
      bucket = /* @__PURE__ */ new Set();
      SYNONYM_INDEX.set(term, bucket);
    }
    let clusters = SYNONYM_CLUSTERS.get(term);
    if (!clusters) {
      clusters = /* @__PURE__ */ new Set();
      SYNONYM_CLUSTERS.set(term, clusters);
    }
    clusters.add(clusterId);
    for (const peer of group) {
      if (peer !== term) bucket.add(peer);
    }
  }
});
var CJK_LEXICON_TERMS = [...SYNONYM_INDEX.keys()].filter((term) => CJK_RE.test(term) && !/[0-9]/.test(term) && term.length >= 2).sort((a, b) => b.length - a.length);
var MIXED_LEXICON_TERMS = [...SYNONYM_INDEX.keys()].filter((term) => CJK_RE.test(term) && /[0-9]/.test(term)).sort((a, b) => b.length - a.length);
var SHORT_ASCII_PREFIX_CACHE = /* @__PURE__ */ new Map();
var SHORT_ASCII_EXACT_CACHE = /* @__PURE__ */ new Map();
var ASCII_SYNONYM_EXACT_CACHE = /* @__PURE__ */ new Map();
function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function isShortAsciiTerm(term) {
  return !CJK_RE.test(term) && term.length <= 3 && /^[a-z0-9-]+$/.test(term);
}
function isAsciiSynonymTerm(term) {
  return !CJK_RE.test(term) && /^[a-z0-9][a-z0-9 -]*$/.test(term);
}
function matchesTermInText(text, term, { allowShortSubstring = false, exactWord = false } = {}) {
  if (!text || !term) return false;
  if (allowShortSubstring && term.length <= 2 && !CJK_RE.test(term)) {
    return text.includes(term);
  }
  if (exactWord && isAsciiSynonymTerm(term)) {
    if (term.length < 3 || !/^[a-z]+(?:[ -][a-z]+)*$/.test(term)) {
      let re2 = SHORT_ASCII_EXACT_CACHE.get(term);
      if (!re2) {
        re2 = new RegExp(`(?<![a-z0-9])${escapeRegex(term)}(?![a-z0-9])`);
        SHORT_ASCII_EXACT_CACHE.set(term, re2);
      }
      return re2.test(text);
    }
    let re = ASCII_SYNONYM_EXACT_CACHE.get(term);
    if (!re) {
      re = new RegExp(`(?<![a-z0-9])${escapeRegex(term)}(?:s|es)?(?![a-z0-9])`);
      ASCII_SYNONYM_EXACT_CACHE.set(term, re);
    }
    return re.test(text);
  }
  if (isShortAsciiTerm(term)) {
    let re = SHORT_ASCII_PREFIX_CACHE.get(term);
    if (!re) {
      re = new RegExp(`(?<![a-z0-9])${escapeRegex(term)}`);
      SHORT_ASCII_PREFIX_CACHE.set(term, re);
    }
    return re.test(text);
  }
  return text.includes(term);
}
function normalizeSearchText(input) {
  if (input == null) return "";
  return String(input).normalize("NFKC").toLowerCase().replace(PUNCT_STRIP_RE, " ").replace(WHITESPACE_RE, " ").trim();
}
var COMPOSITIONAL_COMPOUND_TERMS = /* @__PURE__ */ new Set(["\u75DB\u70B9\u53CD\u8F6C", "\u79CD\u8349\u56FE\u6587", "\u4EA7\u54C1\u7279\u5199"]);
function extractCjkLexiconMatches(chunk) {
  const covered = new Uint8Array(chunk.length);
  const found = [];
  for (const term of CJK_LEXICON_TERMS) {
    let idx = chunk.indexOf(term);
    let matchedUncovered = false;
    while (idx !== -1) {
      let allCovered = true;
      for (let i = idx; i < idx + term.length; i += 1) {
        if (!covered[i]) {
          allCovered = false;
          break;
        }
      }
      if (!allCovered) {
        matchedUncovered = true;
        if (!COMPOSITIONAL_COMPOUND_TERMS.has(term)) {
          for (let i = idx; i < idx + term.length; i += 1) covered[i] = 1;
        }
      }
      idx = chunk.indexOf(term, idx + 1);
    }
    if (matchedUncovered) found.push(term);
  }
  return found;
}
function maskLexiconSpans(chunk, lexTerms) {
  if (!lexTerms || lexTerms.length === 0) return [chunk];
  let masked = chunk;
  for (const term of lexTerms) {
    if (!term || !masked.includes(term)) continue;
    masked = masked.split(term).join(" ");
  }
  return masked.split(/\s+/).filter(Boolean);
}
function extractCjkBigrams(chunk) {
  const grams = [];
  if (chunk.length < 3) return grams;
  for (let i = 0; i <= chunk.length - 2; i += 1) {
    const gram = chunk.slice(i, i + 2);
    if (!SOFT_STOP_TERMS.has(gram)) grams.push(gram);
  }
  return grams;
}
function uniqueStrings(values) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}
function tokenizeBilingualQuery(query) {
  const raw = typeof query === "string" ? query : String(query ?? "");
  const normalized = normalizeSearchText(raw);
  if (!normalized) {
    return {
      raw,
      normalized: "",
      primaryTerms: [],
      expandedGroups: []
    };
  }
  const candidates = [];
  let maskedNormalized = normalized;
  const mixedMatches = [];
  for (const term of MIXED_LEXICON_TERMS) {
    if (maskedNormalized.includes(term)) {
      mixedMatches.push(term);
      candidates.push({ term, isBigram: false, isStop: SOFT_STOP_TERMS.has(term) });
      maskedNormalized = maskedNormalized.split(term).join(" ");
    }
  }
  const isSingleCharQuery = normalized.length === 1;
  for (const match of maskedNormalized.matchAll(ASCII_TOKEN_RE)) {
    const token = match[0];
    if (!token) continue;
    if (token.length === 1 && !/^[0-9]$/.test(token) && !isSingleCharQuery) continue;
    candidates.push({ term: token, isBigram: false, isStop: SOFT_STOP_TERMS.has(token) });
  }
  for (const match of maskedNormalized.matchAll(HAS_CJK_RE)) {
    const run = match[0];
    if (!run) continue;
    const lexMatches = extractCjkLexiconMatches(run);
    for (const term of lexMatches) {
      candidates.push({ term, isBigram: false, isStop: SOFT_STOP_TERMS.has(term) });
    }
    const uncoveredChunks = maskLexiconSpans(run, lexMatches);
    for (const chunk of uncoveredChunks) {
      const parts = chunk.split(CJK_SPLIT_RE).filter(Boolean);
      for (const seg of parts) {
        if (seg.length <= 6 && seg.length >= 2) {
          candidates.push({ term: seg, isBigram: false, isStop: SOFT_STOP_TERMS.has(seg) });
        }
        if (seg.length >= 3) {
          for (const gram of extractCjkBigrams(seg)) {
            if (!lexMatches.includes(gram)) {
              candidates.push({ term: gram, isBigram: true, isStop: SOFT_STOP_TERMS.has(gram) });
            }
          }
        } else if (seg.length === 1 && lexMatches.length === 0 && mixedMatches.length === 0 && uncoveredChunks.length === 1 && parts.length === 1) {
          candidates.push({ term: seg, isBigram: false, isStop: false });
        }
      }
    }
  }
  const deduped = /* @__PURE__ */ new Map();
  for (const item of candidates) {
    const existing = deduped.get(item.term);
    if (!existing || existing.isBigram && !item.isBigram) {
      deduped.set(item.term, item);
    }
  }
  const allEntries = [...deduped.values()];
  const hasContentTerms = allEntries.some((entry) => !entry.isStop && !entry.isBigram);
  const effectiveEntries = hasContentTerms ? allEntries.filter((entry) => !entry.isStop) : allEntries;
  const lexiconMatched = effectiveEntries.filter((e) => !e.isBigram && SYNONYM_INDEX.has(e.term)).map((e) => e.term);
  const finalEntries = effectiveEntries.filter((entry) => {
    if (!entry.isBigram) return true;
    if (lexiconMatched.some((lex) => lex.includes(entry.term))) return false;
    return true;
  });
  const expandedGroups = finalEntries.map((entry) => {
    const synSet = SYNONYM_INDEX.get(entry.term);
    const synonyms = synSet ? uniqueStrings([...synSet]) : [];
    return {
      term: entry.term,
      synonyms,
      isBigram: entry.isBigram
    };
  });
  return {
    raw,
    normalized,
    primaryTerms: finalEntries.map((entry) => entry.term),
    expandedGroups
  };
}
var PURE_UNIT_TOKEN_RE = /^\d+(?:s|ms|min|h|m|cm|mm|kg|g|ml|l)$/i;
var ALPHABETIC_FALLBACK_RE = /^[a-z][a-z -]*$/;
var EXPLICIT_ASCII_KEYWORD_RE = /^(?=.*[a-z])[a-z0-9][a-z0-9-]*$/;
function getBilingualFallbackQuery(query) {
  const normalized = normalizeSearchText(query);
  if (!normalized || !CJK_RE.test(normalized)) return "";
  const parsed = tokenizeBilingualQuery(normalized);
  const hasExplicitAsciiKeyword = parsed.primaryTerms.some(
    (term) => !CJK_RE.test(term) && term.length >= 2 && EXPLICIT_ASCII_KEYWORD_RE.test(term) && !PURE_UNIT_TOKEN_RE.test(term) && !SOFT_STOP_TERMS.has(term)
  );
  if (hasExplicitAsciiKeyword) return "";
  for (const group of parsed.expandedGroups) {
    if (group.isBigram) continue;
    const explicit = FALLBACK_TERM_MAP.get(group.term);
    if (explicit) return explicit;
  }
  for (const group of parsed.expandedGroups) {
    if (group.isBigram || !Array.isArray(group.synonyms)) continue;
    const asciiPeer = group.synonyms.find((syn) => !CJK_RE.test(syn) && syn.length >= 3 && ALPHABETIC_FALLBACK_RE.test(syn));
    if (asciiPeer) return asciiPeer;
  }
  return "";
}
function scoreCatalogItem(fields, parsedOrRaw) {
  const parsed = typeof parsedOrRaw === "string" ? tokenizeBilingualQuery(parsedOrRaw) : parsedOrRaw;
  if (!parsed || !parsed.normalized) {
    return { score: 0, matchedTerms: [] };
  }
  const normalizedFields = [];
  for (const field of Array.isArray(fields) ? fields : []) {
    const text = normalizeSearchText(field?.text);
    if (!text) continue;
    const weight = Number.isFinite(field?.weight) && field.weight > 0 ? field.weight : 1;
    normalizedFields.push({ text, weight });
  }
  if (normalizedFields.length === 0) {
    return { score: 0, matchedTerms: [] };
  }
  let score = 0;
  const matchedTerms = [];
  const shortDirectAscii = parsed.normalized.length <= 2 && !CJK_RE.test(parsed.normalized);
  let maxPhraseBonus = 0;
  for (const field of normalizedFields) {
    if (matchesTermInText(field.text, parsed.normalized, { allowShortSubstring: shortDirectAscii })) {
      const bonus = 12 * field.weight;
      if (bonus > maxPhraseBonus) maxPhraseBonus = bonus;
    }
  }
  if (maxPhraseBonus > 0) {
    score += maxPhraseBonus;
  }
  let matchedGroupCount = 0;
  let matchedPrimaryCount = 0;
  let totalPrimaryCount = 0;
  let matchedLexiconGroup = false;
  const seenMatchedClusters = /* @__PURE__ */ new Set();
  const usedSynonymClusters = /* @__PURE__ */ new Set();
  for (const group of parsed.expandedGroups) {
    if (!group.isBigram) totalPrimaryCount += 1;
    const termWeight = group.isBigram ? 0.45 : 1;
    const clusterIds = SYNONYM_CLUSTERS.get(group.term);
    let bestGroupScore = 0;
    let matchedDirect = false;
    let matchedLabel = "";
    for (const field of normalizedFields) {
      if (matchesTermInText(field.text, group.term, { allowShortSubstring: shortDirectAscii })) {
        const directScore = 4 * field.weight * termWeight;
        if (directScore > bestGroupScore) {
          bestGroupScore = directScore;
          matchedDirect = true;
          matchedLabel = group.term;
        }
      } else if (group.synonyms.length > 0) {
        for (const syn of group.synonyms) {
          if (matchesTermInText(field.text, syn, { exactWord: true })) {
            const synScore = 2.2 * field.weight * termWeight;
            if (synScore > bestGroupScore) {
              bestGroupScore = synScore;
              matchedDirect = false;
              matchedLabel = group.term;
            }
            break;
          }
        }
      }
    }
    if (bestGroupScore > 0) {
      if (!matchedDirect && clusterIds) {
        const alreadyUsed = [...clusterIds].every((cid) => usedSynonymClusters.has(cid));
        if (alreadyUsed) {
          continue;
        }
        for (const cid of clusterIds) usedSynonymClusters.add(cid);
      }
      score += bestGroupScore;
      if (!seenMatchedClusters.has(matchedLabel)) {
        seenMatchedClusters.add(matchedLabel);
        matchedTerms.push(matchedLabel);
      }
      if (!group.isBigram) {
        matchedPrimaryCount += 1;
        matchedGroupCount += 1;
        if (group.synonyms.length > 0) matchedLexiconGroup = true;
      } else if (matchedDirect) {
        matchedGroupCount += 1;
      }
    }
  }
  if (matchedGroupCount >= 2) {
    score += matchedGroupCount * 3.5;
  }
  if (totalPrimaryCount > 0 && matchedPrimaryCount === totalPrimaryCount && (totalPrimaryCount >= 2 || matchedLexiconGroup)) {
    score += 6;
  }
  return {
    score: Math.round(score * 100) / 100,
    matchedTerms
  };
}
function rankCatalogItems(items, query, options) {
  const list = Array.isArray(items) ? items : [];
  const getFields = options?.getFields;
  const extraScore = typeof options?.extraScore === "function" ? options.extraScore : null;
  const tieBreaker = typeof options?.tieBreaker === "function" ? options.tieBreaker : null;
  const minScore = Number.isFinite(options?.minScore) ? options.minScore : 1;
  const rawTrimmed = typeof query === "string" ? query.trim() : String(query ?? "").trim();
  if (!rawTrimmed) {
    const out = list.map((item) => ({ item, score: 0, matchedTerms: [] }));
    if (tieBreaker) out.sort((a, b) => tieBreaker(a.item, b.item));
    return out;
  }
  const parsed = tokenizeBilingualQuery(rawTrimmed);
  if (!parsed.normalized) {
    return [];
  }
  const scored = [];
  for (let idx = 0; idx < list.length; idx += 1) {
    const item = list[idx];
    const fields = typeof getFields === "function" ? getFields(item) : [];
    const base = scoreCatalogItem(fields, parsed);
    const bonus = extraScore ? Number(extraScore(item, parsed)) || 0 : 0;
    const totalScore = Math.round((base.score + bonus) * 100) / 100;
    if (totalScore >= minScore) {
      scored.push({ item, score: totalScore, matchedTerms: base.matchedTerms, idx });
    }
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (tieBreaker) {
      const tb = tieBreaker(a.item, b.item);
      if (tb !== 0) return tb;
    }
    return a.idx - b.idx;
  });
  return scored.map(({ item, score, matchedTerms }) => ({ item, score, matchedTerms }));
}
function buildFacetCounts(items, extractors) {
  const list = Array.isArray(items) ? items : [];
  const result = {};
  for (const [key, extractor] of Object.entries(extractors || {})) {
    if (typeof extractor !== "function") continue;
    const counts = /* @__PURE__ */ new Map();
    for (const item of list) {
      const extracted = extractor(item);
      const values = Array.isArray(extracted) ? extracted : [extracted];
      const seenPerItem = /* @__PURE__ */ new Set();
      for (const rawVal of values) {
        const val = typeof rawVal === "string" ? rawVal.trim() : "";
        if (!val || seenPerItem.has(val)) continue;
        seenPerItem.add(val);
        counts.set(val, (counts.get(val) || 0) + 1);
      }
    }
    result[key] = [...counts.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  }
  return result;
}

// src/media-thumbnail.js
import { execFile } from "node:child_process";
import { createHash as createHash2, randomBytes } from "node:crypto";
import { mkdir as mkdir2, readdir as readdir2, rename, rm as rm2, stat as stat3, utimes } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname as dirname2, join as join6, resolve as resolve2 } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
var execFileAsync = promisify(execFile);
var THUMB_WIDTH_BUCKETS = Object.freeze([160, 256, 384, 512, 768]);
var THUMB_MIN_SOURCE_BYTES = 40 * 1024;
var THUMB_MAX_REQUEST_WIDTH = 4096;
var THUMB_MAX_INPUT_PIXELS = 64 * 1024 * 1024;
var THUMB_WEBP_QUALITY = 78;
var THUMB_JPEG_QUALITY = "78";
var SIPS_TIMEOUT_MS = 1e4;
var TOUCH_INTERVAL_MS = 60 * 60 * 1e3;
var PRUNE_MIN_INTERVAL_MS = 30 * 1e3;
var PRUNE_EVERY_WRITES = 32;
var TMP_ORPHAN_MAX_AGE_MS = 10 * 60 * 1e3;
var CACHE_KEY_VERSION = "v1";
var THUMBNAILABLE_IMAGE_MIMES = /* @__PURE__ */ new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
  "image/tiff",
  "image/bmp",
  "image/heic",
  "image/heif"
]);
var CACHE_FILE_EXT_RE = /\.(webp|jpg)$/i;
function moduleDirOf() {
  try {
    return dirname2(fileURLToPath(import.meta.url));
  } catch {
    return process.cwd();
  }
}
function parseThumbWidth(raw) {
  if (raw === null || raw === void 0) return null;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return null;
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > THUMB_MAX_REQUEST_WIDTH) return null;
  const clamped = Math.min(768, Math.max(160, parsed));
  for (const bucket of THUMB_WIDTH_BUCKETS) {
    if (bucket >= clamped) return bucket;
  }
  return 768;
}
function isThumbnailableImageMime(mime) {
  if (typeof mime !== "string" || mime.trim() === "") return false;
  const base = mime.split(";")[0].trim().toLowerCase();
  return THUMBNAILABLE_IMAGE_MIMES.has(base);
}
function buildSharpPackageName() {
  return ["sh", "arp"].join("");
}
var sharpLookupDone = false;
var cachedSharp = null;
function defaultLoadSharp() {
  if (sharpLookupDone) return cachedSharp;
  sharpLookupDone = true;
  const pkgName = buildSharpPackageName();
  const moduleDir = moduleDirOf();
  const candidates = [
    process.cwd(),
    moduleDir,
    resolve2(moduleDir, ".."),
    resolve2(moduleDir, "..", ".."),
    resolve2(moduleDir, "..", "omnimux"),
    resolve2(moduleDir, "..", "..", "omnimux")
  ];
  const resourcesPath = typeof process.resourcesPath === "string" ? process.resourcesPath : "";
  if (resourcesPath) {
    candidates.push(
      resourcesPath,
      join6(resourcesPath, "app.asar"),
      join6(resourcesPath, "app.asar.unpacked")
    );
  }
  const req = createRequire(import.meta.url);
  for (const root of candidates) {
    try {
      const resolved = req.resolve(pkgName, { paths: [root] });
      const mod = req(resolved);
      const fn = mod && typeof mod === "object" && "default" in mod ? mod.default : mod;
      if (typeof fn === "function") {
        cachedSharp = fn;
        return cachedSharp;
      }
    } catch {
    }
  }
  return null;
}
async function defaultRunSips({ sourcePath, outputPath, width }) {
  if (process.platform !== "darwin") return false;
  await execFileAsync(
    "/usr/bin/sips",
    ["-Z", String(width), "-s", "format", "jpeg", "-s", "formatOptions", THUMB_JPEG_QUALITY, sourcePath, "--out", outputPath],
    { timeout: SIPS_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 }
  );
  const info = await stat3(outputPath);
  return info.isFile() && info.size > 0;
}
function makeCacheKey(sourcePath, size, mtimeMs, width) {
  const safeSize = Number.isFinite(size) ? Math.floor(Number(size)) : 0;
  const safeMtime = Number.isFinite(mtimeMs) ? Math.floor(Number(mtimeMs)) : 0;
  return createHash2("sha256").update(`${sourcePath}\0${safeSize}\0${safeMtime}\0w${width}\0${CACHE_KEY_VERSION}`).digest("hex").slice(0, 32);
}
function errMessage(err) {
  return err instanceof Error ? err.message : String(err);
}
function createMediaThumbnailCache(opts = {}) {
  const cacheDir = typeof opts.cacheDir === "string" && opts.cacheDir.trim() !== "" ? opts.cacheDir.trim() : "";
  const maxEntries = Number.isFinite(opts.maxEntries) && opts.maxEntries > 0 ? Math.floor(opts.maxEntries) : 512;
  const maxBytes = Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 ? Math.floor(opts.maxBytes) : 128 * 1024 * 1024;
  const maxConcurrency = Number.isFinite(opts.maxConcurrency) && opts.maxConcurrency > 0 ? Math.floor(opts.maxConcurrency) : 4;
  const minSourceBytes = Number.isFinite(opts.minSourceBytes) && opts.minSourceBytes >= 0 ? Math.floor(opts.minSourceBytes) : THUMB_MIN_SOURCE_BYTES;
  const resolveSharp = typeof opts.loadSharp === "function" ? opts.loadSharp : defaultLoadSharp;
  const runSips = typeof opts.runSips === "function" ? opts.runSips : defaultRunSips;
  const warn = typeof opts.onWarn === "function" ? opts.onWarn : (message, err) => {
    console.warn("[media-thumbnail]", message, errMessage(err));
  };
  const inFlight = /* @__PURE__ */ new Map();
  const queue = [];
  let activeCount = 0;
  let cacheDirReady = false;
  let writesSincePrune = 0;
  let lastPruneAt = 0;
  let pruneInFlight = null;
  async function ensureCacheDir() {
    if (cacheDirReady) return;
    await mkdir2(cacheDir, { recursive: true, mode: 448 });
    cacheDirReady = true;
  }
  function drainQueue() {
    while (activeCount < maxConcurrency && queue.length > 0) {
      const task = queue.shift();
      if (!task) continue;
      task.cleanup?.();
      activeCount += 1;
      task.run();
    }
  }
  function runWithSlot(fn, flight) {
    return new Promise((resolveTask) => {
      const finish = () => {
        activeCount = Math.max(0, activeCount - 1);
        drainQueue();
      };
      const start = () => {
        flight.started = true;
        flight.cancelQueued = null;
        Promise.resolve().then(fn).then(resolveTask, (err) => {
          warn("thumbnail worker failed:", err);
          resolveTask(null);
        }).finally(finish);
      };
      if (activeCount < maxConcurrency) {
        activeCount += 1;
        start();
        return;
      }
      const entry = {
        run: start,
        abort: () => {
          const idx = queue.indexOf(entry);
          if (idx >= 0) queue.splice(idx, 1);
          flight.cancelQueued = null;
          resolveTask(null);
        },
        cleanup: void 0
      };
      flight.cancelQueued = () => entry.abort();
      queue.push(entry);
    });
  }
  function waitForCaller(flight, signal) {
    return new Promise((resolveCaller) => {
      const caller = { aborted: false };
      flight.callers.add(caller);
      let settled = false;
      const settle = (value) => {
        if (settled) return;
        settled = true;
        flight.callers.delete(caller);
        if (signal && typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", onAbort);
        }
        resolveCaller(value);
      };
      const onAbort = () => {
        caller.aborted = true;
        settle(null);
        if (!flight.started && flight.callers.size === 0 && typeof flight.cancelQueued === "function") {
          flight.cancelQueued();
        }
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      flight.promise.then(
        (result) => settle(result),
        (err) => {
          warn("thumbnail caller wait failed:", err);
          settle(null);
        }
      );
    });
  }
  async function pruneCacheUnlocked() {
    let names;
    try {
      names = await readdir2(cacheDir);
    } catch (err) {
      if (err?.code !== "ENOENT") warn("cache prune readdir failed:", err);
      return;
    }
    const entries = [];
    let totalBytes = 0;
    for (const name of names) {
      const fullPath = join6(cacheDir, name);
      if (name.startsWith(".tmp-")) {
        try {
          const info = await stat3(fullPath);
          if (info.isFile() && Date.now() - (Number(info.mtimeMs) || 0) > TMP_ORPHAN_MAX_AGE_MS) {
            await rm2(fullPath, { force: true }).catch((err) => {
              if (err?.code !== "ENOENT") warn("cache orphan tmp rm failed:", err);
            });
          }
        } catch (err) {
          if (err?.code !== "ENOENT") warn("cache orphan tmp stat failed:", err);
        }
        continue;
      }
      if (!CACHE_FILE_EXT_RE.test(name)) continue;
      try {
        const info = await stat3(fullPath);
        if (!info.isFile()) continue;
        entries.push({ path: fullPath, size: Number(info.size) || 0, mtimeMs: Number(info.mtimeMs) || 0 });
        totalBytes += Number(info.size) || 0;
      } catch (err) {
        if (err?.code !== "ENOENT") warn("cache prune stat failed:", err);
      }
    }
    if (entries.length <= maxEntries && totalBytes <= maxBytes) return;
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let remainingCount = entries.length;
    for (const entry of entries) {
      if (remainingCount <= maxEntries && totalBytes <= maxBytes) break;
      await rm2(entry.path, { force: true }).catch((err) => {
        warn("cache prune rm failed:", err);
      });
      remainingCount -= 1;
      totalBytes -= entry.size;
    }
  }
  function maybeSchedulePrune() {
    writesSincePrune += 1;
    const now = Date.now();
    if (pruneInFlight) return;
    if (writesSincePrune < PRUNE_EVERY_WRITES && now - lastPruneAt < PRUNE_MIN_INTERVAL_MS) return;
    writesSincePrune = 0;
    lastPruneAt = now;
    pruneInFlight = pruneCacheUnlocked().finally(() => {
      pruneInFlight = null;
    });
  }
  async function touchIfStale(filePath, mtimeMs) {
    if (Date.now() - mtimeMs <= TOUCH_INTERVAL_MS) return;
    const now = /* @__PURE__ */ new Date();
    await utimes(filePath, now, now).catch((err) => {
      if (err?.code !== "ENOENT") warn("cache touch failed:", err);
    });
  }
  async function probeCached(key) {
    const candidates = [
      { path: join6(cacheDir, `${key}.webp`), mime: "image/webp" },
      { path: join6(cacheDir, `${key}.jpg`), mime: "image/jpeg" }
    ];
    for (const candidate of candidates) {
      try {
        const info = await stat3(candidate.path);
        if (info.isFile() && info.size > 0) {
          const mtimeMs = Number(info.mtimeMs) || 0;
          void touchIfStale(candidate.path, mtimeMs);
          return {
            absolutePath: candidate.path,
            mime: candidate.mime,
            size: Number(info.size) || 0,
            mtimeMs,
            etag: `"${key}"`,
            cached: true
          };
        }
      } catch (err) {
        if (err?.code !== "ENOENT") warn("cache probe failed:", err);
      }
    }
    return null;
  }
  async function encodeThumbnail({ sourcePath, sourceSize, width, key }) {
    await ensureCacheDir();
    const nonce = `${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}`;
    const sharpFn = await Promise.resolve(resolveSharp());
    if (typeof sharpFn === "function") {
      const tmpPath2 = join6(cacheDir, `.tmp-${nonce}.webp`);
      const destPath2 = join6(cacheDir, `${key}.webp`);
      try {
        await sharpFn(sourcePath, { limitInputPixels: THUMB_MAX_INPUT_PIXELS, failOn: "none" }).rotate().resize({ width, height: width, fit: "inside", withoutEnlargement: true }).webp({ quality: THUMB_WEBP_QUALITY, effort: 2 }).toFile(tmpPath2);
        const outInfo = await stat3(tmpPath2);
        const outSize = Number(outInfo.size) || 0;
        if (!outInfo.isFile() || outSize === 0 || Number.isFinite(sourceSize) && sourceSize > 0 && outSize >= sourceSize) {
          await rm2(tmpPath2, { force: true }).catch((cleanupErr) => {
            if (cleanupErr?.code !== "ENOENT") warn("tmp cleanup failed:", cleanupErr);
          });
          return null;
        }
        await rename(tmpPath2, destPath2);
        maybeSchedulePrune();
        return {
          absolutePath: destPath2,
          mime: "image/webp",
          size: outSize,
          mtimeMs: Number(outInfo.mtimeMs) || Date.now(),
          etag: `"${key}"`,
          cached: false
        };
      } catch (err) {
        await rm2(tmpPath2, { force: true }).catch((cleanupErr) => {
          if (cleanupErr?.code !== "ENOENT") warn("tmp cleanup failed:", cleanupErr);
        });
        warn("sharp encode failed:", err);
        return null;
      }
    }
    if (process.platform !== "darwin" && opts.runSips === void 0) return null;
    const tmpPath = join6(cacheDir, `.tmp-${nonce}.jpg`);
    const destPath = join6(cacheDir, `${key}.jpg`);
    try {
      const ok = await runSips({ sourcePath, outputPath: tmpPath, width });
      if (!ok) {
        await rm2(tmpPath, { force: true }).catch((cleanupErr) => {
          if (cleanupErr?.code !== "ENOENT") warn("tmp cleanup failed:", cleanupErr);
        });
        return null;
      }
      const outInfo = await stat3(tmpPath);
      const outSize = Number(outInfo.size) || 0;
      if (!outInfo.isFile() || outSize === 0 || Number.isFinite(sourceSize) && sourceSize > 0 && outSize >= sourceSize) {
        await rm2(tmpPath, { force: true }).catch((cleanupErr) => {
          if (cleanupErr?.code !== "ENOENT") warn("tmp cleanup failed:", cleanupErr);
        });
        return null;
      }
      await rename(tmpPath, destPath);
      maybeSchedulePrune();
      return {
        absolutePath: destPath,
        mime: "image/jpeg",
        size: outSize,
        mtimeMs: Number(outInfo.mtimeMs) || Date.now(),
        etag: `"${key}"`,
        cached: false
      };
    } catch (err) {
      await rm2(tmpPath, { force: true }).catch((cleanupErr) => {
        if (cleanupErr?.code !== "ENOENT") warn("tmp cleanup failed:", cleanupErr);
      });
      warn("sips encode failed:", err);
      return null;
    }
  }
  async function getThumbnail(req) {
    if (!cacheDir || !req || typeof req.sourcePath !== "string" || req.sourcePath === "") return null;
    if (!isThumbnailableImageMime(req.mime)) return null;
    const width = Number(req.width);
    if (!Number.isFinite(width) || width <= 0) return null;
    const sourceSize = Number.isFinite(req.size) ? Number(req.size) : NaN;
    if (Number.isFinite(sourceSize) && sourceSize <= minSourceBytes) return null;
    if (req.signal?.aborted) return null;
    const key = makeCacheKey(req.sourcePath, sourceSize, req.mtimeMs, width);
    const cached = await probeCached(key);
    if (cached) return cached;
    if (req.signal?.aborted) return null;
    const existing = inFlight.get(key);
    if (existing) return waitForCaller(existing, req.signal);
    const flight = {
      promise: Promise.resolve(null),
      callers: /* @__PURE__ */ new Set(),
      cancelQueued: null,
      started: false
    };
    const work = runWithSlot(async () => {
      const hitAfterWait = await probeCached(key);
      if (hitAfterWait) return hitAfterWait;
      return encodeThumbnail({ sourcePath: req.sourcePath, sourceSize, width, key });
    }, flight).finally(() => {
      if (inFlight.get(key) === flight) inFlight.delete(key);
    });
    flight.promise = work;
    inFlight.set(key, flight);
    return waitForCaller(flight, req.signal);
  }
  return { getThumbnail };
}
export {
  ALLOWED_MANAGED_MEDIA_MIME_BY_EXT,
  ALLOWED_PUBLIC_PORTS,
  BILINGUAL_SYNONYM_GROUPS,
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
  THUMB_MIN_SOURCE_BYTES,
  THUMB_WIDTH_BUCKETS,
  TIKTOK_SHOP_CDN_SUFFIXES,
  WINDOWS_CHROME_RELATIVE,
  assertLoopbackWsUrl,
  atomicWriteFile,
  atomicWriteFileSync,
  atomicWriteJson,
  atomicWriteJsonSync,
  buildFacetCounts,
  buildHeadlessChromeArgs,
  buildPreviewEtag,
  candidateChromePaths,
  createDomainGatedPromptText,
  createLoopbackCdpClient,
  createManagedMediaDirProvider,
  createMediaThumbnailCache,
  createPinnedLookup,
  expandIpv6Words,
  extractTikTokShopProductId,
  extractTikTokShopRegion,
  getBilingualFallbackQuery,
  hostRequestRejection,
  isAllowedConnectPort,
  isAllowedPublicPort,
  isAlternativeNumericIpv4,
  isBlockedIp,
  isBlockedIpv4,
  isBlockedIpv4Bytes,
  isBlockedIpv6,
  isLosslessJson,
  isPreviewNotModified,
  isPrivateHostname,
  isReviewedSocialMediaCdnHost,
  isSyntheticProxyIpv4,
  isThumbnailableImageMime,
  isTikTokShopCdnHost,
  isTikTokShopProductUrl,
  loadBundledSkills,
  locateChromeBrowser,
  locateChromeBrowserAsync,
  normalizeHostname,
  normalizeSearchText,
  objectParams,
  parseByteRange,
  parseDevToolsActivePort,
  parseFrontmatterBoolean,
  parseInvocationPolicy,
  parseNumericIpv4,
  parseSkillFrontmatter,
  parseThumbWidth,
  rankCatalogItems,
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
  scoreCatalogItem,
  sendJson,
  sniffManagedMediaMime,
  tokenizeBilingualQuery,
  waitForDevToolsActivePort
};
