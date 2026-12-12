import { join } from 'node:path';
import { resolveDshHome } from '../../lib/host-kit.js';

export { resolveDshHome };

export interface WorkflowPaths {
  /** Plugin-owned root: $DSH_HOME/omnimux/workflow (only writable area). */
  root: string;
  workspacesDir: string;
  executionsDir: string;
  mediaDir: string;
  templatesDir: string;
}

/** All dsh-workflow state lives under `<dsh home>/omnimux/workflow/`. */
export function resolveWorkflowPaths(
  opts: { homeDir?: string; env?: NodeJS.ProcessEnv } = {},
): WorkflowPaths {
  const home = resolveDshHome(opts.homeDir, opts.env);
  const root = join(home, 'omnimux', 'workflow');
  return {
    root,
    // 未绑定项目的工作区画布放在用户级公共目录（与 DSH 的 `_no-cwd` 会话同思路）
    workspacesDir: join(root, 'free'),
    executionsDir: join(root, 'executions'),
    mediaDir: join(root, 'media'),
    templatesDir: join(root, 'templates'),
  };
}
