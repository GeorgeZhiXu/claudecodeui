import { safeLocalStorage } from './chatStorage';

/**
 * Unsent composer drafts, scoped to the exact conversation they were written
 * for. A prompt typed for session A must never be shown in (or sent to)
 * session B, a different project, or a different signed-in user.
 *
 * Key layout (each segment URI-encoded so ids containing ':' cannot collide):
 *   composer_draft_v2:<user>:<projectId>:session:<sessionId>
 *   composer_draft_v2:<user>:<projectId>:new          (new-conversation draft)
 *   composer_draft_v2_unassigned:<user>:<projectId>    (migrated legacy draft)
 *
 * The pre-v2 format stored one draft per project as `draft_input_<projectId>`
 * with no session identity. Those drafts are never attached to a session
 * automatically; they are migrated to the "unassigned" slot and offered to
 * the user, who either inserts the text into the composer they are looking at
 * or discards it.
 */

export const COMPOSER_DRAFT_PREFIX = 'composer_draft_v2:';
export const UNASSIGNED_DRAFT_PREFIX = 'composer_draft_v2_unassigned:';
export const LEGACY_DRAFT_PREFIX = 'draft_input_';

export type ComposerDraftScope = {
  /** Stable id of the signed-in user (id, or username when there is no id). */
  userId: string | number | null | undefined;
  projectId: string | null | undefined;
  /** `null` selects the project's new-conversation draft. */
  sessionId: string | null | undefined;
};

const segment = (value: string | number) => encodeURIComponent(String(value));

const hasValue = (value: unknown): value is string | number =>
  (typeof value === 'string' && value.length > 0) || typeof value === 'number';

/**
 * Builds the storage key for a draft scope, or `null` when the scope is not
 * fully known yet (no user or no project). A `null` key means "no draft is
 * shown and nothing is persisted".
 */
export function composerDraftKey(scope: ComposerDraftScope): string | null {
  if (!hasValue(scope.userId) || !hasValue(scope.projectId)) {
    return null;
  }
  const conversation = hasValue(scope.sessionId) ? `session:${segment(scope.sessionId)}` : 'new';
  return `${COMPOSER_DRAFT_PREFIX}${segment(scope.userId)}:${segment(scope.projectId)}:${conversation}`;
}

export function readComposerDraft(key: string | null): string {
  if (!key) {
    return '';
  }
  return safeLocalStorage.getItem(key) ?? '';
}

export function writeComposerDraft(key: string | null, text: string): void {
  if (!key) {
    return;
  }
  if (text) {
    safeLocalStorage.setItem(key, text);
  } else {
    safeLocalStorage.removeItem(key);
  }
}

const storageKeys = (): string[] => {
  try {
    return Object.keys(localStorage);
  } catch {
    return [];
  }
};

/** Removes every user's draft for a session (the session no longer exists). */
export function clearComposerDraftsForSession(sessionId: string): void {
  const suffix = `:session:${segment(sessionId)}`;
  storageKeys()
    .filter((key) => key.startsWith(COMPOSER_DRAFT_PREFIX) && key.endsWith(suffix))
    .forEach((key) => safeLocalStorage.removeItem(key));
}

/** Removes every user's drafts (session, new and unassigned) for a project. */
export function clearComposerDraftsForProject(projectId: string): void {
  const projectSegment = `:${segment(projectId)}`;
  storageKeys().forEach((key) => {
    if (key.startsWith(COMPOSER_DRAFT_PREFIX)) {
      const rest = key.slice(COMPOSER_DRAFT_PREFIX.length);
      const [, project] = rest.split(':');
      if (`:${project}` === projectSegment) {
        safeLocalStorage.removeItem(key);
      }
    } else if (key.startsWith(UNASSIGNED_DRAFT_PREFIX) && key.endsWith(projectSegment)) {
      safeLocalStorage.removeItem(key);
    }
  });
  safeLocalStorage.removeItem(`${LEGACY_DRAFT_PREFIX}${projectId}`);
}

export function unassignedDraftKey(
  userId: ComposerDraftScope['userId'],
  projectId: ComposerDraftScope['projectId'],
): string | null {
  if (!hasValue(userId) || !hasValue(projectId)) {
    return null;
  }
  return `${UNASSIGNED_DRAFT_PREFIX}${segment(userId)}:${segment(projectId)}`;
}

/**
 * Returns the project's unassigned draft for this user, migrating a pre-v2
 * `draft_input_<projectId>` value into the unassigned slot first. The legacy
 * value is never written into a session or new-conversation key. Idempotent.
 */
export function readUnassignedDraft(
  userId: ComposerDraftScope['userId'],
  projectId: ComposerDraftScope['projectId'],
): string {
  const key = unassignedDraftKey(userId, projectId);
  if (!key || !hasValue(projectId)) {
    return '';
  }

  const legacyKey = `${LEGACY_DRAFT_PREFIX}${projectId}`;
  const legacy = safeLocalStorage.getItem(legacyKey);
  if (legacy !== null) {
    if (legacy.trim()) {
      const existing = safeLocalStorage.getItem(key);
      const merged = existing && existing.trim() && existing !== legacy
        ? `${existing}\n\n${legacy}`
        : legacy;
      safeLocalStorage.setItem(key, merged);
    }
    safeLocalStorage.removeItem(legacyKey);
  }

  return safeLocalStorage.getItem(key) ?? '';
}

export function clearUnassignedDraft(
  userId: ComposerDraftScope['userId'],
  projectId: ComposerDraftScope['projectId'],
): void {
  const key = unassignedDraftKey(userId, projectId);
  if (key) {
    safeLocalStorage.removeItem(key);
  }
}

/** Joins two pieces of draft text without dropping either. */
export function joinDraftText(first: string, second: string): string {
  if (!first.trim()) {
    return second;
  }
  if (!second.trim()) {
    return first;
  }
  return `${first}\n\n${second}`;
}
