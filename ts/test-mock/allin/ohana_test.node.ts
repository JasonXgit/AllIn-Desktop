// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: the Ohana Messenger parts of the window in the real app, against Signal's simulated server. The simulated
// phone plays AllIn on the user's phone (phone texts). Nothing here talks to Google, ESPN or the media sites.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';

import * as durations from '../../util/durations/index.std.ts';
import type { App } from '../playwright.node.ts';
import { Bootstrap } from '../bootstrap.node.ts';

type Relay = Record<string, unknown> & { t: string };

// SyncMessage.allinRelay (field 1001, bytes) is unknown to the simulated server, which keeps such fields as raw bytes.
const RELAY_TAG = [0xca, 0x3e];

function encodeRelay(message: Relay): Uint8Array<ArrayBuffer> {
  const body = new TextEncoder().encode(JSON.stringify(message));
  const head = [...RELAY_TAG];
  let size = body.length;
  while (size > 127) {
    head.push((size % 128) + 128);
    size = Math.floor(size / 128);
  }
  return new Uint8Array([...head, size, ...body]);
}

function decodeRelay(fields: ReadonlyArray<Uint8Array<ArrayBuffer>>
): Relay | undefined {
  const field = fields.find(f => RELAY_TAG.every((byte, i) => f[i] === byte));
  if (!field) {
    return undefined;
  }
  let start = RELAY_TAG.length;
  while ((field[start] ?? 0) > 127) {
    start += 1;
  }
  return JSON.parse(new TextDecoder().decode(field.subarray(start + 1)));
}

describe('allin', function (this: Mocha.Suite) {
  this.timeout(3 * durations.MINUTE);

  let bootstrap: Bootstrap;
  let app: App;
  let page: Page;
  const pageErrors: Array<string> = [];

  beforeEach(async () => {
    pageErrors.length = 0;
    bootstrap = new Bootstrap({ contactCount: 1 });
    await bootstrap.init();
    app = await bootstrap.link();
    page = await app.getWindow();
    page.on('pageerror', error => {
      // Signal's extra emoji pictures: the simulated server doesn't have them
      if (!String(error).includes('OptionalResourceService')) {
        pageErrors.push(String(error));
      }
    });
  });

  afterEach(async function (this: Mocha.Context) {
    if (!bootstrap) {
      return;
    }
    await bootstrap.maybeSaveLogs(this.currentTest, app);
    await app.close();
    await bootstrap.teardown();
  });

  const toWindow = (message: Relay) =>
    bootstrap.phone.sendRaw(
      bootstrap.desktop,
      {
        content: {
          syncMessage: {
            content: null,
            read: null,
            stickerPackOperation: null,
            viewed: null,
            padding: null,
            $unknown: [encodeRelay(message)],
          },
        },
        senderKeyDistributionMessage: null,
        pniSignatureMessage: null,
      },
      { timestamp: bootstrap.getTimestamp() }
    );

  /** Next relay message from the window to the phone that is one of the kinds [t]. */
  const fromWindow = async (...t: ReadonlyArray<string>): Promise<Relay> => {
    const { syncMessage } = await bootstrap.phone.waitForSyncMessage(entry =>
      t.includes(decodeRelay(entry.syncMessage.$unknown)?.t ?? '')
    );
    const message = decodeRelay(syncMessage.$unknown);
    assert(message);
    return message;
  };

  const thread = (changes: Record<string, unknown>) => ({
    id: 'c1',
    name: 'Grandma',
    snippet: 'Merry Christmas',
    dateMs: Date.now(),
    unread: true,
    outgoing: false,
    rcs: false,
    ...changes,
  });
  const text = (id: string, body: string, out: boolean) => ({
    id,
    conversationId: 'c1',
    text: body,
    ts: Date.now(),
    out,
    failed: false,
    sending: false,
    sender: null,
    att: [],
  });

  it('keeps the Media switch, and shows no Media row without a sign-in', async () => {
    const tab = page.getByRole('tab', { name: 'Google Voice & ESPN' });
    const chats = page.getByTestId('NavTabsItem--Chats');
    const row = page.locator('.AllInListRow--media');
    const box = page.getByLabel('Show Media in Chats');

    await tab.click();
    await page.getByRole('heading', { name: 'Ohana Messenger' }).waitFor();
    await box.waitFor();
    if (await box.isChecked()) {
      await box.click();
      await page.locator('label:has-text("Show Media in Chats") input:not(:checked)').waitFor();
    }
    await box.click();
    await page.getByRole('button', { name: 'Sign in with Google' }).waitFor();

    const saved = JSON.parse(
      readFileSync(
        path.join(path.dirname(bootstrap.logsDir), 'allin.json'),
        'utf8'
      )
    );
    assert.equal(saved.mediaEnabled, true);
    await chats.click();
    await page.locator('#LeftPane').waitFor();
    assert.equal(await row.count(), 0);

    await tab.click();
    await box.click();
    await page.locator('label:has-text("Show Media in Chats") input:not(:checked)').waitFor();
    assert.deepEqual(pageErrors, []);
  });

  it('shows, reads and sends phone texts', async () => {
    await fromWindow('hello');
    await toWindow({ t: 'threads', status: 'Connected', threads: [thread({})] });

    const row = page.locator('.AllInListRow--phone');
    await row.getByText('Grandma').waitFor();
    assert.equal(await page.locator('.AllInListRow--phone.AllInListRow--unread').count(), 1);

    await row.click();
    // Opening asks for the conversation and marks it read, in either order
    const opened = [
      await fromWindow('read', 'thread'),
      await fromWindow('read', 'thread'),
    ];
    assert.deepEqual(opened.map(m => m.t).sort(), ['read', 'thread']);
    assert.deepEqual(opened.map(m => m.id), ['c1', 'c1']);

    const first = text('m1', 'Merry Christmas', false);
    await toWindow({ t: 'messages', id: 'c1', messages: [first] });
    const bubbles = page.locator('.AllInBubble__text');
    await bubbles.getByText('Merry Christmas').waitFor();

    // A text that comes in while the conversation is open is marked read too
    await toWindow({ t: 'message', message: text('m2', 'Are you coming?', false) });
    await toWindow({
      t: 'threads',
      status: 'Connected',
      threads: [thread({ snippet: 'Are you coming?' })],
    });
    await bubbles.getByText('Are you coming?').waitFor();
    assert.equal((await fromWindow('read')).id, 'c1');

    // The same words twice: the second one fails and must keep showing
    const composer = page.getByPlaceholder('Text message');
    const sent: Array<Relay> = [];
    for (let i = 0; i < 2; i += 1) {
      // oxlint-disable-next-line no-await-in-loop
      await composer.fill('Yes');
      // oxlint-disable-next-line no-await-in-loop
      await composer.press('Enter');
      // oxlint-disable-next-line no-await-in-loop
      sent.push(await fromWindow('send'));
    }
    assert.equal(sent[0]?.text, 'Yes');
    assert.notEqual(sent[0]?.localId, sent[1]?.localId);
    await toWindow({ t: 'sent', localId: sent[0]?.localId, id: 'c1', ok: true });
    await toWindow({ t: 'message', message: text('m3', 'Yes', true) });
    await toWindow({ t: 'sent', localId: sent[1]?.localId, id: 'c1', ok: false });
    const failed = page.getByText('Click to retry', { exact: false });
    await failed.waitFor();
    assert.equal(await bubbles.getByText('Yes', { exact: true }).count(), 2);

    await failed.click();
    const again = await fromWindow('send');
    assert.equal(again.localId, sent[1]?.localId);
    await toWindow({ t: 'sent', localId: again.localId, id: 'c1', ok: true });
    await toWindow({ t: 'message', message: text('m4', 'Yes', true) });
    await failed.waitFor({ state: 'detached' });
    const outgoing = page.locator('.AllInBubble--outgoing');
    await outgoing.nth(2).waitFor({ state: 'detached' });
    assert.equal(await outgoing.count(), 2);

    // Switched off on the phone: the rows go away
    await toWindow({ t: 'off', reason: 'Phone texts are off on your phone.' });
    await row.waitFor({ state: 'detached' });
    assert.deepEqual(pageErrors, []);
  });
});
