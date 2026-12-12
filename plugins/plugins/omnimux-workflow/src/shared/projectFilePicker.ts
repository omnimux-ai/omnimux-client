import { requestFilePicker } from 'dsh-ui-kit/native-file-picker';
import { WORKFLOW_API_ROUTES } from './api.ts';
import { request, type ApiResult } from './httpRequest.ts';
import { extensionsForSlotFiles, type SlotFileFilter } from './localMedia.ts';

type LocalPickResult = { path: string | null; paths: string[] };

export function pickLocalFiles(options?: {
  extensions?: string[];
  multiple?: boolean;
  slotFilter?: SlotFileFilter;
}): Promise<ApiResult<LocalPickResult>> {
  const { slotFilter, ...nativeOptions } = options ?? {};
  if (slotFilter) {
    nativeOptions.extensions = extensionsForSlotFiles(slotFilter, options?.extensions);
    if (!nativeOptions.extensions.length) {
      return Promise.resolve({ ok: true, status: 200, body: { path: null, paths: [] } });
    }
  }
  return requestFilePicker(
    { kind: 'file', multiple: true, ...nativeOptions },
    () => request<LocalPickResult>(WORKFLOW_API_ROUTES.pick, {
      method: 'POST',
      body: { kind: 'file', ...options },
    }),
  );
}

export function pickLocalDirectory(): Promise<ApiResult<LocalPickResult>> {
  return requestFilePicker(
    { kind: 'directory', multiple: false },
    () => request<LocalPickResult>(WORKFLOW_API_ROUTES.pick, {
      method: 'POST',
      body: { kind: 'directory' },
    }),
  );
}
