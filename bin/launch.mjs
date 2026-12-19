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
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PLUGIN_NAME = 'ghostwriter';
const BINARY_NAME = 'ghostwriter';
const RECORDER_NAME = 'ghostwriter-rec';
const FETCH_TIMEOUT_MS = 60_000;
const IGNORABLE_PRUNE_CODES = new Set(['ENOENT', 'EBUSY', 'EPERM']);
const RACE_RENAME_CODES = new Set(['EEXIST', 'EBUSY', 'EPERM']);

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

export function parseDataDirArg(argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--data_dir' || arg === '-data_dir') {
      const val = (argv[i + 1] || '').trim();
      if (val && !val.includes('${PLUGIN_DATA}')) return val;
    } else if (arg.startsWith('--data_dir=') || arg.startsWith('-data_dir=')) {
      const val = arg.slice(arg.indexOf('=') + 1).trim();
      if (val && !val.includes('${PLUGIN_DATA}')) return val;
    }
  }
  return '';
}

export function resolveCacheDir({
  env = process.env,
  argv = process.argv.slice(2),
  platform = process.platform,
  homeDir = os.homedir(),
} = {}) {
  const envData = String(env.PLUGIN_DATA || '').trim();
  const argData = parseDataDirArg(argv);
  const pluginDataDir = (envData && !envData.includes('${PLUGIN_DATA}')) ? envData : argData;
  if (pluginDataDir) {
    return path.join(pluginDataDir, 'bin');
  }

  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Caches', PLUGIN_NAME, 'bin');
  }
  if (platform === 'win32') {
    const localAppData = String(env.LOCALAPPDATA || '').trim() || path.join(homeDir, 'AppData', 'Local');
    return path.join(localAppData, PLUGIN_NAME, 'Cache', 'bin');
  }
  const xdgCache = String(env.XDG_CACHE_HOME || '').trim() || path.join(homeDir, '.cache');
  return path.join(xdgCache, PLUGIN_NAME, 'bin');
}

function isExistingFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveDevOverride(pluginRoot, platformInfo) {
  const devBin = path.join(pluginRoot, 'bin', `${BINARY_NAME}${platformInfo.ext}`);
  if (!isExistingFile(devBin)) {
    return null;
  }
  let recPath = null;
  if (platformInfo.goos === 'darwin') {
    const devRec = path.join(pluginRoot, 'bin', RECORDER_NAME);
    if (isExistingFile(devRec)) {
      recPath = devRec;
    }
  }
  return { binPath: devBin, recPath };
}

export function pruneOldCachedBinaries(cacheDir, keepFileNames, { unlinkImpl = fs.unlinkSync } = {}) {
  const keep = keepFileNames instanceof Set ? keepFileNames : new Set([keepFileNames]);
  let entries;
  try {
    entries = fs.readdirSync(cacheDir);
  } catch {
    return;
  }
  const versionedPattern = new RegExp(`^(?:${BINARY_NAME}|${RECORDER_NAME})-v.+`);
  for (const name of entries) {
    if (keep.has(name)) continue;
    if (!versionedPattern.test(name)) continue;
    try {
      unlinkImpl(path.join(cacheDir, name));
    } catch (err) {
      if (err && IGNORABLE_PRUNE_CODES.has(err.code)) {
        continue;
      }
      // Other unexpected cleanup failures are also non-fatal at startup.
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

export async function downloadVerifiedAsset({
  baseUrl,
  assetName,
  destPath,
  checksums,
  isWindows,
  fetchImpl = fetch,
  renameImpl = fs.renameSync,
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

  const destDir = path.dirname(destPath);
  fs.mkdirSync(destDir, { recursive: true });
  const rand = crypto.randomBytes(6).toString('hex');
  const tmpPath = path.join(destDir, `.${path.basename(destPath)}.tmp-${process.pid}-${rand}`);

  try {
    fs.writeFileSync(tmpPath, buf);
    if (!isWindows) {
      fs.chmodSync(tmpPath, 0o755);
    }
    try {
      renameImpl(tmpPath, destPath);
    } catch (renameErr) {
      if (renameErr && RACE_RENAME_CODES.has(renameErr.code) && isExistingFile(destPath)) {
        const existingHash = sha256Hex(fs.readFileSync(destPath));
        if (existingHash === expected) {
          try {
            fs.unlinkSync(tmpPath);
          } catch {
            // Ignore cleanup error.
          }
          return;
        }
      }
      throw renameErr;
    }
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
  cacheDir,
  env = process.env,
  argv = process.argv.slice(2),
  platform = process.platform,
  arch = process.arch,
  homeDir = os.homedir(),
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

  // 1. Local dev override (strictly read-only check under PLUGIN_ROOT/bin).
  const devOverride = resolveDevOverride(pluginRoot, platformInfo);
  if (devOverride) {
    return devOverride;
  }

  // 2. Resolve writable cache directory (PLUGIN_DATA/bin or OS user cache dir).
  const resolvedCacheDir = cacheDir || resolveCacheDir({ env, argv, platform, homeDir });
  const { goos, goarch, ext } = platformInfo;
  const cachedFileName = `${BINARY_NAME}-v${version}-${goos}-${goarch}${ext}`;
  const destPath = path.join(resolvedCacheDir, cachedFileName);
  const recFileName = goos === 'darwin' ? `${RECORDER_NAME}-v${version}-darwin-${goarch}` : null;
  const recDestPath = recFileName ? path.join(resolvedCacheDir, recFileName) : null;

  const hasBin = isExistingFile(destPath);
  const hasRec = !recDestPath || isExistingFile(recDestPath);

  if (hasBin && hasRec) {
    pruneOldCachedBinaries(resolvedCacheDir, new Set([cachedFileName, ...(recFileName ? [recFileName] : [])]));
    return { binPath: destPath, recPath: recDestPath };
  }

  // 3. Download and SHA-256 verify missing binary (and optional macOS helper) into cacheDir.
  const { owner, repo } = parseGitHubRepo(manifest.repository);
  const baseUrl = `https://github.com/${owner}/${repo}/releases/download/v${version}`;
  const assetName = `${BINARY_NAME}-${goos}-${goarch}${ext}`;

  log(`Downloading ${assetName} (v${version}) into ${resolvedCacheDir}...`);
  const checksumsBuf = await fetchBuffer(`${baseUrl}/checksums.txt`, fetchImpl);
  const checksums = parseChecksums(checksumsBuf.toString('utf8'));

  if (!hasBin) {
    await downloadVerifiedAsset({
      baseUrl,
      assetName,
      destPath,
      checksums,
      isWindows: goos === 'windows',
      fetchImpl,
    });
  }

  let resolvedRecPath = recDestPath && isExistingFile(recDestPath) ? recDestPath : null;
  if (goos === 'darwin' && recDestPath && !resolvedRecPath) {
    const recAsset = `${RECORDER_NAME}-darwin-${goarch}`;
    if (checksums.has(recAsset)) {
      try {
        await downloadVerifiedAsset({
          baseUrl,
          assetName: recAsset,
          destPath: recDestPath,
          checksums,
          isWindows: false,
          fetchImpl,
        });
        resolvedRecPath = recDestPath;
      } catch (err) {
        log(`Optional macOS recorder helper skipped: ${err.message}`);
      }
    }
  }

  const keepNames = new Set([cachedFileName]);
  if (recFileName && resolvedRecPath) {
    keepNames.add(recFileName);
  }
  pruneOldCachedBinaries(resolvedCacheDir, keepNames);

  log(`Verified and cached ${cachedFileName} in ${resolvedCacheDir}.`);
  return { binPath: destPath, recPath: resolvedRecPath };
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
  const { binPath, recPath } = await ensureBinary({ pluginRoot });
  const childEnv = { ...process.env };
  if (recPath) {
    childEnv.GHOSTWRITER_REC_PATH = recPath;
  }
  const child = spawn(binPath, process.argv.slice(2), { stdio: 'inherit', env: childEnv });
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
