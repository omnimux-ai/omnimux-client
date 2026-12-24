import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isLosslessJson } from '../../lib/host-kit.js'
import { analyzeAudioPcm, computeStftMagnitude, hpss, radix2Fft } from './audio-math.js'

const SR = 22050

function makeSine(freq, durationSec, amp = 0.5, sr = SR) {
  const n = Math.floor(durationSec * sr)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sr)
  }
  return out
}

function mulberry32(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6D2B79F5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test('audio-math: radix2Fft satisfies Parseval energy conservation and peak frequency', () => {
  const n = 1024
  const bin = 16
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  let timeEnergy = 0
  for (let i = 0; i < n; i += 1) {
    const v = Math.cos((2 * Math.PI * bin * i) / n)
    re[i] = v
    timeEnergy += v * v
  }
  radix2Fft(re, im)
  let freqEnergy = 0
  let peakBin = 0
  let peakMag = 0
  for (let k = 0; k < n; k += 1) {
    const e = re[k] * re[k] + im[k] * im[k]
    freqEnergy += e
    if (k < n / 2 && e > peakMag) { peakMag = e; peakBin = k }
  }
  assert.ok(Math.abs(freqEnergy / n - timeEnergy) < 1e-6)
  assert.equal(peakBin, bin)
})

test('audio-math: hpss separates sustained sine into harmonic and impulse into percussive', () => {
  const n = SR * 1.5
  const buf = new Float32Array(n)
  for (let i = 0; i < n; i += 1) buf[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / SR)
  // Sharp broadband click in the middle
  const rng = mulberry32(42)
  const clickAt = Math.floor(n * 0.5)
  for (let i = 0; i < 64; i += 1) buf[clickAt + i] += 0.9 * (rng() * 2 - 1)

  const { frames } = computeStftMagnitude(buf, { nFft: 1024, hop: 512 })
  const { harmonic, percussive } = hpss(frames, { harmonicSize: 11, percussiveSize: 11 })
  let hSum = 0; let pSum = 0
  for (let t = 0; t < harmonic.length; t += 1) {
    for (let k = 0; k < harmonic[t].length; k += 1) {
      hSum += harmonic[t][k] * harmonic[t][k]
      pSum += percussive[t][k] * percussive[t][k]
    }
  }
  assert.ok(hSum > pSum * 2, `expected sustained tone energy dominated by harmonic (h=${hSum}, p=${pSum})`)
  const clickFrame = Math.min(frames.length - 1, Math.floor(clickAt / 512))
  let clickP = 0
  for (let k = 10; k < percussive[clickFrame].length; k += 1) clickP += percussive[clickFrame][k]
  const quietP = percussive[4].reduce((s, v) => s + v, 0)
  assert.ok(clickP > quietP * 1.5, 'expected broadband click boosted in percussive stem')
})

test('audio-math: silence and steady 440Hz tone suppress false BGM/BPM', () => {
  const silence = analyzeAudioPcm(new Float32Array(SR * 2), SR)
  assert.equal(silence.silent, true)
  assert.equal(silence.music.present, false)
  assert.equal(silence.music.bpm, null)
  assert.equal(isLosslessJson(silence), true)

  const tone = analyzeAudioPcm(makeSine(440, 4.0, 0.4), SR)
  assert.equal(tone.steadyTone, true)
  assert.equal(tone.music.present, false)
  assert.equal(tone.music.bpm, null)
  assert.equal(tone.soundSources.music.source, 'none')
  assert.equal(isLosslessJson(tone), true)
})

test('audio-math: 120 BPM percussive pulse track detects BPM near 120 and candidates', () => {
  const dur = 8.0
  const n = Math.floor(dur * SR)
  const buf = new Float32Array(n)
  const rng = mulberry32(7)
  // Beat every 0.5s (120 BPM) with D major chord bed underneath
  const chord = [293.66, 369.99, 440.0]
  for (let i = 0; i < n; i += 1) {
    const t = i / SR
    let bed = 0
    for (const f of chord) bed += 0.08 * Math.sin(2 * Math.PI * f * t)
    buf[i] = bed
  }
  for (let beat = 0; beat < dur; beat += 0.5) {
    const start = Math.floor(beat * SR)
    for (let j = 0; j < Math.floor(0.06 * SR) && start + j < n; j += 1) {
      const env = Math.exp(-j / (0.012 * SR))
      buf[start + j] += 0.7 * env * (rng() * 2 - 1)
    }
  }
  const cuts = [1.0, 2.5, 4.0, 6.0]
  const res = analyzeAudioPcm(buf, SR, { cuts })
  assert.equal(res.steadyTone, false)
  assert.equal(res.music.present, true)
  assert.ok(res.music.bpm !== null && Math.abs(res.music.bpm - 120) <= 6, `expected ~120 BPM, got ${res.music.bpm}`)
  assert.ok(res.music.halfTimeBpm !== null && res.music.doubleTimeBpm !== null)
  assert.ok(res.music.cutToBeatRatio >= 0.5, `expected cuts aligned to beats, got ${res.music.cutToBeatRatio}`)
  assert.equal(res.music.key.tonic, 'D')
  assert.equal(res.music.key.mode, 'major')
  // Without explicit platform tag, ordinary BGM stays unconfirmed (Suno vs stock-library trap).
  assert.equal(res.soundSources.music.unconfirmed, true)
  assert.equal(res.soundSources.music.source, 'unconfirmed')
  assert.equal(isLosslessJson(res), true)
})

test('audio-math: perClipAudio detects 24-band noise floor resets across cuts', () => {
  const dur = 6.0
  const n = Math.floor(dur * SR)
  const buf = new Float32Array(n)
  const rng = mulberry32(99)
  for (let i = 0; i < n; i += 1) {
    const t = i / SR
    // Clip 1 quiet noise, Clip 2 loud noise, Clip 3 quiet noise -> 2 resets at 2s and 4s
    const amp = t >= 2 && t < 4 ? 0.25 : 0.02
    buf[i] = amp * (rng() * 2 - 1)
  }
  const res = analyzeAudioPcm(buf, SR, { cuts: [2.0, 4.0] })
  assert.equal(res.perClipAudio.clips.length, 3)
  assert.ok(res.perClipAudio.resetCount >= 2, `expected 2 noise-floor resets, got ${res.perClipAudio.resetCount}`)
  assert.ok(res.perClipAudio.resetsAtCuts.every((r) => r.ratio > 1.6))
  assert.equal(isLosslessJson(res), true)
})

test('audio-math: detects off-beat transient SFX aligned to cut and ignores final 0.1s truncation', () => {
  const dur = 5.0
  const n = Math.floor(dur * SR)
  const buf = new Float32Array(n)
  const rng = mulberry32(123)
  // Quiet background bed so global RMS > -55 dB
  for (let i = 0; i < n; i += 1) buf[i] = 0.008 * (rng() * 2 - 1)
  // Strong transient at 2.0s (aligned with cut) and one in final 0.05s (must be ignored)
  for (const ts of [2.0, 4.95]) {
    const start = Math.floor(ts * SR)
    for (let j = 0; j < Math.floor(0.04 * SR) && start + j < n; j += 1) {
      buf[start + j] += 0.9 * Math.exp(-j / (0.01 * SR)) * (rng() * 2 - 1)
    }
  }
  const res = analyzeAudioPcm(buf, SR, { cuts: [2.0] })
  assert.equal(res.sfx.reliability, 'low')
  assert.ok(res.sfx.candidates.some((c) => Math.abs(c.time - 2.0) <= 0.25 && c.alignedCut === 2.0))
  assert.ok(res.sfx.candidates.every((c) => c.time <= dur - 0.1))
  assert.equal(isLosslessJson(res), true)
})

test('audio-math: named platform music tag lifts popular_song and removes unconfirmed ambiguity', () => {
  const dur = 4.0
  const n = Math.floor(dur * SR)
  const buf = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    const t = i / SR
    buf[i] = 0.2 * Math.sin(2 * Math.PI * 261.63 * t) + 0.2 * Math.sin(2 * Math.PI * 329.63 * t) + 0.2 * Math.sin(2 * Math.PI * 392.0 * t)
  }
  const res = analyzeAudioPcm(buf, SR, { platformMusicTag: 'Track XYZ - Artist', aigcDeclared: false })
  assert.equal(res.music.present, true)
  assert.equal(res.soundSources.music.leaning, 'popular_song')
  assert.equal(res.soundSources.music.unconfirmed, false)
})

function makeHarmonicVoiceSample(f0AtTime, ampAtTime, durationSec, sr = SR) {
  const n = Math.floor(durationSec * sr)
  const out = new Float32Array(n)
  let phase = 0
  for (let i = 0; i < n; i += 1) {
    const t = i / sr
    const f0 = f0AtTime(t)
    const amp = ampAtTime(t)
    phase += (2 * Math.PI * f0) / sr
    // Speech/vocal-like harmonics inside 250-3500 Hz band
    out[i] = amp * (0.45 * Math.sin(phase) + 0.30 * Math.sin(2 * phase) + 0.18 * Math.sin(3 * phase) + 0.10 * Math.sin(4 * phase))
  }
  return out
}

test('audio-math: detects speech-like 4.5Hz modulated voice and male/female pitch hints', () => {
  // Speech contour sweeps rapidly (>0.7 semitone per 100ms) with 4.5 Hz syllable modulation and pauses.
  const maleSpeech = makeHarmonicVoiceSample(
    (t) => 120 + 25 * Math.sin(2 * Math.PI * 3.1 * t),
    (t) => (Math.floor(t) % 3 === 2 ? 0.0 : 0.45 * Math.max(0, Math.sin(2 * Math.PI * 4.5 * t))),
    6.0,
  )
  const resM = analyzeAudioPcm(maleSpeech, SR)
  assert.equal(resM.voice.present, true)
  assert.equal(resM.voice.style, 'speech')
  assert.equal(resM.voice.genderHint, 'male_leaning')
  assert.ok(resM.voice.segments.length >= 1)

  const femaleSpeech = makeHarmonicVoiceSample(
    (t) => 240 + 35 * Math.sin(2 * Math.PI * 3.1 * t),
    (t) => 0.45 * Math.max(0, Math.sin(2 * Math.PI * 4.5 * t)),
    4.0,
  )
  const resF = analyzeAudioPcm(femaleSpeech, SR)
  assert.equal(resF.voice.present, true)
  assert.equal(resF.voice.genderHint, 'female_leaning')
})

test('audio-math: detects sustained-pitch legato singing and repeating chorus sections', () => {
  const notes = [261.63, 293.66, 329.63, 392.0]
  // Pause-free legato sustained notes (no artificial 4 Hz amplitude modulation)
  const singing = makeHarmonicVoiceSample(
    (t) => notes[Math.floor(t) % notes.length],
    () => 0.35,
    6.0,
  )
  const singRes = analyzeAudioPcm(singing, SR)
  assert.equal(singRes.voice.present, true)
  assert.equal(singRes.voice.style, 'singing')
  assert.ok(singRes.voice.sustainedNoteRatio > 0.30, `expected sustainedNoteRatio > 0.30, got ${singRes.voice.sustainedNoteRatio}`)

  // Repeating 4s melodic chorus separated by >6s (0-4s matches 8-12s) with 4s distinct bridge
  const chorus = makeHarmonicVoiceSample(
    (t) => {
      if (t >= 4 && t < 8) return 185 + 65 * Math.sin(2 * Math.PI * 3.2 * t)
      const local = t % 8
      return [261.63, 329.63, 392.0, 329.63][Math.floor(local) % 4] + 18 * Math.sin(2 * Math.PI * 3.8 * t)
    },
    (t) => 0.30 + 0.20 * Math.max(0, Math.sin(2 * Math.PI * 4.2 * t)),
    12.5,
  )
  const chRes = analyzeAudioPcm(chorus, SR)
  assert.equal(chRes.voice.present, true)
  assert.ok(chRes.voice.chorusRepeatShare > 0.10, `expected chorusRepeatShare > 0.10, got ${chRes.voice.chorusRepeatShare}`)
})

test('audio-math: detects calm 2.8Hz narration, respects pauses over light BGM, and rejects percussive chord BGM as voice', () => {
  const calm = makeHarmonicVoiceSample(
    (t) => 130 + 25 * Math.sin(2 * Math.PI * 2.1 * t),
    (t) => (Math.floor(t) % 3 === 2 ? 0 : 0.4 * Math.max(0, Math.sin(2 * Math.PI * 2.8 * t))),
    6.0,
  )
  const calmRes = analyzeAudioPcm(calm, SR)
  assert.equal(calmRes.voice.present, true)
  assert.equal(calmRes.voice.style, 'speech')

  const n = SR * 6
  const spBgm = makeHarmonicVoiceSample(
    (t) => 130 + 25 * Math.sin(2 * Math.PI * 3.1 * t),
    (t) => (Math.floor(t) % 3 === 2 ? 0 : 0.45 * Math.max(0, Math.sin(2 * Math.PI * 4.5 * t))),
    6.0,
  )
  for (let i = 0; i < n; i += 1) {
    const t = i / SR
    spBgm[i] += 0.08 * (Math.sin(2 * Math.PI * 261.63 * t) + Math.sin(2 * Math.PI * 329.63 * t))
  }
  const spBgmRes = analyzeAudioPcm(spBgm, SR)
  assert.ok(spBgmRes.voice.coverageRatio < 0.85, `expected pauses dropped over light BGM, got coverageRatio=${spBgmRes.voice.coverageRatio}`)
  if (spBgmRes.music.present) {
    assert.equal(spBgmRes.voice.reliability, 'medium')
    assert.ok(typeof spBgmRes.voice.caveat === 'string' && spBgmRes.voice.caveat.length > 0)
  }

  // 120 BPM 8th-note chord BGM without voice must not trigger voice.present
  const bgm8 = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    const t = i / SR
    const env = Math.exp(-((t % 0.25) / 0.08))
    bgm8[i] = 0.25 * env * (Math.sin(2 * Math.PI * 261.63 * t) + Math.sin(2 * Math.PI * 329.63 * t) + Math.sin(2 * Math.PI * 392 * t))
  }
  const bgm8Res = analyzeAudioPcm(bgm8, SR)
  assert.equal(bgm8Res.music.present, true)
  assert.equal(bgm8Res.voice.present, false)
  assert.ok(bgm8Res.music.bpm !== null && Math.abs(bgm8Res.music.bpm - 120) <= 6)
})

test('audio-math: detects section change on chord and energy shift', () => {
  const dur = 8.0
  const n = Math.floor(dur * SR)
  const buf = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    const t = i / SR
    if (t < 4.0) {
      // Quiet C major
      buf[i] = 0.08 * (Math.sin(2 * Math.PI * 261.63 * t) + Math.sin(2 * Math.PI * 329.63 * t) + Math.sin(2 * Math.PI * 392.0 * t))
    } else {
      // Loud F# minor / contrasting section
      buf[i] = 0.32 * (Math.sin(2 * Math.PI * 185.0 * t) + Math.sin(2 * Math.PI * 220.0 * t) + Math.sin(2 * Math.PI * 277.18 * t))
    }
  }
  const res = analyzeAudioPcm(buf, SR)
  assert.equal(res.music.present, true)
  assert.ok(res.music.sectionChanges.length >= 1, 'expected at least 1 section change near 4s')
  assert.ok(res.music.sectionChanges.some((ts) => Math.abs(ts - 4.0) <= 1.0), `got sectionChanges=${JSON.stringify(res.music.sectionChanges)}`)
})
