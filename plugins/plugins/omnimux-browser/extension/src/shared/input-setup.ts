export type InputSetupRequest =
  | { op: 'prepare'; index?: number; selector?: string; select?: 'none' | 'contents' | 'end' }
  | { op: 'upload-mark'; token: string; index?: number; selector?: string }
  | { op: 'upload-clear'; token: string }

export type InputSetupResult =
  | { op: 'prepare'; focused: boolean; selected: boolean }
  | { op: 'upload-mark'; selector: string }
  | { op: 'upload-clear'; cleared: boolean }
