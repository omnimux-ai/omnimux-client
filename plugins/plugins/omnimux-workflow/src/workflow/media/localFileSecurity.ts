/**
 * Shared security checks for workflow local-file HTTP routes and media providers.
 * Blocks sensitive credential/system paths, SVG payloads, and non-OS symlinks
 * anywhere along the ancestor chain.
 */
import { realpathSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { join, parse as parsePath, relative, resolve, sep } from 'node:path';

const SENSITIVE_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.pypirc',
  '.netrc',
  '.npmrc',
  '.git-credentials',
  'keychains',
]);

const DSH_SENSITIVE_DIRS = new Set([
  'credentials',
  'tokens',
  'cookies',
  'secrets',
]);

const SAFE_ENV_SUFFIXES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
  '.env.schema',
  '.env.defaults',
]);

const SENSITIVE_EXTENSIONS = [
  '.pem',
  '.p12',
  '.pfx',
  '.p8',
  '.jks',
  '.keystore',
  '.ppk',
  '.kdbx',
  '.key',
  '.keychain',
  '.keychain-db',
];
const SAFE_KEY_SUFFIXES = ['.key.example', '.key.sample', '.key.template'];

const PRIVATE_KEY_BASENAMES = new Set([
  'id_rsa',
  'id_ed25519',
  'id_ed25519_sk',
  'id_ecdsa',
  'id_ecdsa_sk',
  'id_dsa',
]);

const DSH_SENSITIVE_FILE_RE = /^(tokens\.json|auth\.json|token\.json|credentials(\..+)?|cookies(\..+)?|session[-_]?secret(\..+)?|oauth.*\.json|api[-_]?key.*|secrets?\..+|.*\.pat|\.dsh-viewer-asset-key|\.omnimux-video-preview-key|ext-bridge-token|\.credentials\.yaml)$/iu;

const SENSITIVE_POSIX_PREFIXES = ['/etc', '/private/etc', '/system', '/proc', '/sys', '/dev', '/boot', '/root'];

const DARWIN_OS_ROOT_SYMLINKS = new Map([
  ['/var', '/private/var'],
  ['/tmp', '/private/tmp'],
]);

export function isSvgPath(candidate: string): boolean {
  return /\.svgz?$/iu.test(String(candidate ?? '').trim());
}

export function isSensitiveLocalPath(candidate: string): boolean {
  const normalizedPosix = resolve(String(candidate ?? '')).replace(/\\/g, '/').toLowerCase();
  const segments = normalizedPosix.split('/').filter(Boolean);
  const base = segments.at(-1) ?? '';

  for (const seg of segments) {
    if (SENSITIVE_SEGMENTS.has(seg)) return true;
  }
  if (normalizedPosix.endsWith('/.docker/config.json')) return true;
  if (normalizedPosix.includes('/library/keychains')) return true;
  if (base === '.env' || (base.startsWith('.env.') && !SAFE_ENV_SUFFIXES.has(base))) return true;
  if (PRIVATE_KEY_BASENAMES.has(base)) return true;
  for (const ext of SENSITIVE_EXTENSIONS) {
    if (base.endsWith(ext)) {
      if (ext === '.key' && SAFE_KEY_SUFFIXES.some((safe) => base.endsWith(safe))) continue;
      return true;
    }
  }
  for (const prefix of SENSITIVE_POSIX_PREFIXES) {
    if (normalizedPosix === prefix || normalizedPosix.startsWith(`${prefix}/`)) return true;
  }
  if (/^[a-z]:\/windows(?:\/|$)/i.test(normalizedPosix)) return true;
  if (/^[a-z]:\/programdata\/microsoft\/crypto(?:\/|$)/i.test(normalizedPosix)) return true;

  const rawDshHome = process.env.DSH_HOME || '';
  const dshHomes = new Set<string>();
  const addDshHome = (value: string) => {
    const clean = value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (clean) dshHomes.add(clean);
  };
  if (rawDshHome) {
    const resolvedDsh = resolve(rawDshHome);
    addDshHome(resolvedDsh);
    if (process.platform === 'darwin') {
      if (/^\/(tmp|var)\//.test(resolvedDsh)) addDshHome('/private' + resolvedDsh);
      else if (/^\/private\/(tmp|var)\//.test(resolvedDsh)) addDshHome(resolvedDsh.slice('/private'.length));
    }
    try {
      addDshHome(realpathSync(rawDshHome));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        console.debug?.('[omnimux-workflow] DSH_HOME realpath skipped:', code ?? error);
      }
    }
  }
  let dshSubpath: string | null = null;
  for (const home of dshHomes) {
    if (normalizedPosix === home || normalizedPosix.startsWith(`${home}/`)) {
      dshSubpath = normalizedPosix.slice(home.length).replace(/^\/+/, '');
      break;
    }
  }
  if (dshSubpath === null) {
    const markerIdx = normalizedPosix.indexOf('/.dsh/');
    if (markerIdx !== -1) dshSubpath = normalizedPosix.slice(markerIdx + '/.dsh/'.length);
  }
  if (dshSubpath !== null) {
    const dshSegs = dshSubpath.split('/').filter(Boolean);
    const dshBase = dshSegs.at(-1) ?? '';
    if (dshSegs.some((seg) => DSH_SENSITIVE_DIRS.has(seg))) return true;
    if (dshBase && DSH_SENSITIVE_FILE_RE.test(dshBase)) return true;
  }
  return false;
}

export async function checkNonOsSymlinkInChain(
  targetPath: string,
): Promise<'ok' | 'missing' | 'symlink'> {
  const normalized = resolve(targetPath);
  const { root } = parsePath(normalized);
  const rel = relative(root, normalized);
  const parts = rel ? rel.split(sep).filter(Boolean) : [];
  let current = root;
  for (let i = 0; i < parts.length; i += 1) {
    current = join(current, parts[i]!);
    let st;
    try {
      st = await lstat(current);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
      return 'symlink';
    }
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && i === 0 && DARWIN_OS_ROOT_SYMLINKS.has(current)) {
        try {
          if (await realpath(current) === DARWIN_OS_ROOT_SYMLINKS.get(current)) continue;
        } catch {
          return 'symlink';
        }
      }
      return 'symlink';
    }
    if (i < parts.length - 1 && !st.isDirectory()) return 'missing';
  }
  return 'ok';
}

export async function hasNonOsSymlinkInChain(targetPath: string): Promise<boolean> {
  return (await checkNonOsSymlinkInChain(targetPath)) !== 'ok';
}
