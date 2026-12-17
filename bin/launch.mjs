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

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BINARY_NAME = 'ghostwriter';
const RECORDER_NAME = 'ghostwriter-rec';
const FETCH_TIMEOUT_MS = 60_000;

export function mapPlatform(platform = process.platform, arch = process.arch) {
  const osMap = {
    darwin: 'darwin',
    linux: 'linux',
    win32: 'windows',
  };
  const archMap = {
    arm64: 'arm64',
    x64: 'amd64',
  };
  const goos = osMap[platform];
  const goarch = archMap[arch];
  if (!goos || !goarch) {
    throw new Error(`Unsupported platform/architecture: ${platform}/${arch}`);
  }
  const ext = goos === 'windows' ? '.exe' : '';
  return { goos, goarch, ext };
}

export function parseGitHubRepo(repository) {
  const raw = typeof repository === 'string' ? repository : repository?.url || '';
  const match = raw.match(/github\.com[/:]([^/\s]+)\/([^/\s.#?]+?)(?:\.git)?(?:[/?#]|$)/i);
  if (!match) {
    throw new Error(`Could not parse GitHub owner/repo from plugin.json repository: "${raw}"`);
  }
  return { owner: match[1], repo: match[2] };
}

export function parseChecksums(text) {
  const map = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (match) {
      map.set(path.basename(match[2].trim()), match[1].toLowerCase());
    }
  }
  return map;
}

export function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function resolveExistingBinary(binDir, version, platformInfo) {
  const { goos, goarch, ext } = platformInfo;
  const candidates = [
    path.join(binDir, `${BINARY_NAME}${ext}`),
    path.join(binDir, `${BINARY_NAME}-v${version}-${goos}-${goarch}${ext}`),
    path.join(binDir, `${BINARY_NAME}-${goos}-${goarch}${ext}`),
  ];
  for (const candidate of candidates) {
    try {
      const st = fs.statSync(candidate);
      if (st.isFile()) return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

export function pruneOldCachedBinaries(binDir, keepFileName) {
  let entries;
  try {
    entries = fs.readdirSync(binDir);
  } catch {
    return;
  }
  const versionedPattern = new RegExp(`^${BINARY_NAME}-v.+`);
  for (const name of entries) {
    if (name === keepFileName) continue;
    if (!versionedPattern.test(name)) continue;
    try {
      fs.unlinkSync(path.join(binDir, name));
    } catch {
      // Non-fatal cleanup error.
    }
  }
}

async function fetchBuffer(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

async function downloadVerifiedAsset({
  baseUrl,
  assetName,
  destPath,
  checksums,
  isWindows,
  fetchImpl = fetch,
}) {
  const expected = checksums.get(assetName);
  if (!expected) {
    throw new Error(`SHA-256 entry for ${assetName} not found in checksums.txt`);
  }
  const assetUrl = `${baseUrl}/${assetName}`;
  const buf = await fetchBuffer(assetUrl, fetchImpl);
  const actual = sha256Hex(buf);
  if (actual !== expected) {
    throw new Error(`SHA-256 mismatch for ${assetName}: expected ${expected}, got ${actual}`);
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp.${process.pid}`;
  try {
    fs.writeFileSync(tmpPath, buf);
    if (!isWindows) {
      fs.chmodSync(tmpPath, 0o755);
    }
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error.
    }
    throw err;
  }
}

export async function ensureBinary({
  pluginRoot,
  platform = process.platform,
  arch = process.arch,
  fetchImpl = fetch,
  log = (msg) => process.stderr.write(`[ghostwriter] ${msg}\n`),
}) {
  const manifestPath = path.join(pluginRoot, 'plugin.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const version = String(manifest.version || '').trim();
  if (!version) {
    throw new Error(`plugin.json at ${manifestPath} is missing a version field`);
  }

  const platformInfo = mapPlatform(platform, arch);
  const binDir = path.join(pluginRoot, 'bin');

  const existing = resolveExistingBinary(binDir, version, platformInfo);
  if (existing) {
    return existing;
  }

  const { owner, repo } = parseGitHubRepo(manifest.repository);
  const baseUrl = `https://github.com/${owner}/${repo}/releases/download/v${version}`;
  const assetName = `${BINARY_NAME}-${platformInfo.goos}-${platformInfo.goarch}${platformInfo.ext}`;
  const cachedFileName = `${BINARY_NAME}-v${version}-${platformInfo.goos}-${platformInfo.goarch}${platformInfo.ext}`;
  const destPath = path.join(binDir, cachedFileName);

  log(`Downloading ${assetName} (v${version}) from GitHub Releases...`);
  const checksumsBuf = await fetchBuffer(`${baseUrl}/checksums.txt`, fetchImpl);
  const checksums = parseChecksums(checksumsBuf.toString('utf8'));

  await downloadVerifiedAsset({
    baseUrl,
    assetName,
    destPath,
    checksums,
    isWindows: platformInfo.goos === 'windows',
    fetchImpl,
  });

  pruneOldCachedBinaries(binDir, cachedFileName);

  // On macOS, also bootstrap the native AVFoundation mic helper if available in checksums.txt.
  if (platformInfo.goos === 'darwin') {
    const recAsset = `${RECORDER_NAME}-darwin-${platformInfo.goarch}`;
    const recDest = path.join(binDir, RECORDER_NAME);
    if (!fs.existsSync(recDest) && checksums.has(recAsset)) {
      try {
        await downloadVerifiedAsset({
          baseUrl,
          assetName: recAsset,
          destPath: recDest,
          checksums,
          isWindows: false,
          fetchImpl,
        });
      } catch (err) {
        log(`Optional macOS recorder helper skipped: ${err.message}`);
      }
    }
  }

  log(`Verified and installed ${cachedFileName}.`);
  return destPath;
}

function isDirectEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

async function main() {
  const scriptPath = fs.realpathSync(fileURLToPath(import.meta.url));
  const pluginRoot = path.dirname(path.dirname(scriptPath));
  const binPath = await ensureBinary({ pluginRoot });
  const child = spawn(binPath, process.argv.slice(2), { stdio: 'inherit' });
  child.on('error', (err) => {
    process.stderr.write(`[ghostwriter] Failed to launch ${binPath}: ${err.message}\n`);
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 0);
    }
  });
}

if (isDirectEntrypoint()) {
  main().catch((err) => {
    process.stderr.write(`[ghostwriter] Bootstrap failed: ${err.message}\n`);
    process.exit(1);
  });
}
