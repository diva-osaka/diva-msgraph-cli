import { describe, it, expect } from 'vitest';
import * as path from 'path';
import { sanitizeFileName, resolveSavePath, formatSize } from '../../src/utils/attachment';

describe('sanitizeFileName', () => {
  it('keeps an ordinary name, including Japanese', () => {
    expect(sanitizeFileName('見積書_2026.xlsx')).toBe('見積書_2026.xlsx');
  });

  it('drops directory parts from either separator', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFileName('..\\..\\Windows\\System32\\evil.dll')).toBe('evil.dll');
    expect(sanitizeFileName('C:\\Users\\x\\a.txt')).toBe('a.txt');
  });

  it('replaces reserved and control characters', () => {
    expect(sanitizeFileName('a<b>c:"d"|e?f*.txt')).toBe('a_b_c__d__e_f_.txt');
    expect(sanitizeFileName('a\u0000b\nc.txt')).toBe('a_b_c.txt');
  });

  it('strips leading dots and trailing dots or spaces', () => {
    expect(sanitizeFileName('..hidden')).toBe('hidden');
    expect(sanitizeFileName('name.txt. ')).toBe('name.txt');
  });

  it('falls back when nothing is left', () => {
    expect(sanitizeFileName('')).toBe('attachment');
    expect(sanitizeFileName(undefined)).toBe('attachment');
    expect(sanitizeFileName('..')).toBe('attachment');
    expect(sanitizeFileName('a/')).toBe('attachment');
  });

  it('defuses Windows device names', () => {
    expect(sanitizeFileName('CON')).toBe('_CON');
    expect(sanitizeFileName('nul.txt')).toBe('_nul.txt');
    expect(sanitizeFileName('console.txt')).toBe('console.txt');
  });

  it('shortens very long names but keeps the extension', () => {
    const out = sanitizeFileName('a'.repeat(300) + '.pdf');
    expect(Buffer.byteLength(out, 'utf8')).toBe(200);
    expect(out.endsWith('.pdf')).toBe(true);
  });

  it('limits multibyte names by bytes, not characters', () => {
    const out = sanitizeFileName('見'.repeat(100) + '.pdf');
    expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(200);
    expect(out.endsWith('.pdf')).toBe(true);
    // No character was cut in half.
    expect(out).toBe('見'.repeat(65) + '.pdf');
  });

  it('leaves a short multibyte name alone', () => {
    const name = '見'.repeat(60) + '.pdf';
    expect(sanitizeFileName(name)).toBe(name);
  });
});

describe('resolveSavePath', () => {
  const dir = path.resolve('some-dir');

  it('returns a path directly inside the directory', () => {
    const taken = new Set<string>();
    expect(resolveSavePath(dir, 'a.txt', taken)).toBe(path.join(dir, 'a.txt'));
    expect(taken.has('a.txt')).toBe(true);
  });

  it('never leaves the directory for traversal names', () => {
    const p = resolveSavePath(dir, '../../outside.txt', new Set());
    expect(path.dirname(p)).toBe(dir);
    expect(path.basename(p)).toBe('outside.txt');
  });

  it('numbers duplicates, ignoring case', () => {
    const taken = new Set<string>(['report.pdf']);
    expect(path.basename(resolveSavePath(dir, 'Report.pdf', taken))).toBe('Report (2).pdf');
    expect(path.basename(resolveSavePath(dir, 'report.pdf', taken))).toBe('report (3).pdf');
  });
});

describe('formatSize', () => {
  it('formats bytes, KB and MB', () => {
    expect(formatSize(512)).toBe('512 B');
    expect(formatSize(2048)).toBe('2.0 KB');
    expect(formatSize(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});
