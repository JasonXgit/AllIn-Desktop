// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// The whole update, with fakes for Electron, the config, GitHub and starting a program (mocha's --require); skipped
// without them.

import { assert } from 'chai';
import { createHash } from 'node:crypto';
import * as sinon from 'sinon';

type Fake = {
  quit: sinon.SinonStub;
  ask: sinon.SinonStub;
  showErrorBox: sinon.SinonStub;
  spawnResult: 'spawn' | 'error';
  spawned: Array<string>;
};
const maybeFake = Reflect.get(globalThis, '__allinUpdater') as Fake | undefined;
const fake = maybeFake as Fake;

const MINUTE = 60_000;
const CHECK_EVERY = 6 * 60 * MINUTE;

describe('allin/Updater', () => {
  let clock: sinon.SinonFakeTimers;
  let fetchStub: sinon.SinonStub;
  let digest: string | undefined;
  let start: (getMainWindow: () => undefined) => void;

  before(async function (this: Mocha.Context) {
    if (!maybeFake) {
      this.skip();
    }
    ({ startUpdater: start } = await import(
      '../../../app/allin/Updater.main.ts'
    ));
  });

  /** Lets real file writes finish while the clock is faked. */
  const settle = async (done: () => boolean) => {
    for (let i = 0; i < 200 && !done(); i += 1) {
      // oxlint-disable-next-line no-await-in-loop
      await new Promise(resolve => {
        setImmediate(resolve);
      });
    }
  };

  beforeEach(() => {
    clock = sinon.useFakeTimers({
      toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'],
    });
    const bytes = Buffer.from('installer');
    digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    fetchStub = sinon.stub(globalThis, 'fetch').callsFake(async url =>
      String(url).includes('api.github.com')
        ? Response.json({
            tag_name: 'v9.9.9-allin.999999',
            assets: [
              { name: 'a.exe', browser_download_url: 'https://x.test/a', digest },
            ],
          })
        : new Response(bytes)
    );
    fake.quit.reset();
    fake.showErrorBox.reset();
    fake.ask.reset();
    fake.ask.resolves({ response: 0 });
    fake.spawned.length = 0;
    fake.spawnResult = 'spawn';
    start(() => undefined);
  });

  afterEach(() => {
    clock.restore();
    fetchStub.restore();
  });

  it('installs and closes', async () => {
    clock.tick(2 * MINUTE);
    await settle(() => fake.quit.called);
    sinon.assert.calledOnce(fake.quit);
    assert.match(fake.spawned.join(), /Ohana-Messenger-update-999999\.exe$/);
    sinon.assert.notCalled(fake.showErrorBox);
  });

  it('stays open and tries again later when the installer cannot start', async () => {
    fake.spawnResult = 'error';
    clock.tick(2 * MINUTE);
    await settle(() => fake.showErrorBox.called);
    sinon.assert.calledOnce(fake.showErrorBox);
    sinon.assert.notCalled(fake.quit);

    fake.spawnResult = 'spawn';
    clock.tick(CHECK_EVERY);
    await settle(() => fake.quit.called);
    sinon.assert.calledOnce(fake.quit);
  });

  it('never asks about an installer that does not match', async () => {
    digest = 'sha256:00';
    clock.tick(2 * MINUTE);
    await settle(() => false);
    sinon.assert.notCalled(fake.ask);

    digest = undefined;
    clock.tick(CHECK_EVERY);
    await settle(() => false);
    sinon.assert.notCalled(fake.ask);
    assert.lengthOf(fake.spawned, 0);
  });
});
