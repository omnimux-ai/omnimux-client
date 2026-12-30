import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractDroppedDirectories } from './useDragDrop.ts';

describe('extractDroppedDirectories', () => {
  it('identifies directory entries via webkitGetAsEntry without misclassifying regular files', () => {
    const folder = { name: '磁力片小课堂' } as File;
    const note = { name: 'notes.md' } as File;
    const transfer = {
      items: [
        { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) },
        { kind: 'string', webkitGetAsEntry: () => null },
        { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false }) },
      ],
    } as unknown as DataTransfer;

    const dirs = extractDroppedDirectories(transfer, [folder, note]);
    assert.equal(dirs.size, 1);
    assert.equal(dirs.has(folder), true);
    assert.equal(dirs.has(note), false);
  });

  it('returns an empty set when webkitGetAsEntry is unavailable', () => {
    const file = { name: 'unknown' } as File;
    const transfer = {
      items: [{ kind: 'file' }],
    } as unknown as DataTransfer;
    const dirs = extractDroppedDirectories(transfer, [file]);
    assert.equal(dirs.size, 0);
  });
});
