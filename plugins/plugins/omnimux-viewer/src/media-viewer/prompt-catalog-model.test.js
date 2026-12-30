import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  STYLE_OPTIONS,
  SUBJECT_OPTIONS,
  distributePromptMasonry,
  filterPromptItems,
  findCatalogModelMatch,
  interleavePromptItems,
  mapRawStyles,
  mapRawSubjects,
  normalizeAspectRatio,
  normalizePromptItem,
  sanitizeDisplayUrl,
} from './prompt-catalog-model.js';

describe('prompt-catalog-model', () => {
  it('enforces dropdown option copy contract (first option 全部, zero middle dots)', () => {
    assert.equal(STYLE_OPTIONS[0].value, 'all');
    assert.equal(STYLE_OPTIONS[0].label, '全部');
    assert.equal(SUBJECT_OPTIONS[0].value, 'all');
    assert.equal(SUBJECT_OPTIONS[0].label, '全部');
    for (const opt of [...STYLE_OPTIONS, ...SUBJECT_OPTIONS]) {
      assert.equal(opt.label.includes('·'), false);
      assert.equal(opt.label.includes('/'), false);
    }
  });

  it('normalizes items, rejects unsafe URLs, and maps styles/subjects cleanly', () => {
    assert.equal(sanitizeDisplayUrl('javascript:alert(1)'), '');
    assert.equal(sanitizeDisplayUrl('data:image/png;base64,abc'), '');
    assert.equal(sanitizeDisplayUrl('https://cdn.example/a.jpg'), 'https://cdn.example/a.jpg');
    assert.equal(normalizeAspectRatio('100 / 400'), '56 / 100');
    assert.equal(normalizeAspectRatio('4000 / 500'), '190 / 100');

    const item = normalizePromptItem({
      id: 'p1',
      modelKey: 'GPT-Image-2.5',
      modelLabel: 'GPT Image 2.5',
      mediaType: 'image',
      title: '测试·海报',
      prompt: 'A vivid poster',
      styles: ['cinematic-realistic', 'anime-manga'],
      tags: ['product-marketing', 'character'],
      posterUrl: 'https://cdn.example/p1.jpg',
      previewVideoUrl: 'javascript:bad()',
      aspectRatio: '1200 / 800',
    });
    assert.equal(item.modelKey, 'gpt-image-2.5');
    assert.equal(item.title, '测试 海报');
    assert.equal(item.videoUrl, '');
    assert.deepEqual(item.styles, ['电影写实', '动漫插画']);
    assert.deepEqual(item.subjects, ['产品海报', '人物角色']);
    assert.deepEqual(mapRawStyles(['surreal-dreamlike']), ['超现实']);
    assert.deepEqual(mapRawSubjects([], 'nature-landscape'), ['自然风景']);
  });

  it('filters by mediaType, zone, style, subject, and search text', () => {
    const items = [
      { id: '1', mediaType: 'image', modelKey: 'gpt-image-2.5', modelLabel: 'GPT Image 2.5', title: '复古海报', titleEn: 'Retro Poster', description: '', prompt: 'film grain', styles: ['复古胶片'], subjects: ['产品海报'] },
      { id: '2', mediaType: 'video', modelKey: 'seedance-2.5', modelLabel: 'Seedance 2.5', title: '龙骑士', titleEn: 'Dragon', description: '', prompt: 'volcano fire', styles: ['电影写实'], subjects: ['人物角色'] },
    ];
    assert.deepEqual(filterPromptItems(items, { mediaType: 'video' }).map((x) => x.id), ['2']);
    assert.deepEqual(filterPromptItems(items, { zone: 'gpt-image-2.5' }).map((x) => x.id), ['1']);
    assert.deepEqual(filterPromptItems(items, { style: '复古胶片' }).map((x) => x.id), ['1']);
    assert.deepEqual(filterPromptItems(items, { subject: '人物角色' }).map((x) => x.id), ['2']);
    assert.deepEqual(filterPromptItems(items, { query: 'volcano' }).map((x) => x.id), ['2']);
  });

  it('interleaves zone lists and balances masonry columns', () => {
    const mixed = interleavePromptItems([
      [{ id: 'a1' }, { id: 'a2' }],
      [{ id: 'b1' }, { id: 'b2' }],
    ]);
    assert.deepEqual(mixed.map((x) => x.id), ['a1', 'b1', 'a2', 'b2']);

    const cols = distributePromptMasonry([
      { id: 't1', aspectRatio: '56 / 100' },
      { id: 'w1', aspectRatio: '160 / 100' },
      { id: 'w2', aspectRatio: '160 / 100' },
    ], 2);
    assert.equal(cols.length, 2);
    assert.equal(cols[0][0].id, 't1');
    assert.equal(cols[1].length, 2);
  });

  it('matches prompt modelKey against live cascade entries without inventing models', () => {
    const cascade = [
      {
        brandId: 'openai',
        models: [
          {
            id: 'gpt-image-2.5',
            name: 'GPT Image 2.5',
            channels: [{ id: 'std', enabled: true, default: true }],
          },
        ],
      },
      {
        brandId: 'seedance',
        models: [
          {
            id: 'seedance-2-5',
            name: 'Seedance 2.5',
            channels: [{ id: 'fast', enabled: true }],
          },
        ],
      },
    ];
    assert.equal(findCatalogModelMatch(cascade, 'gpt-image-2.5')?.model.id, 'gpt-image-2.5');
    assert.equal(findCatalogModelMatch(cascade, 'seedance-2.5')?.model.id, 'seedance-2-5');
    assert.equal(findCatalogModelMatch(cascade, 'nonexistent-model'), null);
  });
});
