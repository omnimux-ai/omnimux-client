import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MAX_DROPPED_TABLE_COLS,
  MAX_DROPPED_TABLE_ROWS,
  parseCsvLikeText,
  parseTableFileContent,
} from './tableFileParser.ts';

test('parseCsvLikeText: handles BOM, CRLF, quoted commas, escaped quotes, embedded newlines, and trailing blanks', () => {
  const csv = [
    '\uFEFF"镜号","画面描述","备注"',
    '1,"海边, 日落时分","含""双引号"""',
    '2,"第一行\n第二行",简单备注',
    '',
    '  ,  ,  ',
  ].join('\r\n');

  const rows = parseCsvLikeText(csv, ',');
  assert.deepEqual(rows, [
    ['镜号', '画面描述', '备注'],
    ['1', '海边, 日落时分', '含"双引号"'],
    ['2', '第一行\n第二行', '简单备注'],
  ]);
});

test('parseTableFileContent: CSV infers number vs text columns and handles header-only CSV', () => {
  const parsed = parseTableFileContent('镜号,时长,画面,编号\n1,3.5,城市全景,001\n2,5,特写手部,002\n', 'storyboard.csv');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.document.title, 'storyboard');
  assert.equal(parsed.document.columns.length, 4);
  assert.equal(parsed.document.columns[0].type, 'number');
  assert.equal(parsed.document.columns[1].type, 'number');
  assert.equal(parsed.document.columns[2].type, 'text');
  // Leading-zero codes stay text instead of losing zeros.
  assert.equal(parsed.document.columns[3].type, 'text');
  assert.equal(parsed.document.rows.length, 2);
  const firstRow = parsed.document.rows[0];
  assert.equal(firstRow.cells[parsed.document.columns[0].id], 1);
  assert.equal(firstRow.cells[parsed.document.columns[1].id], 3.5);
  assert.equal(firstRow.cells[parsed.document.columns[3].id], '001');

  const headerOnly = parseTableFileContent('列A,列B\n', 'empty-rows.csv');
  assert.equal(headerOnly.ok, true);
  if (!headerOnly.ok) return;
  assert.equal(headerOnly.document.columns.length, 2);
  assert.equal(headerOnly.document.rows.length, 0);
});

test('parseTableFileContent: TSV parsing and blank header fallback', () => {
  const parsed = parseTableFileContent('名称\t\t数量\n杯子\t陶瓷\t12\n', 'items.tsv');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(
    parsed.document.columns.map((c) => c.title),
    ['名称', '列 2', '数量'],
  );
  assert.equal(parsed.document.columns[2].type, 'number');
  assert.equal(parsed.document.rows[0].cells[parsed.document.columns[2].id], 12);
});

test('parseTableFileContent: .htable valid migration, malformed rejection, and empty rejection', () => {
  const valid = parseTableFileContent(
    JSON.stringify({
      version: 1,
      contentRev: 9,
      title: '分镜草稿',
      columns: [{ id: 'c1', title: '画面', type: 'text' }],
      rows: [{ id: 'r1', cells: { c1: '推镜进入咖啡馆' } }],
    }),
    'fallback.htable',
  );
  assert.equal(valid.ok, true);
  if (!valid.ok) return;
  assert.equal(valid.document.title, '分镜草稿');
  assert.equal(valid.document.contentRev, 0);
  assert.equal(valid.document.rows[0].cells.c1, '推镜进入咖啡馆');

  assert.deepEqual(parseTableFileContent('', 'empty.csv'), { ok: false, reason: 'empty' });
  assert.deepEqual(parseTableFileContent('   \n  ', 'empty.htable'), { ok: false, reason: 'empty' });
  assert.deepEqual(parseTableFileContent('{broken', 'bad.htable'), { ok: false, reason: 'invalid' });
  assert.deepEqual(parseTableFileContent('[]', 'array.htable'), { ok: false, reason: 'invalid' });
  assert.deepEqual(parseTableFileContent('{"version":2}', 'v2.htable'), { ok: false, reason: 'invalid' });
  assert.deepEqual(parseTableFileContent('{}', 'empty-obj.htable'), { ok: false, reason: 'invalid' });
  assert.deepEqual(parseTableFileContent('{"hello":"world"}', 'random.htable'), { ok: false, reason: 'invalid' });
  assert.deepEqual(parseTableFileContent('{"version":1,"columns":[],"rows":[{"id":"r1","cells":{}}]}', 'zero-cols.htable'), { ok: false, reason: 'invalid' });
  assert.deepEqual(parseTableFileContent('{"version":1,"columns":[{"id":"c1","title":"a","type":"text"}],"rows":"bad"}', 'bad-rows.htable'), { ok: false, reason: 'invalid' });
});

test('parseTableFileContent: rejects row and column overflow', () => {
  const tooManyColsHeader = Array.from({ length: MAX_DROPPED_TABLE_COLS + 1 }, (_, i) => `c${i}`).join(',');
  assert.deepEqual(parseTableFileContent(tooManyColsHeader, 'wide.csv'), { ok: false, reason: 'tooLarge' });

  const tooManyRows = ['a', ...Array.from({ length: MAX_DROPPED_TABLE_ROWS + 1 }, (_, i) => String(i))].join('\n');
  assert.deepEqual(parseTableFileContent(tooManyRows, 'tall.csv'), { ok: false, reason: 'tooLarge' });
});
