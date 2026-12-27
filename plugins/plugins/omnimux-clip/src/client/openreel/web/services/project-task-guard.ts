import { useProjectStore } from "../stores/project-store";

export interface ProjectTaskGuard {
  readonly projectId: string;
  readonly actionExecutor: unknown;
  readonly signal: AbortSignal;
  isSameProject(): boolean;
  assertSameProject(): void;
  dispose(): void;
}

export interface ProjectTaskGuardOptions {
  readonly signal?: AbortSignal;
  readonly onProjectSwitch?: () => void;
}

export function createProjectTaskGuard(options: ProjectTaskGuardOptions = {}): ProjectTaskGuard {
  const initial = useProjectStore.getState();
  const projectId = initial.project.id;
  const actionExecutor = initial.actionExecutor;
  const controller = new AbortController();

  const abortFromParent = () => {
    if (!controller.signal.aborted) {
      controller.abort(options.signal?.reason ?? new DOMException("Task cancelled", "AbortError"));
    }
  };

  if (options.signal?.aborted) {
    abortFromParent();
  } else {
    options.signal?.addEventListener("abort", abortFromParent, { once: true });
  }

  const isSameProject = () => {
    const current = useProjectStore.getState();
    return current.project.id === projectId && current.actionExecutor === actionExecutor;
  };

  let disposed = false;
  const unsubscribe = useProjectStore.subscribe((state) => {
    if (state.project.id !== projectId || state.actionExecutor !== actionExecutor) {
      if (!controller.signal.aborted) {
        controller.abort(new DOMException("Project changed", "AbortError"));
      }
      options.onProjectSwitch?.();
    }
  });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    options.signal?.removeEventListener("abort", abortFromParent);
  };

  controller.signal.addEventListener("abort", dispose, { once: true });

  return {
    projectId,
    actionExecutor,
    signal: controller.signal,
    isSameProject,
    assertSameProject: () => {
      if (controller.signal.aborted || !isSameProject()) {
        throw new DOMException("Project changed", "AbortError");
      }
    },
    dispose,
  };
}
