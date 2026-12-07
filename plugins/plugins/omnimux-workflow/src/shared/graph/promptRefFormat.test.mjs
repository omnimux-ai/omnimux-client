import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  formatPromptTokenDisplayLabel,
  formatPromptTokenTitle,
  formatPromptWithDisplayTokens,
  inferPromptRefMaterialType,
  isNumberedMediaType,
  measurePromptDisplayLength,
  mediaTypeDisplayNoun,
} from './promptRefFormat.ts';

describe('promptRefFormat — 统一胶囊展示文案与字符计数契约', () => {
  test('媒体类型按模态输出“图片 N / 视频 N / 音频 N”及英文对等短语', () => {
    assert.equal(isNumberedMediaType('image'), true);
    assert.equal(isNumberedMediaType('video'), true);
    assert.equal(isNumberedMediaType('audio'), true);
    assert.equal(isNumberedMediaType('text'), false);
    assert.equal(isNumberedMediaType('document'), false);

    assert.equal(mediaTypeDisplayNoun('image', 'zh'), '图片');
    assert.equal(mediaTypeDisplayNoun('video', 'zh'), '视频');
    assert.equal(mediaTypeDisplayNoun('audio', 'zh'), '音频');
    assert.equal(mediaTypeDisplayNoun('image', 'en'), 'Image');
    assert.equal(mediaTypeDisplayNoun('video', 'en'), 'Video');
    assert.equal(mediaTypeDisplayNoun('audio', 'en'), 'Audio');

    assert.equal(formatPromptTokenDisplayLabel({ materialType: 'image', slotIndex: 0, label: '非常长的中文文件名.png' }, 'zh'), '图片 1');
    assert.equal(formatPromptTokenDisplayLabel({ materialType: 'image', slotIndex: 2, label: '分镜2关键帧｜双人偶教.png' }, 'zh'), '图片 3');
    assert.equal(formatPromptTokenDisplayLabel({ materialType: 'video', slotIndex: 0, label: 'cam.mp4' }, 'zh'), '视频 1');
    assert.equal(formatPromptTokenDisplayLabel({ materialType: 'audio', slotIndex: 1, label: 'bgm.wav' }, 'zh'), '音频 2');
    assert.equal(formatPromptTokenDisplayLabel({ materialType: 'image', slotIndex: -2, label: 'unbound.png' }, 'zh'), '图片');

    assert.equal(formatPromptTokenDisplayLabel({ materialType: 'image', slotIndex: 0, label: 'hero.png' }, 'en'), 'Image 1');
    assert.equal(formatPromptTokenDisplayLabel({ materialType: 'video', slotIndex: 1, label: 'cam.mp4' }, 'en'), 'Video 2');
    assert.equal(formatPromptTokenDisplayLabel({ materialType: 'audio', slotIndex: 0, label: 'bgm.wav' }, 'en'), 'Audio 1');

    assert.equal(formatPromptTokenDisplayLabel({ materialType: 'text', slotIndex: -1, label: '镜头文案' }, 'zh'), '镜头文案');
    assert.equal(formatPromptTokenDisplayLabel({ materialType: 'document', slotIndex: 0, label: 'schema.json' }, 'zh'), 'schema.json');
  });

  test('悬停 title 保留原始文件名且不含中点分隔符', () => {
    const title = formatPromptTokenTitle({ materialType: 'image', slotIndex: 2, label: '分镜2关键帧.png' }, 'zh');
    assert.equal(title, '图片 3 (分镜2关键帧.png)');
    assert.equal(title.includes('·'), false);
    assert.equal(formatPromptTokenTitle({ materialType: 'text', slotIndex: -1, label: '镜头文案' }, 'zh'), '镜头文案');
  });

  test('formatPromptWithDisplayTokens 与 measurePromptDisplayLength 优先采信实时 slotIndex 与 code point 计数', () => {
    const raw = '先看@ref[n1:2:分镜2关键帧_双人偶教学互动场景特写图.png]再叠加@ref[n2:-2:运镜参考视频.mp4]和😀';
    // 即使 raw 中记录的 slotIndex 是旧值 2 或未入槽 -2，实时 references 应将其纠正为最新序号
    const formatted = formatPromptWithDisplayTokens(raw, {
      locale: 'zh',
      references: [
        { nodeId: 'n1', materialType: 'image', slotIndex: 0 },
        { nodeId: 'n2', materialType: 'video', slotIndex: 0 },
      ],
    });
    assert.equal(formatted, '先看图片 1再叠加视频 1和😀');
    assert.equal(
      measurePromptDisplayLength(raw, {
        locale: 'zh',
        references: [
          { nodeId: 'n1', materialType: 'image', slotIndex: 0 },
          { nodeId: 'n2', materialType: 'video', slotIndex: 0 },
        ],
      }),
      Array.from('先看图片 1再叠加视频 1和😀').length,
    );
    assert.equal(inferPromptRefMaterialType('clip.mp4'), 'video');
    assert.equal(inferPromptRefMaterialType('any', -1), 'text');
  });
});
