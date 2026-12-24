// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// Needs a stub for Electron and the Google Voice API, loaded with mocha's --require; skipped without it.

import { assert } from 'chai';
import * as sinon from 'sinon';

type Fake = {
  signedIn: boolean;
  list: sinon.SinonStub;
  choose: sinon.SinonStub;
  poll: sinon.SinonStub;
  NotSignedIn: new () => Error;
};
const maybeFake = Reflect.get(globalThis, '__allinGoogleVoice') as
  | Fake
  | undefined;
const fake = maybeFake as Fake;

describe('allin/GoogleVoice monitor', () => {
  let clock: sinon.SinonFakeTimers;
  let getLiveStatus: () => string;
  let requestCheck: () => void;
  let updateMonitor: (callbacks?: {
    onChanged: () => void;
    onNotificationClick: (threadId: string) => void;
  }) => Promise<void>;

  before(async function (this: Mocha.Context) {
    if (!maybeFake) {
      this.skip();
    }
    ({ getLiveStatus, requestCheck, updateMonitor } = await import(
      '../../../app/allin/GoogleVoice.main.ts'
    ));
  });

  beforeEach(() => {
    clock = sinon.useFakeTimers({ now: 1_800_000_000_000 });
    fake.signedIn = true;
    fake.list.reset();
    fake.choose.reset();
    fake.poll.reset();
    fake.list.resolves([]);
    fake.choose.resolves('server');
    fake.poll.callsFake(() => new Promise(() => undefined));
  });

  afterEach(async () => {
    fake.signedIn = false;
    await updateMonitor({ onChanged() {}, onNotificationClick() {} });
    await clock.tickAsync(60 * 60_000);
    clock.restore();
  });

  const start = async () => {
    await updateMonitor({ onChanged() {}, onNotificationClick() {} });
  };

  it('checks again when something changes during a check', async () => {
    let finish: (threads: Array<unknown>) => void = () => undefined;
    fake.list.onFirstCall().returns(
      new Promise(resolve => {
        finish = resolve;
      })
    );
    await start();
    await clock.tickAsync(10);
    requestCheck();
    finish([]);
    await clock.tickAsync(2000);
    assert.strictEqual(fake.list.callCount, 2);
    await clock.tickAsync(30_000);
    assert.strictEqual(fake.list.callCount, 2, 'and then waits');
  });

  it('checks at most once a second however many events come in', async () => {
    await start();
    for (let i = 0; i < 100; i += 1) {
      requestCheck();
      // eslint-disable-next-line no-await-in-loop
      await clock.tickAsync(100);
    }
    assert.isAtMost(fake.list.callCount, 12);
    assert.isAtLeast(fake.list.callCount, 8);
  });

  it('connects right away after signing in again', async () => {
    fake.choose.onFirstCall().rejects(new fake.NotSignedIn());
    await start();
    await clock.tickAsync(5000);
    assert.match(getLiveStatus(), /^Signed out by Google/);
    assert.strictEqual(fake.choose.callCount, 1);
    await updateMonitor();
    await clock.tickAsync(100);
    assert.strictEqual(fake.choose.callCount, 2);
  });

  it('stays stopped when the channel ends after switching it off', async () => {
    let end: () => void = () => undefined;
    fake.poll.callsFake(
      () =>
        new Promise<void>(resolve => {
          end = resolve;
        })
    );
    await start();
    await clock.tickAsync(100);
    fake.signedIn = false;
    await updateMonitor();
    end();
    await clock.tickAsync(100);
    assert.strictEqual(getLiveStatus(), 'Not running');
  });
});
