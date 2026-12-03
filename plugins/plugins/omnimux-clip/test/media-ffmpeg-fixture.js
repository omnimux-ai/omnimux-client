import { writeFileSync } from 'node:fs'
import { extname } from 'node:path'

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function makeMinimalJpeg(width, height) {
  const buf = Buffer.alloc(19)
  buf[0] = 0xff
  buf[1] = 0xd8
  buf[2] = 0xff
  buf[3] = 0xc0
  buf.writeUInt16BE(11, 4)
  buf[6] = 8
  buf.writeUInt16BE(Math.max(1, Math.min(65535, Math.round(height))), 7)
  buf.writeUInt16BE(Math.max(1, Math.min(65535, Math.round(width))), 9)
  buf[11] = 1
  buf[12] = 1
  buf[13] = 0x11
  buf[14] = 0
  buf[15] = 0xff
  buf[16] = 0xd9
  // Wait: keep strict 19 bytes cleanly aligned with SOF0 length 11 (2 len + 1 prec + 2 h + 2 w + 1 comp + 3 params = 11)
  // SOF0 marker ends at offset 17; EOI at 17..18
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

function probeForPath(filePath, overrides = {}) {
  const ext = extname(String(filePath || '')).toLowerCase()
  const baseName = String(filePath || '')
  if (overrides.probes && overrides.probes[baseName]) {
    return overrides.probes[baseName]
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
      { codec_type: 'video', codec_name: 'h264', width: 640, height: 360, avg_frame_rate: '24/1', r_frame_rate: '24/1' },
      { codec_type: 'audio', codec_name: 'aac' },
    ],
    format: { duration: '3.000' },
  }
}

export function createFakeMediaFfmpeg({
  supportsDrawtext = true,
  drawtextFailsAtRuntime = false,
  probes = {},
} = {}) {
  const calls = []
  let lastCellDims = { w: 320, h: 180 }

  function runChild(cmd, args) {
    calls.push({ cmd, args: [...args] })
    const result = (async () => {
      if (cmd.endsWith('ffprobe')) {
        const wlIdx = args.indexOf('-protocol_whitelist')
        if (wlIdx < 0 || args[wlIdx + 1] !== 'file,pipe') {
          return { code: 1, stdout: '', stderr: 'Missing -protocol_whitelist file,pipe on ffprobe' }
        }
        const filePath = args[args.length - 1]
        return {
          code: 0,
          stdout: JSON.stringify(probeForPath(filePath, { probes })),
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
        if (wlIdx < 0 || wlIdx > iIdx || args[wlIdx + 1] !== 'file,pipe') {
          return { code: 1, stdout: '', stderr: 'Missing -protocol_whitelist file,pipe before -i' }
        }
      }

      const vfIdx = args.indexOf('-vf')
      const vf = vfIdx >= 0 ? String(args[vfIdx + 1] || '') : ''
      if (drawtextFailsAtRuntime && vf.includes('drawtext=')) {
        return { code: 1, stdout: '', stderr: 'No such filter: drawtext' }
      }

      const scaleMatch = /scale=(\d+):(-?\d+)/.exec(vf)
      if (scaleMatch) {
        const w = Number(scaleMatch[1])
        const h = Number(scaleMatch[2]) > 0 ? Number(scaleMatch[2]) : Math.max(2, Math.floor((w * 9) / 16 / 2) * 2)
        lastCellDims = { w, h }
      }

      const outPath = args[args.length - 1]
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
