/**
 * Bounded pure-TypeScript RTF text extractor used when LibreOffice is unavailable.
 * Extracts clean paragraph text while discarding control groups such as fonttbl,
 * colortbl, stylesheet, pict, and object streams.
 * @module omnimux-viewer/sidebar-rtf
 */

export const RTF_MAX_BYTES = 4 * 1024 * 1024

const SKIP_GROUPS = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'header',
  'headerl',
  'headerr',
  'headerf',
  'footer',
  'footerl',
  'footerr',
  'footerf',
  'generator',
  'listtable',
  'listoverridetable',
  'rsidtbl',
  'xmlnstbl',
  'themedata',
  'colorschememapping',
  'datastore',
  'latentstyles',
])

/**
 * Extract readable plain text paragraphs from an RTF buffer.
 */
export function extractRtfText(buffer: Uint8Array): { text: string; truncated: boolean } {
  const truncated = buffer.byteLength > RTF_MAX_BYTES
  const slice = truncated ? buffer.subarray(0, RTF_MAX_BYTES) : buffer
  const raw = Buffer.from(slice).toString('latin1')
  const out: string[] = []
  const stack: { skip: boolean; uc: number }[] = [{ skip: false, uc: 1 }]
  let skipChars = 0
  let i = 0

  while (i < raw.length) {
    const ch = raw[i]!
    if (ch === '{') {
      const parent = stack[stack.length - 1]!
      stack.push({ skip: parent.skip, uc: parent.uc })
      i++
      continue
    }
    if (ch === '}') {
      if (stack.length > 1) stack.pop()
      i++
      continue
    }
    const frame = stack[stack.length - 1]!
    if (ch === '\\') {
      i++
      if (i >= raw.length) break
      const next = raw[i]!
      if (next === '*') {
        frame.skip = true
        i++
        continue
      }
      if (next === '\\' || next === '{' || next === '}') {
        if (!frame.skip) {
          if (skipChars > 0) skipChars--
          else out.push(next)
        }
        i++
        continue
      }
      if (next === '\'') {
        const hex = raw.slice(i + 1, i + 3)
        i += 3
        if (!frame.skip && /^[0-9a-fA-F]{2}$/.test(hex)) {
          if (skipChars > 0) skipChars--
          else out.push(Buffer.from([parseInt(hex, 16)]).toString('latin1'))
        }
        continue
      }
      if (next === '~') {
        if (!frame.skip && skipChars === 0) out.push(' ')
        i++
        continue
      }
      if (next === '\n' || next === '\r') {
        if (!frame.skip) out.push('\n')
        i++
        continue
      }
      const match = /^([a-zA-Z]+)(-?\d+)? ?/.exec(raw.slice(i, i + 40))
      if (!match) {
        i++
        continue
      }
      const word = match[1]!
      const param = match[2] !== undefined ? parseInt(match[2], 10) : undefined
      i += match[0].length

      if (SKIP_GROUPS.has(word)) {
        frame.skip = true
        continue
      }
      if (word === 'uc' && param !== undefined && param >= 0 && param <= 16) {
        frame.uc = param
        continue
      }
      if (frame.skip) continue
      if (word === 'par' || word === 'line' || word === 'row') {
        out.push('\n')
      } else if (word === 'tab' || word === 'cell') {
        out.push('\t')
      } else if (word === 'u' && param !== undefined) {
        const codePoint = param < 0 ? param + 65536 : param
        out.push(String.fromCharCode(codePoint))
        skipChars = frame.uc
      } else if (word === 'emdash') {
        out.push('—')
      } else if (word === 'endash') {
        out.push('–')
      } else if (word === 'bullet') {
        out.push('•')
      } else if (word === 'lquote') {
        out.push('‘')
      } else if (word === 'rquote') {
        out.push('’')
      } else if (word === 'ldblquote') {
        out.push('“')
      } else if (word === 'rdblquote') {
        out.push('”')
      }
      continue
    }
    if (ch === '\r' || ch === '\n') {
      i++
      continue
    }
    if (!frame.skip) {
      if (skipChars > 0) skipChars--
      else out.push(ch)
    }
    i++
  }

  const text = out.join('').replace(/\n{3,}/g, '\n\n').trim()
  return { text, truncated }
}
