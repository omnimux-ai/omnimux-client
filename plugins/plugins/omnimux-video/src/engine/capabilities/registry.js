import * as probe from './probe.js'
import * as trim from './trim.js'
import * as crop from './crop.js'
import * as merge from './merge.js'
import * as split from './split.js'
import * as audio from './audio.js'
import * as audioAnalyze from './audio-analyze.js'
import * as audioStems from './audio-stems.js'
import * as thumb from './thumb.js'
import * as inline from './inline.js'
import * as scene from './scene.js'
import * as unitSplit from './unit-split.js'
import * as retime from './retime.js'
import * as compare from './compare.js'
import * as forensics from './forensics.js'
import * as survey from './survey.js'
import * as cleanRegion from './clean-region.js'
import * as drivePrep from './drive-prep.js'
import * as slideshow from './slideshow.js'
import * as videoExport from './export.js'
import * as depth from './depth.js'
import * as matting from './matting.js'
import * as audioMix from './audio-mix.js'

/**
 * Slug registry: every capability module exposes
 * `{ slug, timeoutMs, destKind, validate, execute }` and optionally
 * `{ resolveDestKind, missingDestHint }`.
 */
export const CAPABILITIES = {
  media_metadata: probe,
  video_trim: trim,
  video_crop: crop,
  video_merge: merge,
  video_split: split,
  audio_extract: audio.extract,
  audio_prepare: audio.prepare,
  audio_analyze: audioAnalyze,
  audio_stems: audioStems,
  video_thumbnail_extract: thumb,
  video_inline_analysis_prepare: inline,
  video_scene_detect: scene,
  video_unit_split: unitSplit,
  video_retime: retime,
  video_compare: compare,
  video_forensics: forensics,
  video_survey: survey,
  video_clean_region: cleanRegion,
  video_drive_prep: drivePrep,
  slideshow_export: slideshow,
  video_export: videoExport,
  video_depth: depth,
  video_matting: matting,
  video_audio_mix: audioMix,
}

export const SLUGS = Object.keys(CAPABILITIES)
