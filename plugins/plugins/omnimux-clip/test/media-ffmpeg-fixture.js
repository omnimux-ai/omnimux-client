import { readFileSync, writeFileSync } from 'node:fs'
import { extname } from 'node:path'

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const FREE_LOUDNORM_BOX = Buffer.from([
  0x00, 0x00, 0x00, 0x10,
  0x66, 0x72, 0x65, 0x65,
  0x6c, 0x6f, 0x75, 0x64,
  0x6e, 0x6f, 0x72, 0x6d,
])

export function makeMinimalJpeg(width, height) {
  const exact = Buffer.alloc(19)
  exact[0] = 0xff
  exact[1] = 0xd8
  exact[2] = 0xff
  exact[3] = 0xc0
  exact.writeUInt16BE(11, 4)
  exact[6] = 8
  exact.writeUInt16BE(Math.max(1, Math.min(65535, Math.round(height))), 7)
  exact.writeUInt16BE(Math.max(1, Math.min(65535, Math.round(width))), 9)
  exact[11] = 1
  exact[12] = 1
  exact[13] = 0x11
  exact[14] = 0
  exact[15] = 0
  exact[16] = 0
  exact[17] = 0xff
  exact[18] = 0xd9
  return exact
}

function flagValue(args, flag) {
  const idx = args.indexOf(flag)
  return idx >= 0 ? args.at(idx + 1) : undefined
}

function probeForPath(filePath, overrides = {}) {
  const ext = extname(String(filePath || '')).toLowerCase()
  const baseName = String(filePath || '')
  if (overrides.probes && Object.hasOwn(overrides.probes, baseName)) {
    return Object.getOwnPropertyDescriptor(overrides.probes, baseName)?.value
  }
  if (ext === '.wav' || ext === '.mp3' || ext === '.aac' || ext === '.m4a' || baseName.includes('voice') || baseName.includes('audio')) {
    return {
      streams: [{ codec_type: 'audio', codec_name: 'pcm_s16le' }],
      format: { duration: '1.000' },
    }
  }
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || baseName.includes('poster') || baseName.includes('image')) {
    return {
      streams: [{ codec_type: 'video', codec_name: 'png', width: 800, height: 450 }],
      format: {},
    }
  }
  return {
    streams: [
      { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 640, height: 360, avg_frame_rate: '24/1', r_frame_rate: '24/1', duration: '3.000' },
      { codec_type: 'audio', codec_name: 'aac' },
    ],
    format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '3.000' },
  }
}

export function createFakeMediaFfmpeg({
  supportsDrawtext = true,
  drawtextFailsAtRuntime = false,
  blurdetectUnsupported = false,
  sceneCutTimes = [1.25, 2.4],
  signalStats = { yavg: 118.4, satavg: 64.2, ydif: 8.5 },
  blurScore = 4.66,
  probes = {},
  loudnessStats = {},
  loudnessFailPass1 = false,
  loudnessFailPass2 = false,
  verifyDecodeFrames,
  verifyDecodeFail = false,
  verifyDecodeStderr = 'Error while decoding stream #0:0: Invalid data found when processing input',
  verifySeekFail = false,
  verifySeekFailAt = null,
} = {}) {
  const calls = []
  const generatedProbes = new Map()
  let lastCellDims = { w: 320, h: 180 }

  function recordScaledProbe(inputPath, outPath, vf) {
    const scaleMatch = /scale=(\d+):(-?\d+)/.exec(vf)
    if (!scaleMatch) return
    const w = Number(scaleMatch[1])
    const h = Number(scaleMatch[2]) > 0 ? Number(scaleMatch[2]) : Math.max(2, Math.floor((w * 9) / 16 / 2) * 2)
    lastCellDims = { w, h }
    const srcProbe = probeForPath(inputPath, { probes })
    generatedProbes.set(outPath, {
      ...srcProbe,
      streams: (srcProbe.streams ?? []).map((stream) => (
        stream.codec_type === 'video' ? { ...stream, width: w, height: h } : stream
      )),
    })
  }

  function runChild(cmd, args) {
    calls.push({ cmd, args: [...args] })
    const result = (async () => {
      if (cmd.endsWith('ffprobe')) {
        if (flagValue(args, '-protocol_whitelist') !== 'file,pipe') {
          return { code: 1, stdout: '', stderr: 'Missing -protocol_whitelist file,pipe on ffprobe' }
        }
        const filePath = args.at(-1)
        const dynamicProbe = generatedProbes.get(String(filePath || ''))
        return {
          code: 0,
          stdout: JSON.stringify(dynamicProbe ?? probeForPath(filePath, { probes })),
          stderr: '',
        }
      }

      if (args.includes('-filters')) {
        const filters = [
          'scale            V->V       Scale the input video size.',
          'tile             V->V       Tile several successive frames together.',
          ...(supportsDrawtext ? ['drawtext         V->V       Draw text on top of video frames.'] : []),
        ].join('\n')
        return { code: 0, stdout: filters, stderr: '' }
      }

      const iIdx = args.indexOf('-i')
      if (iIdx >= 0) {
        const wlIdx = args.indexOf('-protocol_whitelist')
        if (wlIdx < 0 || wlIdx > iIdx || flagValue(args, '-protocol_whitelist') !== 'file,pipe') {
          return { code: 1, stdout: '', stderr: 'Missing -protocol_whitelist file,pipe before -i' }
        }
      }

      const af = String(flagValue(args, '-af') || '')
      if (af.includes('loudnorm=')) {
        const isPass1 = flagValue(args, '-f') === 'null'
        if (isPass1) {
          if (loudnessFailPass1) {
            return { code: 1, stdout: '', stderr: 'Simulated loudnorm pass 1 error' }
          }
          const stats = {
            input_i: '-24.30',
            input_tp: '-5.10',
            input_lra: '4.20',
            input_thresh: '-34.50',
            target_offset: '-0.80',
            ...loudnessStats,
          }
          return {
            code: 0,
            stdout: '',
            stderr: `[Parsed_loudnorm_0 @ 0x0]\n${JSON.stringify(stats, null, 2)}\n`,
          }
        }
        if (loudnessFailPass2) {
          return { code: 1, stdout: '', stderr: 'Simulated loudnorm pass 2 error' }
        }
        const inputPath = flagValue(args, '-i')
        const outPath = args.at(-1)
        if (inputPath && outPath) {
          const inputBytes = readFileSync(inputPath)
          writeFileSync(outPath, Buffer.concat([inputBytes, FREE_LOUDNORM_BOX]))
          recordScaledProbe(inputPath, outPath, String(flagValue(args, '-vf') || ''))
        }
        return { code: 0, stdout: '', stderr: 'Output #0, mp4' }
      }

      const outFormat = flagValue(args, '-f')
      if (outFormat === 'null' && args.at(-1) === '-' && !af.includes('loudnorm=') && args.includes('-progress')) {
        if (verifyDecodeFail) {
          return { code: 1, stdout: '', stderr: verifyDecodeStderr }
        }
        const inputPath = flagValue(args, '-i')
        const probe = probeForPath(inputPath, { probes })
        const videoStream = (probe?.streams ?? []).find((s) => s.codec_type === 'video')
        const duration = Number(videoStream?.duration ?? probe?.format?.duration ?? 0)
        const rateStr = String(videoStream?.avg_frame_rate ?? videoStream?.r_frame_rate ?? '24/1')
        const parts = rateStr.split('/').map(Number)
        const fps = parts.length === 2 && parts[1] > 0 ? parts[0] / parts[1] : (parts[0] || 24)
        const frames = verifyDecodeFrames !== undefined
          ? verifyDecodeFrames
          : Math.max(1, Math.round(duration * fps))
        return {
          code: 0,
          stdout: `frame=${frames}\nprogress=end\n`,
          stderr: '',
        }
      }

      if (outFormat === 'framemd5' && args.at(-1) === 'pipe:1') {
        const seekAt = flagValue(args, '-ss')
        const shouldFail = verifySeekFail
          || (verifySeekFailAt !== null && Number(seekAt) === Number(verifySeekFailAt))
          || (typeof verifySeekFailAt === 'function' && verifySeekFailAt(Number(seekAt)))
        if (shouldFail) {
          return { code: 1, stdout: '', stderr: `Error while decoding frame at ${seekAt}s` }
        }
        return {
          code: 0,
          stdout: '#format: frame checksums\n#version: 2\n0,          0,          0,        1,      384, 449f1aa73405fb30c333533ce279a095\n',
          stderr: '',
        }
      }

      const vf = String(flagValue(args, '-vf') || '')
      if (drawtextFailsAtRuntime && vf.includes('drawtext=')) {
        return { code: 1, stdout: '', stderr: 'No such filter: drawtext' }
      }
      if (vf.includes('showinfo') && vf.includes('select=')) {
        const lines = sceneCutTimes.map((sec, idx) =>
          `[Parsed_showinfo_1 @ 0x1] n:${String(idx).padStart(4, ' ')} pts:${Math.round(sec * 1000)} pts_time:${sec} duration:100 duration_time:0.1 fmt:yuv420p`,
        )
        return { code: 0, stdout: '', stderr: lines.join('\n') }
      }
      if (vf.includes('signalstats')) {
        const lines = [
          '[Parsed_metadata_3 @ 0x1] frame:0 pts:0 pts_time:0',
          `[Parsed_metadata_3 @ 0x1] lavfi.signalstats.YAVG=${signalStats.yavg}`,
          `[Parsed_metadata_3 @ 0x1] lavfi.signalstats.SATAVG=${signalStats.satavg}`,
          '[Parsed_metadata_3 @ 0x1] lavfi.signalstats.YDIF=0',
          '[Parsed_metadata_3 @ 0x1] frame:1 pts:1 pts_time:1',
          `[Parsed_metadata_3 @ 0x1] lavfi.signalstats.YAVG=${signalStats.yavg}`,
          `[Parsed_metadata_3 @ 0x1] lavfi.signalstats.SATAVG=${signalStats.satavg}`,
          `[Parsed_metadata_3 @ 0x1] lavfi.signalstats.YDIF=${signalStats.ydif}`,
        ]
        return { code: 0, stdout: '', stderr: lines.join('\n') }
      }
      if (vf.includes('blurdetect')) {
        if (blurdetectUnsupported) {
          return { code: 1, stdout: '', stderr: 'No such filter: blurdetect' }
        }
        return {
          code: 0,
          stdout: '',
          stderr: [
            `[Parsed_metadata_3 @ 0x1] lavfi.blur=${blurScore}`,
            `[Parsed_blurdetect_2 @ 0x2] blur mean: ${blurScore}`,
          ].join('\n'),
        }
      }

      const scaleMatch = /scale=(\d+):(-?\d+)/.exec(vf)
      if (scaleMatch) {
        const w = Number(scaleMatch[1])
        const h = Number(scaleMatch[2]) > 0 ? Number(scaleMatch[2]) : Math.max(2, Math.floor((w * 9) / 16 / 2) * 2)
        lastCellDims = { w, h }
      }

      const outPath = args.at(-1)
      if (outPath && outPath.endsWith('.png')) {
        writeFileSync(outPath, PNG_HEADER)
      } else if (outPath && outPath.endsWith('.jpg')) {
        const tileMatch = /tile=(\d+)x(\d+):padding=(\d+):margin=(\d+)/.exec(vf)
        if (tileMatch) {
          const cols = Number(tileMatch[1])
          const rows = Number(tileMatch[2])
          const padding = Number(tileMatch[3])
          const margin = Number(tileMatch[4])
          const width = cols * lastCellDims.w + Math.max(0, cols - 1) * padding + margin * 2
          const height = rows * lastCellDims.h + Math.max(0, rows - 1) * padding + margin * 2
          writeFileSync(outPath, makeMinimalJpeg(width, height))
        } else {
          writeFileSync(outPath, makeMinimalJpeg(lastCellDims.w, lastCellDims.h))
        }
      } else if (outPath && outPath.endsWith('.mp4')) {
        const inputPath = flagValue(args, '-i')
        if (inputPath) {
          writeFileSync(outPath, readFileSync(inputPath))
          recordScaledProbe(inputPath, outPath, vf)
        }
      }
      return { code: 0, stdout: '', stderr: '' }
    })()

    return {
      child: { kill() {} },
      done: result,
    }
  }

  return {
    bin: { ffmpeg: 'fake-ffmpeg', ffprobe: 'fake-ffprobe', version: '7.1.1', missing: false },
    runChild,
    calls,
  }
}
