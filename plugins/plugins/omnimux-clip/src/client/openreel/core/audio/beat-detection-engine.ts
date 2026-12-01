import { FFT } from "./fft";

export interface Beat {
  readonly time: number;
  readonly strength: number;
  readonly index: number;
}

export interface BeatAnalysisResult {
  readonly bpm: number;
  readonly confidence: number;
  readonly beats: Beat[];
  readonly duration: number;
  readonly downbeats: number[];
}

interface BeatDetectionConfig {
  readonly minBpm: number;
  readonly maxBpm: number;
  readonly sensitivity: number;
  readonly windowSize: number;
  readonly hopSize: number;
}

const DEFAULT_BEAT_DETECTION_CONFIG: BeatDetectionConfig = {
  minBpm: 60,
  maxBpm: 200,
  sensitivity: 0.5,
  windowSize: 2048,
  hopSize: 512,
};

function mixToMono(audioBuffer: AudioBuffer): Float32Array {
  const channels = Math.floor(audioBuffer.numberOfChannels || 0);
  const length = audioBuffer.length;
  if (channels <= 0 || length <= 0) {
    return new Float32Array(0);
  }
  if (channels === 1) {
    return audioBuffer.getChannelData(0);
  }
  const mixed = new Float32Array(length);
  const invChannels = 1 / channels;
  for (let ch = 0; ch < channels; ch++) {
    const channelData = audioBuffer.getChannelData(ch);
    const limit = Math.min(length, channelData.length);
    for (let i = 0; i < limit; i++) {
      const sample = channelData[i];
      if (Number.isFinite(sample)) {
        mixed[i] += sample * invChannels;
      }
    }
  }
  return mixed;
}

function measureSignalLevel(samples: Float32Array): { rms: number; peak: number } {
  let sumSq = 0;
  let peak = 0;
  let finiteCount = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!Number.isFinite(s)) continue;
    finiteCount++;
    const abs = Math.abs(s);
    if (abs > peak) peak = abs;
    sumSq += s * s;
  }
  return {
    rms: finiteCount > 0 ? Math.sqrt(sumSq / finiteCount) : 0,
    peak,
  };
}

function computeSpectralFluxEnvelope(
  samples: Float32Array,
  sampleRate: number,
  frameSize: number,
  hopSize: number,
): { onsetEnv: Float32Array; lowFlux: Float32Array } | null {
  const numFrames = Math.floor((samples.length - frameSize) / hopSize) + 1;
  if (numFrames < 8) return null;

  const fft = new FFT(frameSize);
  const hann = new Float32Array(frameSize);
  for (let i = 0; i < frameSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (frameSize - 1)));
  }

  const halfBins = (frameSize >> 1) + 1;
  const windowed = new Float32Array(frameSize);
  const prevLogMag = new Float32Array(halfBins);
  const rawFlux = new Float32Array(numFrames);
  const lowFlux = new Float32Array(numFrames);
  const lowBinLimit = Math.max(4, Math.min(halfBins - 1, Math.round((250 * frameSize) / sampleRate)));

  for (let frame = 0; frame < numFrames; frame++) {
    const offset = frame * hopSize;
    for (let i = 0; i < frameSize; i++) {
      const sample = samples[offset + i];
      windowed[i] = Number.isFinite(sample) ? sample * hann[i] : 0;
    }
    const { real, imag } = fft.forward(windowed);
    let flux = 0;
    let low = 0;
    for (let k = 1; k < halfBins; k++) {
      const mag = Math.hypot(real[k], imag[k]);
      const logMag = Math.log1p(10 * mag);
      if (frame > 0 && logMag > prevLogMag[k]) {
        const diff = logMag - prevLogMag[k];
        flux += diff;
        if (k <= lowBinLimit) low += diff;
      }
      prevLogMag[k] = logMag;
    }
    rawFlux[frame] = flux;
    lowFlux[frame] = low;
  }

  // Subtract local sliding mean (~0.4s window) so steady sustained textures do not inflate onsets.
  const fps = sampleRate / hopSize;
  const halfWindow = Math.max(4, Math.round(0.2 * fps));
  const prefix = new Float64Array(numFrames + 1);
  for (let i = 0; i < numFrames; i++) {
    prefix[i + 1] = prefix[i] + rawFlux[i];
  }

  const onsetEnv = new Float32Array(numFrames);
  let envSumSq = 0;
  for (let i = 0; i < numFrames; i++) {
    const a = Math.max(0, i - halfWindow);
    const b = Math.min(numFrames, i + halfWindow + 1);
    const localMean = (prefix[b] - prefix[a]) / (b - a);
    const value = Math.max(0, rawFlux[i] - localMean);
    onsetEnv[i] = value;
    envSumSq += value * value;
  }

  const envRms = Math.sqrt(envSumSq / numFrames);
  if (envRms < 1e-6) return null;
  for (let i = 0; i < numFrames; i++) {
    onsetEnv[i] /= envRms;
  }

  return { onsetEnv, lowFlux };
}

function estimateTempoAndConfidence(
  onsetEnv: Float32Array,
  fps: number,
  minBpm: number,
  maxBpm: number,
): { bpm: number; confidence: number } {
  const numFrames = onsetEnv.length;
  const fallbackBpm = Math.max(minBpm, Math.min(maxBpm, 120));
  const minLag = Math.max(2, Math.floor((60 * fps) / maxBpm));
  const maxLag = Math.min(numFrames - 2, Math.ceil((60 * fps) / minBpm));
  if (minLag > maxLag) {
    return { bpm: fallbackBpm, confidence: 0 };
  }

  const maxSearchLag = Math.min(numFrames - 1, maxLag * 2);
  // Measure background autocorrelation baseline across a broad 40-240 BPM band so narrow ranges (including minBpm === maxBpm) do not self-cancel.
  const baseMinLag = Math.max(2, Math.floor((60 * fps) / Math.max(240, maxBpm)));
  const baseMaxLag = Math.min(numFrames - 2, Math.ceil((60 * fps) / Math.min(40, minBpm)));
  const acMinLag = Math.max(1, Math.min(minLag >> 1, baseMinLag));
  const acMaxLag = Math.min(numFrames - 1, Math.max(maxSearchLag, baseMaxLag));
  const ac = new Float64Array(acMaxLag + 1);
  for (let lag = acMinLag; lag <= acMaxLag; lag++) {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    const limit = numFrames - lag;
    for (let t = 0; t < limit; t++) {
      const x = onsetEnv[t];
      const y = onsetEnv[t + lag];
      dot += x * y;
      normA += x * x;
      normB += y * y;
    }
    ac[lag] = normA > 0 && normB > 0 ? dot / Math.sqrt(normA * normB) : 0;
  }

  const medianStart = baseMinLag <= baseMaxLag ? Math.max(acMinLag, baseMinLag) : minLag;
  const medianEnd = baseMinLag <= baseMaxLag ? Math.min(acMaxLag, baseMaxLag) : maxLag;
  const slice: number[] = [];
  for (let lag = medianStart; lag <= medianEnd; lag++) {
    slice.push(ac[lag]);
  }
  slice.sort((a, b) => a - b);
  const medianAc = slice[slice.length >> 1] ?? 0;

  let bestLag = minLag;
  let bestScore = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpmAtLag = (60 * fps) / lag;
    const octaveDist = Math.log2(bpmAtLag / 120);
    const prior = Math.exp(-0.5 * (octaveDist / 0.55) ** 2);
    const dbl = lag * 2 <= maxSearchLag ? ac[lag * 2] : 0;
    const score = (0.75 * ac[lag] + 0.25 * dbl) * (0.55 + 0.45 * prior);
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  // Fold double-time metrical level up when half-lag retains >= 78% autocorrelation below 160 BPM.
  const doubleBpmLag = Math.round(bestLag / 2);
  if (
    doubleBpmLag >= minLag &&
    doubleBpmLag >= 2 &&
    (60 * fps) / doubleBpmLag <= Math.min(maxBpm, 160) &&
    ac[doubleBpmLag] >= 0.78 * ac[bestLag]
  ) {
    bestLag = doubleBpmLag;
  }

  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const y0 = ac[bestLag - 1];
    const y1 = ac[bestLag];
    const y2 = ac[bestLag + 1];
    const denom = 2 * (y0 - 2 * y1 + y2);
    if (Math.abs(denom) > 1e-9) {
      refinedLag = bestLag + Math.max(-0.5, Math.min(0.5, (y0 - y2) / denom));
    }
  }

  const bpm = Math.max(minBpm, Math.min(maxBpm, Math.round((60 * fps) / refinedLag)));
  const excessAc = Math.max(0, ac[bestLag] - medianAc) / Math.max(0.15, 1 - medianAc);
  const confidence = Math.max(0, Math.min(1, Number((excessAc * 1.35).toFixed(3))));
  return { bpm, confidence };
}

export class BeatDetectionEngine {
  private config: BeatDetectionConfig;
  private audioContext: AudioContext | OfflineAudioContext | null = null;

  constructor(config: Partial<BeatDetectionConfig> = {}) {
    const merged = { ...DEFAULT_BEAT_DETECTION_CONFIG, ...config };
    const rawMinBpm = Number.isFinite(merged.minBpm) ? merged.minBpm : DEFAULT_BEAT_DETECTION_CONFIG.minBpm;
    const rawMaxBpm = Number.isFinite(merged.maxBpm) ? merged.maxBpm : DEFAULT_BEAT_DETECTION_CONFIG.maxBpm;
    const rawSensitivity = Number.isFinite(merged.sensitivity)
      ? merged.sensitivity
      : DEFAULT_BEAT_DETECTION_CONFIG.sensitivity;
    const minBpm = Math.max(20, rawMinBpm);
    const maxBpm = Math.max(minBpm, rawMaxBpm);
    const sensitivity = Math.min(1, Math.max(0.05, rawSensitivity));
    this.config = {
      ...merged,
      minBpm,
      maxBpm,
      sensitivity,
    };
  }

  async analyzeAudioBuffer(
    audioBuffer: AudioBuffer,
  ): Promise<BeatAnalysisResult> {
    const sampleRate = audioBuffer.sampleRate;
    const rawDuration = audioBuffer.duration;
    const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0;
    const fallbackBpm = Math.max(this.config.minBpm, Math.min(this.config.maxBpm, 120));

    if (
      !Number.isFinite(sampleRate) ||
      sampleRate <= 0 ||
      !Number.isFinite(audioBuffer.length) ||
      audioBuffer.length <= 0 ||
      !Number.isFinite(audioBuffer.numberOfChannels) ||
      audioBuffer.numberOfChannels <= 0 ||
      duration <= 0
    ) {
      return { bpm: fallbackBpm, confidence: 0, beats: [], duration, downbeats: [] };
    }

    const monoSamples = mixToMono(audioBuffer);
    const { rms, peak } = measureSignalLevel(monoSamples);
    if (rms < 1e-4 || peak < 1e-3) {
      return { bpm: fallbackBpm, confidence: 0, beats: [], duration, downbeats: [] };
    }

    const frameSize = sampleRate >= 32000 ? 1024 : 512;
    const hopSize = frameSize >> 1;
    const fps = sampleRate / hopSize;
    const spectral = computeSpectralFluxEnvelope(monoSamples, sampleRate, frameSize, hopSize);
    if (!spectral) {
      return { bpm: fallbackBpm, confidence: 0, beats: [], duration, downbeats: [] };
    }

    const { onsetEnv, lowFlux } = spectral;
    const { bpm, confidence } = estimateTempoAndConfidence(
      onsetEnv,
      fps,
      this.config.minBpm,
      this.config.maxBpm,
    );
    if (confidence < 0.05) {
      return { bpm, confidence: 0, beats: [], duration, downbeats: [] };
    }

    const { beats, downbeats } = this.trackBeatsAndDownbeats(
      onsetEnv,
      lowFlux,
      bpm,
      fps,
      hopSize,
      sampleRate,
      duration,
    );

    return {
      bpm,
      confidence,
      beats,
      duration,
      downbeats,
    };
  }

  async analyzeFromBlob(blob: Blob): Promise<BeatAnalysisResult> {
    if (!this.audioContext) {
      this.audioContext = new AudioContext();
    }

    const arrayBuffer = await blob.arrayBuffer();
    const audioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
    return this.analyzeAudioBuffer(audioBuffer);
  }

  async analyzeFromUrl(url: string): Promise<BeatAnalysisResult> {
    const response = await fetch(url);
    const blob = await response.blob();
    return this.analyzeFromBlob(blob);
  }

  private trackBeatsAndDownbeats(
    onsetEnv: Float32Array,
    lowFlux: Float32Array,
    bpm: number,
    fps: number,
    hopSize: number,
    sampleRate: number,
    duration: number,
  ): { beats: Beat[]; downbeats: number[] } {
    const numFrames = onsetEnv.length;
    const period = (60 * fps) / bpm;
    const phaseSteps = Math.max(16, Math.round(period));

    let bestPhase = 0;
    let bestPhaseScore = -1;
    for (let step = 0; step < phaseSteps; step++) {
      const phi = (step / phaseSteps) * period;
      let score = 0;
      let count = 0;
      for (let f = phi; f < numFrames; f += period) {
        const idx = Math.round(f);
        const w =
          (onsetEnv[idx] ?? 0) +
          0.5 * ((onsetEnv[idx - 1] ?? 0) + (onsetEnv[idx + 1] ?? 0));
        score += w;
        count++;
      }
      const avg = count > 0 ? score / count : 0;
      if (avg > bestPhaseScore) {
        bestPhaseScore = avg;
        bestPhase = phi;
      }
    }

    const snapRadius = Math.max(1, Math.round(period * (0.08 + this.config.sensitivity * 0.14)));
    const rawBeats: Array<{ time: number; env: number; low: number }> = [];
    let maxEnv = 1e-6;

    for (let f = bestPhase; f < numFrames; f += period) {
      const center = Math.round(f);
      let bestIdx = center;
      let bestVal = onsetEnv[center] ?? 0;
      const startIdx = Math.max(0, center - snapRadius);
      const endIdx = Math.min(numFrames - 1, center + snapRadius);
      for (let j = startIdx; j <= endIdx; j++) {
        if (onsetEnv[j] > bestVal) {
          bestVal = onsetEnv[j];
          bestIdx = j;
        }
      }
      const time = (bestIdx * hopSize) / sampleRate;
      if (time < duration) {
        if (rawBeats.length > 0 && time <= rawBeats[rawBeats.length - 1].time + 1e-4) {
          continue;
        }
        if (bestVal > maxEnv) maxEnv = bestVal;
        rawBeats.push({ time, env: bestVal, low: lowFlux[bestIdx] ?? 0 });
      }
    }

    const beats: Beat[] = rawBeats.map((entry, index) => ({
      time: entry.time,
      strength: Math.max(0.2, Math.min(1, entry.env / maxEnv)),
      index,
    }));

    let bestBarPhase = 0;
    let bestBarScore = -1;
    const barPeriod = Math.min(4, Math.max(1, beats.length));
    for (let phase = 0; phase < barPeriod; phase++) {
      let score = 0;
      let count = 0;
      for (let i = phase; i < beats.length; i += 4) {
        score += beats[i].strength + rawBeats[i].low * 0.05;
        count++;
      }
      const avg = count > 0 ? score / count : 0;
      if (avg > bestBarScore) {
        bestBarScore = avg;
        bestBarPhase = phase;
      }
    }

    const downbeats: number[] = [];
    for (let i = bestBarPhase; i < beats.length; i += 4) {
      downbeats.push(beats[i].time);
    }

    return { beats, downbeats };
  }

  generateBeatMarkersAtInterval(
    bpm: number,
    duration: number,
    startTime: number = 0,
    beatsPerBar: number = 4,
  ): Beat[] {
    const beatInterval = 60 / bpm;
    const beats: Beat[] = [];
    let beatIndex = 0;

    for (let time = startTime; time < duration; time += beatInterval) {
      const isDownbeat = beatIndex % beatsPerBar === 0;
      beats.push({
        time,
        strength: isDownbeat ? 1 : 0.7,
        index: beatIndex,
      });
      beatIndex++;
    }

    return beats;
  }

  snapTimeToNearestBeat(
    time: number,
    beats: Beat[],
    snapThreshold: number = 0.1,
  ): number {
    if (beats.length === 0) return time;

    let nearest = beats[0];
    let minDist = Math.abs(beats[0].time - time);

    for (const beat of beats) {
      const dist = Math.abs(beat.time - time);
      if (dist < minDist) {
        minDist = dist;
        nearest = beat;
      }
    }

    return minDist <= snapThreshold ? nearest.time : time;
  }

  getBeatsInRange(beats: Beat[], startTime: number, endTime: number): Beat[] {
    return beats.filter((b) => b.time >= startTime && b.time <= endTime);
  }

  dispose(): void {
    if (this.audioContext && "close" in this.audioContext && typeof this.audioContext.close === "function") {
      void this.audioContext.close();
      this.audioContext = null;
    }
  }
}

let beatDetectionEngineInstance: BeatDetectionEngine | null = null;

export function getBeatDetectionEngine(): BeatDetectionEngine {
  if (!beatDetectionEngineInstance) {
    beatDetectionEngineInstance = new BeatDetectionEngine();
  }
  return beatDetectionEngineInstance;
}
