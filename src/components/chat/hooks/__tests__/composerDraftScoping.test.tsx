/**
 * Render-level tests for session-scoped composer drafts (claudecodeui#35).
 * They mount the real hooks in jsdom and record every render, so they fail if
 * a draft written for one conversation is rendered, even once, while another
 * conversation is open, or is handed to `sendMessage` for another session.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';

import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
const globals: Record<string, unknown> = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  localStorage: dom.window.localStorage,
  sessionStorage: dom.window.sessionStorage,
  HTMLElement: dom.window.HTMLElement,
  HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
  Node: dom.window.Node,
  Event: dom.window.Event,
  CustomEvent: dom.window.CustomEvent,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0),
  cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
// Hooks fetch slash commands and mentionable files on mount; answer with empty lists.
Object.defineProperty(globalThis, 'fetch', {
  configurable: true,
  writable: true,
  value: async (url: string) => new Response(
    JSON.stringify(String(url).includes('/files') ? [] : { builtIn: [], custom: [] }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  ),
});

type ReactModule = typeof import('react');
type ReactDomClient = typeof import('react-dom/client');
type ScopedDraftModule = typeof import('../useScopedComposerDraft');
type ComposerModule = typeof import('../useChatComposerState');
type DraftUtils = typeof import('../../utils/composerDrafts');

let React: ReactModule;
let ReactDOMClient: ReactDomClient;
let scopedDraft: ScopedDraftModule;
let composerModule: ComposerModule;
let draftUtils: DraftUtils;

before(async () => {
  React = await import('react');
  ReactDOMClient = await import('react-dom/client');
  scopedDraft = await import('../useScopedComposerDraft');
  composerModule = await import('../useChatComposerState');
  draftUtils = await import('../../utils/composerDrafts');
});

after(() => {
  dom.window.close();
});

beforeEach(() => {
  dom.window.localStorage.clear();
});

const settle = async () => {
  await React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

function mount(element: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = ReactDOMClient.createRoot(container);
  React.act(() => root.render(element));
  return {
    rerender: (next: React.ReactElement) => React.act(() => root.render(next)),
    unmount: () => React.act(() => root.unmount()),
  };
}

describe('useScopedComposerDraft', () => {
  type Render = { draftKey: string | null; input: string };

  function Harness({
    draftKey,
    renders,
    api,
  }: {
    draftKey: string | null;
    renders: Render[];
    api: { current: ReturnType<ScopedDraftModule['useScopedComposerDraft']> | null };
  }) {
    const draft = scopedDraft.useScopedComposerDraft(draftKey);
    renders.push({ draftKey, input: draft.input });
    api.current = draft;
    return null;
  }

  test('switching keys renders only the destination draft, never the source one', async () => {
    const keyA = draftUtils.composerDraftKey({ userId: 'u', projectId: 'p1', sessionId: 'A' });
    const keyB = draftUtils.composerDraftKey({ userId: 'u', projectId: 'p1', sessionId: 'B' });
    const renders: Render[] = [];
    const api: { current: ReturnType<ScopedDraftModule['useScopedComposerDraft']> | null } = { current: null };

    const view = mount(<Harness draftKey={keyA} renders={renders} api={api} />);
    React.act(() => api.current!.setInput('CANARY-A'));
    await settle();
    view.rerender(<Harness draftKey={keyB} renders={renders} api={api} />);
    await settle();
    assert.equal(api.current!.input, '');
    React.act(() => api.current!.setInput('CANARY-B'));
    await settle();
    view.rerender(<Harness draftKey={keyA} renders={renders} api={api} />);
    await settle();
    assert.equal(api.current!.input, 'CANARY-A');
    view.unmount();

    assert.deepEqual(renders.filter((render) => render.draftKey === keyB && render.input === 'CANARY-A'), []);
    assert.deepEqual(renders.filter((render) => render.draftKey === keyA && render.input === 'CANARY-B'), []);
    assert.equal(draftUtils.readComposerDraft(keyA), 'CANARY-A');
    assert.equal(draftUtils.readComposerDraft(keyB), 'CANARY-B');
  });

  test('clearDraftFor a conversation the user has left does not touch the open one', async () => {
    const keyA = draftUtils.composerDraftKey({ userId: 'u', projectId: 'p1', sessionId: 'A' });
    const keyB = draftUtils.composerDraftKey({ userId: 'u', projectId: 'p1', sessionId: 'B' });
    const renders: Render[] = [];
    const api: { current: ReturnType<ScopedDraftModule['useScopedComposerDraft']> | null } = { current: null };

    const view = mount(<Harness draftKey={keyA} renders={renders} api={api} />);
    React.act(() => api.current!.setInput('sent-from-A'));
    await settle();
    view.rerender(<Harness draftKey={keyB} renders={renders} api={api} />);
    React.act(() => api.current!.setInput('typing-in-B'));
    await settle();
    // e.g. an upload for A's send finishing after the user switched to B
    React.act(() => api.current!.clearDraftFor(keyA));
    await settle();
    assert.equal(api.current!.input, 'typing-in-B');
    assert.equal(draftUtils.readComposerDraft(keyA), '');
    assert.equal(draftUtils.readComposerDraft(keyB), 'typing-in-B');
    view.unmount();
  });

  test('restores the persisted draft on mount (reload / Back)', async () => {
    const keyA = draftUtils.composerDraftKey({ userId: 'u', projectId: 'p1', sessionId: 'A' });
    draftUtils.writeComposerDraft(keyA, 'persisted');
    const renders: Render[] = [];
    const api: { current: ReturnType<ScopedDraftModule['useScopedComposerDraft']> | null } = { current: null };
    const view = mount(<Harness draftKey={keyA} renders={renders} api={api} />);
    assert.equal(renders[0].input, 'persisted');
    view.unmount();
  });
});

describe('useChatComposerState draft targeting', () => {
  type Render = { sessionId: string | null; projectId: string | null; input: string };
  type Composer = ReturnType<ComposerModule['useChatComposerState']>;

  const project = (projectId: string) => ({
    projectId,
    name: projectId,
    displayName: projectId,
    path: `/work/${projectId}`,
    fullPath: `/work/${projectId}`,
  });
  const session = (id: string) => ({ id, summary: id });

  function ComposerHarness({
    projectId,
    sessionId,
    renders,
    sent,
    api,
    isLoading = false,
  }: {
    projectId: string;
    sessionId: string | null;
    renders: Render[];
    sent: unknown[];
    api: { current: Composer | null };
    isLoading?: boolean;
  }) {
    const selectedProject = React.useMemo(() => project(projectId), [projectId]);
    const selectedSession = React.useMemo(() => (sessionId ? session(sessionId) : null), [sessionId]);
    const composer = composerModule.useChatComposerState({
      selectedProject: selectedProject as never,
      selectedSession: selectedSession as never,
      currentSessionId: sessionId,
      draftOwnerId: 'user-1',
      routeSessionId: sessionId,
      provider: 'claude',
      permissionMode: 'default',
      cyclePermissionMode: () => undefined,
      resolvePermissionModeForProvider: () => 'default',
      currentProviderModel: 'model',
      currentProviderEffort: '',
      isLoading,
      canAbortSession: false,
      tokenBudget: null,
      sendMessage: (message: unknown) => { sent.push(message); },
      scrollToBottom: () => undefined,
      addMessage: () => undefined,
      setIsUserScrolledUp: () => undefined,
      setPendingPermissionRequests: () => undefined,
    } as never);
    renders.push({ sessionId, projectId, input: composer.input });
    api.current = composer;
    return null;
  }

  const submit = async (api: { current: Composer | null }) => {
    await React.act(async () => {
      await api.current!.handleSubmit({ preventDefault: () => undefined } as never);
    });
  };

  test('negative: a prompt typed in session A is never shown in, or sent to, session B', async () => {
    const renders: Render[] = [];
    const sent: Array<{ sessionId?: string; content?: string }> = [];
    const api: { current: Composer | null } = { current: null };
    const view = mount(<ComposerHarness projectId="p1" sessionId="A" renders={renders} sent={sent} api={api} />);
    await settle();

    React.act(() => api.current!.setInput('CANARY-A'));
    await settle();
    view.rerender(<ComposerHarness projectId="p1" sessionId="B" renders={renders} sent={sent} api={api} />);
    await settle();

    assert.deepEqual(
      renders.filter((render) => render.sessionId === 'B' && render.input.includes('CANARY-A')),
      [],
      'session B must never render session A\'s draft',
    );
    await submit(api);
    assert.deepEqual(sent.filter((message) => String(message.content).includes('CANARY-A')), []);

    view.rerender(<ComposerHarness projectId="p1" sessionId="A" renders={renders} sent={sent} api={api} />);
    await settle();
    assert.equal(api.current!.input, 'CANARY-A');
    view.unmount();
  });

  test('drafts are separate per project and for the new conversation', async () => {
    const renders: Render[] = [];
    const sent: unknown[] = [];
    const api: { current: Composer | null } = { current: null };
    const view = mount(<ComposerHarness projectId="p1" sessionId={null} renders={renders} sent={sent} api={api} />);
    await settle();
    React.act(() => api.current!.setInput('CANARY-NEW-P1'));
    await settle();

    view.rerender(<ComposerHarness projectId="p2" sessionId={null} renders={renders} sent={sent} api={api} />);
    await settle();
    assert.equal(api.current!.input, '');
    view.rerender(<ComposerHarness projectId="p1" sessionId="A" renders={renders} sent={sent} api={api} />);
    await settle();
    assert.equal(api.current!.input, '');
    view.rerender(<ComposerHarness projectId="p1" sessionId={null} renders={renders} sent={sent} api={api} />);
    await settle();
    assert.equal(api.current!.input, 'CANARY-NEW-P1');

    assert.deepEqual(
      renders.filter((render) => (render.projectId !== 'p1' || render.sessionId !== null) && render.input.includes('CANARY-NEW-P1')),
      [],
    );
    view.unmount();
  });

  test('sending clears only the sent session draft; the legacy project draft is offered, not attached', async () => {
    dom.window.localStorage.setItem('draft_input_p1', 'LEGACY');
    const renders: Render[] = [];
    const sent: Array<{ sessionId?: string; content?: string }> = [];
    const api: { current: Composer | null } = { current: null };
    const view = mount(<ComposerHarness projectId="p1" sessionId="A" renders={renders} sent={sent} api={api} />);
    await settle();
    assert.equal(api.current!.input, '');
    assert.equal(api.current!.unassignedDraft, 'LEGACY');

    React.act(() => api.current!.setInput('keep-A'));
    await settle();
    view.rerender(<ComposerHarness projectId="p1" sessionId="B" renders={renders} sent={sent} api={api} />);
    await settle();
    assert.equal(api.current!.input, '');
    React.act(() => api.current!.setInput('send-B'));
    await settle();
    await submit(api);
    await settle();

    assert.deepEqual(
      sent.map((message) => ({ sessionId: message.sessionId, content: message.content })),
      [{ sessionId: 'B', content: 'send-B' }],
    );
    assert.equal(api.current!.input, '');
    view.rerender(<ComposerHarness projectId="p1" sessionId="A" renders={renders} sent={sent} api={api} />);
    await settle();
    assert.equal(api.current!.input, 'keep-A');
    view.unmount();
  });

  test('a queued message is dispatched from its own slot without overwriting the ordinary draft', async () => {
    const renders: Render[] = [];
    const sent: Array<{ sessionId?: string; content?: string }> = [];
    const api: { current: Composer | null } = { current: null };
    const props = { projectId: 'p1', sessionId: 'A', renders, sent, api };
    const view = mount(<ComposerHarness {...props} isLoading />);
    await settle();

    React.act(() => api.current!.setInput('QUEUED-A'));
    await settle();
    await submit(api);
    await settle();
    assert.equal(api.current!.queuedDraft?.content, 'QUEUED-A');
    assert.equal(api.current!.input, '');

    React.act(() => api.current!.setInput('STILL-TYPING-A'));
    await settle();
    view.rerender(<ComposerHarness {...props} isLoading={false} />);
    await settle();
    await settle();

    assert.deepEqual(
      sent.map((message) => ({ sessionId: message.sessionId, content: message.content })),
      [{ sessionId: 'A', content: 'QUEUED-A' }],
    );
    assert.equal(api.current!.queuedDraft, null);
    assert.equal(api.current!.input, 'STILL-TYPING-A');
    view.unmount();
  });
});
