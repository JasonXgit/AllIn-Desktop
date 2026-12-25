// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// Things that used to close the whole app or lose the settings. Needs Electron's main process (electron-mocha).

import { assert } from 'chai';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, session } from 'electron';
import * as sinon from 'sinon';
import { addHandler } from '../../../app/global_errors.main.ts';
import { getSession, signIn } from '../../../app/allin/WebSession.main.ts';

const PARTITION = 'allin-stability-test';

const wait = (ms: number) =>
  new Promise<void>(resolve => {
    setTimeout(resolve, ms);
  });

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !done(); i += 1) {
    // oxlint-disable-next-line no-await-in-loop
    await wait(50);
  }
  assert.isTrue(done(), 'took too long');
}

describe('allin/stability', function (this: Mocha.Suite) {
  this.timeout(20_000);

  const sandbox = sinon.createSandbox();
  let folder: string;

  before(async function (this: Mocha.Context) {
    if (typeof BrowserWindow !== 'function') {
      this.skip();
    }
    await app.whenReady();
  });

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'allin-test-'));
  });

  afterEach(() => {
    sandbox.restore();
    rmSync(folder, { recursive: true, force: true });
  });

  /** Opens a sign-in at [url] and gives its window. */
  const open = (url: string) => {
    const before = new Set(BrowserWindow.getAllWindows());
    const result = signIn({
      partition: PARTITION,
      startUrl: url,
      title: 'Test',
      parent: undefined,
      isSignedIn: async () => false,
    });
    const window = BrowserWindow.getAllWindows().find(w => !before.has(w));
    assert.isDefined(window);
    return { result, window: window as BrowserWindow };
  };

  it('survives a sign-in page that does not load', async () => {
    const unhandled = sandbox.stub();
    process.on('unhandledRejection', unhandled);
    try {
      const { result, window } = open('https://127.0.0.1:1/');
      await wait(1500);
      sinon.assert.notCalled(unhandled);
      window.close();
      assert.isFalse(await result);
    } finally {
      process.removeListener('unhandledRejection', unhandled);
    }
  });

  it('closes only the sign-in when its page crashes', async () => {
    const exit = sandbox.stub(app, 'exit');
    const box = sandbox.stub(dialog, 'showMessageBoxSync').returns(0);
    const listeners = {
      gone: app.listeners('render-process-gone'),
      exception: process.listeners('uncaughtException'),
      rejection: process.listeners('unhandledRejection'),
    };
    addHandler();
    try {
      const { result, window } = open('data:text/html,hello');
      await until(() => !window.webContents.isLoading());
      window.webContents.forcefullyCrashRenderer();
      assert.isFalse(await result);
      assert.isTrue(window.isDestroyed());
      sinon.assert.notCalled(exit);
      sinon.assert.notCalled(box);

      // Signal's own window is still a reason to stop.
      const own = new BrowserWindow({ show: false });
      assert.strictEqual(own.webContents.session, session.defaultSession);
      await own.loadURL('data:text/html,hello');
      own.webContents.forcefullyCrashRenderer();
      await until(() => exit.called);
      own.destroy();
    } finally {
      for (const listener of app.listeners('render-process-gone')) {
        if (!listeners.gone.includes(listener)) {
          app.removeListener('render-process-gone', listener as () => void);
        }
      }
      for (const listener of process.listeners('uncaughtException')) {
        if (!listeners.exception.includes(listener)) {
          process.removeListener('uncaughtException', listener);
        }
      }
      for (const listener of process.listeners('unhandledRejection')) {
        if (!listeners.rejection.includes(listener)) {
          process.removeListener('unhandledRejection', listener);
        }
      }
    }
  });

  it('gives sign-in pages no camera, microphone or notifications', async () => {
    const window = new BrowserWindow({
      show: false,
      webPreferences: { session: getSession(PARTITION), sandbox: true },
    });
    try {
      // Permissions need a secure page; this one never leaves the computer.
      getSession(PARTITION).protocol.handle(
        'https',
        () => new Response('hi', { headers: { 'content-type': 'text/html' } })
      );
      await window.loadURL('https://test.invalid/');
      const answers = await window.webContents.executeJavaScript(`
        Promise.all([
          Notification.requestPermission(),
          ...['microphone', 'camera', 'geolocation'].map(name =>
            navigator.permissions.query({ name }).then(status => status.state)
          ),
        ])
      `);
      assert.deepEqual(answers, ['denied', 'denied', 'denied', 'denied']);
    } finally {
      getSession(PARTITION).protocol.unhandle('https');
      window.destroy();
    }
  });

  it('keeps unreadable settings, and saves whole files', async () => {
    const getPath = app.getPath.bind(app);
    sandbox
      .stub(app, 'getPath')
      .callsFake(name => (name === 'userData' ? folder : getPath(name)));
    const file = join(folder, 'allin.json');
    writeFileSync(file, '{"gvEnabled": fal');
    const { getSettings, updateSettings } = await import(
      '../../../app/allin/settings.main.ts'
    );
    assert.isTrue(getSettings().gvEnabled);
    updateSettings({ mediaEnabled: true });
    assert.strictEqual(
      readFileSync(`${file}.unreadable`, 'utf8'),
      '{"gvEnabled": fal'
    );
    assert.isTrue(JSON.parse(readFileSync(file, 'utf8')).mediaEnabled);
    assert.throws(() => readFileSync(`${file}.tmp`), 'ENOENT');
  });
});
