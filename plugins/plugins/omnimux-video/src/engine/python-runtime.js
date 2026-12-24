import { VideoError } from '../errors.js'
import { runControlled, truncateTail } from './ffmpeg.js'

/**
 * Shared auto-discovery order when no interpreter is configured explicitly.
 * Newest first; explicit config always wins and never falls through to these.
 */
export const PYTHON_CANDIDATES = [
  'python3.16',
  'python3.15',
  'python3.14',
  'python3.13',
  'python3.12',
  'python3.11',
  'python3.10',
  'python3',
]

export const UV_BIN_ENV_KEYS = ['OMNIMUX_UV_PATH', 'UV_PATH']
export const UV_DEFAULT_PYTHON_VERSION = '3.11'

const uvCache = { checked: false, bin: null }

/** Test/verification helper: forget the probed uv binary. */
export function clearUvCache() {
  uvCache.checked = false
  uvCache.bin = null
}

/** Explicit uv path env wins, otherwise rely on PATH lookup. */
export function resolveUvCandidates() {
  const candidates = []
  for (const key of UV_BIN_ENV_KEYS) {
    const value = String(process.env[key] || '').trim()
    if (value && !candidates.includes(value)) candidates.push(value)
  }
  if (!candidates.includes('uv')) candidates.push('uv')
  return candidates
}

/**
 * Probe for a usable uv binary. Returns null when neither the configured env
 * path nor PATH has a working uv (caller then reports the Python error).
 */
export async function probeUv({ signal, procs, runProbe } = {}) {
  if (uvCache.checked && uvCache.bin) return uvCache.bin
  for (const bin of resolveUvCandidates()) {
    try {
      if (typeof runProbe === 'function') {
        await runProbe(bin, ['--version'])
      } else {
        await runControlled({
          cmd: bin,
          args: ['--version'],
          timeoutMs: 15_000,
          signal,
          procs,
          failCode: 'uv-missing',
          cancelCode: 'video-canceled',
          timeoutCode: 'video-timeout',
        })
      }
      uvCache.checked = true
      uvCache.bin = bin
      return bin
    } catch (error) {
      if ((error instanceof VideoError && error.code === 'video-canceled') || signal?.aborted === true) throw error
    }
  }
  uvCache.checked = false
  uvCache.bin = null
  return null
}

/** `import a; import b` probe so missing deps fail before any model work starts. */
export function buildPythonImportCheckCode(modules = []) {
  return modules.map((name) => `import ${name}`).join('; ')
}

/** Extract `No module named 'x'` names from a Python traceback tail. */
export function extractMissingModules(stderrTail) {
  const names = []
  const re = /No module named '([^']+)'/g
  const text = String(stderrTail || '')
  let match
  while ((match = re.exec(text)) !== null) {
    if (match[1] && !names.includes(match[1])) names.push(match[1])
  }
  return names
}

/** Build `uv run --no-project --python <ver> --with <pkg>... python <script> <args...>`. */
export function buildUvRunArgs({
  pythonVersion = UV_DEFAULT_PYTHON_VERSION,
  packages = [],
  scriptPath,
  engineArgs = [],
}) {
  const withArgs = []
  for (const pkg of packages) withArgs.push('--with', pkg)
  return [
    'run',
    '--no-project',
    '--python',
    String(pythonVersion),
    ...withArgs,
    'python',
    String(scriptPath),
    ...engineArgs,
  ]
}

/**
 * Create an isolated Python + uv runtime resolver for an optional local engine.
 * Preserves explicit-config-never-falls-back and cancel-stops-probing semantics.
 *
 * @param {{
 *   label: string,
 *   modules: string[],
 *   errorCode: string,
 *   installHint: string,
 *   explicitHint?: string,
 *   candidates?: string[],
 * }} opts
 */
export function createPythonRuntimeResolver({
  label,
  modules,
  errorCode,
  installHint,
  explicitHint = 'Fix or clear Config.video.pythonPath / OMNIMUX_VIDEO_PYTHON_PATH so the plugin can use a discovered interpreter or the uv fallback.',
  candidates = PYTHON_CANDIDATES,
}) {
  const cache = new Map()
  const moduleList = modules.slice()
  const candidateList = candidates.slice()

  const clearCache = () => {
    cache.clear()
  }

  const resolveCandidates = (configured = '') => {
    const explicit = String(configured || '').trim()
    return explicit ? [explicit] : candidateList.slice()
  }

  const probeOne = async ({ pythonBin, signal, procs, runProbe }) => {
    const probe =
      runProbe ??
      ((bin, args) =>
        runControlled({
          cmd: bin,
          args,
          timeoutMs: 20_000,
          signal,
          procs,
          failCode: errorCode,
          cancelCode: 'video-canceled',
          timeoutCode: 'video-timeout',
        }))
    try {
      await probe(pythonBin, ['-c', buildPythonImportCheckCode(moduleList)])
      return
    } catch (error) {
      if (
        (error instanceof VideoError && (error.code === 'video-canceled' || error.code === 'video-timeout'))
        || signal?.aborted === true
      ) {
        throw error
      }
      const detail = truncateTail(String(error?.stderrTail || error?.message || error), 600)
      const missing = extractMissingModules(detail)
      if (missing.length > 0) {
        throw new VideoError(
          errorCode,
          `${label} requires Python packages that '${pythonBin}' cannot import: ${missing.join(', ')}. ${installHint}`,
          { hint: installHint, stderrTail: detail },
        )
      }
      const unusable = /ENOENT|not found|failed to run/i.test(detail)
      throw new VideoError(
        errorCode,
        unusable
          ? `${label} cannot start Python interpreter '${pythonBin}'. Set Config.video.pythonPath / OMNIMUX_VIDEO_PYTHON_PATH to a usable python3. ${installHint}`
          : `${label} Python runtime check failed for '${pythonBin}'. ${installHint}`,
        { hint: installHint, stderrTail: detail },
      )
    }
  }

  const ensurePython = async ({ pythonBin, signal, procs, runProbe }) => {
    await probeOne({
      pythonBin,
      signal,
      procs,
      runProbe: runProbe ? (_bin, args) => runProbe(args) : undefined,
    })
  }

  const selectPython = async ({
    configured = '',
    signal,
    procs,
    runProbe,
    useCache = true,
  } = {}) => {
    const explicit = String(configured || '').trim()
    const cacheKey = explicit || '__auto__'
    if (useCache) {
      const cached = cache.get(cacheKey)
      if (cached) return cached
    }

    const list = resolveCandidates(explicit)
    const failures = []
    for (const pythonBin of list) {
      try {
        await probeOne({ pythonBin, signal, procs, runProbe })
        if (useCache) cache.set(cacheKey, pythonBin)
        return pythonBin
      } catch (error) {
        const canceled =
          (error instanceof VideoError && error.code === 'video-canceled') || signal?.aborted === true
        if (canceled) throw error
        failures.push({
          pythonBin,
          detail: truncateTail(String(error?.stderrTail || error?.message || error), 300),
        })
      }
    }

    const tried = list.join(' / ')
    const hint = explicit ? explicitHint : installHint
    const reason = explicit
      ? `${label} configured python '${explicit}' cannot run the engine (${moduleList.join(', ')})`
      : `${label} found no Python interpreter with ${moduleList.join(', ')}; tried: ${tried}`
    throw new VideoError(errorCode, `${reason}. ${hint}`, {
      hint,
      tried: list,
      stderrTail: failures[0]?.detail || '',
    })
  }

  const resolveRuntime = async ({
    configured = '',
    signal,
    procs,
    runProbe,
    runUvProbe,
    useUv = true,
  } = {}) => {
    const explicit = String(configured || '').trim()
    if (explicit) {
      const bin = await selectPython({ configured: explicit, signal, procs, runProbe })
      return { kind: 'python', bin }
    }

    let pythonError = null
    try {
      const bin = await selectPython({ configured: '', signal, procs, runProbe })
      return { kind: 'python', bin }
    } catch (error) {
      if (
        (error instanceof VideoError && (error.code === 'video-canceled' || error.code === 'video-timeout'))
        || signal?.aborted === true
      ) {
        throw error
      }
      pythonError = error
    }

    if (useUv) {
      const uv = await probeUv({ signal, procs, runProbe: runUvProbe })
      if (uv) return { kind: 'uv', bin: uv }
    }
    throw pythonError
  }

  return {
    clearCache,
    resolveCandidates,
    ensurePython,
    selectPython,
    resolveRuntime,
  }
}
