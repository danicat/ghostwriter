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
  downloadVerifiedAsset,
  ensureBinary,
  mapPlatform,
  parseChecksums,
  parseDataDirArg,
  parseGitHubRepo,
  pruneOldCachedBinaries,
  resolveCacheDir,
  resolveDevOverride,
  sha256Hex,
} from './launch.mjs';

function chmodRecursive(target, modeDelta) {
  const st = fs.lstatSync(target);
  if (st.isDirectory()) {
    if (modeDelta === 'ro') {
      for (const entry of fs.readdirSync(target)) {
        chmodRecursive(path.join(target, entry), modeDelta);
      }
      fs.chmodSync(target, 0o555);
    } else {
      fs.chmodSync(target, 0o755);
      for (const entry of fs.readdirSync(target)) {
        chmodRecursive(path.join(target, entry), modeDelta);
      }
    }
  } else if (st.isFile()) {
    fs.chmodSync(target, modeDelta === 'ro' ? 0o444 : 0o644);
  }
}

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

test('resolveCacheDir prefers PLUGIN_DATA, then --data_dir, then OS user cache directories', () => {
  assert.equal(
    resolveCacheDir({ env: { PLUGIN_DATA: '/srv/plugin_data/ghostwriter' }, argv: [], platform: 'linux', homeDir: '/home/u' }),
    path.join('/srv/plugin_data/ghostwriter', 'bin'),
  );
  assert.equal(
    resolveCacheDir({ env: {}, argv: ['--data_dir', '/var/data/gw'], platform: 'linux', homeDir: '/home/u' }),
    path.join('/var/data/gw', 'bin'),
  );
  assert.equal(parseDataDirArg(['--data_dir=/var/data/gw2']), '/var/data/gw2');
  assert.equal(
    resolveCacheDir({ env: {}, argv: [], platform: 'darwin', homeDir: '/Users/dev' }),
    path.join('/Users/dev', 'Library', 'Caches', 'ghostwriter', 'bin'),
  );
  assert.equal(
    resolveCacheDir({ env: { XDG_CACHE_HOME: '/tmp/xdg' }, argv: [], platform: 'linux', homeDir: '/home/u' }),
    path.join('/tmp/xdg', 'ghostwriter', 'bin'),
  );
  assert.equal(
    resolveCacheDir({ env: {}, argv: [], platform: 'linux', homeDir: '/home/u' }),
    path.join('/home/u', '.cache', 'ghostwriter', 'bin'),
  );
  assert.equal(
    resolveCacheDir({ env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, argv: [], platform: 'win32', homeDir: 'C:\\Users\\u' }),
    path.join('C:\\Users\\u\\AppData\\Local', 'ghostwriter', 'Cache', 'bin'),
  );
});

test('resolveDevOverride finds local dev binary and optional macOS helper without writing', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-dev-'));
  try {
    const binDir = path.join(tmp, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    assert.equal(resolveDevOverride(tmp, mapPlatform('darwin', 'arm64')), null);

    const devBin = path.join(binDir, 'ghostwriter');
    const devRec = path.join(binDir, 'ghostwriter-rec');
    fs.writeFileSync(devBin, 'dev');
    fs.writeFileSync(devRec, 'rec');

    assert.deepEqual(resolveDevOverride(tmp, mapPlatform('darwin', 'arm64')), {
      binPath: devBin,
      recPath: devRec,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ensureBinary downloads into PLUGIN_DATA/bin while PLUGIN_ROOT is strictly read-only, prunes old cache, and hits cache on rerun', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-ro-root-'));
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-rw-data-'));
  try {
    fs.mkdirSync(path.join(tmpRoot, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'plugin.json'), JSON.stringify({
      name: 'ghostwriter',
      version: '0.1.2',
      repository: 'https://github.com/danicat/ghostwriter',
    }));
    // Make PLUGIN_ROOT strictly read-only.
    chmodRecursive(tmpRoot, 'ro');

    const cacheDir = path.join(tmpData, 'bin');
    fs.mkdirSync(cacheDir, { recursive: true });
    const staleBin = path.join(cacheDir, 'ghostwriter-v0.0.0-darwin-arm64');
    const staleRec = path.join(cacheDir, 'ghostwriter-rec-v0.0.0-darwin-arm64');
    fs.writeFileSync(staleBin, 'stale');
    fs.writeFileSync(staleRec, 'stale-rec');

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

    const first = await ensureBinary({
      pluginRoot: tmpRoot,
      env: { PLUGIN_DATA: tmpData },
      argv: [],
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: fakeFetch,
      log: () => {},
    });

    assert.equal(first.binPath, path.join(cacheDir, 'ghostwriter-v0.1.2-darwin-arm64'));
    assert.equal(first.recPath, path.join(cacheDir, 'ghostwriter-rec-v0.1.2-darwin-arm64'));
    assert.equal(fs.existsSync(staleBin), false);
    assert.equal(fs.existsSync(staleRec), false);
    assert.deepEqual(fs.readdirSync(path.join(tmpRoot, 'bin')), []);
    assert.equal(fetched.length, 3);

    // Second call hits cache with zero network traffic.
    const second = await ensureBinary({
      pluginRoot: tmpRoot,
      env: { PLUGIN_DATA: tmpData },
      argv: [],
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: async () => { throw new Error('network should not be called'); },
      log: () => {},
    });
    assert.deepEqual(second, first);
  } finally {
    chmodRecursive(tmpRoot, 'rw');
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('ensureBinary falls back to OS user cache directory when PLUGIN_DATA is unset and PLUGIN_ROOT is read-only', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-ro-fallback-'));
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-home-'));
  try {
    fs.mkdirSync(path.join(tmpRoot, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'plugin.json'), JSON.stringify({
      name: 'ghostwriter',
      version: '0.1.2',
      repository: 'https://github.com/danicat/ghostwriter',
    }));
    chmodRecursive(tmpRoot, 'ro');

    const binBytes = Buffer.from('#!/bin/sh\necho linux\n');
    const checksumsText = `${sha256Hex(binBytes)}  ghostwriter-linux-amd64\n`;
    const fakeFetch = async (url) => {
      if (url.endsWith('/checksums.txt')) {
        return { ok: true, status: 200, arrayBuffer: async () => Buffer.from(checksumsText) };
      }
      return { ok: true, status: 200, arrayBuffer: async () => binBytes };
    };

    const res = await ensureBinary({
      pluginRoot: tmpRoot,
      env: {},
      argv: [],
      platform: 'linux',
      arch: 'x64',
      homeDir: fakeHome,
      fetchImpl: fakeFetch,
      log: () => {},
    });

    assert.equal(res.binPath, path.join(fakeHome, '.cache', 'ghostwriter', 'bin', 'ghostwriter-v0.1.2-linux-amd64'));
    assert.equal(res.recPath, null);
    assert.deepEqual(fs.readdirSync(path.join(tmpRoot, 'bin')), []);
  } finally {
    chmodRecursive(tmpRoot, 'rw');
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('ensureBinary fails fast on SHA-256 mismatch and leaves no temp or target binary behind', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-badhash-root-'));
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-badhash-data-'));
  try {
    fs.mkdirSync(path.join(tmpRoot, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'plugin.json'), JSON.stringify({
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
        pluginRoot: tmpRoot,
        env: { PLUGIN_DATA: tmpData },
        argv: [],
        platform: 'linux',
        arch: 'x64',
        fetchImpl: fakeFetch,
        log: () => {},
      }),
      /SHA-256 mismatch/,
    );
    const cacheBin = path.join(tmpData, 'bin');
    assert.equal(fs.existsSync(cacheBin) ? fs.readdirSync(cacheBin).length : 0, 0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('pruneOldCachedBinaries tolerates ENOENT, EBUSY, and EPERM errors', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-prune-'));
  try {
    fs.writeFileSync(path.join(tmp, 'ghostwriter-v0.0.1-linux-amd64'), 'a');
    fs.writeFileSync(path.join(tmp, 'ghostwriter-v0.0.2-linux-amd64'), 'b');
    fs.writeFileSync(path.join(tmp, 'ghostwriter-v0.0.3-linux-amd64'), 'c');
    fs.writeFileSync(path.join(tmp, 'ghostwriter-v0.1.2-linux-amd64'), 'keep');

    const codes = ['ENOENT', 'EBUSY', 'EPERM'];
    let idx = 0;
    assert.doesNotThrow(() => {
      pruneOldCachedBinaries(tmp, new Set(['ghostwriter-v0.1.2-linux-amd64']), {
        unlinkImpl: () => {
          const err = new Error('locked');
          err.code = codes[idx++ % codes.length];
          throw err;
        },
      });
    });
    assert.equal(idx, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('downloadVerifiedAsset recovers from concurrent rename race (EEXIST, EBUSY, EPERM) when destPath matches SHA-256', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-race-ok-'));
  try {
    const assetName = 'ghostwriter-linux-amd64';
    const binBytes = Buffer.from('#!/bin/sh\necho ok\n');
    const expectedHash = sha256Hex(binBytes);
    const checksums = new Map([[assetName, expectedHash]]);
    const destPath = path.join(tmp, 'ghostwriter-v0.1.2-linux-amd64');
    fs.writeFileSync(destPath, binBytes);

    const fakeFetch = async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => binBytes,
    });

    for (const code of ['EEXIST', 'EBUSY', 'EPERM']) {
      let seenTmpPath = '';
      await downloadVerifiedAsset({
        baseUrl: 'https://example.test/releases/download/v0.1.2',
        assetName,
        destPath,
        checksums,
        isWindows: false,
        fetchImpl: fakeFetch,
        renameImpl: (tmpPath) => {
          seenTmpPath = tmpPath;
          const err = new Error(`simulated ${code}`);
          err.code = code;
          throw err;
        },
      });

      assert.ok(seenTmpPath, `renameImpl should be called for ${code}`);
      assert.equal(fs.existsSync(seenTmpPath), false, `temp file should be deleted for ${code}`);
      assert.deepEqual(fs.readdirSync(tmp), [path.basename(destPath)]);
      assert.deepEqual(fs.readFileSync(destPath), binBytes);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('downloadVerifiedAsset rethrows rename race error when existing destPath has mismatched SHA-256', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-race-bad-'));
  try {
    const assetName = 'ghostwriter-linux-amd64';
    const binBytes = Buffer.from('#!/bin/sh\necho ok\n');
    const badBytes = Buffer.from('corrupt-existing-binary');
    const checksums = new Map([[assetName, sha256Hex(binBytes)]]);
    const destPath = path.join(tmp, 'ghostwriter-v0.1.2-linux-amd64');
    fs.writeFileSync(destPath, badBytes);

    let seenTmpPath = '';
    await assert.rejects(
      () => downloadVerifiedAsset({
        baseUrl: 'https://example.test/releases/download/v0.1.2',
        assetName,
        destPath,
        checksums,
        isWindows: false,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          arrayBuffer: async () => binBytes,
        }),
        renameImpl: (tmpPath) => {
          seenTmpPath = tmpPath;
          const err = new Error('simulated EEXIST');
          err.code = 'EEXIST';
          throw err;
        },
      }),
      { code: 'EEXIST' },
    );

    assert.ok(seenTmpPath);
    assert.equal(fs.existsSync(seenTmpPath), false);
    assert.deepEqual(fs.readdirSync(tmp), [path.basename(destPath)]);
    assert.deepEqual(fs.readFileSync(destPath), badBytes);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
