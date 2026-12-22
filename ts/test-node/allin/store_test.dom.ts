// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

import { assert } from 'chai';
import * as sinon from 'sinon';

import {
  getAllInState,
  refreshGoogleVoice,
  startAllIn,
} from '../../allin/store.dom.ts';
import type { GoogleVoiceThreadSummary } from '../../allin/types.std.ts';

const MINUTE = 60_000;

function summary(snippet: string): GoogleVoiceThreadSummary {
  return {
    threadId: 't.1',
    googleNames: [''],
    phoneNumbers: ['+13455550100'],
    snippet,
    dateMs: 1,
    unread: false,
    lastMessageOutgoing: false,
  };
}

describe('allin/store', () => {
  const sandbox = sinon.createSandbox();
  const originals = new Map<string, unknown>();
  let clock: sinon.SinonFakeTimers;
  let signedIn = true;
  let contactName = 'Ann';
  let onEvent: (event: { type: string }) => void = () => undefined;
  const onVisible: Array<() => void> = [];
  const page = {
    hidden: false,
    addEventListener: (_: string, listener: () => void) =>
      onVisible.push(listener),
  };
  const api = {
    gvStatus: sandbox.stub(),
    gvListThreads: sandbox.stub(),
    gvSetNames: sandbox.stub(),
    gvSetOpenThread: sandbox.stub(),
    fantasyStatus: sandbox.stub(),
    fantasyLeagues: sandbox.stub(),
    mediaStatus: sandbox.stub(),
  };

  function replace(target: object, key: string, value: unknown) {
    originals.set(key, Reflect.get(target, key));
    Reflect.set(target, key, value);
  }

  before(async () => {
    clock = sinon.useFakeTimers({ now: 1_800_000_000_000 });
    api.gvStatus.callsFake(async () => ({ signedIn, enabled: true }));
    api.gvListThreads.callsFake(async () => [summary('first')]);
    api.gvSetNames.resolves();
    api.gvSetOpenThread.resolves();
    api.fantasyStatus.resolves({ signedIn: true, enabled: true });
    api.fantasyLeagues.resolves([]);
    api.mediaStatus.resolves({ enabled: false, allowed: false, signedIn: {} });
    // Not enumerable, so mocha's leak check doesn't count it.
    Object.defineProperty(globalThis, 'document', {
      value: page,
      configurable: true,
    });
    replace(window, 'AllIn', {
      api,
      onEvent: (listener: typeof onEvent) => {
        onEvent = listener;
      },
    });
    replace(window, 'ConversationController', {
      getAll: () => [
        {
          get: (key: string) => (key === 'e164' ? '+13455550100' : contactName),
          getTitle: () => contactName,
        },
      ],
    });
    // The loops can only be started once, so all tests share them.
    startAllIn();
    await clock.tickAsync(1);
  });

  after(() => {
    clock.restore();
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.set(window, 'AllIn', originals.get('AllIn'));
    Reflect.set(
      window,
      'ConversationController',
      originals.get('ConversationController')
    );
  });

  beforeEach(async () => {
    signedIn = true;
    page.hidden = false;
    await refreshGoogleVoice();
    api.gvListThreads.resetHistory();
    api.fantasyLeagues.resetHistory();
  });

  it('downloads the list about every five minutes when nothing happens', async () => {
    await clock.tickAsync(60 * MINUTE);
    assert.isAtLeast(api.gvListThreads.callCount, 11);
    assert.isAtMost(api.gvListThreads.callCount, 12);
  });

  it('downloads the list right away when the main process sees a change', async () => {
    api.gvListThreads.callsFake(async () => [summary('second')]);
    onEvent({ type: 'gvChanged' });
    await clock.tickAsync(1);
    assert.strictEqual(api.gvListThreads.callCount, 1);
    assert.strictEqual(getAllInState().gvThreads[0]?.snippet, 'second');
  });

  it('tries again within 15 seconds after a failure', async () => {
    api.gvListThreads.onFirstCall().rejects(new Error('offline'));
    onEvent({ type: 'gvChanged' });
    await clock.tickAsync(15_000);
    assert.strictEqual(api.gvListThreads.callCount, 2);
  });

  it('keeps the newest list when an older download finishes last', async () => {
    let finishOld: (list: Array<GoogleVoiceThreadSummary>) => void = () =>
      undefined;
    api.gvListThreads.onFirstCall().returns(
      new Promise(resolve => {
        finishOld = resolve;
      })
    );
    api.gvListThreads.onSecondCall().resolves([summary('new')]);
    const old = refreshGoogleVoice();
    await clock.tickAsync(1);
    await refreshGoogleVoice();
    finishOld([summary('old')]);
    await old;
    assert.strictEqual(getAllInState().gvThreads[0]?.snippet, 'new');
  });

  it('shows a changed contact name and a sign-out within 15 seconds', async () => {
    contactName = 'Beth';
    await clock.tickAsync(15_000);
    assert.strictEqual(getAllInState().gvNames['+13455550100'], 'Beth');
    signedIn = false;
    await clock.tickAsync(15_000);
    assert.isFalse(getAllInState().gvSignedIn);
    assert.isEmpty(getAllInState().gvThreads);
    assert.strictEqual(api.gvListThreads.callCount, 0);
  });

  it('leaves Fantasy alone while hidden and refreshes it when shown', async () => {
    page.hidden = true;
    await clock.tickAsync(30 * MINUTE);
    assert.strictEqual(api.fantasyLeagues.callCount, 0);
    page.hidden = false;
    onVisible.forEach(listener => listener());
    await clock.tickAsync(1);
    assert.strictEqual(api.fantasyLeagues.callCount, 1);
    await clock.tickAsync(10 * MINUTE);
    assert.isAtLeast(api.fantasyLeagues.callCount, 10);
  });
});
