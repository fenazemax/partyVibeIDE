import { useLayoutEffect } from 'react';
import { create } from 'zustand';

// The composers own their text. Expose only whether each holds unsent work,
// including drafts outside the currently selected worktree, chat or room.
type Composer = 'workspace' | 'party' | 'comment' | 'canvas';
export const useUpdateDrafts = create<Record<Composer, boolean>>(() => ({
  workspace: false, party: false, comment: false, canvas: false,
}));

export function useUpdateDraft(composer: Composer, dirty: boolean) {
  useLayoutEffect(() => {
    if (!dirty) return;
    useUpdateDrafts.setState({ [composer]: true });
    return () => useUpdateDrafts.setState({ [composer]: false });
  }, [composer, dirty]);
}
