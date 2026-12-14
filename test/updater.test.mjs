import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { JSDOM, VirtualConsole } from 'jsdom';
import updaterPkg from '../updater.cjs';

const execFileAsync = promisify(execFile);
const {
  AutoUpdater,
  parseVersion,
  compareVersions,
  parseSha256Sums,
  selectReleaseAsset,
  validateZipEntryPath,
  renameDirectoryWithRetry,
  buildApplyScript,
} = updaterPkg;

const base = path.resolve('test-updater-data');
fs.mkdirSync(base, { recursive: true });

function makeTempDir(t, prefix = 'case-') {
  const dir = fs.mkdtempSync(path.join(base, prefix));
  t.after(() => {
    if (path.dirname(path.resolve(dir)) !== base) throw new Error('Unsafe cleanup path');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

async function createZipFromDir(sourceDir, zipPath) {
  const script = `
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    if (Test-Path -LiteralPath $env:ZIP_OUT) { Remove-Item -LiteralPath $env:ZIP_OUT -Force }
    [System.IO.Compression.ZipFile]::CreateFromDirectory($env:ZIP_SRC, $env:ZIP_OUT)
  `;
  await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { env: { ...process.env, ZIP_SRC: sourceDir, ZIP_OUT: zipPath }, windowsHide: true }
  );
  return createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
}

async function startMockServer(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${port}`;
}

test('version parsing, comparison and checksum parsing', () => {
  assert.equal(parseVersion('v1.8.0').normalized, '1.8.0');
  assert.equal(parseVersion('bad-tag'), null);
  assert.equal(compareVersions('1.8.0', '1.7.1'), 1);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.8.0', 'v1.8.0'), 0);
  assert.equal(compareVersions('1.8.0', '1.8.0-beta.1'), 1);
  assert.equal(compareVersions('1.7.1', '1.8.0'), -1);

  const hashA = 'a'.repeat(64);
  const hashB = 'b'.repeat(64);
  const parsed = parseSha256Sums(`\uFEFF${hashA}  MarkdownSticky-1.8.0-win-x64.zip\r\n${hashB} *other.zip\nnot-a-line`);
  assert.equal(parsed.get('MarkdownSticky-1.8.0-win-x64.zip'), hashA);
  assert.equal(parsed.get('other.zip'), hashB);
  assert.equal(parsed.size, 2);
});

test('release asset selection enforces stability, asset matching and HTTPS', () => {
  const digest = 'c'.repeat(64);
  const baseRelease = {
    tag_name: 'v1.9.0',
    name: 'MulaNotes v1.9.0',
    html_url: 'https://github.com/kuanfuweimu/markdown-sticky/releases/tag/v1.9.0',
    draft: false,
    prerelease: false,
    assets: [
      { name: 'MulaNotes-1.9.0-win-x64.zip', browser_download_url: 'https://github.com/example/app.zip', size: 100, digest: `sha256:${digest}` },
      { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/example/SHA256SUMS.txt', size: 100 },
    ],
  };
  const selected = selectReleaseAsset(baseRelease);
  assert.equal(selected.version, '1.9.0');
  assert.equal(selected.assetDigest, digest);
  assert.ok(selected.sumsUrl);
  assert.equal(selectReleaseAsset({ ...baseRelease, draft: true }), null);
  assert.equal(selectReleaseAsset({ ...baseRelease, prerelease: true }), null);
  assert.equal(selectReleaseAsset({
    ...baseRelease,
    assets: [{ name: 'MarkdownSticky-1.9.0-win-x64.zip', browser_download_url: 'http://insecure.example/app.zip' }],
  }), null);
});

test('zip entry path validator blocks traversal and forbidden data/ entries', () => {
  assert.equal(validateZipEntryPath('win-unpacked/MulaNotes.exe'), true);
  assert.equal(validateZipEntryPath('win-unpacked/resources/app.asar'), true);
  assert.throws(() => validateZipEntryPath('../escape.exe'), /Unsafe relative/);
  assert.throws(() => validateZipEntryPath('C:/Windows/win.ini'), /Unsafe absolute/);
  assert.throws(() => validateZipEntryPath('data/notes/abc.md'), /data\//);
  assert.throws(() => validateZipEntryPath('win-unpacked/data/index.json'), /data\//);
});

test('updater downloads, verifies SHA-256, extracts safely and restores staged state on restart', async t => {
  const dir = makeTempDir(t);
  const installDir = path.join(dir, 'app');
  const runtimeDir = path.join(installDir, 'data', 'runtime');
  const pkgSrc = path.join(dir, 'pkg-src');
  fs.mkdirSync(path.join(pkgSrc, 'win-unpacked', 'resources'), { recursive: true });
  fs.writeFileSync(path.join(pkgSrc, 'win-unpacked', 'MulaNotes.exe'), 'NEW-EXE-1.9.0');
  fs.writeFileSync(path.join(pkgSrc, 'win-unpacked', 'resources', 'app.asar'), 'NEW-ASAR-1.9.0');
  const zipPath = path.join(dir, 'MulaNotes-1.9.0-win-x64.zip');
  const sha = await createZipFromDir(pkgSrc, zipPath);

  let downloadHits = 0;
  const baseUrl = await startMockServer(t, (req, res) => {
    if (req.url === '/releases/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        tag_name: 'v1.9.0',
        name: 'MulaNotes v1.9.0',
        html_url: `${baseUrl}/releases/tag/v1.9.0`,
        assets: [
          { name: 'MulaNotes-1.9.0-win-x64.zip', browser_download_url: `${baseUrl}/download.zip`, size: fs.statSync(zipPath).size },
          { name: 'SHA256SUMS.txt', browser_download_url: `${baseUrl}/SHA256SUMS.txt` },
        ],
      }));
    } else if (req.url === '/SHA256SUMS.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`${sha}  MulaNotes-1.9.0-win-x64.zip\n`);
    } else if (req.url === '/download.zip') {
      downloadHits++;
      const buf = fs.readFileSync(zipPath);
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(buf.length) });
      res.end(buf);
    } else {
      res.writeHead(404); res.end();
    }
  });

  const updater = new AutoUpdater({
    currentVersion: '1.8.0',
    runtimeDir,
    installDir,
    isPackaged: true,
    apiUrl: `${baseUrl}/releases/latest`,
    allowInsecureUrl: true,
  });

  const state = await updater.check({ manual: false });
  assert.equal(state.status, 'ready');
  assert.equal(state.latestVersion, '1.9.0');
  assert.equal(state.installOnQuit, true);
  assert.equal(downloadHits, 1);
  // Original zip is removed after verified extraction to save disk space.
  assert.equal(fs.existsSync(path.join(runtimeDir, 'updates', 'v-1.9.0', 'package.zip')), false);

  // A fresh updater instance restores the staged update without re-downloading.
  const restored = new AutoUpdater({
    currentVersion: '1.8.0',
    runtimeDir,
    installDir,
    isPackaged: true,
    apiUrl: `${baseUrl}/releases/latest`,
    allowInsecureUrl: true,
  });
  assert.equal(restored.getState().status, 'ready');
  assert.equal(restored.getState().latestVersion, '1.9.0');
  await restored.check({ manual: false });
  assert.equal(downloadHits, 1);

  // Dismissing skips automatic apply on quit until explicit restart is requested.
  restored.dismiss();
  assert.equal(restored.shouldApplyOnQuit(), false);
  restored.requestRestartToUpdate();
  assert.equal(restored.shouldApplyOnQuit(), true);
});

test('updater rejects mismatched SHA-256 and archives containing a data/ directory', async t => {
  const dir = makeTempDir(t);
  const installDir = path.join(dir, 'app');
  const runtimeDir = path.join(installDir, 'data', 'runtime');

  // Case 1: Checksum mismatch
  const pkgSrc = path.join(dir, 'good-src');
  fs.mkdirSync(path.join(pkgSrc, 'win-unpacked', 'resources'), { recursive: true });
  fs.writeFileSync(path.join(pkgSrc, 'win-unpacked', 'MulaNotes.exe'), 'EXE');
  fs.writeFileSync(path.join(pkgSrc, 'win-unpacked', 'resources', 'app.asar'), 'ASAR');
  const goodZip = path.join(dir, 'good.zip');
  await createZipFromDir(pkgSrc, goodZip);

  // Case 2: Forbidden data/ inside zip
  const badSrc = path.join(dir, 'bad-src');
  fs.mkdirSync(path.join(badSrc, 'win-unpacked', 'resources'), { recursive: true });
  fs.mkdirSync(path.join(badSrc, 'win-unpacked', 'data', 'notes'), { recursive: true });
  fs.writeFileSync(path.join(badSrc, 'win-unpacked', 'MulaNotes.exe'), 'EXE');
  fs.writeFileSync(path.join(badSrc, 'win-unpacked', 'resources', 'app.asar'), 'ASAR');
  fs.writeFileSync(path.join(badSrc, 'win-unpacked', 'data', 'notes', 'evil.md'), 'overwrite');
  const badZip = path.join(dir, 'bad.zip');
  const badSha = await createZipFromDir(badSrc, badZip);

  let mode = 'mismatch';
  const baseUrl = await startMockServer(t, (req, res) => {
    const zip = mode === 'mismatch' ? goodZip : badZip;
    const sha = mode === 'mismatch' ? '0'.repeat(64) : badSha;
    if (req.url === '/releases/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        tag_name: mode === 'mismatch' ? 'v1.9.1' : 'v1.9.2',
        assets: [
          { name: 'MarkdownSticky-1.9.1-win-x64.zip', browser_download_url: `${baseUrl}/pkg.zip`, size: fs.statSync(zip).size },
          { name: 'SHA256SUMS.txt', browser_download_url: `${baseUrl}/SHA256SUMS.txt` },
        ],
      }));
    } else if (req.url === '/SHA256SUMS.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`${sha}  MarkdownSticky-1.9.1-win-x64.zip\n`);
    } else if (req.url === '/pkg.zip') {
      res.writeHead(200, { 'Content-Type': 'application/zip' });
      res.end(fs.readFileSync(zip));
    } else {
      res.writeHead(404); res.end();
    }
  });

  const updater = new AutoUpdater({
    currentVersion: '1.8.0',
    runtimeDir,
    installDir,
    isPackaged: true,
    apiUrl: `${baseUrl}/releases/latest`,
    allowInsecureUrl: true,
  });

  const s1 = await updater.check({ manual: true });
  assert.equal(s1.status, 'error');
  assert.match(s1.error, /Checksum mismatch/);
  assert.equal(fs.existsSync(path.join(runtimeDir, 'updates', 'v-1.9.1', 'staged')), false);

  mode = 'forbidden-data';
  const s2 = await updater.check({ manual: true });
  assert.equal(s2.status, 'error');
  assert.match(s2.error, /forbidden data\/ entry/i);
  assert.equal(fs.existsSync(path.join(runtimeDir, 'updates', 'v-1.9.2', 'staged')), false);
});

test('autoUpdate preference persists and disables background download until manually requested', async t => {
  const dir = makeTempDir(t);
  const installDir = path.join(dir, 'app');
  const runtimeDir = path.join(installDir, 'data', 'runtime');
  const baseUrl = await startMockServer(t, (req, res) => {
    if (req.url === '/releases/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        tag_name: 'v1.9.0',
        assets: [{
          name: 'MarkdownSticky-1.9.0-win-x64.zip',
          browser_download_url: `${baseUrl}/never.zip`,
          digest: `sha256:${'d'.repeat(64)}`,
        }],
      }));
    } else {
      res.writeHead(500); res.end('should not download');
    }
  });

  const first = new AutoUpdater({
    currentVersion: '1.8.0',
    runtimeDir,
    installDir,
    isPackaged: true,
    apiUrl: `${baseUrl}/releases/latest`,
    allowInsecureUrl: true,
  });
  first.setAutoUpdate(false);

  const second = new AutoUpdater({
    currentVersion: '1.8.0',
    runtimeDir,
    installDir,
    isPackaged: true,
    apiUrl: `${baseUrl}/releases/latest`,
    allowInsecureUrl: true,
  });
  assert.equal(second.getState().autoUpdate, false);
  const state = await second.check({ manual: false });
  assert.equal(state.status, 'available');
  assert.equal(state.latestVersion, '1.9.0');
  assert.equal(state.installOnQuit, false);
});

test('PowerShell applier replaces app files, preserves data/ untouched, and rolls back cleanly on lock failure', async t => {
  const dir = makeTempDir(t);
  const installDir = path.join(dir, 'MulaNotes');
  const dataNotes = path.join(installDir, 'data', 'notes');
  const updatesDir = path.join(installDir, 'data', 'runtime', 'updates');
  const versionDir = path.join(updatesDir, 'v-1.9.0');
  const stagedRoot = path.join(versionDir, 'staged', 'win-unpacked');
  fs.mkdirSync(path.join(installDir, 'resources'), { recursive: true });
  fs.mkdirSync(dataNotes, { recursive: true });
  fs.mkdirSync(path.join(stagedRoot, 'resources'), { recursive: true });

  const noteFile = path.join(dataNotes, '00000000-0000-4000-8000-000000000001.md');
  const indexFile = path.join(installDir, 'data', 'index.json');
  fs.writeFileSync(noteFile, '# Synthetic note\n\n- [ ] Must never be touched');
  fs.writeFileSync(indexFile, '{"keep":true}');
  fs.writeFileSync(path.join(installDir, 'MulaNotes.exe'), 'OLD-EXE-1.8.0');
  fs.writeFileSync(path.join(installDir, 'resources', 'app.asar'), 'OLD-ASAR-1.8.0');
  fs.writeFileSync(path.join(installDir, 'obsolete.dll'), 'OLD-ONLY');

  fs.writeFileSync(path.join(stagedRoot, 'MulaNotes.exe'), 'NEW-EXE-1.9.0');
  fs.writeFileSync(path.join(stagedRoot, 'resources', 'app.asar'), 'NEW-ASAR-1.9.0');
  fs.writeFileSync(path.join(stagedRoot, 'fresh.dll'), 'NEW-ONLY');

  const scriptPath = path.join(updatesDir, 'apply-update.ps1');
  const planPath = path.join(updatesDir, 'apply-plan.json');
  const rollbackDir = path.join(updatesDir, 'rollback-test');
  const lockFile = path.join(updatesDir, 'applying.lock');
  const logFile = path.join(updatesDir, 'updater.log');
  fs.writeFileSync(scriptPath, buildApplyScript(), 'utf8');

  // Test 1: Rollback when a file in installDir holds a genuine Windows exclusive lock (FileShare.None)
  const lockedFile = path.join(installDir, 'obsolete.dll');
  const { spawn } = await import('node:child_process');
  const lockerReady = path.join(dir, 'locker.ready');
  const lockerScript = `
    $s = [System.IO.File]::Open($env:LOCK_FILE, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
    [System.IO.File]::WriteAllText($env:READY_FILE, 'locked')
    try { Start-Sleep -Seconds 30 } finally { $s.Close(); $s.Dispose() }
  `;
  const locker = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', lockerScript],
    { env: { ...process.env, LOCK_FILE: lockedFile, READY_FILE: lockerReady }, windowsHide: true, stdio: 'ignore' }
  );
  const waitStart = Date.now();
  while (!fs.existsSync(lockerReady)) {
    if (Date.now() - waitStart > 5000) throw new Error('Timed out waiting for exclusive file lock');
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  try {
    fs.writeFileSync(planPath, JSON.stringify({
      pid: 0,
      version: '1.9.0',
      installDir,
      stagedRoot,
      versionDir,
      rollbackDir,
      lockFile,
      logFile,
      exeName: 'MulaNotes.exe',
      relaunch: false,
    }, null, 2), 'utf8');

    let failed = false;
    try {
      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath, '-PlanPath', planPath],
        { cwd: dir, windowsHide: true }
      );
    } catch {
      failed = true;
    }
    assert.equal(failed, true);
  } finally {
    locker.kill();
    await new Promise(resolve => locker.once('exit', resolve));
  }
  // Old installation, staged update and user data must all be completely intact after rollback!
  assert.equal(fs.readFileSync(path.join(installDir, 'MulaNotes.exe'), 'utf8'), 'OLD-EXE-1.8.0');
  assert.equal(fs.readFileSync(path.join(installDir, 'resources', 'app.asar'), 'utf8'), 'OLD-ASAR-1.8.0');
  assert.equal(fs.readFileSync(path.join(installDir, 'obsolete.dll'), 'utf8'), 'OLD-ONLY');
  assert.equal(fs.readFileSync(path.join(stagedRoot, 'MulaNotes.exe'), 'utf8'), 'NEW-EXE-1.9.0');
  assert.equal(fs.readFileSync(noteFile, 'utf8'), '# Synthetic note\n\n- [ ] Must never be touched');
  assert.equal(fs.readFileSync(indexFile, 'utf8'), '{"keep":true}');

  // Test 2: Clean replacement once unlocked, waiting for a short-lived simulated app PID to exit first
  const waiter = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 400)'], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(planPath, JSON.stringify({
    pid: waiter.pid,
    version: '1.9.0',
    installDir,
    stagedRoot,
    versionDir,
    rollbackDir,
    lockFile,
    logFile,
    exeName: 'MulaNotes.exe',
    relaunch: false,
  }, null, 2), 'utf8');
  await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath, '-PlanPath', planPath],
    { cwd: dir, windowsHide: true }
  );
  assert.equal(fs.readFileSync(path.join(installDir, 'MulaNotes.exe'), 'utf8'), 'NEW-EXE-1.9.0');
  assert.equal(fs.readFileSync(path.join(installDir, 'resources', 'app.asar'), 'utf8'), 'NEW-ASAR-1.9.0');
  assert.equal(fs.readFileSync(path.join(installDir, 'fresh.dll'), 'utf8'), 'NEW-ONLY');
  assert.equal(fs.existsSync(path.join(installDir, 'obsolete.dll')), false);
  assert.equal(fs.readFileSync(noteFile, 'utf8'), '# Synthetic note\n\n- [ ] Must never be touched');
  assert.equal(fs.readFileSync(indexFile, 'utf8'), '{"keep":true}');
  assert.equal(fs.existsSync(rollbackDir), false);
  assert.equal(fs.existsSync(versionDir), false);
});

test('renderer shows update banner, saves before restart, and handles dismiss and auto-update toggle', async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync('index.html', 'utf8'), {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'http://localhost',
    virtualConsole: vc,
  });
  const w = dom.window;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });

  let pushUpdate, savedContent = null, saveOk = true, installCalls = 0, dismissCalls = 0, autoCalls = [];
  let state = {
    status: 'idle',
    currentVersion: '1.8.0',
    latestVersion: null,
    autoUpdate: true,
    canInstall: true,
    manual: false,
    dismissedVersion: null,
  };
  w.notes = {
    load: async () => ({ id: 'test', mode: 'rich', tone: 100, content: '# Note', pinned: false }),
    save: md => {
      if (!saveOk) return { ok: false, error: 'disk full' };
      savedContent = md;
      return { ok: true, id: 'test', revision: 'r2' };
    },
    updateStatus: async () => state,
    updateCheck: async () => {
      state = { ...state, status: 'up-to-date', latestVersion: '1.8.0', manual: true };
      pushUpdate(state);
      return state;
    },
    updateInstall: async () => { installCalls++; return true; },
    updateDismiss: async () => {
      dismissCalls++;
      state = { ...state, dismissedVersion: state.latestVersion };
      return state;
    },
    updateSetAuto: async enabled => {
      autoCalls.push(enabled);
      state = { ...state, autoUpdate: enabled };
      return state;
    },
    onUpdate: cb => { pushUpdate = cb; return () => {}; },
  };

  w.eval(fs.readFileSync('dist/renderer.js', 'utf8'));
  await new Promise(resolve => setTimeout(resolve, 80));

  assert.equal(w.document.getElementById('updateBanner').hidden, true);
  assert.equal(w.document.getElementById('appVersion').textContent, 'v1.8.0');

  // Manual check up-to-date announces in status bar
  w.document.getElementById('checkUpdate').click();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(w.document.getElementById('status').textContent, 'Up to date (v1.8.0)');

  // Ready state reveals the banner and updates the menu button
  state = { ...state, status: 'ready', latestVersion: '1.9.0', manual: false, dismissedVersion: null };
  pushUpdate(state);
  assert.equal(w.document.getElementById('updateBanner').hidden, false);
  assert.equal(w.document.getElementById('updateText').textContent, 'v1.9.0 ready');
  assert.equal(w.document.getElementById('updateAction').textContent, 'Restart to update');
  assert.equal(w.document.getElementById('checkUpdateLabel').textContent, 'Restart to update');

  // Unsaved edits must save before triggering restart; a save error blocks restart
  const heading = w.document.querySelector('.tiptap h1');
  heading.textContent = 'Unsaved edit';
  heading.dispatchEvent(new w.InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Unsaved edit' }));
  await new Promise(resolve => setTimeout(resolve, 20));
  saveOk = false;
  w.document.getElementById('updateAction').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(installCalls, 0);

  saveOk = true;
  w.document.getElementById('updateAction').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(savedContent, /Unsaved edit/);
  assert.equal(installCalls, 1);

  // Dismiss hides the banner
  w.document.getElementById('updateDismiss').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(dismissCalls, 1);
  assert.equal(w.document.getElementById('updateBanner').hidden, true);

  // Toggling auto-update persists preference
  const toggle = w.document.getElementById('autoUpdate');
  toggle.checked = false;
  toggle.dispatchEvent(new w.Event('change', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(autoCalls, [false]);
  assert.deepEqual(errors, []);
  w.close();
});

test('renameDirectoryWithRetry recovers from transient EPERM/EBUSY locks and propagates permanent errors', async () => {
  let tries = 0;
  await renameDirectoryWithRetry('a', 'b', {
    attempts: 4,
    delayMs: 5,
    rename: () => {
      tries++;
      if (tries < 3) {
        const err = new Error('transient lock');
        err.code = tries === 1 ? 'EPERM' : 'EBUSY';
        throw err;
      }
    },
  });
  assert.equal(tries, 3);

  let nonTransientTries = 0;
  await assert.rejects(
    () => renameDirectoryWithRetry('a', 'b', {
      attempts: 4,
      delayMs: 5,
      rename: () => {
        nonTransientTries++;
        const err = new Error('missing');
        err.code = 'ENOENT';
        throw err;
      },
    }),
    /missing/,
  );
  assert.equal(nonTransientTries, 1);
});

test('退出 Electron 后安装并重启 / Install and relaunch after Electron quits', { skip: process.platform !== 'win32' }, async t => {
  const dir = makeTempDir(t, '更新 test-');
  const installDir = path.join(dir, 'app');
  const runtimeDir = path.join(installDir, 'data', 'runtime');
  const updatesDir = path.join(runtimeDir, 'updates');
  const versionDir = path.join(updatesDir, 'v-1.9.0');
  const stage = path.join(versionDir, 'staged');
  const name = 'MulaNotes.Update.exe';
  const source = path.join(dir, 'Marker.cs');
  const flag = path.join(installDir, 'started.txt');
  const note = path.join(installDir, 'data', 'keep.md');
  for (const root of [stage, installDir]) fs.mkdirSync(path.join(root, 'resources'), { recursive: true });
  fs.writeFileSync(note, 'keep');
  fs.writeFileSync(path.join(installDir, 'resources', 'app.asar'), 'old');
  fs.writeFileSync(path.join(installDir, 'Marker.exe'), 'old');
  fs.writeFileSync(path.join(stage, 'resources', 'app.asar'), 'new');
  fs.writeFileSync(path.join(versionDir, 'ready.json'), JSON.stringify({ version: '1.9.0', sha256: 'a'.repeat(64) }));
  const updater = new AutoUpdater({ currentVersion: '1.8.0', runtimeDir, installDir, isPackaged: true, exeName: 'Marker.exe' });
  assert.throws(() => updater.verifyUpdateHost(), /missing/i);
  await execFileAsync(process.execPath, ['scripts/build-update-host.mjs'], { windowsHide: true });
  for (const root of [stage, installDir]) fs.copyFileSync(path.join('dist', name), path.join(root, 'resources', name));
  fs.writeFileSync(source, 'class Marker { static void Main() { System.IO.File.WriteAllText("started.txt","ok"); } }');
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  await execFileAsync(compiler, ['/nologo', '/target:winexe', '/out:' + path.join(stage, 'Marker.exe'), source], { windowsHide: true });

  const driver = path.join(dir, 'quit.cjs');
  fs.writeFileSync(driver, [
    "const { app } = require('electron');",
    "const { AutoUpdater } = require(process.argv[2]);",
    "app.disableHardwareAcceleration(); app.setPath('userData', __dirname); app.setPath('crashDumps', __dirname);",
    "app.whenReady().then(() => {",
    "  const updater = new AutoUpdater({currentVersion:'1.8.0', installDir:process.argv[3], runtimeDir:process.argv[4], isPackaged:true, exeName:'Marker.exe'});",
    "  updater.verifyUpdateHost(); updater.requestRestartToUpdate();",
    "  app.on('will-quit', () => { updater.stop(); updater.launchApplierIfScheduled(); });",
    "  app.quit();",
    "}).catch(e => { console.error(e); app.exit(1); });",
  ].join('\n'));
  const electron = (await import('electron')).default;
  await execFileAsync(electron, [driver, path.resolve('updater.cjs'), installDir, runtimeDir], { windowsHide: true, timeout: 15000 });
  const deadline = Date.now() + 15000;
  const lock = path.join(updatesDir, 'applying.lock');
  while ((!fs.existsSync(flag) || fs.existsSync(lock)) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const log = fs.readFileSync(path.join(updatesDir, 'updater.log'), 'utf8');
  assert.match(log, /\[host\].*Starting installer/);
  assert.match(log, /Installed v1\.9\.0 successfully/);
  assert.equal(fs.readFileSync(flag, 'utf8'), 'ok');
  assert.equal(fs.readFileSync(path.join(installDir, 'resources', 'app.asar'), 'utf8'), 'new');
  assert.equal(fs.readFileSync(note, 'utf8'), 'keep');
  assert.equal(fs.existsSync(lock), false);
});
