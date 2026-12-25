// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

import { assert } from 'chai';
import { join } from 'node:path';
import {
  freePath,
  isFamilyFile,
  releasePath,
  safeFileName,
} from '../../../app/allin/downloads.main.ts';

describe('allin/downloads', () => {
  it('only takes files from the family servers', () => {
    assert.isTrue(isFamilyFile('https://files.jason.ky/a/b.mkv'));
    for (const url of [
      'http://files.jason.ky/a.mkv',
      'https://accounts.google.com/signin',
      'https://files.jason.ky.example.com/a.mkv',
      'https://files.jason.ky@example.com/a.mkv',
      'file:///C:/a.mkv',
      '',
    ]) {
      assert.isFalse(isFamilyFile(url), url);
    }
  });

  it('makes names Windows accepts', () => {
    assert.strictEqual(safeFileName('shows/One: Two?.mkv'), 'One_ Two_.mkv');
    assert.strictEqual(safeFileName('..\\..\\a.txt'), '.._.._a.txt');
    assert.strictEqual(safeFileName('a\u0000b\n.txt'), 'a_b_.txt');
    assert.strictEqual(safeFileName('Name. . '), 'Name');
    assert.strictEqual(safeFileName('..'), 'download');
    assert.strictEqual(safeFileName(''), 'download');
    assert.strictEqual(safeFileName('CON.epub'), '_CON.epub');
    assert.strictEqual(safeFileName('Contact.epub'), 'Contact.epub');
  });

  it('never gives out a path that is taken, on disk or by another download', () => {
    const disk = new Set([join('d', 'Book.epub'), join('d', 'Book (1).epub')]);
    const taken = (path: string) => disk.has(path);
    const first = freePath('d', 'Book.epub', taken);
    assert.strictEqual(first, join('d', 'Book (2).epub'));
    const second = freePath('d', 'book.epub', taken);
    assert.strictEqual(second, join('d', 'book.epub'));
    assert.strictEqual(
      freePath('d', 'Book.epub', () => false),
      join('d', 'Book (1).epub')
    );
    releasePath(second);
    assert.strictEqual(freePath('d', 'Book.epub', () => false), join('d', 'Book.epub'));
  });
});
