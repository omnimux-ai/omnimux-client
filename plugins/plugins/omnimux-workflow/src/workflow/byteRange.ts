/**
 * HTTP Range parsing for local media streaming (delegated to @omnimux/host-kit).
 */
import { parseByteRange as hostKitParseByteRange } from '../../lib/host-kit.js';

export interface ByteRange {
  start: number;
  end: number;
}

export function parseByteRange(
  rangeHeader: string | undefined,
  totalSize: number,
): ByteRange | { invalid: true } | null {
  return hostKitParseByteRange(rangeHeader, totalSize, { strict: true });
}
