/**
 * Copyright 2026 Daniela Petruzalek
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ensureBinary,
  mapPlatform,
  parseChecksums,
  parseGitHubRepo,
  resolveExistingBinary,
  sha256Hex,
} from './launch.mjs';

test('mapPlatform maps supported OS and arch combinations', () => {
  assert.deepEqual(mapPlatform('darwin', 'arm64'), { goos: 'darwin', goarch: 'arm64', ext: '' });
  assert.deepEqual(mapPlatform('darwin', 'x64'), { goos: 'darwin', goarch: 'amd64', ext: '' });
  assert.deepEqual(mapPlatform('linux', 'x64'), { goos: 'linux', goarch: 'amd64', ext: '' });
  assert.deepEqual(mapPlatform('linux', 'arm64'), { goos: 'linux', goarch: 'arm64', ext: '' });
  assert.deepEqual(mapPlatform('win32', 'x64'), { goos: 'windows', goarch: 'amd64', ext: '.exe' });
  assert.throws(() => mapPlatform('freebsd', 'x64'));
});

test('parseGitHubRepo handles HTTPS and SSH repository URLs', () => {
  assert.deepEqual(parseGitHubRepo('https://github.com/danicat/ghostwriter'), { owner: 'danicat', repo: 'ghostwriter' });
  assert.deepEqual(parseGitHubRepo('https://github.com/danicat/ghostwriter.git'), { owner: 'danicat', repo: 'ghostwriter' });
  assert.deepEqual(parseGitHubRepo({ url: 'git@github.com:danicat/ghostwriter.git' }), { owner: 'danicat', repo: 'ghostwriter' });
  assert.throws(() => parseGitHubRepo('https://example.com/foo/bar'));
});

test('parseChecksums parses standard sha256sum output', () => {
  const hash = 'a'.repeat(64);
  const parsed = parseChecksums(`${hash}  ghostwriter-darwin-arm64\n${'B'.repeat(64)} *dist/ghostwriter-windows-amd64.exe\n`);
  assert.equal(parsed.get('ghostwriter-darwin-arm64'), hash);
  assert.equal(parsed.get('ghostwriter-windows-amd64.exe'), 'b'.repeat(64));
});

test('resolveExistingBinary prefers local dev binary over versioned cache', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-launch-'));
  const binDir = path.join(tmp, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const versioned = path.join(binDir, 'ghostwriter-v0.1.1-linux-amd64');
  fs.writeFileSync(versioned, 'cached');
  const plat = mapPlatform('linux', 'x64');
  assert.equal(resolveExistingBinary(binDir, '0.1.1', plat), versioned);

  const localDev = path.join(binDir, 'ghostwriter');
  fs.writeFileSync(localDev, 'dev');
  assert.equal(resolveExistingBinary(binDir, '0.1.1', plat), localDev);
});

test('ensureBinary downloads, verifies SHA-256, prunes old cache, and skips network on local dev build', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-bootstrap-'));
  fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'plugin.json'), JSON.stringify({
    name: 'ghostwriter',
    version: '0.1.2',
    repository: 'https://github.com/danicat/ghostwriter',
  }));

  // Seed stale cached version to ensure pruning works.
  const stalePath = path.join(tmp, 'bin', 'ghostwriter-v0.1.0-darwin-arm64');
  fs.writeFileSync(stalePath, 'stale');

  const binBytes = Buffer.from('#!/bin/sh\necho ok\n');
  const recBytes = Buffer.from('#!/bin/sh\necho rec\n');
  const checksumsText = [
    `${sha256Hex(binBytes)}  ghostwriter-darwin-arm64`,
    `${sha256Hex(recBytes)}  ghostwriter-rec-darwin-arm64`,
  ].join('\n');

  const fetched = [];
  const fakeFetch = async (url) => {
    fetched.push(url);
    if (url.endsWith('/checksums.txt')) {
      return { ok: true, status: 200, arrayBuffer: async () => Buffer.from(checksumsText) };
    }
    if (url.endsWith('/ghostwriter-darwin-arm64')) {
      return { ok: true, status: 200, arrayBuffer: async () => binBytes };
    }
    if (url.endsWith('/ghostwriter-rec-darwin-arm64')) {
      return { ok: true, status: 200, arrayBuffer: async () => recBytes };
    }
    return { ok: false, status: 404, arrayBuffer: async () => Buffer.alloc(0) };
  };

  const resolved = await ensureBinary({
    pluginRoot: tmp,
    platform: 'darwin',
    arch: 'arm64',
    fetchImpl: fakeFetch,
    log: () => {},
  });

  assert.equal(resolved, path.join(tmp, 'bin', 'ghostwriter-v0.1.2-darwin-arm64'));
  assert.equal(fs.existsSync(stalePath), false);
  assert.equal(fs.existsSync(path.join(tmp, 'bin', 'ghostwriter-rec')), true);
  assert.equal(fetched.length, 3);

  // Second call uses cached binary with zero network traffic.
  const resolvedAgain = await ensureBinary({
    pluginRoot: tmp,
    platform: 'darwin',
    arch: 'arm64',
    fetchImpl: async () => { throw new Error('network should not be called'); },
    log: () => {},
  });
  assert.equal(resolvedAgain, resolved);
});

test('ensureBinary fails fast on SHA-256 mismatch and leaves no binary behind', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-badhash-'));
  fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'plugin.json'), JSON.stringify({
    name: 'ghostwriter',
    version: '0.1.2',
    repository: 'https://github.com/danicat/ghostwriter',
  }));

  const fakeFetch = async (url) => {
    if (url.endsWith('/checksums.txt')) {
      return { ok: true, status: 200, arrayBuffer: async () => Buffer.from(`${'0'.repeat(64)}  ghostwriter-linux-amd64\n`) };
    }
    return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('tampered-binary') };
  };

  await assert.rejects(
    () => ensureBinary({
      pluginRoot: tmp,
      platform: 'linux',
      arch: 'x64',
      fetchImpl: fakeFetch,
      log: () => {},
    }),
    /SHA-256 mismatch/,
  );
  assert.deepEqual(fs.readdirSync(path.join(tmp, 'bin')), []);
});
