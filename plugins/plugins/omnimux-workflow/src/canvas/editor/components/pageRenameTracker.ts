/**
 * Pure server-confirmed title tracker for asynchronous inline page renames.
 *
 * Ensures overlapping failed renames (e.g. A -> B fails -> C fails) restore the
 * last server-confirmed title ('A'), never an unconfirmed optimistic draft ('B').
 */
export interface PageRenameTracker {
  seed(pages: ReadonlyArray<{ id: string; title: string }>): void;
  recordPages(pages: ReadonlyArray<{ id: string; title: string }>): void;
  begin(pageId: string, currentTitle?: string): number;
  isLatest(pageId: string, reqSeq: number): boolean;
  commitSuccess(pageId: string, reqSeq: number, title: string): void;
  rollbackIfLatest(pageId: string, reqSeq: number): {
    shouldRollback: boolean;
    confirmedTitle: string | undefined;
  };
}

export function createPageRenameTracker(): PageRenameTracker {
  const confirmedTitles = new Map<string, string>();
  const confirmedSeqs = new Map<string, number>();
  const latestSeqs = new Map<string, number>();

  return {
    seed(pages) {
      confirmedTitles.clear();
      confirmedSeqs.clear();
      latestSeqs.clear();
      for (const page of pages) {
        confirmedTitles.set(page.id, page.title);
      }
    },

    recordPages(pages) {
      for (const page of pages) {
        const latest = latestSeqs.get(page.id) ?? 0;
        const confirmed = confirmedSeqs.get(page.id) ?? 0;
        if (!confirmedTitles.has(page.id) || latest === confirmed) {
          confirmedTitles.set(page.id, page.title);
        }
      }
    },

    begin(pageId, currentTitle) {
      if (!confirmedTitles.has(pageId) && currentTitle !== undefined) {
        confirmedTitles.set(pageId, currentTitle);
      }
      const nextSeq = (latestSeqs.get(pageId) ?? 0) + 1;
      latestSeqs.set(pageId, nextSeq);
      return nextSeq;
    },

    isLatest(pageId, reqSeq) {
      return latestSeqs.get(pageId) === reqSeq;
    },

    commitSuccess(pageId, reqSeq, title) {
      const prevConfirmedSeq = confirmedSeqs.get(pageId) ?? 0;
      if (reqSeq >= prevConfirmedSeq) {
        confirmedSeqs.set(pageId, reqSeq);
        confirmedTitles.set(pageId, title);
      }
    },

    rollbackIfLatest(pageId, reqSeq) {
      if (latestSeqs.get(pageId) !== reqSeq) {
        return { shouldRollback: false, confirmedTitle: undefined };
      }
      confirmedSeqs.set(pageId, reqSeq);
      return {
        shouldRollback: true,
        confirmedTitle: confirmedTitles.get(pageId),
      };
    },
  };
}
