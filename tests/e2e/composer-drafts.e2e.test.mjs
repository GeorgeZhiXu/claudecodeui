/**
 * Browser contract for session-scoped composer drafts (GeorgeZhiXu/claudecodeui#35).
 *
 * Runs the production build (`npm run build`) against a throwaway HOME and
 * SQLite database on 127.0.0.1, seeds one synthetic user, two projects and
 * three sessions through the public API, and drives Chromium through the real
 * UI. `chat.send` websocket frames are captured and never forwarded, so no
 * provider CLI is ever started and nothing leaves the machine.
 *
 *   npm run build && npm run test:e2e
 *
 * Chromium comes from Playwright's browser cache (`npx playwright-core install
 * chromium`) or PLAYWRIGHT_CHROMIUM_EXECUTABLE.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright-core';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const USERNAME = 'draft-e2e-user';
const PASSWORD = 'synthetic-password-123';

const CANARY_A = 'CANARY-A-only-for-session-one';
const CANARY_B = 'CANARY-B-only-for-session-two';
const CANARY_NEW = 'CANARY-NEW-only-for-new-conversation';
const CANARY_P2 = 'CANARY-P2-only-for-project-two';
const CANARY_LEGACY = 'CANARY-LEGACY-project-wide-draft';
const CANARY_SEND = 'CANARY-SEND-for-session-two';

let tmpRoot;
let server;
let baseUrl;
let browser;
const ids = {};

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

async function api(method, route, body, token) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  assert.ok(response.ok, `${method} ${route} -> ${response.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

async function waitForHealth() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('server did not become healthy');
}

before(async () => {
  for (const built of ['dist/index.html', 'dist-server/server/index.js']) {
    assert.ok(existsSync(path.join(repoRoot, built)), `missing ${built}; run \`npm run build\` first`);
  }

  tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ccui-drafts-e2e-'));
  const home = path.join(tmpRoot, 'home');
  const projectOne = path.join(home, 'work', 'project-one');
  const projectTwo = path.join(home, 'work', 'project-two');
  await mkdir(projectOne, { recursive: true });
  await mkdir(projectTwo, { recursive: true });

  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['dist-server/server/index.js'], {
    cwd: repoRoot,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      DATABASE_PATH: path.join(tmpRoot, 'auth.db'),
      SERVER_PORT: String(port),
      HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (chunk) => { serverLog += chunk; });
  server.stderr.on('data', (chunk) => { serverLog += chunk; });
  try {
    await waitForHealth();
  } catch (error) {
    throw new Error(`${error.message}\n${serverLog.slice(-2000)}`);
  }

  const { token } = await api('POST', '/api/auth/register', { username: USERNAME, password: PASSWORD });
  await api('POST', '/api/user/complete-onboarding', {}, token);
  const createSession = async (projectPath, name) => (
    (await api('POST', '/api/providers/sessions', { provider: 'claude', projectPath, initialMessage: name }, token))
      .data.sessionId
  );
  ids.s1 = await createSession(projectOne, 'Session one');
  ids.s2 = await createSession(projectOne, 'Session two');
  ids.s3 = await createSession(projectTwo, 'Session three');
  const projects = await api('GET', '/api/projects', null, token);
  ids.p1 = projects.find((project) => project.fullPath === projectOne)?.projectId;
  ids.p2 = projects.find((project) => project.fullPath === projectTwo)?.projectId;
  assert.ok(ids.p1 && ids.p2, 'seeded projects are listed');

  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  });
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise((resolve) => server.once('exit', resolve));
  }
  if (tmpRoot) await rm(tmpRoot, { recursive: true, force: true });
});

/**
 * Opens a signed-in browser context. Every painted frame's (route, composer
 * text) pair is recorded so a test can prove a draft never appeared under
 * another conversation even briefly, and `chat.send` frames are captured
 * instead of reaching the server.
 */
async function openApp({ viewport = { width: 1280, height: 800 } } = {}) {
  const context = await browser.newContext({ viewport });
  const sent = [];
  await context.routeWebSocket(/\/ws(\?|$)/, (ws) => {
    const upstream = ws.connectToServer();
    ws.onMessage((message) => {
      try {
        const frame = JSON.parse(String(message));
        if (frame?.type === 'chat.send') {
          sent.push(frame);
          return;
        }
      } catch {
        // non-JSON frames are forwarded unchanged
      }
      upstream.send(message);
    });
  });
  await context.addInitScript(() => {
    window.__composerFrames = [];
    let last = '';
    const sample = () => {
      const textarea = document.querySelector('textarea');
      const entry = `${location.pathname}\u0000${textarea ? textarea.value : '<none>'}`;
      if (entry !== last) {
        last = entry;
        window.__composerFrames.push({ path: location.pathname, value: textarea ? textarea.value : null });
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });

  const page = await context.newPage();
  await page.goto(`${baseUrl}/`);
  await page.getByPlaceholder('Enter your username').fill(USERNAME);
  await page.getByPlaceholder('Enter your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForFunction(() => !document.querySelector('input[type="password"]'), null, { timeout: 20_000 });
  return { context, page, sent };
}

const composer = (page) => page.locator('textarea').first();

async function gotoSession(page, sessionId) {
  await page.goto(`${baseUrl}/session/${sessionId}`);
  await page.waitForURL(`**/session/${sessionId}`);
  await composer(page).waitFor();
}

async function clickSession(page, sessionId) {
  await page.locator(`a[href="/session/${sessionId}"]`).filter({ visible: true }).first().click();
  await page.waitForURL(`**/session/${sessionId}`);
  await composer(page).waitFor();
}

/** Mobile drawer rows are tappable cards labelled by the session name. */
async function tapMobileSession(page, sessionName, sessionId) {
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.locator(`div[title="${sessionName}"]`).filter({ visible: true }).first().click();
  await page.waitForURL(`**/session/${sessionId}`);
  await composer(page).waitFor();
}

async function type(page, text) {
  await composer(page).click();
  await composer(page).fill(text);
  await assertComposer(page, text);
}

async function assertComposer(page, expected) {
  await assert.doesNotReject(
    page.waitForFunction(
      (value) => document.querySelector('textarea')?.value === value,
      expected,
      { timeout: 5_000 },
    ),
    `composer should read ${JSON.stringify(expected)}`,
  );
  // Settle: the value must stay put (no late effect may swap it).
  await page.waitForTimeout(300);
  assert.equal(await composer(page).inputValue(), expected);
}

async function frames(page) {
  return page.evaluate(() => window.__composerFrames);
}

function assertNeverShown(recorded, sessionId, canary) {
  const leaks = recorded.filter((frame) => frame.path === `/session/${sessionId}` && frame.value?.includes(canary));
  assert.deepEqual(leaks, [], `${canary} must never be painted under /session/${sessionId}`);
}

describe('session-scoped composer drafts', { concurrency: false }, () => {
  test('a draft written for one session never appears in, or sends to, another session of the same project', async () => {
    const { context, page, sent } = await openApp();
    try {
      await gotoSession(page, ids.s1);
      await type(page, CANARY_A);

      await clickSession(page, ids.s2);
      await assertComposer(page, '');

      // Pressing Enter in session two must not dispatch session one's prompt.
      await composer(page).press('Enter');
      await page.waitForTimeout(500);
      assert.deepEqual(sent.filter((frame) => String(frame.content).includes(CANARY_A)), []);

      await type(page, CANARY_B);
      await clickSession(page, ids.s1);
      await assertComposer(page, CANARY_A);
      await clickSession(page, ids.s2);
      await assertComposer(page, CANARY_B);

      const recorded = await frames(page);
      assertNeverShown(recorded, ids.s2, CANARY_A);
      assertNeverShown(recorded, ids.s1, CANARY_B);
      assert.deepEqual(sent, []);
    } finally {
      await context.close();
    }
  });

  test('the new-conversation draft is separate from session drafts', async () => {
    const { context, page } = await openApp();
    try {
      await gotoSession(page, ids.s1);
      await type(page, CANARY_A);
      await page.getByRole('button', { name: 'New Session' }).first().click();
      await page.waitForURL((url) => url.pathname === '/');
      await assertComposer(page, '');
      await type(page, CANARY_NEW);

      await clickSession(page, ids.s1);
      await assertComposer(page, CANARY_A);
      await page.getByRole('button', { name: 'New Session' }).first().click();
      await page.waitForURL((url) => url.pathname === '/');
      await assertComposer(page, CANARY_NEW);

      const recorded = await frames(page);
      assertNeverShown(recorded, ids.s1, CANARY_NEW);
      assert.deepEqual(recorded.filter((frame) => frame.path === '/' && frame.value?.includes(CANARY_A)), []);
    } finally {
      await context.close();
    }
  });

  test('drafts stay with their project and survive direct links, reload and launcher -> Back', async () => {
    const { context, page } = await openApp();
    try {
      await gotoSession(page, ids.s1);
      await type(page, CANARY_A);
      await gotoSession(page, ids.s3);
      await assertComposer(page, '');
      await type(page, CANARY_P2);
      await gotoSession(page, ids.s2);
      await assertComposer(page, '');
      await type(page, CANARY_B);

      // Direct links.
      await gotoSession(page, ids.s1);
      await assertComposer(page, CANARY_A);
      await gotoSession(page, ids.s3);
      await assertComposer(page, CANARY_P2);

      // Reload.
      await page.reload();
      await composer(page).waitFor();
      await assertComposer(page, CANARY_P2);

      // Leave for the launcher, then browser Back.
      await gotoSession(page, ids.s2);
      await assertComposer(page, CANARY_B);
      await page.goto(`${baseUrl}/api/health`);
      await page.goBack();
      await page.waitForURL(`**/session/${ids.s2}`);
      await composer(page).waitFor();
      await assertComposer(page, CANARY_B);
      await page.goBack();
      await page.waitForURL(`**/session/${ids.s3}`);
      await composer(page).waitFor();
      await assertComposer(page, CANARY_P2);

      const recorded = await frames(page);
      for (const [sessionId, foreign] of [
        [ids.s1, CANARY_B], [ids.s1, CANARY_P2],
        [ids.s2, CANARY_A], [ids.s2, CANARY_P2],
        [ids.s3, CANARY_A], [ids.s3, CANARY_B],
      ]) {
        assertNeverShown(recorded, sessionId, foreign);
      }
    } finally {
      await context.close();
    }
  });

  test('mobile sidebar switching shows only the destination session draft', async () => {
    const { context, page } = await openApp({ viewport: { width: 390, height: 844 } });
    try {
      await gotoSession(page, ids.s1);
      await type(page, CANARY_A);
      await tapMobileSession(page, 'Session two', ids.s2);
      await assertComposer(page, '');
      await type(page, CANARY_B);
      await tapMobileSession(page, 'Session one', ids.s1);
      await assertComposer(page, CANARY_A);

      const recorded = await frames(page);
      assertNeverShown(recorded, ids.s2, CANARY_A);
      assertNeverShown(recorded, ids.s1, CANARY_B);
    } finally {
      await context.close();
    }
  });

  test('a pre-upgrade project-wide draft is offered, never attached to a session', async () => {
    const { context, page } = await openApp();
    try {
      await page.evaluate(
        ([projectId, text]) => localStorage.setItem(`draft_input_${projectId}`, text),
        [ids.p1, CANARY_LEGACY],
      );
      await gotoSession(page, ids.s1);
      await assertComposer(page, '');
      const card = page.getByTestId('unassigned-draft');
      await card.waitFor();
      assert.match(await card.innerText(), new RegExp(CANARY_LEGACY));

      await clickSession(page, ids.s2);
      await assertComposer(page, '');
      await card.getByRole('button', { name: 'Insert into this conversation' }).click();
      await assertComposer(page, CANARY_LEGACY);
      assert.equal(await card.count(), 0);

      await clickSession(page, ids.s1);
      await assertComposer(page, '');
      await page.reload();
      await composer(page).waitFor();
      await assertComposer(page, '');
      assert.equal(await page.getByTestId('unassigned-draft').count(), 0);
      assert.equal(await page.evaluate((projectId) => localStorage.getItem(`draft_input_${projectId}`), ids.p1), null);

      const recorded = await frames(page);
      assertNeverShown(recorded, ids.s1, CANARY_LEGACY);
    } finally {
      await context.close();
    }
  });

  test('sending dispatches to the open session and clears only that session draft', async () => {
    const { context, page, sent } = await openApp();
    try {
      await gotoSession(page, ids.s1);
      await type(page, CANARY_A);
      await clickSession(page, ids.s2);
      await type(page, CANARY_SEND);
      await composer(page).press('Enter');
      await assert.doesNotReject(
        (async () => {
          const deadline = Date.now() + 5_000;
          while (sent.length === 0 && Date.now() < deadline) await page.waitForTimeout(50);
        })(),
      );
      assert.equal(sent.length, 1);
      assert.equal(sent[0].sessionId, ids.s2);
      assert.equal(sent[0].content, CANARY_SEND);
      await assertComposer(page, '');

      await clickSession(page, ids.s1);
      await assertComposer(page, CANARY_A);
      assert.equal(sent.length, 1);
    } finally {
      await context.close();
    }
  });
});
