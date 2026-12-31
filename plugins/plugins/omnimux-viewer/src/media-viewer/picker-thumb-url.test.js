import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PICKER_THUMB_WIDTH, toPickerThumbUrl } from './picker-thumb-url.js';

describe('toPickerThumbUrl', () => {
  it('appends ?w= to local library, artifact, and product preview URLs', () => {
    assert.equal(
      toPickerThumbUrl('/omnimux/assets/library/preview?id=ast_1&file=fil_1'),
      `/omnimux/assets/library/preview?id=ast_1&file=fil_1&w=${PICKER_THUMB_WIDTH}`,
    );
    assert.equal(
      toPickerThumbUrl('/omnimux/assets/artifacts/preview?id=art_1'),
      `/omnimux/assets/artifacts/preview?id=art_1&w=${PICKER_THUMB_WIDTH}`,
    );
    assert.equal(
      toPickerThumbUrl('/omnimux/products/prod_1?preview=med_1'),
      `/omnimux/products/prod_1?preview=med_1&w=${PICKER_THUMB_WIDTH}`,
    );
  });

  it('preserves hash fragments and existing w= params', () => {
    assert.equal(
      toPickerThumbUrl('/omnimux/assets/library/preview?id=a&file=b#top'),
      `/omnimux/assets/library/preview?id=a&file=b&w=${PICKER_THUMB_WIDTH}#top`,
    );
    assert.equal(
      toPickerThumbUrl('/omnimux/assets/library/preview?id=a&file=b&w=512'),
      '/omnimux/assets/library/preview?id=a&file=b&w=512',
    );
  });

  it('leaves uncovered video/audio, cloud, product metadata, blob, data, and external URLs untouched', () => {
    assert.equal(
      toPickerThumbUrl('/omnimux/assets/library/preview?id=v1&file=f1', { mediaType: 'video', hasImageCover: false }),
      '/omnimux/assets/library/preview?id=v1&file=f1',
    );
    assert.equal(
      toPickerThumbUrl('/omnimux/assets/artifacts/preview?id=a1', { mediaType: 'audio', hasImageCover: false }),
      '/omnimux/assets/artifacts/preview?id=a1',
    );
    assert.equal(
      toPickerThumbUrl('/omnimux/assets/cloud/media?id=c1&which=cover'),
      '/omnimux/assets/cloud/media?id=c1&which=cover',
    );
    assert.equal(
      toPickerThumbUrl('/omnimux/products/prod_1'),
      '/omnimux/products/prod_1',
    );
    assert.equal(toPickerThumbUrl('blob:http://127.0.0.1/uuid'), 'blob:http://127.0.0.1/uuid');
    assert.equal(toPickerThumbUrl('data:image/png;base64,abc'), 'data:image/png;base64,abc');
    assert.equal(toPickerThumbUrl('https://cdn.example.test/hero.png'), 'https://cdn.example.test/hero.png');
    assert.equal(toPickerThumbUrl(''), '');
    assert.equal(toPickerThumbUrl(undefined), undefined);
  });
});
