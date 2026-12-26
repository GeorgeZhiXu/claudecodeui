import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';

import { readComposerDraft, writeComposerDraft } from '../utils/composerDrafts';

type OwnedDraft = {
  /** Storage key of the conversation this text belongs to. */
  key: string | null;
  text: string;
};

export type ScopedComposerDraft = {
  /** Draft text of the conversation identified by `draftKey`, never another. */
  input: string;
  /** Updates the draft of whichever conversation currently owns the composer. */
  setInput: Dispatch<SetStateAction<string>>;
  /**
   * Clears the draft of a specific conversation. Safe to call from async code
   * that started in one conversation and finishes after the user moved to
   * another: only `ownerKey`'s draft is cleared, never the one now on screen.
   */
  clearDraftFor: (ownerKey: string | null) => void;
  /** Key that owns the text currently held by the composer. */
  ownerKeyRef: { readonly current: string | null };
};

const loadOwnedDraft = (key: string | null): OwnedDraft => ({
  key,
  text: readComposerDraft(key),
});

/**
 * Holds the composer text together with the key of the conversation it
 * belongs to, so text and identity can never drift apart:
 *
 * - When `draftKey` changes, the destination's saved draft is swapped in
 *   during the same render (no commit ever pairs the previous conversation's
 *   text with the new conversation).
 * - Persistence writes each text to the key stored alongside it, never to
 *   "whatever key is current", so a late write cannot cross conversations.
 * - The source conversation's draft is already persisted by the time the key
 *   changes, so switching away and back restores it.
 */
export function useScopedComposerDraft(draftKey: string | null): ScopedComposerDraft {
  const [owned, setOwned] = useState<OwnedDraft>(() => loadOwnedDraft(draftKey));

  let current = owned;
  if (owned.key !== draftKey) {
    // Adjust state while rendering (React's documented pattern for resetting
    // state on a prop change): React discards this render's output and
    // re-renders immediately with the destination draft, before committing.
    current = loadOwnedDraft(draftKey);
    setOwned(current);
  }

  const ownerKeyRef = useRef<string | null>(current.key);
  ownerKeyRef.current = current.key;

  useEffect(() => {
    writeComposerDraft(owned.key, owned.text);
  }, [owned]);

  const setInput = useCallback<Dispatch<SetStateAction<string>>>((action) => {
    setOwned((previous) => {
      const text = typeof action === 'function' ? action(previous.text) : action;
      return text === previous.text ? previous : { key: previous.key, text };
    });
  }, []);

  const clearDraftFor = useCallback((ownerKey: string | null) => {
    if (!ownerKey) {
      return;
    }
    // Clear storage synchronously: if the composer has already moved on, no
    // state update will ever persist this key again.
    writeComposerDraft(ownerKey, '');
    setOwned((previous) => (
      previous.key === ownerKey && previous.text !== ''
        ? { key: previous.key, text: '' }
        : previous
    ));
  }, []);

  return { input: current.text, setInput, clearDraftFor, ownerKeyRef };
}
