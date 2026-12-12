import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, unlinkSync, lstatSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, relative } from 'node:path';
import { assertProjectWriteSafe, resolveProjectPaths, resolveProjectRelPath } from '../../projects/paths.ts';
import { DirectorHostError } from './directorErrors.ts';
import {
  DIRECTOR_MODEL_BUDGETS as BUDGETS,
  directorModelSha256,
  safeModelName as safeName,
  validateDirectorModelBundle,
  type BundleFile as ModelFile,
  type DirectorModelDecodedImage,
  type DirectorModelFile,
  type DirectorModelTrustedInspect,
} from './modelValidation.ts';
import {
  createDirectorModelManifest,
  verifyDirectorModel,
  getDirectorModelDependencies,
  type DirectorModelResource,
} from './modelManifest.ts';

export { verifyDirectorModel, getDirectorModelDependencies, type DirectorModelResource } from './modelManifest.ts';
export { validateDirectorModelBundle, type DirectorModelFile, type DirectorModelTrustedInspect } from './modelValidation.ts';
const LIMIT = 64 * 1024 * 1024;
function fail(code = 'director-model-invalid'): never { throw new DirectorHostError(code); }

function dataProperties(value: unknown): Record<string, PropertyDescriptor> {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Object.values(descriptors).some(descriptor => !('value' in descriptor))) fail();
  return descriptors;
}
function snapshot(input: unknown): { projectRoot: string; files: Map<string, ModelFile>; signal?: AbortSignal; trustedInspect?: DirectorModelTrustedInspect } {
  const properties = dataProperties(input);
  const projectRoot = properties.projectRoot?.value;
  const signal = properties.signal?.value as AbortSignal | undefined;
  if (typeof projectRoot !== 'string' || (signal !== undefined && !(signal instanceof AbortSignal))) fail();
  signal?.throwIfAborted();
  const trustedInspect = properties.trustedInspect?.value;
  if (trustedInspect !== undefined && typeof trustedInspect !== 'function') fail('director-model-inspector-required');
  const raw = properties.files?.value;
  if (!Array.isArray(raw) || Object.getPrototypeOf(raw) !== Array.prototype || !raw.length || raw.length > BUDGETS.files) fail('director-model-budget');
  const descriptors = Object.getOwnPropertyDescriptors(raw);
  const files = new Map<string, ModelFile>(); let total = 0;
  for (let i = 0; i < raw.length; i++) {
    const item = descriptors[String(i)]; if (!item || !('value' in item)) fail();
    const file = dataProperties(item.value); const name = safeName(file.name?.value); const bytes: unknown = file.bytes?.value;
    if (!/\.(glb|gltf|bin|png|jpe?g|webp)$/i.test(name)) fail('director-model-path-denied');
    if (!(bytes instanceof Uint8Array) || ![Uint8Array.prototype, Buffer.prototype].includes(Object.getPrototypeOf(bytes)) || !(bytes.buffer instanceof ArrayBuffer) || !bytes.byteLength) fail();
    total += bytes.byteLength; if (total > LIMIT) fail('director-model-budget');
    if ([...files.keys()].some(key => key.toLowerCase() === name.toLowerCase())) fail('director-model-duplicate-file');
    files.set(name, { name, bytes: Buffer.from(bytes) });
  }
  const directories = new Set<string>();
  for (const name of files.keys()) {
    if ([...files.keys()].some(other => other.toLowerCase().startsWith(name.toLowerCase() + '/'))) fail('director-model-path-denied');
    const parts = name.split('/'); for (let i = 1; i < parts.length; i++) directories.add(parts.slice(0, i).join('/'));
  }
  if (directories.size + files.size + 1 > 256) fail('director-model-budget');
  return { projectRoot, files, signal, trustedInspect };
}

/** Copy a validated model bundle into a unique project-owned directory; never load external resources. */
export async function importDirectorModel(input: { projectRoot: string; files: DirectorModelFile[]; signal?: AbortSignal; trustedInspect?: DirectorModelTrustedInspect }): Promise<DirectorModelResource> {
  const { projectRoot, files, signal, trustedInspect } = snapshot(input);
  const mains = [...files.values()].filter(file => /\.(glb|gltf)$/i.test(file.name));
  if (mains.length !== 1) fail();
  const main = mains[0]!; const validation = validateDirectorModelBundle(main, files);
  if (validation.images.length && !trustedInspect) fail('director-model-inspector-required');
  if (files.has('manifest.json')) fail('director-model-path-denied');
  const root = resolveProjectPaths(projectRoot).projectRoot;
  const base = 'assets/imported/director-models'; const id = randomUUID();
  const stageRel = `${base}/.${id}.tmp`;
  const stage = resolveProjectRelPath(root, stageRel);
  const committed = resolveProjectRelPath(root, `${base}/${id}`);
  const storageKey = `${base}/${id}/${main.name}`;
  const check = (path: string): void => {
    try {
      assertProjectWriteSafe(path, root);
      const parts = relative(root, path).split('/');
      for (let i = 1; i <= parts.length; i++) {
        const candidate = resolveProjectRelPath(root, parts.slice(0, i).join('/'));
        try { if (lstatSync(candidate).isSymbolicLink()) fail('path-denied'); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
    }
    catch (error) { if ((error as { code?: string }).code === 'path-denied') fail('path-denied'); throw error; }
  };
  check(dirname(stage)); mkdirSync(dirname(stage), { recursive: true }); check(stage); mkdirSync(stage);
  try {
    for (const file of files.values()) {
      const path = resolveProjectRelPath(root, `${stageRel}/${file.name}`); signal?.throwIfAborted(); check(path);
      mkdirSync(dirname(path), { recursive: true }); check(path);
      await writeFile(path, file.bytes, { flag: 'wx', mode: 0o600 }); signal?.throwIfAborted(); check(path);
      if (!(await readFile(path)).equals(file.bytes)) fail('director-model-write-failed');
      signal?.throwIfAborted();
    }
    const decodedImages: DirectorModelDecodedImage[] = [];
    for (const image of validation.images) {
      signal?.throwIfAborted();
      const temporary = resolveProjectRelPath(root, `${stageRel}/.inspect-${randomUUID()}`);
      check(temporary);
      try {
        await writeFile(temporary, image.bytes, { flag: 'wx', mode: 0o600 });
        check(temporary); signal?.throwIfAborted();
        const result = await trustedInspect!({ path: temporary, type: 'image', maxBytes: image.bytes.length, signal });
        signal?.throwIfAborted(); check(temporary);
        const fields = dataProperties(result);
        const width = fields.width?.value; const height = fields.height?.value;
        const sameDimensions = (width === image.width && height === image.height) || (width === image.height && height === image.width);
        if (fields.type?.value !== 'image' || fields.mime?.value !== image.mimeType || fields.sizeBytes?.value !== image.bytes.length || !sameDimensions || !(await readFile(temporary)).equals(image.bytes)) fail('director-model-image-unconfirmed');
        decodedImages.push({ sha256: directorModelSha256(image.bytes), bytes: image.bytes.length, mimeType: image.mimeType, width: image.width, height: image.height });
      } finally { check(temporary); if (existsSync(temporary)) unlinkSync(temporary); }
    }
    const manifest = createDirectorModelManifest(id, main, files, validation, decodedImages);
    const manifestText = JSON.stringify(manifest);
    if (Buffer.byteLength(manifestText) > 256 * 1024) fail('director-model-budget');
    const manifestFile = resolveProjectRelPath(root, `${stageRel}/manifest.json`); check(manifestFile);
    await writeFile(manifestFile, manifestText, { flag: 'wx', mode: 0o600 });
    signal?.throwIfAborted(); check(manifestFile);
    if (!(await readFile(manifestFile)).equals(Buffer.from(manifestText))) fail('director-model-write-failed');
    check(stage); check(committed); signal?.throwIfAborted();
    if (existsSync(committed)) fail('director-model-write-failed');
    renameSync(stage, committed);
    return verifyDirectorModel({ projectRoot: root, reference: storageKey });
  } finally {
    check(stage); if (existsSync(stage)) rmSync(stage, { recursive: true, force: true });
  }
}
