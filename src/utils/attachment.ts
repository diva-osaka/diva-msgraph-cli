import * as path from 'path';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
// Most filesystems allow 255 bytes per name. Stay well below so the
// " (2)" style suffix added on a name collision still fits.
const MAX_NAME_BYTES = 200;
const MAX_EXT_BYTES = 20;

/**
 * Turn an attachment name from a mail (untrusted) into a file name that is
 * safe to create inside a directory: no path separators, no control or
 * reserved characters, no leading dots, no Windows device names.
 */
export function sanitizeFileName(name: string | undefined | null): string {
  let base = (name ?? '').normalize('NFC');
  // Keep only the last path segment, whichever separator the sender used.
  base = base.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  base = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_');
  base = base.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');

  if (!base) {
    return 'attachment';
  }
  if (WINDOWS_RESERVED.test(base)) {
    base = `_${base}`;
  }
  if (Buffer.byteLength(base, 'utf8') > MAX_NAME_BYTES) {
    const ext = truncateToBytes(path.extname(base), MAX_EXT_BYTES);
    const stem = base.slice(0, base.length - path.extname(base).length);
    base = truncateToBytes(stem, MAX_NAME_BYTES - Buffer.byteLength(ext, 'utf8')) + ext;
    base = base.replace(/[.\s]+$/, '') || 'attachment';
  }
  return base;
}

/** Cut `text` to at most `maxBytes` of UTF-8 without splitting a character. */
function truncateToBytes(text: string, maxBytes: number): string {
  let out = '';
  let used = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return out;
}

/**
 * Pick a path inside `dir` for `name` that does not collide with `taken`
 * (lower-cased names already used or present). Adds " (2)", " (3)", ...
 * Throws if the result would fall outside `dir`.
 */
export function resolveSavePath(dir: string, name: string, taken: Set<string>): string {
  const safe = sanitizeFileName(name);
  const ext = path.extname(safe);
  const stem = safe.slice(0, safe.length - ext.length);

  let candidate = safe;
  let n = 2;
  while (taken.has(candidate.toLowerCase())) {
    candidate = `${stem} (${n})${ext}`;
    n += 1;
  }

  const root = path.resolve(dir);
  const full = path.resolve(root, candidate);
  if (path.dirname(full) !== root) {
    throw new Error(`Refusing to write outside the target directory: ${name}`);
  }
  taken.add(candidate.toLowerCase());
  return full;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
