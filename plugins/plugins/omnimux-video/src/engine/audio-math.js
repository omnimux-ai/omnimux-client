/**
 * Pure-JS audio forensics math (zero Python / zero external dependencies).
 * Implements radix-2 FFT, Hann STFT, median-filter HPSS, voice/singing/chorus cues,
 * steady-tone suppression, BPM/beat autocorrelation, Krumhansl key matching,
 * section novelty, 24-band per-clip noise-floor resets, off-beat SFX candidates,
 * and probabilistic sound source estimation.
 */

const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

function round3(v) {
  const r = Math.round((Number.isFinite(v) ? v : 0) * 1000) / 1000
  return Object.is(r, -0) ? 0 : r
}

function round1(v) {
  const r = Math.round((Number.isFinite(v) ? v : 0) * 10) / 10
  return Object.is(r, -0) ? 0 : r
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

function median(values) {
  if (!values.length) return 0
  const s = Float64Array.from(values).sort()
  const mid = s.length >> 1
  return s.length % 2 === 1 ? s[mid] : 0.5 * (s[mid - 1] + s[mid])
}

function percentile(values, p) {
  if (!values.length) return 0
  const s = Float64Array.from(values).sort()
  const idx = clamp((p / 100) * (s.length - 1), 0, s.length - 1)
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (idx - lo)
}

function rmsDbFromLinear(rms) {
  return 20 * Math.log10(Math.max(1e-9, rms))
}

function nextPow2(n) {
  let p = 1
  while (p < n) p <<= 1
  return p
}

/**
 * In-place iterative Cooley-Tukey radix-2 complex FFT.
 * @param {Float32Array | Float64Array} real
 * @param {Float32Array | Float64Array} imag
 */
export function radix2Fft(real, imag) {
  const n = real.length
  if (n <= 1) return
  if ((n & (n - 1)) !== 0) {
    throw new Error(`radix2Fft requires power-of-2 length, got ${n}`)
  }

  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const tr = real[i]; real[i] = real[j]; real[j] = tr
      const ti = imag[i]; imag[i] = imag[j]; imag[j] = ti
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1
    const angle = (-2 * Math.PI) / len
    const wStepR = Math.cos(angle)
    const wStepI = Math.sin(angle)
    for (let i = 0; i < n; i += len) {
      let wr = 1
      let wi = 0
      for (let j = 0; j < half; j += 1) {
        const uR = real[i + j]
        const uI = imag[i + j]
        const vR = real[i + j + half] * wr - imag[i + j + half] * wi
        const vI = real[i + j + half] * wi + imag[i + j + half] * wr
        real[i + j] = uR + vR
        imag[i + j] = uI + vI
        real[i + j + half] = uR - vR
        imag[i + j + half] = uI - vI
        const nextWr = wr * wStepR - wi * wStepI
        wi = wr * wStepI + wi * wStepR
        wr = nextWr
      }
    }
  }
}

/**
 * Compute periodic Hann-windowed STFT magnitude frames.
 * @param {Float32Array} samples
 * @param {{ nFft?: number, hop?: number }} [opts]
 */
export function computeStftMagnitude(samples, opts = {}) {
  const nFft = nextPow2(Math.max(64, opts.nFft ?? 2048))
  const hop = Math.max(16, Math.round(opts.hop ?? nFft / 4))
  const bins = (nFft >> 1) + 1
  const win = new Float32Array(nFft)
  for (let i = 0; i < nFft; i += 1) {
    win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / nFft)
  }

  const re = new Float64Array(nFft)
  const im = new Float64Array(nFft)
  /** @type {Float32Array[]} */
  const frames = []
  if (samples.length < nFft) {
    re.fill(0); im.fill(0)
    for (let i = 0; i < samples.length; i += 1) re[i] = samples[i] * win[i]
    radix2Fft(re, im)
    const mag = new Float32Array(bins)
    for (let k = 0; k < bins; k += 1) mag[k] = Math.hypot(re[k], im[k])
    frames.push(mag)
    return { frames, nFft, hop, bins }
  }

  for (let start = 0; start + nFft <= samples.length; start += hop) {
    for (let i = 0; i < nFft; i += 1) {
      re[i] = samples[start + i] * win[i]
      im[i] = 0
    }
    radix2Fft(re, im)
    const mag = new Float32Array(bins)
    for (let k = 0; k < bins; k += 1) mag[k] = Math.hypot(re[k], im[k])
    frames.push(mag)
  }
  return { frames, nFft, hop, bins }
}

/**
 * Median-filter Harmonic-Percussive Source Separation with Wiener soft masking.
 * @param {Float32Array[]} magFrames
 * @param {{ harmonicSize?: number, percussiveSize?: number }} [opts]
 */
export function hpss(magFrames, opts = {}) {
  const T = magFrames.length
  if (T === 0) return { harmonic: [], percussive: [] }
  const F = magFrames[0].length
  const hHalf = Math.max(1, Math.floor((opts.harmonicSize ?? 13) / 2))
  const pHalf = Math.max(1, Math.floor((opts.percussiveSize ?? 13) / 2))
  const hBuf = new Float32Array(hHalf * 2 + 1)
  const pBuf = new Float32Array(pHalf * 2 + 1)

  const harmonic = Array.from({ length: T }, () => new Float32Array(F))
  const percussive = Array.from({ length: T }, () => new Float32Array(F))

  const quickMedian = (arr, len) => {
    const view = arr.subarray(0, len)
    view.sort()
    const m = len >> 1
    return (len & 1) === 1 ? view[m] : 0.5 * (view[m - 1] + view[m])
  }

  for (let t = 0; t < T; t += 1) {
    const t0 = Math.max(0, t - hHalf)
    const t1 = Math.min(T - 1, t + hHalf)
    const hLen = t1 - t0 + 1
    const src = magFrames[t]
    const hRow = harmonic[t]
    const pRow = percussive[t]

    for (let f = 0; f < F; f += 1) {
      let hi = 0
      for (let ti = t0; ti <= t1; ti += 1) hBuf[hi++] = magFrames[ti][f]
      const hMed = quickMedian(hBuf, hLen)

      const f0 = Math.max(0, f - pHalf)
      const f1 = Math.min(F - 1, f + pHalf)
      let pi = 0
      for (let fi = f0; fi <= f1; fi += 1) pBuf[pi++] = src[fi]
      const pMed = quickMedian(pBuf, pi)

      const h2 = hMed * hMed
      const p2 = pMed * pMed
      const denom = h2 + p2 + 1e-12
      const val = src[f]
      hRow[f] = val * (h2 / denom)
      pRow[f] = val * (p2 / denom)
    }
  }
  return { harmonic, percussive }
}

function pearsonCorr(a, b) {
  const n = a.length
  let sa = 0; let sb = 0
  for (let i = 0; i < n; i += 1) { sa += a[i]; sb += b[i] }
  const ma = sa / n
  const mb = sb / n
  let num = 0; let va = 0; let vb = 0
  for (let i = 0; i < n; i += 1) {
    const da = a[i] - ma
    const db = b[i] - mb
    num += da * db
    va += da * da
    vb += db * db
  }
  const den = Math.sqrt(va * vb)
  return den > 1e-12 ? num / den : 0
}

function cosineSim(a, b) {
  let dot = 0; let na = 0; let nb = 0
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  const den = Math.sqrt(na * nb)
  return den > 1e-12 ? dot / den : 0
}

function estimateKey(magFrames, sampleRate, nFft) {
  const chroma = new Float64Array(12)
  const minFreq = 65
  const maxFreq = 2000
  const binHz = sampleRate / nFft
  const fMin = Math.max(1, Math.floor(minFreq / binHz))
  const fMax = Math.min(magFrames[0]?.length - 1 || 1, Math.ceil(maxFreq / binHz))

  for (const frame of magFrames) {
    for (let k = fMin; k <= fMax; k += 1) {
      const hz = k * binHz
      const midi = 69 + 12 * Math.log2(hz / 440)
      const pc = ((Math.round(midi) % 12) + 12) % 12
      chroma[pc] += frame[k] * frame[k]
    }
  }
  const total = chroma.reduce((s, v) => s + v, 0)
  if (total <= 1e-9) return { tonic: null, mode: null, label: null, correlation: 0 }

  let best = { tonic: 'C', mode: 'major', correlation: -2 }
  for (let shift = 0; shift < 12; shift += 1) {
    const rotated = Array.from({ length: 12 }, (_, i) => chroma[(i + shift) % 12])
    const maj = pearsonCorr(rotated, MAJOR_PROFILE)
    if (maj > best.correlation) best = { tonic: KEY_NAMES[shift], mode: 'major', correlation: maj }
    const min = pearsonCorr(rotated, MINOR_PROFILE)
    if (min > best.correlation) best = { tonic: KEY_NAMES[shift], mode: 'minor', correlation: min }
  }
  return {
    tonic: best.tonic,
    mode: best.mode,
    label: `${best.tonic} ${best.mode}`,
    correlation: round3(best.correlation),
  }
}

function estimateFramePitch(samples, start, len, sampleRate) {
  const minLag = Math.max(2, Math.floor(sampleRate / 420))
  const maxLag = Math.min(len >> 1, Math.ceil(sampleRate / 75))
  if (maxLag <= minLag) return 0

  let energy = 0
  for (let i = 0; i < len; i += 1) {
    const v = samples[start + i] || 0
    energy += v * v
  }
  if (energy < 1e-4) return 0

  let bestLag = 0
  let bestCorr = 0
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let num = 0
    let e0 = 0
    let e1 = 0
    const limit = len - lag
    for (let i = 0; i < limit; i += 1) {
      const a = samples[start + i]
      const b = samples[start + i + lag]
      num += a * b
      e0 += a * a
      e1 += b * b
    }
    const norm = Math.sqrt(e0 * e1)
    if (norm < 1e-8) continue
    const r = num / norm
    if (r > bestCorr) { bestCorr = r; bestLag = lag }
  }
  return bestCorr >= 0.45 && bestLag > 0 ? sampleRate / bestLag : 0
}

function buildVoiceSegments(flags, frameDt) {
  const raw = []
  let inSeg = false
  let s = 0
  for (let i = 0; i < flags.length; i += 1) {
    if (flags[i] && !inSeg) {
      inSeg = true
      s = i
    } else if (!flags[i] && inSeg) {
      inSeg = false
      raw.push({ start: round3(s * frameDt), end: round3(i * frameDt) })
    }
  }
  if (inSeg) {
    raw.push({ start: round3(s * frameDt), end: round3(flags.length * frameDt) })
  }
  // Merge intra-utterance syllable/consonant dips (<= 0.25s) before filtering short blips.
  const merged = []
  for (const seg of raw) {
    const last = merged[merged.length - 1]
    if (last && seg.start - last.end <= 0.25) last.end = seg.end
    else merged.push({ ...seg })
  }
  return merged.filter((seg) => seg.end - seg.start >= 0.25)
}

function buildChromaPerFrame(magFrames, sampleRate, nFft) {
  const binHz = sampleRate / nFft
  const bins = magFrames[0]?.length || 1
  const fMin = Math.max(1, Math.floor(80 / binHz))
  const fMax = Math.min(bins - 1, Math.ceil(2400 / binHz))
  return magFrames.map((frame) => {
    const c = new Float32Array(12)
    let sum = 0
    for (let k = fMin; k <= fMax; k += 1) {
      const midi = 69 + 12 * Math.log2((k * binHz) / 440)
      const pc = ((Math.round(midi) % 12) + 12) % 12
      const e = frame[k] * frame[k]
      c[pc] += e
      sum += e
    }
    if (sum > 0) for (let i = 0; i < 12; i += 1) c[i] /= sum
    return c
  })
}

function detectBeatGrid(onset, frameDt) {
  const T = onset.length
  if (T < 16) return { bpm: null, halfTimeBpm: null, doubleTimeBpm: null, beatStrength: 0, beats: [] }
  const mean = onset.reduce((s, v) => s + v, 0) / T
  const centered = Float64Array.from(onset, (v) => v - mean)
  let energy0 = 0
  for (let i = 0; i < T; i += 1) energy0 += centered[i] * centered[i]
  if (energy0 < 1e-6) return { bpm: null, halfTimeBpm: null, doubleTimeBpm: null, beatStrength: 0, beats: [] }

  const minLag = Math.max(2, Math.round((60 / 190) / frameDt))
  const maxLag = Math.min(T >> 1, Math.round((60 / 55) / frameDt))
  if (maxLag <= minLag) return { bpm: null, halfTimeBpm: null, doubleTimeBpm: null, beatStrength: 0, beats: [] }

  let bestLag = minLag
  let bestAc = 0
  const acMap = new Map()
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let sum = 0
    for (let i = 0; i + lag < T; i += 1) sum += centered[i] * centered[i + lag]
    const norm = sum / energy0
    acMap.set(lag, norm)
    if (norm > bestAc) { bestAc = norm; bestLag = lag }
  }
  if (bestAc < 0.18) {
    return { bpm: null, halfTimeBpm: null, doubleTimeBpm: null, beatStrength: round3(Math.max(0, bestAc)), beats: [] }
  }

  let bpm = 60 / (bestLag * frameDt)
  // Normalize extreme lags into musically plausible [70, 170] while reporting candidates
  if (bpm < 70 && bpm * 2 <= 180) bpm *= 2
  else if (bpm > 170 && bpm / 2 >= 60) bpm /= 2
  const periodFrames = Math.max(2, (60 / bpm) / frameDt)

  // Find best phase offset for the periodic beat grid
  let bestPhase = 0
  let bestPhaseScore = -1
  const pInt = Math.max(1, Math.round(periodFrames))
  for (let phase = 0; phase < Math.min(T, pInt); phase += 1) {
    let score = 0
    let cnt = 0
    for (let pos = phase; pos < T; pos += periodFrames) {
      const idx = Math.round(pos)
      if (idx >= 0 && idx < T) { score += onset[idx]; cnt += 1 }
    }
    const avg = cnt > 0 ? score / cnt : 0
    if (avg > bestPhaseScore) { bestPhaseScore = avg; bestPhase = phase }
  }

  const beats = []
  const searchW = Math.max(1, Math.round(0.05 / frameDt))
  for (let pos = bestPhase; pos < T; pos += periodFrames) {
    const c = Math.round(pos)
    let peakIdx = c
    let peakVal = -1
    for (let j = Math.max(0, c - searchW); j <= Math.min(T - 1, c + searchW); j += 1) {
      if (onset[j] > peakVal) { peakVal = onset[j]; peakIdx = j }
    }
    const bt = round3(peakIdx * frameDt)
    if (beats.length === 0 || bt - beats[beats.length - 1] >= (60 / bpm) * 0.55) {
      beats.push(bt)
    }
  }

  return {
    bpm: round1(bpm),
    halfTimeBpm: round1(bpm / 2),
    doubleTimeBpm: round1(bpm * 2),
    beatStrength: round3(clamp(bestAc, 0, 1)),
    beats,
  }
}

function computePerClipNoiseFloors(magFrames, sampleRate, nFft, frameDt, duration, cuts) {
  const numBands = 24
  const bins = magFrames[0]?.length || 1
  const binHz = sampleRate / nFft
  const loHz = 80
  const hiHz = Math.min(10000, sampleRate * 0.48)
  const edges = Array.from({ length: numBands + 1 }, (_, i) => loHz * ((hiHz / loHz) ** (i / numBands)))
  const bandBins = []
  for (let b = 0; b < numBands; b += 1) {
    const k0 = Math.max(1, Math.floor(edges[b] / binHz))
    const k1 = Math.max(k0 + 1, Math.min(bins, Math.ceil(edges[b + 1] / binHz)))
    bandBins.push([k0, k1])
  }

  const bounds = [0, ...cuts.filter((c) => Number.isFinite(c) && c > 0.1 && c < duration - 0.1).sort((a, b) => a - b), duration]
  const clips = []
  for (let i = 0; i < bounds.length - 1; i += 1) {
    const s = bounds[i]
    const e = bounds[i + 1]
    const f0 = clamp(Math.floor(s / frameDt), 0, Math.max(0, magFrames.length - 1))
    const f1 = clamp(Math.ceil(e / frameDt), f0 + 1, magFrames.length)
    const floors = new Array(numBands).fill(0)
    let meanFloor = 0
    for (let b = 0; b < numBands; b += 1) {
      const [k0, k1] = bandBins[b]
      const vals = []
      for (let f = f0; f < f1; f += 1) {
        let sum = 0
        for (let k = k0; k < k1; k += 1) sum += magFrames[f][k]
        vals.push(sum / Math.max(1, k1 - k0))
      }
      floors[b] = percentile(vals, 15)
      meanFloor += floors[b]
    }
    clips.push({
      index: i + 1,
      start: round3(s),
      end: round3(e),
      meanFloor: meanFloor / numBands,
      floors,
    })
  }

  const resetsAtCuts = []
  for (let i = 1; i < clips.length; i += 1) {
    const prev = clips[i - 1]
    const cur = clips[i]
    const bandRatios = []
    for (let b = 0; b < numBands; b += 1) {
      const a = prev.floors[b]
      const c = cur.floors[b]
      if (Math.max(a, c) < 1e-4) continue
      bandRatios.push(Math.max(a, c) / Math.max(1e-5, Math.min(a, c)))
    }
    const ratio = bandRatios.length > 0 ? median(bandRatios) : 1
    const overallRatio = Math.max(prev.meanFloor, cur.meanFloor) > 1e-4
      ? Math.max(prev.meanFloor, cur.meanFloor) / Math.max(1e-5, Math.min(prev.meanFloor, cur.meanFloor))
      : 1
    const effectiveRatio = Math.max(ratio, overallRatio)
    if (effectiveRatio > 1.6) {
      resetsAtCuts.push({
        cutTime: cur.start,
        fromClip: prev.index,
        toClip: cur.index,
        ratio: round3(effectiveRatio),
      })
    }
  }

  return {
    clips: clips.map((c) => ({
      index: c.index,
      start: c.start,
      end: c.end,
      noiseFloorDb: round1(rmsDbFromLinear(c.meanFloor / Math.max(1, nFft * 0.1))),
    })),
    resetsAtCuts,
    resetCount: resetsAtCuts.length,
    resetsRatio: clips.length > 1 ? round3(resetsAtCuts.length / (clips.length - 1)) : 0,
  }
}

/**
 * Analyze mono PCM audio samples into deterministic voice/music/BPM/key/section/SFX/source forensics.
 * @param {Float32Array} samples
 * @param {number} sampleRate
 * @param {{ cuts?: number[], durationSeconds?: number, aigcDeclared?: boolean, platformMusicTag?: string }} [opts]
 */
export function analyzeAudioPcm(samples, sampleRate, opts = {}) {
  const sr = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 22050
  const duration = Number.isFinite(opts.durationSeconds) && opts.durationSeconds > 0
    ? opts.durationSeconds
    : samples.length / sr
  const cuts = Array.isArray(opts.cuts)
    ? opts.cuts.map(Number).filter((v) => Number.isFinite(v) && v >= 0 && v <= duration).sort((a, b) => a - b)
    : []

  if (!samples || samples.length < 256) {
    return {
      durationSeconds: round3(duration),
      sampleRate: sr,
      silent: true,
      rmsDb: -96,
      steadyTone: false,
      voice: {
        present: false,
        style: 'none',
        reliability: 'high',
        coverageRatio: 0,
        syllableModRatio: 0,
        sustainedNoteRatio: 0,
        chorusRepeatShare: 0,
        f0Hz: null,
        genderHint: 'unknown',
        segments: [],
      },
      music: {
        present: false,
        steadyTone: false,
        coverageRatio: 0,
        harmonicRatio: 0,
        percussiveRatio: 0,
        bpm: null,
        halfTimeBpm: null,
        doubleTimeBpm: null,
        beatStrength: 0,
        beats: [],
        cutToBeatRatio: 0,
        cutToBeatRandomChance: 0,
        key: { tonic: null, mode: null, label: null, correlation: 0 },
        sectionChanges: [],
        ending: 'silent',
      },
      perClipAudio: { clips: [], resetsAtCuts: [], resetCount: 0, resetsRatio: 0 },
      sfx: { reliability: 'low', candidates: [] },
      soundSources: {
        music: {
          source: 'none',
          leaning: 'none',
          unconfirmed: false,
          probs: {},
          evidence: ['audio_silent'],
          howToConfirm: [],
        },
        voice: {
          source: 'none',
          leaning: 'none',
          unconfirmed: false,
          evidence: ['audio_silent'],
        },
        sfx: {
          source: 'none',
          leaning: 'none',
          unconfirmed: false,
          evidence: ['audio_silent'],
        },
        summary: 'silent audio track',
      },
    }
  }

  let sqSum = 0
  for (let i = 0; i < samples.length; i += 1) sqSum += samples[i] * samples[i]
  const globalRms = Math.sqrt(sqSum / samples.length)
  const rmsDb = rmsDbFromLinear(globalRms)
  if (rmsDb < -55) {
    return analyzeAudioPcm(new Float32Array(0), sr, { ...opts, durationSeconds: duration })
  }

  // Choose STFT size for balanced time/frequency resolution (<= 1024 at 22050Hz keeps HPSS fast)
  const nFft = sr >= 20000 ? 1024 : 512
  const hop = nFft >> 1
  const frameDt = hop / sr
  const { frames: magFrames, bins } = computeStftMagnitude(samples, { nFft, hop })
  const T = magFrames.length
  const binHz = sr / nFft

  // Steady-tone detector: narrowband spectral concentration + low frame-to-frame flux
  const avgSpec = new Float64Array(bins)
  for (const frame of magFrames) {
    for (let k = 1; k < bins; k += 1) avgSpec[k] += frame[k] * frame[k]
  }
  let totalSpecE = 0
  for (let k = 1; k < bins; k += 1) totalSpecE += avgSpec[k]
  const sortedSpec = Float64Array.from(avgSpec.subarray(1)).sort().reverse()
  const top3Ratio = totalSpecE > 0
    ? ((sortedSpec[0] || 0) + (sortedSpec[1] || 0) + (sortedSpec[2] || 0)) / totalSpecE
    : 0
  let fluxSum = 0
  for (let t = 1; t < T; t += 1) {
    let diff = 0
    let norm = 0
    for (let k = 1; k < bins; k += 1) {
      diff += Math.abs(magFrames[t][k] - magFrames[t - 1][k])
      norm += magFrames[t][k]
    }
    fluxSum += norm > 1e-6 ? diff / norm : 0
  }
  const meanFlux = T > 1 ? fluxSum / (T - 1) : 0
  const steadyTone = top3Ratio >= 0.85 && meanFlux < 0.22

  // HPSS separation
  const { harmonic, percussive } = hpss(magFrames, { harmonicSize: 11, percussiveSize: 11 })
  let hEnergySum = 0
  let pEnergySum = 0
  const frameRms = new Float32Array(T)
  const frameHarmRatio = new Float32Array(T)
  const speechEnv = new Float32Array(T)
  const onset = new Float32Array(T)
  const speechLo = Math.max(1, Math.floor(250 / binHz))
  const speechHi = Math.min(bins - 1, Math.ceil(3500 / binHz))

  for (let t = 0; t < T; t += 1) {
    const start = t * hop
    const end = Math.min(samples.length, start + nFft)
    let eS = 0
    for (let i = start; i < end; i += 1) eS += samples[i] * samples[i]
    frameRms[t] = Math.sqrt(eS / Math.max(1, end - start))

    let hE = 0
    let pE = 0
    let spE = 0
    let onE = 0
    for (let k = 1; k < bins; k += 1) {
      const hv = harmonic[t][k]
      const pv = percussive[t][k]
      hE += hv * hv
      pE += pv * pv
      if (k >= speechLo && k <= speechHi) spE += magFrames[t][k]
      if (t > 0) {
        const d = pv - percussive[t - 1][k]
        if (d > 0) onE += d
      }
    }
    hEnergySum += hE
    pEnergySum += pE
    frameHarmRatio[t] = hE / Math.max(1e-12, hE + pE)
    speechEnv[t] = spE
    onset[t] = onE
  }

  const totalHpE = Math.max(1e-12, hEnergySum + pEnergySum)
  const harmonicRatio = hEnergySum / totalHpE
  const percussiveRatio = pEnergySum / totalHpE

  // Syllable modulation (2.5-8 Hz) on speech-band envelope
  const envRate = 1 / frameDt
  const modN = nextPow2(Math.max(16, T))
  const envRe = new Float64Array(modN)
  const envIm = new Float64Array(modN)
  const envMean = speechEnv.reduce((s, v) => s + v, 0) / Math.max(1, T)
  for (let i = 0; i < T; i += 1) envRe[i] = Math.max(0, speechEnv[i] - envMean)
  radix2Fft(envRe, envIm)
  let modTotal = 0
  let modSpeech = 0
  for (let k = 1; k < (modN >> 1); k += 1) {
    const hz = (k * envRate) / modN
    const e = envRe[k] * envRe[k] + envIm[k] * envIm[k]
    if (hz >= 0.5 && hz <= 16) modTotal += e
    if (hz >= 2.5 && hz <= 8.0) modSpeech += e
  }
  const syllableModRatio = modTotal > 1e-12 ? modSpeech / modTotal : 0

  // Active speech frame gating with adaptive p15 floor subtraction so pauses over steady BGM drop out.
  const spP15 = percentile(speechEnv, 15)
  const spP85 = percentile(speechEnv, 85)
  const hasContrast = spP85 >= Math.max(spP15 * 1.5, 1e-3)
  const spThr = hasContrast
    ? Math.max(spP15 + (spP85 - spP15) * 0.28, 1e-3)
    : Math.max(spP85 * 0.35, 1e-3)
  const voicedFlags = Array.from({ length: T }, (_, t) => (
    !steadyTone && speechEnv[t] > spThr && rmsDbFromLinear(frameRms[t]) > -42
  ))
  const f0Values = []
  const f0Series = new Float32Array(T)
  for (let t = 0; t < T; t += 1) {
    if (!voicedFlags[t]) continue
    const f0 = estimateFramePitch(samples, t * hop, Math.min(nFft, samples.length - t * hop), sr)
    f0Series[t] = f0
    if (f0 > 0) f0Values.push(f0)
  }

  // Beat tracking computed before voicePresent so strictly percussive periodic chord pulses are excluded.
  const beatInfo = steadyTone || percussiveRatio < 0.02
    ? { bpm: null, halfTimeBpm: null, doubleTimeBpm: null, beatStrength: 0, beats: [] }
    : detectBeatGrid(onset, frameDt)

  const rhythmicPulseOnly = beatInfo.beatStrength > 0.72 && harmonicRatio < 0.40
  const voicePresent = !steadyTone && !rhythmicPulseOnly && f0Values.length >= Math.max(3, Math.floor(T * 0.08)) && syllableModRatio >= 0.28
  const voiceSegments = voicePresent ? buildVoiceSegments(voicedFlags, frameDt) : []
  const voiceCoverage = voiceSegments.reduce((s, seg) => s + (seg.end - seg.start), 0) / Math.max(0.01, duration)

  // Sustained pitch note runs (>= 160ms within +-0.7 semitones)
  let sustainedFrames = 0
  const minRunFrames = Math.max(2, Math.ceil(0.16 / frameDt))
  let runStart = -1
  let runRefMidi = 0
  for (let t = 0; t <= T; t += 1) {
    const f0 = t < T ? f0Series[t] : 0
    const midi = f0 > 0 ? 69 + 12 * Math.log2(f0 / 440) : -1
    if (midi > 0 && runStart === -1) {
      runStart = t
      runRefMidi = midi
    } else if (midi > 0 && Math.abs(midi - runRefMidi) <= 0.7) {
      runRefMidi = 0.8 * runRefMidi + 0.2 * midi
    } else {
      if (runStart !== -1 && (t - runStart) >= minRunFrames) sustainedFrames += (t - runStart)
      if (midi > 0) { runStart = t; runRefMidi = midi }
      else runStart = -1
    }
  }
  const sustainedNoteRatio = f0Values.length > 0 ? sustainedFrames / f0Values.length : 0

  // Chorus / vocal melody repeat share (only meaningful on clips >= 10s with >= 6s separation).
  const chromaFrames = buildChromaPerFrame(magFrames, sr, nFft)
  const winFrames = Math.max(4, Math.round(Math.min(4.0, duration * 0.25) / frameDt))
  const minLagFrames = Math.max(winFrames + 1, Math.round(6.0 / frameDt))
  let chorusRepeatShare = 0
  if (voicePresent && duration >= 10 && T >= winFrames + minLagFrames + 1) {
    const winStep = Math.max(1, Math.round(0.5 / frameDt))
    const winVecs = []
    for (let s = 0; s + winFrames <= T; s += winStep) {
      const vec = new Float64Array(12)
      let voicedCnt = 0
      for (let i = s; i < s + winFrames; i += 1) {
        if (voicedFlags[i]) {
          voicedCnt += 1
          for (let b = 0; b < 12; b += 1) vec[b] += chromaFrames[i][b]
        }
      }
      if (voicedCnt >= Math.max(2, Math.floor(winFrames * 0.4))) {
        winVecs.push({ frame: s, vec })
      }
    }
    let repeats = 0
    for (let i = 0; i < winVecs.length; i += 1) {
      let best = 0
      for (let j = 0; j < winVecs.length; j += 1) {
        if (Math.abs(winVecs[j].frame - winVecs[i].frame) < minLagFrames) continue
        const sim = cosineSim(winVecs[i].vec, winVecs[j].vec)
        if (sim > best) best = sim
      }
      if (best >= 0.88) repeats += 1
    }
    chorusRepeatShare = winVecs.length > 0 ? repeats / winVecs.length : 0
  }

  const f0Median = f0Values.length > 0 ? median(f0Values) : null
  const genderHint = f0Median === null
    ? 'unknown'
    : f0Median < 150 ? 'male_leaning' : f0Median > 200 ? 'female_leaning' : 'neutral_or_unknown'
  const voiceStyle = !voicePresent
    ? 'none'
    : sustainedNoteRatio > 0.30
      ? 'singing'
      : chorusRepeatShare > 0.10
        ? 'rap_or_rhythmic'
        : 'speech'

  let nonVoiceFrames = 0
  let nonVoiceHarmSum = 0
  let nonVoiceLoud = 0
  let musicActiveFrames = 0
  for (let t = 0; t < T; t += 1) {
    const db = rmsDbFromLinear(frameRms[t])
    if (db > -45 && frameHarmRatio[t] > 0.55) musicActiveFrames += 1
    if (!voicedFlags[t] && db > -45) {
      nonVoiceFrames += 1
      nonVoiceHarmSum += frameHarmRatio[t]
      if (frameHarmRatio[t] > 0.62) nonVoiceLoud += 1
    }
  }
  const nonVoiceHarmRatio = nonVoiceFrames > 0 ? nonVoiceHarmSum / nonVoiceFrames : 0
  const musicPresent = !steadyTone && (
    (nonVoiceLoud >= 3 && nonVoiceHarmRatio > 0.62)
    || (beatInfo.bpm !== null && beatInfo.beatStrength >= 0.30)
    || (!voicePresent && harmonicRatio > 0.58 && rmsDb > -45)
  )
  const musicCoverage = musicPresent ? musicActiveFrames / Math.max(1, T) : 0

  // Cut-to-beat ratio
  let cutToBeatRatio = 0
  let cutToBeatRandomChance = 0
  if (cuts.length > 0 && beatInfo.beats.length > 0 && beatInfo.bpm) {
    const tol = 0.12
    const hits = cuts.filter((c) => beatInfo.beats.some((b) => Math.abs(b - c) <= tol)).length
    cutToBeatRatio = hits / cuts.length
    cutToBeatRandomChance = Math.min(1, (2 * tol) / (60 / beatInfo.bpm))
  }

  // Key estimation
  const key = musicPresent
    ? estimateKey(harmonic, sr, nFft)
    : { tonic: null, mode: null, label: null, correlation: 0 }

  // Section changes from chroma + RMS novelty
  const sectionChanges = []
  const secWin = Math.max(2, Math.round(2.0 / frameDt))
  if (T >= secWin * 3) {
    const novelty = new Float32Array(T)
    for (let t = secWin; t + secWin < T; t += 1) {
      const ca = new Float64Array(12)
      const cb = new Float64Array(12)
      let ea = 0; let eb = 0
      for (let i = t - secWin; i < t; i += 1) {
        ea += frameRms[i]
        for (let b = 0; b < 12; b += 1) ca[b] += chromaFrames[i][b]
      }
      for (let i = t; i < t + secWin; i += 1) {
        eb += frameRms[i]
        for (let b = 0; b < 12; b += 1) cb[b] += chromaFrames[i][b]
      }
      const cDist = 1 - cosineSim(ca, cb)
      const eDist = Math.abs(ea - eb) / Math.max(1e-6, ea + eb)
      novelty[t] = 0.65 * cDist + 0.35 * eDist
    }
    const nMed = median(novelty)
    const nThr = Math.max(0.28, nMed + 0.18)
    for (let t = secWin; t + secWin < T; t += 1) {
      if (novelty[t] > nThr && novelty[t] >= novelty[t - 1] && novelty[t] >= novelty[t + 1]) {
        const ts = round3(t * frameDt)
        if (sectionChanges.length === 0 || ts - sectionChanges[sectionChanges.length - 1] >= 3.0) {
          sectionChanges.push(ts)
        }
      }
    }
  }

  // Ending envelope
  const bodyDb = rmsDbFromLinear(percentile(frameRms, 50))
  const tailFrames = Math.max(1, Math.round(0.5 / frameDt))
  const preTailFrames = Math.max(1, Math.round(1.5 / frameDt))
  const tailStart = Math.max(0, T - tailFrames)
  const preStart = Math.max(0, T - preTailFrames)
  const tailDb = rmsDbFromLinear(frameRms.slice(tailStart).reduce((s, v) => s + v, 0) / Math.max(1, T - tailStart))
  const preDb = rmsDbFromLinear(frameRms.slice(preStart, tailStart).reduce((s, v) => s + v, 0) / Math.max(1, tailStart - preStart || 1))
  const ending = tailDb >= bodyDb - 6 ? 'abrupt_cut' : (preDb - tailDb >= 10 ? 'fade_out' : 'natural_tail')

  // 24-band per-clip noise floors
  const perClipAudio = computePerClipNoiseFloors(magFrames, sr, nFft, frameDt, duration, cuts)

  // Off-beat percussive SFX candidates outside last 0.1s
  const onMed = median(onset)
  const onMad = median(Array.from(onset, (v) => Math.abs(v - onMed)))
  const sfxThr = onMed + (musicPresent ? 6.0 : 4.5) * Math.max(onMad, 1e-4)
  const sfxCandidates = []
  if (!steadyTone) {
    for (let t = 1; t < T - 1; t += 1) {
      const ts = t * frameDt
      if (ts > duration - 0.1) break
      if (onset[t] <= sfxThr || onset[t] < onset[t - 1] || onset[t] < onset[t + 1]) continue
      if (beatInfo.beats.some((b) => Math.abs(b - ts) <= 0.12)) continue
      if (sfxCandidates.length > 0 && ts - sfxCandidates[sfxCandidates.length - 1].time < 0.25) continue
      const alignedCut = cuts.find((c) => Math.abs(c - ts) <= 0.2) ?? null
      sfxCandidates.push({
        time: round3(ts),
        strength: round3(onset[t] / Math.max(1e-4, sfxThr)),
        alignedCut: alignedCut !== null ? round3(alignedCut) : null,
      })
      if (sfxCandidates.length >= 24) break
    }
  }

  // Probabilistic soundSources (explicitly keeping Suno vs stock BGM unconfirmed!)
  const musicEvidence = []
  const isMvStyle = musicPresent && musicCoverage > 0.85 && (voiceStyle === 'singing' || voiceStyle === 'rap_or_rhythmic')
  const musicProbs = isMvStyle
    ? { ai_music: 0.45, stock_library: 0.30, popular_song: 0.15, native_video_model: 0.10 }
    : { stock_library: 0.42, ai_music: 0.36, popular_song: 0.12, native_video_model: 0.10 }
  if (isMvStyle) musicEvidence.push('full_coverage_sung_or_rhythmic_track')
  else if (musicPresent) musicEvidence.push('ordinary_bgm_under_speech_or_instrumental')
  if (opts.aigcDeclared) {
    musicProbs.ai_music += 0.04
    musicEvidence.push('container_aigc_declared')
  }
  if (ending === 'abrupt_cut' && musicPresent) {
    musicProbs.popular_song += 0.05
    musicEvidence.push('abrupt_ending_cut')
  }
  const tag = String(opts.platformMusicTag || '').trim()
  if (tag) {
    if (/original|原声|创作/i.test(tag)) {
      musicProbs.ai_music += 0.12
      musicProbs.popular_song = Math.max(0.02, musicProbs.popular_song - 0.08)
      musicEvidence.push('platform_tag_original_sound')
    } else {
      musicProbs.popular_song += 0.9
      musicEvidence.push('platform_tag_named_track')
    }
  }
  const pSum = Object.values(musicProbs).reduce((s, v) => s + v, 0)
  for (const k of Object.keys(musicProbs)) musicProbs[k] = round3(musicProbs[k] / pSum)
  const sortedMusic = Object.entries(musicProbs).sort((a, b) => b[1] - a[1])
  const topMusic = sortedMusic[0]
  const musicUnconfirmed = musicPresent && (
    topMusic[1] < 0.45
    || (!tag && (topMusic[0] === 'stock_library' || topMusic[0] === 'ai_music'))
  )

  const voiceEvidence = []
  let voiceSource = 'none'
  if (voicePresent) {
    if (perClipAudio.resetCount > 0 && perClipAudio.resetsRatio >= 0.5) {
      voiceSource = 'native_video_model_or_location_sync'
      voiceEvidence.push('noise_floor_resets_at_cuts')
    } else {
      voiceSource = voiceStyle === 'singing' ? 'vocal_track_or_ai_song' : 'tts_or_voiceover'
      voiceEvidence.push('consistent_noise_floor_across_cuts')
    }
  }

  return {
    durationSeconds: round3(duration),
    sampleRate: sr,
    silent: false,
    rmsDb: round1(rmsDb),
    steadyTone,
    voice: {
      present: voicePresent,
      style: voiceStyle,
      reliability: musicPresent ? 'medium' : 'high',
      ...(musicPresent ? {
        caveat: 'Raw mixdown heuristics may confuse rhythmic pitched BGM with voice; run audio_stems and re-analyze vocals.wav for reliable voice/style classification.',
      } : {}),
      coverageRatio: round3(clamp(voiceCoverage, 0, 1)),
      syllableModRatio: round3(syllableModRatio),
      sustainedNoteRatio: round3(sustainedNoteRatio),
      chorusRepeatShare: round3(chorusRepeatShare),
      f0Hz: f0Median !== null ? round1(f0Median) : null,
      genderHint,
      segments: voiceSegments,
    },
    music: {
      present: musicPresent,
      steadyTone,
      coverageRatio: round3(clamp(musicCoverage, 0, 1)),
      harmonicRatio: round3(harmonicRatio),
      percussiveRatio: round3(percussiveRatio),
      bpm: beatInfo.bpm,
      halfTimeBpm: beatInfo.halfTimeBpm,
      doubleTimeBpm: beatInfo.doubleTimeBpm,
      beatStrength: beatInfo.beatStrength,
      beats: beatInfo.beats,
      cutToBeatRatio: round3(cutToBeatRatio),
      cutToBeatRandomChance: round3(cutToBeatRandomChance),
      key,
      sectionChanges,
      ending,
    },
    perClipAudio,
    sfx: {
      reliability: 'low',
      candidates: sfxCandidates,
    },
    soundSources: {
      music: {
        source: musicPresent ? (musicUnconfirmed ? 'unconfirmed' : topMusic[0]) : 'none',
        leaning: musicPresent ? topMusic[0] : 'none',
        unconfirmed: musicUnconfirmed,
        probs: musicPresent ? musicProbs : {},
        evidence: musicPresent ? musicEvidence : [steadyTone ? 'steady_single_tone_suppressed' : 'no_bgm_detected'],
        howToConfirm: musicPresent ? [
          'Check the original platform music tag if available.',
          'Run acoustic song recognition (recognizing a track confirms stock/popular music; no match does not prove AI).',
          'Listen to separated vocals.wav / music.wav for phrasing artifacts or loop seams.',
        ] : [],
      },
      voice: {
        source: voiceSource,
        leaning: voiceSource,
        unconfirmed: voicePresent,
        evidence: voicePresent ? voiceEvidence : ['no_voice_detected'],
      },
      sfx: {
        source: sfxCandidates.length > 0 ? 'sfx_library_or_native' : 'none',
        leaning: sfxCandidates.length > 0 ? 'sfx_library_or_native' : 'none',
        unconfirmed: sfxCandidates.length > 0,
        evidence: sfxCandidates.length > 0 ? ['off_beat_percussive_transients_low_reliability'] : ['no_sfx_transients_detected'],
      },
      summary: `voice=${voiceStyle}(${voiceSource}), music=${musicPresent ? (musicUnconfirmed ? `unconfirmed_leaning_${topMusic[0]}` : topMusic[0]) : (steadyTone ? 'steady_tone' : 'none')}, sfx=${sfxCandidates.length}`,
    },
  }
}
