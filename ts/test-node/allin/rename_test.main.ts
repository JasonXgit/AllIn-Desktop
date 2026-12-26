// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

import { assert } from 'chai';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sinon from 'sinon';
import { getDataFolder } from '../../../app/allin/dataFolder.main.ts';
import { moveAutoLaunch } from '../../../app/allin/autoLaunch.main.ts';

describe('allin/rename', () => {
  describe('getDataFolder', () => {
    let root: string;
    let oldPath: string;
    let newPath: string;
    const quick = { tries: 2, waitMs: 1 };

    const fill = (folder: string, key: string) => {
      mkdirSync(join(folder, 'sql'), { recursive: true });
      writeFileSync(join(folder, 'config.json'), key);
      writeFileSync(join(folder, 'sql', 'db.sqlite'), `chats ${key}`);
    };
    const chats = (folder: string) =>
      readFileSync(join(folder, 'sql', 'db.sqlite'), 'utf8');

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'ohana-rename-'));
      oldPath = join(root, 'AllIn');
      newPath = join(root, 'Ohana Messenger');
    });
    afterEach(() => {
      sinon.restore();
      rmSync(root, { recursive: true, force: true });
    });

    it('uses the new folder on a new computer', () => {
      assert.strictEqual(getDataFolder(root, quick), newPath);
    });

    it('moves the old data once', () => {
      fill(oldPath, 'a');
      assert.strictEqual(getDataFolder(root, quick), newPath);
      assert.strictEqual(chats(newPath), 'chats a');
      assert.isFalse(existsSync(oldPath));
      assert.strictEqual(getDataFolder(root, quick), newPath);
    });

    it('is not stopped by a new folder without chats, and keeps its files', () => {
      fill(oldPath, 'a');
      mkdirSync(newPath);
      assert.strictEqual(getDataFolder(root, quick), newPath);
      assert.strictEqual(chats(newPath), 'chats a');

      rmSync(newPath, { recursive: true });
      fill(oldPath, 'b');
      mkdirSync(newPath);
      writeFileSync(join(newPath, 'something'), 'x');
      assert.strictEqual(getDataFolder(root, quick), newPath);
      assert.strictEqual(chats(newPath), 'chats b');
      const aside = readdirSync(root).filter(name => name.includes('.unused-'));
      assert.lengthOf(aside, 1);
    });

    it('never replaces chats in the new folder', () => {
      fill(oldPath, 'old');
      fill(newPath, 'new');
      assert.strictEqual(getDataFolder(root, quick), newPath);
      assert.strictEqual(chats(newPath), 'chats new');
      assert.strictEqual(chats(oldPath), 'chats old');
    });

    it('stays in the old folder while a file in it is in use', async function (this: Mocha.Context) {
      if (process.platform !== 'win32') {
        this.skip();
      }
      this.timeout(30000);
      const { spawn } = await import('node:child_process');
      fill(oldPath, 'a');
      const holder = spawn('powershell.exe', [
        '-NoProfile',
        '-Command',
        `$f=[IO.File]::Open('${join(oldPath, 'sql', 'db.sqlite')}','Open','ReadWrite','ReadWrite'); 'open'; [Console]::In.ReadLine(); $f.Close()`,
      ]);
      await new Promise(resolve => {
        holder.stdout.once('data', resolve);
      });
      sinon.stub(console, 'error');
      assert.strictEqual(getDataFolder(root, quick), oldPath);
      assert.strictEqual(chats(oldPath), 'chats a');

      const closed = new Promise(resolve => {
        holder.once('exit', resolve);
      });
      holder.stdin.write('\n');
      await closed;
      assert.strictEqual(getDataFolder(root, quick), newPath);
      assert.strictEqual(chats(newPath), 'chats a');
    });
  });

  describe('moveAutoLaunch', () => {
    const NEW_EXE = 'C:\\x\\Ohana Messenger.exe';
    const run = (openAtLogin: boolean, enabled: boolean, exe = NEW_EXE) => {
      const app = {
        getLoginItemSettings: sinon
          .stub()
          .returns({ openAtLogin, executableWillLaunchAtLogin: enabled }),
        setLoginItemSettings: sinon.stub(),
      };
      const moved = moveAutoLaunch(app, exe, { args: ['--start-in-tray'] });
      return { app, moved };
    };

    before(function (this: Mocha.Context) {
      if (process.platform !== 'win32') {
        this.skip();
      }
    });

    it('takes over the entry of AllIn.exe', () => {
      const { app, moved } = run(true, true);
      assert.isTrue(moved);
      sinon.assert.calledWithMatch(app.getLoginItemSettings, {
        path: 'C:\\x\\AllIn.exe',
        args: ['--start-in-tray'],
      });
      sinon.assert.calledOnceWithExactly(app.setLoginItemSettings, {
        args: ['--start-in-tray'],
        openAtLogin: true,
        enabled: true,
      });
    });

    it('keeps it off when it was off', () => {
      sinon.assert.notCalled(run(false, false).app.setLoginItemSettings);
      sinon.assert.calledWithMatch(run(true, false).app.setLoginItemSettings, {
        enabled: false,
      });
      sinon.assert.notCalled(
        run(true, true, 'C:\\x\\AllIn.exe').app.setLoginItemSettings
      );
    });
  });
});
