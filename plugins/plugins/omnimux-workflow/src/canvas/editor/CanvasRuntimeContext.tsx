import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import type { CapabilityCatalog } from '../../shared/api';

export interface CanvasRuntimeValue {
  catalog: CapabilityCatalog | null;
  workspaceId: string | null;
  getLiveWorkspaceId: () => string | null;
}

const DEFAULT_RUNTIME: CanvasRuntimeValue = {
  catalog: null,
  workspaceId: null,
  getLiveWorkspaceId: () => null,
};

const CanvasRuntimeContext = createContext<CanvasRuntimeValue>(DEFAULT_RUNTIME);

export interface CanvasRuntimeProviderProps {
  catalog: CapabilityCatalog | null;
  workspaceId?: string | null;
  children: React.ReactNode;
}

/** Provides canvas-wide catalog and workspace identity without cloning node.data. */
export const CanvasRuntimeProvider: React.FC<CanvasRuntimeProviderProps> = ({
  catalog,
  workspaceId = null,
  children,
}) => {
  const workspaceIdRef = useRef<string | null>(workspaceId ?? null);
  workspaceIdRef.current = workspaceId ?? null;
  useEffect(() => () => {
    workspaceIdRef.current = null;
  }, []);
  const getLiveWorkspaceId = useCallback(() => workspaceIdRef.current, []);
  const value = useMemo<CanvasRuntimeValue>(
    () => ({ catalog, workspaceId: workspaceId ?? null, getLiveWorkspaceId }),
    [catalog, getLiveWorkspaceId, workspaceId],
  );
  return <CanvasRuntimeContext.Provider value={value}>{children}</CanvasRuntimeContext.Provider>;
};

export function useCanvasRuntime(): CanvasRuntimeValue {
  return useContext(CanvasRuntimeContext);
}
