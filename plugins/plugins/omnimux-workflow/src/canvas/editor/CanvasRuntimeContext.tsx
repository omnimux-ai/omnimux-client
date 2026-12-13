import React, { createContext, useContext, useMemo } from 'react';
import type { CapabilityCatalog } from '../../shared/api';

export interface CanvasRuntimeValue {
  catalog: CapabilityCatalog | null;
  workspaceId: string | null;
}

const DEFAULT_RUNTIME: CanvasRuntimeValue = {
  catalog: null,
  workspaceId: null,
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
  const value = useMemo<CanvasRuntimeValue>(
    () => ({ catalog, workspaceId: workspaceId ?? null }),
    [catalog, workspaceId],
  );
  return <CanvasRuntimeContext.Provider value={value}>{children}</CanvasRuntimeContext.Provider>;
};

export function useCanvasRuntime(): CanvasRuntimeValue {
  return useContext(CanvasRuntimeContext);
}
