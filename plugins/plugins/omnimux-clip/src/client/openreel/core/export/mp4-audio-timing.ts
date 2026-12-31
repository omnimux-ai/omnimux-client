interface Box { type: string; bytes: Uint8Array }
const decoder = new TextDecoder();

function children(bytes: Uint8Array): Box[] {
  const boxes: Box[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 8; offset < bytes.length;) {
    if (offset + 8 > bytes.length) throw new Error("Incomplete MP4 timing metadata.");
    const size = view.getUint32(offset);
    if (size < 8 || offset + size > bytes.length) throw new Error("Invalid MP4 timing metadata.");
    boxes.push({ type: decoder.decode(bytes.subarray(offset + 4, offset + 8)), bytes: bytes.slice(offset, offset + size) });
    offset += size;
  }
  return boxes;
}

function box(type: string, payloads: Uint8Array[]): Uint8Array {
  const size = 8 + payloads.reduce((total, bytes) => total + bytes.length, 0);
  const bytes = new Uint8Array(size);
  new DataView(bytes.buffer).setUint32(0, size);
  bytes.set(new TextEncoder().encode(type), 4);
  let offset = 8;
  for (const payload of payloads) { bytes.set(payload, offset); offset += payload.length; }
  return bytes;
}

function view(bytes: Uint8Array): DataView { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
function timescale(header: Uint8Array): number { return view(header).getUint32(header[8] === 1 ? 28 : 20); }
function duration(header: Uint8Array, track = false): number {
  const offset = track ? (header[8] === 1 ? 36 : 28) : (header[8] === 1 ? 32 : 24);
  return header[8] === 1 ? Number(view(header).getBigUint64(offset)) : view(header).getUint32(offset);
}
function setDuration(header: Uint8Array, value: number, track = false): void {
  const offset = track ? (header[8] === 1 ? 36 : 28) : (header[8] === 1 ? 32 : 24);
  if (header[8] === 1) view(header).setBigUint64(offset, BigInt(value));
  else {
    if (value > 0xffffffff) throw new Error("MP4 duration exceeds the timing header capacity.");
    view(header).setUint32(offset, value);
  }
}

const MEDIA_RATE_ONE = 0x00010000;

function findTopLevelBox(bytes: Uint8Array, targetType: string): Uint8Array | null {
  const boxView = view(bytes);
  for (let offset = 0; offset < bytes.length;) {
    if (offset + 8 > bytes.length) throw new Error("Incomplete MP4 timing metadata.");
    const size32 = boxView.getUint32(offset);
    let size = size32;
    let headerSize = 8;
    if (size32 === 1) {
      if (offset + 16 > bytes.length) throw new Error("Incomplete MP4 timing metadata.");
      const size64 = boxView.getBigUint64(offset + 8);
      if (size64 > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Invalid MP4 timing metadata.");
      size = Number(size64);
      headerSize = 16;
    } else if (size32 === 0) {
      size = bytes.length - offset;
    }
    if (size < headerSize || offset + size > bytes.length) throw new Error("Invalid MP4 timing metadata.");
    if (decoder.decode(bytes.subarray(offset + 4, offset + 8)) === targetType) {
      if (headerSize !== 8) throw new Error("Unsupported extended MP4 timing header.");
      return bytes.slice(offset, offset + size);
    }
    offset += size;
  }
  return null;
}

function readSingleMediaEdit(elst: Uint8Array): { mediaTime: number; segmentDuration: bigint } | null {
  if (elst.length < 16) return null;
  const version = elst[8];
  if (version !== 0 && version !== 1) return null;
  const elstView = view(elst);
  if (elstView.getUint32(12) !== 1) return null;
  const expectedLength = version === 1 ? 36 : 28;
  if (elst.length !== expectedLength) return null;
  const segmentDuration = version === 1 ? elstView.getBigUint64(16) : BigInt(elstView.getUint32(16));
  const mediaTime = version === 1 ? elstView.getBigInt64(24) : BigInt(elstView.getInt32(20));
  const mediaRate = elstView.getInt32(version === 1 ? 32 : 24);
  if (mediaTime < 0n || mediaTime > BigInt(Number.MAX_SAFE_INTEGER) || mediaRate !== MEDIA_RATE_ONE) return null;
  return { mediaTime: Number(mediaTime), segmentDuration };
}

function parseSingleAudioEdit(trackChildren: Box[]): { hasEdit: false } | { hasEdit: true; mediaTime: number; segmentDuration: bigint } | null {
  const editBoxes = trackChildren.filter((child) => child.type === "edts");
  if (editBoxes.length === 0) return { hasEdit: false };
  if (editBoxes.length !== 1) return null;
  const edtsChildren = children(editBoxes[0]!.bytes);
  if (edtsChildren.length !== 1 || edtsChildren[0]!.type !== "elst") return null;
  const parsed = readSingleMediaEdit(edtsChildren[0]!.bytes);
  if (!parsed) return null;
  return { hasEdit: true, mediaTime: parsed.mediaTime, segmentDuration: parsed.segmentDuration };
}

/**
 * Returns the leading edit-list media offset (in seconds) applied to the single audio track,
 * or 0 when the container has no `edts`/`elst`. Fails closed on multi-entry, empty, or non-1x edits.
 */
export function readMp4AudioEditOffsetSeconds(mp4Bytes: Uint8Array): number {
  const moov = findTopLevelBox(mp4Bytes, "moov");
  if (!moov) return 0;
  let audioTracks = 0;
  let offsetSeconds = 0;
  for (const track of children(moov).filter((child) => child.type === "trak")) {
    const trackChildren = children(track.bytes);
    const media = trackChildren.find((child) => child.type === "mdia");
    if (!media) continue;
    const mediaChildren = children(media.bytes);
    const handler = mediaChildren.find((child) => child.type === "hdlr");
    if (!handler || decoder.decode(handler.bytes.subarray(16, 20)) !== "soun") continue;
    audioTracks++;
    const edit = parseSingleAudioEdit(trackChildren);
    if (!edit) throw new Error("Unsupported MP4 audio edit list.");
    if (edit.hasEdit) {
      const mediaHeader = mediaChildren.find((child) => child.type === "mdhd");
      if (!mediaHeader) throw new Error("MP4 audio timing header is missing.");
      const mediaScale = timescale(mediaHeader.bytes);
      if (mediaScale <= 0) throw new Error("Invalid MP4 audio timescale.");
      offsetSeconds = edit.mediaTime / mediaScale;
    }
  }
  if (audioTracks > 1) throw new Error("Expected one mixed audio track in the MP4 export.");
  return offsetSeconds;
}

/** Preserve all encoded samples and offsets; tell players to skip measured AAC priming and end padding. */
export function applyMp4AudioTiming(moov: Uint8Array, primingSamples: number, sampleRate: number, audioFrames: number): Uint8Array {
  if (![primingSamples, audioFrames].every((value) => Number.isSafeInteger(value) && value >= 0) || !Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error("Invalid audio timing.");
  const movieChildren = children(moov);
  const movieHeader = movieChildren.find((child) => child.type === "mvhd");
  if (!movieHeader) throw new Error("MP4 movie timing header is missing.");
  const movieScale = timescale(movieHeader.bytes);
  let audioTracks = 0;
  for (const track of movieChildren.filter((child) => child.type === "trak")) {
    const trackChildren = children(track.bytes);
    const media = trackChildren.find((child) => child.type === "mdia");
    if (!media) continue;
    const mediaChildren = children(media.bytes);
    const handler = mediaChildren.find((child) => child.type === "hdlr");
    if (!handler || decoder.decode(handler.bytes.subarray(16, 20)) !== "soun") continue;
    // mediabunny >= 1.66 emits a single-entry priming-trim edit list; replace it in place,
    // while failing closed on multi-entry, empty-edit, or non-1x edit lists.
    const existingEdit = parseSingleAudioEdit(trackChildren);
    if (!existingEdit) throw new Error("MP4 audio already contains an edit list.");
    const mediaHeader = mediaChildren.find((child) => child.type === "mdhd");
    const trackHeader = trackChildren.find((child) => child.type === "tkhd");
    if (!mediaHeader || !trackHeader) throw new Error("MP4 audio timing header is missing.");
    const segmentDuration = Math.round(audioFrames / sampleRate * movieScale);
    const mediaStart = Math.round(primingSamples / sampleRate * timescale(mediaHeader.bytes));
    const edit = new Uint8Array(28);
    const editView = view(edit);
    edit[0] = 1; // version 1 supports long recordings
    editView.setUint32(4, 1);
    editView.setBigUint64(8, BigInt(segmentDuration));
    editView.setBigInt64(16, BigInt(mediaStart));
    editView.setInt16(24, 1); // media rate 1.0
    setDuration(trackHeader.bytes, segmentDuration, true);
    const newEdts = box("edts", [box("elst", [edit])]);
    track.bytes = box(
      "trak",
      existingEdit.hasEdit
        ? trackChildren.map((child) => (child.type === "edts" ? newEdts : child.bytes))
        : [...trackChildren.map((child) => child.bytes), newEdts],
    );
    audioTracks++;
  }
  if (audioTracks !== 1) throw new Error("Expected one mixed audio track in the MP4 export.");
  const movieDuration = Math.max(...movieChildren.filter((child) => child.type === "trak").map((track) => {
    const header = children(track.bytes).find((child) => child.type === "tkhd");
    if (!header) throw new Error("MP4 track timing header is missing.");
    return duration(header.bytes, true);
  }));
  setDuration(movieHeader.bytes, movieDuration);
  return box("moov", movieChildren.map((child) => child.bytes));
}

function rebuildChild(parent: Uint8Array, type: string, change: (child: Uint8Array) => Uint8Array): Uint8Array {
  const kind = decoder.decode(parent.subarray(4, 8));
  return box(kind, children(parent).map((child) => (child.type === type ? change(child.bytes) : child.bytes)));
}

/** Apple `chan` atom: version/flags, layout tag, empty channel bitmap, no channel descriptions. */
export function channelLayoutAtom(layoutTag: number): Uint8Array {
  const payload = new Uint8Array(16);
  new DataView(payload.buffer).setUint32(4, layoutTag >>> 0);
  return box("chan", [payload]);
}

/**
 * Adds the `chan` (channel layout) atom to the audio sample entry of a QuickTime
 * movie so players read the speaker layout (e.g. L R C LFE Ls Rs) instead of
 * guessing it from the channel count. Encoded samples and offsets are untouched:
 * like `applyMp4AudioTiming` only the (trailing) moov grows.
 */
export function applyMovChannelLayout(moov: Uint8Array, layoutTag: number): Uint8Array {
  const atom = channelLayoutAtom(layoutTag);
  let changed = 0;
  const movieChildren = children(moov).map((track) => {
    if (track.type !== "trak") return track.bytes;
    const media = children(track.bytes).find((child) => child.type === "mdia");
    const handler = media && children(media.bytes).find((child) => child.type === "hdlr");
    if (!handler || decoder.decode(handler.bytes.subarray(16, 20)) !== "soun") return track.bytes;
    const addToStsd = (stsd: Uint8Array): Uint8Array => {
      const head = stsd.slice(8, 16); // version/flags + entry count
      const entries: Uint8Array[] = [];
      for (let offset = 16; offset < stsd.length;) {
        const size = view(stsd).getUint32(offset);
        if (size < 8 || offset + size > stsd.length) throw new Error("Invalid MP4 sample description.");
        const entry = stsd.slice(offset, offset + size);
        entries.push(box(decoder.decode(entry.subarray(4, 8)), [entry.subarray(8), atom]));
        offset += size;
      }
      changed++;
      return box("stsd", [head, ...entries]);
    };
    const inStbl = (stbl: Uint8Array) => rebuildChild(stbl, "stsd", addToStsd);
    const inMinf = (minf: Uint8Array) => rebuildChild(minf, "stbl", inStbl);
    const inMdia = (mdia: Uint8Array) => rebuildChild(mdia, "minf", inMinf);
    return rebuildChild(track.bytes, "mdia", inMdia);
  });
  if (changed === 0) throw new Error("No audio sample description to tag with a channel layout.");
  return box("moov", movieChildren);
}
