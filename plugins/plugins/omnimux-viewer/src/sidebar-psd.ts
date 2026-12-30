/**
 * Bounded pure-TypeScript Adobe PSD composite-image decoder -> PNG buffer.
 * Supports PSD version 1 (`8BPS`), Grayscale (mode 1) and RGB (mode 3),
 * 8-bit / 16-bit depth, raw (compression 0) and PackBits RLE (compression 1).
 * Returns `null` for unsupported modes (e.g. CMYK/Lab) so callers may fall back.
 * @module omnimux-viewer/sidebar-psd
 */

import { deflateSync } from 'node:zlib'

export const PSD_MAX_FILE_BYTES = 100 * 1024 * 1024
export const PSD_MAX_DIMENSION = 16_384
export const PSD_MAX_PIXELS = 16 * 1024 * 1024

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const chunk = Buffer.alloc(12 + data.length)
  chunk.writeUInt32BE(data.length, 0)
  chunk.write(type, 4, 4, 'ascii')
  chunk.set(data, 8)
  const crc = crc32(chunk.subarray(4, 8 + data.length))
  chunk.writeUInt32BE(crc, 8 + data.length)
  return chunk
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const rowStride = width * 4
  const raw = Buffer.alloc((rowStride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (rowStride + 1)] = 0 // filter: none
    raw.set(rgba.subarray(y * rowStride, (y + 1) * rowStride), y * (rowStride + 1) + 1)
  }
  const compressed = deflateSync(raw, { level: 3 })
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', new Uint8Array(0)),
  ])
}

function decodePackBitsRow(src: Uint8Array, offset: number, end: number, out: Uint8Array, outOffset: number, expectedLen: number): number {
  let inPos = offset
  let written = 0
  while (written < expectedLen && inPos < end) {
    let n = src[inPos++]!
    if (n > 127) n -= 256
    if (n >= 0) {
      const count = n + 1
      if (inPos + count > end || written + count > expectedLen) break
      out.set(src.subarray(inPos, inPos + count), outOffset + written)
      inPos += count
      written += count
    } else if (n !== -128) {
      const count = 1 - n
      if (inPos >= end || written + count > expectedLen) break
      const val = src[inPos++]!
      out.fill(val, outOffset + written, outOffset + written + count)
      written += count
    }
  }
  return inPos
}

/**
 * Decode a PSD composite image into a PNG buffer.
 * Returns `null` if the buffer is not a supported RGB/Grayscale 8/16-bit PSD v1.
 */
export function decodePsdToPngBuffer(buffer: Uint8Array): Buffer | null {
  if (buffer.byteLength < 26 || buffer.byteLength > PSD_MAX_FILE_BYTES) return null
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  if (
    buffer[0] !== 0x38 || buffer[1] !== 0x42 || buffer[2] !== 0x50 || buffer[3] !== 0x53 // "8BPS"
  ) {
    return null
  }
  const version = view.getUint16(4, false)
  if (version !== 1) return null
  const channels = view.getUint16(12, false)
  const height = view.getUint32(14, false)
  const width = view.getUint32(18, false)
  const depth = view.getUint16(22, false)
  const colorMode = view.getUint16(24, false)

  if (width === 0 || height === 0 || width > PSD_MAX_DIMENSION || height > PSD_MAX_DIMENSION) return null
  if (width * height > PSD_MAX_PIXELS) return null
  if (depth !== 8 && depth !== 16) return null
  if (colorMode !== 1 && colorMode !== 3) return null // Grayscale or RGB only
  if (colorMode === 1 && channels < 1) return null
  if (colorMode === 3 && channels < 3) return null

  let pos = 26
  const skipSection = (): boolean => {
    if (pos + 4 > buffer.byteLength) return false
    const len = view.getUint32(pos, false)
    pos += 4 + len
    return pos <= buffer.byteLength
  }
  if (!skipSection()) return null // Color Mode Data
  if (!skipSection()) return null // Image Resources
  if (!skipSection()) return null // Layer and Mask Info

  if (pos + 2 > buffer.byteLength) return null
  const compression = view.getUint16(pos, false)
  pos += 2

  const bytesPerSample = depth === 16 ? 2 : 1
  const rowBytes = width * bytesPerSample
  const planeBytes = rowBytes * height
  const totalPlanes = Math.min(channels, colorMode === 1 ? 2 : 4)
  const planeData = new Uint8Array(planeBytes * totalPlanes)

  if (compression === 0) {
    if (pos + planeBytes * totalPlanes > buffer.byteLength) return null
    planeData.set(buffer.subarray(pos, pos + planeBytes * totalPlanes))
  } else if (compression === 1) {
    const rowCount = channels * height
    if (pos + rowCount * 2 > buffer.byteLength) return null
    const counts = new Uint16Array(rowCount)
    for (let i = 0; i < rowCount; i++) {
      counts[i] = view.getUint16(pos + i * 2, false)
    }
    pos += rowCount * 2
    for (let c = 0; c < channels; c++) {
      for (let y = 0; y < height; y++) {
        const len = counts[c * height + y]!
        if (pos + len > buffer.byteLength) return null
        if (c < totalPlanes) {
          decodePackBitsRow(buffer, pos, pos + len, planeData, c * planeBytes + y * rowBytes, rowBytes)
        }
        pos += len
      }
    }
  } else {
    return null
  }

  const pixelCount = width * height
  const rgba = new Uint8Array(pixelCount * 4)
  const readSample = (plane: number, idx: number): number => {
    // PSD stores big-endian samples, so byteOffset holds the high 8 bits for both 8-bit and 16-bit depth.
    return planeData[plane * planeBytes + idx * bytesPerSample]!
  }

  for (let i = 0; i < pixelCount; i++) {
    const out = i * 4
    if (colorMode === 1) {
      const g = readSample(0, i)
      rgba[out] = g
      rgba[out + 1] = g
      rgba[out + 2] = g
      rgba[out + 3] = totalPlanes >= 2 ? readSample(1, i) : 255
    } else {
      rgba[out] = readSample(0, i)
      rgba[out + 1] = readSample(1, i)
      rgba[out + 2] = readSample(2, i)
      rgba[out + 3] = totalPlanes >= 4 ? readSample(3, i) : 255
    }
  }

  return encodeRgbaPng(width, height, rgba)
}
