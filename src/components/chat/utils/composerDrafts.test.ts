import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import {
  clearComposerDraftsForProject,
  clearComposerDraftsForSession,
  clearUnassignedDraft,
  composerDraftKey,
  joinDraftText,
  readComposerDraft,
  readUnassignedDraft,
  writeComposerDraft,
} from './composerDrafts';

class MemoryStorage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  getItem(key: string) { return this.values.has(key) ? this.values.get(key)! : null; }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
  removeItem(key: string) { this.values.delete(key); }
  clear() { this.values.clear(); }
}

const storage = new MemoryStorage();
// Object.keys(localStorage) must list stored keys, as it does in browsers.
const localStorageProxy = new Proxy(storage, {
  ownKeys: (target) => [...(target as unknown as { values: Map<string, string> }).values.keys()],
  getOwnPropertyDescriptor: (target, key) => (
    typeof key === 'string' && target.getItem(key) !== null
      ? { enumerable: true, configurable: true, value: target.getItem(key) }
      : undefined
  ),
  get: (target, key) => {
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});
Object.defineProperty(globalThis, 'localStorage', { value: localStorageProxy, configurable: true });

const keyFor = (userId: string | number | null, projectId: string | null, sessionId: string | null) =>
  composerDraftKey({ userId, projectId, sessionId });

describe('composerDraftKey', () => {
  test('separates user, project, session and new conversation', () => {
    const keys = [
      keyFor('alice', 'p1', 's1'),
      keyFor('alice', 'p1', 's2'),
      keyFor('alice', 'p1', null),
      keyFor('alice', 'p2', 's1'),
      keyFor('alice', 'p2', null),
      keyFor('bob', 'p1', 's1'),
      keyFor(7, 'p1', 's1'),
    ];
    assert.equal(new Set(keys).size, keys.length);
    assert.ok(keys.every((key) => key !== null));
  });

  test('is null until both user and project are known', () => {
    assert.equal(keyFor(null, 'p1', 's1'), null);
    assert.equal(keyFor('alice', null, 's1'), null);
    assert.equal(keyFor('', 'p1', 's1'), null);
  });

  test('ids containing separators cannot collide', () => {
    assert.notEqual(keyFor('a:b', 'c', 's'), keyFor('a', 'b:c', 's'));
    assert.notEqual(keyFor('a', 'p', 'new'), keyFor('a', 'p', null));
  });

  test('never reuses the pre-v2 project-only key', () => {
    assert.ok(!keyFor('alice', 'p1', null)!.startsWith('draft_input_'));
  });
});

describe('draft storage', () => {
  beforeEach(() => storage.clear());

  test('round-trips text and removes empty drafts', () => {
    const key = keyFor('alice', 'p1', 's1');
    writeComposerDraft(key, 'hello');
    assert.equal(readComposerDraft(key), 'hello');
    writeComposerDraft(key, '');
    assert.equal(storage.length, 0);
    assert.equal(readComposerDraft(key), '');
    assert.equal(readComposerDraft(null), '');
  });

  test('a draft for one session is not visible from another session, project or user', () => {
    writeComposerDraft(keyFor('alice', 'p1', 's1'), 'CANARY');
    assert.equal(readComposerDraft(keyFor('alice', 'p1', 's2')), '');
    assert.equal(readComposerDraft(keyFor('alice', 'p1', null)), '');
    assert.equal(readComposerDraft(keyFor('alice', 'p2', 's1')), '');
    assert.equal(readComposerDraft(keyFor('bob', 'p1', 's1')), '');
  });

  test('deleting a session clears only that session for every user', () => {
    writeComposerDraft(keyFor('alice', 'p1', 's1'), 'a1');
    writeComposerDraft(keyFor('bob', 'p1', 's1'), 'b1');
    writeComposerDraft(keyFor('alice', 'p1', 's10'), 'a10');
    writeComposerDraft(keyFor('alice', 'p1', null), 'new');
    clearComposerDraftsForSession('s1');
    assert.equal(readComposerDraft(keyFor('alice', 'p1', 's1')), '');
    assert.equal(readComposerDraft(keyFor('bob', 'p1', 's1')), '');
    assert.equal(readComposerDraft(keyFor('alice', 'p1', 's10')), 'a10');
    assert.equal(readComposerDraft(keyFor('alice', 'p1', null)), 'new');
  });

  test('deleting a project clears its session, new, unassigned and legacy drafts only', () => {
    writeComposerDraft(keyFor('alice', 'p1', 's1'), 'a');
    writeComposerDraft(keyFor('alice', 'p1', null), 'b');
    writeComposerDraft(keyFor('alice', 'p10', 's1'), 'keep');
    storage.setItem('draft_input_p1', 'legacy');
    storage.setItem('draft_input_p10', 'legacy-keep');
    clearComposerDraftsForProject('p1');
    assert.equal(readComposerDraft(keyFor('alice', 'p1', 's1')), '');
    assert.equal(readComposerDraft(keyFor('alice', 'p1', null)), '');
    assert.equal(storage.getItem('draft_input_p1'), null);
    assert.equal(readComposerDraft(keyFor('alice', 'p10', 's1')), 'keep');
    assert.equal(storage.getItem('draft_input_p10'), 'legacy-keep');
  });
});

describe('legacy draft_input_<projectId> migration', () => {
  beforeEach(() => storage.clear());

  test('moves the legacy draft to the unassigned slot, never to a session or new-conversation key', () => {
    storage.setItem('draft_input_p1', 'LEGACY');
    assert.equal(readUnassignedDraft('alice', 'p1'), 'LEGACY');
    assert.equal(storage.getItem('draft_input_p1'), null);
    assert.equal(readComposerDraft(keyFor('alice', 'p1', null)), '');
    assert.equal(readComposerDraft(keyFor('alice', 'p1', 's1')), '');
    // Idempotent on repeat reads.
    assert.equal(readUnassignedDraft('alice', 'p1'), 'LEGACY');
  });

  test('waits for a known user and leaves other projects alone', () => {
    storage.setItem('draft_input_p1', 'LEGACY');
    assert.equal(readUnassignedDraft(null, 'p1'), '');
    assert.equal(storage.getItem('draft_input_p1'), 'LEGACY');
    assert.equal(readUnassignedDraft('alice', 'p2'), '');
    assert.equal(storage.getItem('draft_input_p1'), 'LEGACY');
  });

  test('blank legacy drafts are dropped and clearing removes the unassigned draft', () => {
    storage.setItem('draft_input_p1', '   ');
    assert.equal(readUnassignedDraft('alice', 'p1'), '');
    assert.equal(storage.length, 0);
    storage.setItem('draft_input_p1', 'LEGACY');
    readUnassignedDraft('alice', 'p1');
    clearUnassignedDraft('alice', 'p1');
    assert.equal(readUnassignedDraft('alice', 'p1'), '');
  });
});

test('joinDraftText keeps both pieces of text', () => {
  assert.equal(joinDraftText('', 'b'), 'b');
  assert.equal(joinDraftText('a', ' '), 'a');
  assert.equal(joinDraftText('a', 'b'), 'a\n\nb');
});
