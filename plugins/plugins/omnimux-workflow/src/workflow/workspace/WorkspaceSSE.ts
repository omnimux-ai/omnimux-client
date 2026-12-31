/**
 * WorkspaceSSE — real-time canvas update stream over text/event-stream.
 *
 * Mirrors ExecutionSSE wire format so the browser island receives version
 * bumps immediately instead of waiting on a 3s polling interval.
 */
import type { ServerResponse } from 'node:http';
import type { WorkspaceEventPayload } from '../../shared/canvasTypes.ts';
import type { WorkspaceEventBus } from './WorkspaceEventBus.ts';

export const WORKSPACE_SSE_HEARTBEAT_MS = 30_000;

export interface WorkspaceSSEPublisherOptions {
  workspaceId: string;
  currentVersion: number;
  events: WorkspaceEventBus;
  heartbeatMs?: number;
}

export class WorkspaceSSEPublisher {
  private readonly res: ServerResponse;
  private readonly workspaceId: string;
  private readonly events: WorkspaceEventBus;
  private readonly heartbeatMs: number;
  private connected = true;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: (() => void) | null = null;
  private readonly closeListener: () => void;

  constructor(res: ServerResponse, opts: WorkspaceSSEPublisherOptions) {
    this.res = res;
    this.workspaceId = opts.workspaceId;
    this.events = opts.events;
    this.heartbeatMs = opts.heartbeatMs ?? WORKSPACE_SSE_HEARTBEAT_MS;
    this.closeListener = () => {
      this.connected = false;
      this.cleanup();
    };

    this.res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    this.res.write('retry: 3000\n\n');
    this.res.once('close', this.closeListener);

    this.unsubscribe = this.events.subscribe(this.workspaceId, (event: WorkspaceEventPayload) => {
      this.send('workspace_updated', event);
    });
    this.send('ready', { workspaceId: this.workspaceId, version: opts.currentVersion });

    this.heartbeatTimer = setInterval(() => {
      this.send('heartbeat', { workspaceId: this.workspaceId, timestamp: Date.now() });
    }, this.heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  send(eventType: string, data: unknown): void {
    if (!this.connected) return;
    try {
      this.res.write(`event: ${eventType}\n`);
      this.res.write(`data: ${JSON.stringify(data)}\n\n`);
    } catch (error) {
      console.debug(
        '[omnimux-workflow/sse] failed to write workspace sse event:',
        eventType,
        error instanceof Error ? error.message : String(error),
      );
      this.connected = false;
      this.cleanup();
    }
  }

  close(): void {
    this.connected = false;
    this.cleanup();
    try {
      this.res.end();
    } catch (error) {
      console.debug(
        '[omnimux-workflow/sse] response end ignored:',
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private cleanup(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    this.res.removeListener('close', this.closeListener);
  }
}

export function createWorkspaceSSEPublisher(
  res: ServerResponse,
  opts: WorkspaceSSEPublisherOptions,
): WorkspaceSSEPublisher {
  return new WorkspaceSSEPublisher(res, opts);
}
