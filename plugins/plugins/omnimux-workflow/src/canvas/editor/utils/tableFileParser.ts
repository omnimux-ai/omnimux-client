/**
 * Zero-dependency table file parser for canvas drag-and-drop imports (.csv, .tsv, .htable).
 * Pure module with no React / store / Node fs dependencies so node:test verifies all branches.
 */
import {
  buildTableDocument,
  HTableDocumentSchema,
  migrateLegacyTableDocument,
  type HTableDocument,
  type HTableFieldType,
  type LlmTableColumn,
  type LlmTableRow,
} from '../../../shared/types/htable.ts';
import { extensionOf } from '../../../shared/localMedia.ts';

export const MAX_DROPPED_TABLE_BYTES = 2 * 1024 * 1024;
export const MAX_DROPPED_TABLE_ROWS = 5_000;
export const MAX_DROPPED_TABLE_COLS = 100;

export type TableFileParseResult =
  | { ok: true; document: HTableDocument }
  | { ok: false; reason: 'empty' | 'invalid' | 'tooLarge' };

const NUMBER_CELL_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

function tableTitleFromFilename(filename: string): string {
  const base = (filename || '').replace(/\\/g, '/').split('/').pop() ?? '';
  const stem = base.replace(/\.[^.]+$/, '').trim();
  return stem || '未命名表格';
}

function stripBom(raw: string): string {
  return raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
}

/**
 * Parse RFC-4180 CSV or TSV text into a matrix of cell strings.
 * Handles UTF-8 BOM, quoted fields, escaped double-quotes (""), embedded newlines, and CRLF/CR/LF.
 * Trailing completely empty rows are discarded.
 */
export function parseCsvLikeText(rawText: string, delimiter: ',' | '\t'): string[][] {
  const text = stripBom(rawText);
  if (!text.length) return [];

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        field += ch;
        i += 1;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      i += 1;
      continue;
    }

    if (ch === delimiter) {
      row.push(field);
      field = '';
      i += 1;
      continue;
    }

    if (ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += text[i + 1] === '\n' ? 2 : 1;
      continue;
    }

    if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
      continue;
    }

    field += ch;
    i += 1;
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  while (rows.length > 0) {
    const tail = rows[rows.length - 1]!;
    if (tail.every((cell) => cell.trim() === '')) {
      rows.pop();
    } else {
      break;
    }
  }

  return rows;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function inferColumnType(dataRows: readonly string[][], colIdx: number): HTableFieldType {
  let sawValue = false;
  for (const r of dataRows) {
    const raw = (r[colIdx] ?? '').trim();
    if (!raw) continue;
    sawValue = true;
    if (!NUMBER_CELL_RE.test(raw)) return 'text';
    const num = Number(raw);
    if (!Number.isFinite(num)) return 'text';
  }
  return sawValue ? 'number' : 'text';
}

function parseHtableJson(rawText: string, fallbackTitle: string): TableFileParseResult {
  const cleaned = stripBom(rawText).trim();
  if (!cleaned) return { ok: false, reason: 'empty' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    console.debug?.('[tableFileParser] invalid .htable JSON:', (error as Error)?.message ?? String(error));
    return { ok: false, reason: 'invalid' };
  }

  if (!isPlainRecord(parsed)) return { ok: false, reason: 'invalid' };
  if (parsed.version !== 1) {
    return { ok: false, reason: 'invalid' };
  }
  if (!Array.isArray(parsed.columns) || parsed.columns.length === 0) {
    return { ok: false, reason: 'invalid' };
  }
  if (parsed.rows !== undefined && !Array.isArray(parsed.rows)) {
    return { ok: false, reason: 'invalid' };
  }

  const rawColumns = parsed.columns;
  const rawRows = parsed.rows ?? [];
  if (rawColumns.length > MAX_DROPPED_TABLE_COLS || rawRows.length > MAX_DROPPED_TABLE_ROWS) {
    return { ok: false, reason: 'tooLarge' };
  }

  let migrated: HTableDocument;
  try {
    migrated = migrateLegacyTableDocument({
      ...parsed,
      contentRev: 0,
      title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : fallbackTitle,
    });
  } catch (error) {
    console.debug?.('[tableFileParser] failed migrating .htable:', (error as Error)?.message ?? String(error));
    return { ok: false, reason: 'invalid' };
  }

  const validated = HTableDocumentSchema.safeParse(migrated);
  if (!validated.success || validated.data.columns.length === 0) {
    return { ok: false, reason: 'invalid' };
  }

  return {
    ok: true,
    document: {
      ...validated.data,
      contentRev: 0,
      title: validated.data.title.trim() || fallbackTitle,
    },
  };
}

function parseDelimitedTable(
  rawText: string,
  delimiter: ',' | '\t',
  title: string,
): TableFileParseResult {
  const matrix = parseCsvLikeText(rawText, delimiter);
  if (matrix.length === 0) return { ok: false, reason: 'empty' };

  const headerRow = matrix[0]!;
  if (headerRow.every((cell) => cell.trim() === '') && matrix.length === 1) {
    return { ok: false, reason: 'empty' };
  }

  const maxCols = matrix.reduce((max, r) => Math.max(max, r.length), headerRow.length);
  const dataRows = matrix.slice(1);
  if (maxCols > MAX_DROPPED_TABLE_COLS || dataRows.length > MAX_DROPPED_TABLE_ROWS) {
    return { ok: false, reason: 'tooLarge' };
  }

  const columns: LlmTableColumn[] = [];
  for (let colIdx = 0; colIdx < maxCols; colIdx += 1) {
    const headerText = (headerRow[colIdx] ?? '').trim();
    columns.push({
      title: headerText || `列 ${colIdx + 1}`,
      type: inferColumnType(dataRows, colIdx),
    });
  }

  const rows: LlmTableRow[] = dataRows.map((rawRow) => ({
    cells: columns.map((col, colIdx) => {
      const val = rawRow[colIdx] ?? '';
      if (col.type === 'number') {
        const trimmed = val.trim();
        if (!trimmed) return null;
        return Number(trimmed);
      }
      return val;
    }),
  }));

  const document = buildTableDocument({ title, contentRev: 0, columns, rows });
  return { ok: true, document };
}

/**
 * Parse a dropped `.htable`, `.csv`, or `.tsv` file into a validated HTableDocument.
 * A header-only CSV/TSV (1 row, 0 data rows) is valid; completely blank input returns `empty`.
 */
export function parseTableFileContent(rawText: string, filename: string): TableFileParseResult {
  if (typeof rawText !== 'string' || !stripBom(rawText).trim()) {
    return { ok: false, reason: 'empty' };
  }
  const ext = extensionOf(filename);
  const title = tableTitleFromFilename(filename);

  if (ext === 'htable') return parseHtableJson(rawText, title);
  if (ext === 'tsv') return parseDelimitedTable(rawText, '\t', title);
  if (ext === 'csv') return parseDelimitedTable(rawText, ',', title);
  return { ok: false, reason: 'invalid' };
}
