// In Electron, Node's patched fs opens and caches .asar archives on stat/exists, locking staged
// app.asar files and causing EPERM when renaming or removing staged update directories.
function loadRawFs() {
  try { return require('original-fs'); }
  catch { return require('node:fs'); }
}
const fs = loadRawFs();
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');

const DEFAULT_REPO = 'kuanfuweimu/markdown-sticky';
const DEFAULT_EXE_NAME = 'MulaNotes.exe';
const CHECK_DELAY_MS = 8000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_ZIP_BYTES = 512 * 1024 * 1024;
const ALLOWED_SHA256 = /^[a-f0-9]{64}$/i;

function parseVersion(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
    normalized: `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}${match[4] ? '-' + match[4] : ''}`,
  };
}

function compareVersions(a, b) {
  const pa = typeof a === 'string' ? parseVersion(a) : a;
  const pb = typeof b === 'string' ? parseVersion(b) : b;
  if (!pa || !pb) throw new Error(`Invalid semantic version: ${a} vs ${b}`);
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1;
  }
  if (!pa.prerelease.length && !pb.prerelease.length) return 0;
  if (!pa.prerelease.length) return 1;
  if (!pb.prerelease.length) return -1;
  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ia = pa.prerelease[i], ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const na = /^\d+$/.test(ia), nb = /^\d+$/.test(ib);
    if (na && nb) {
      const diff = Number(ia) - Number(ib);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (ia !== ib) {
      return ia > ib ? 1 : -1;
    }
  }
  return 0;
}

function parseSha256Sums(text) {
  const sums = new Map();
  if (typeof text !== 'string') return sums;
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const digest = match[1].toLowerCase();
    const name = path.basename(match[2].trim());
    if (name) sums.set(name, digest);
  }
  return sums;
}

function isAllowedUrl(url, allowInsecureUrl = false) {
  if (typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') return true;
    return allowInsecureUrl && parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function parseDigestField(digest) {
  if (typeof digest !== 'string') return null;
  const match = digest.trim().match(/^sha256:([a-fA-F0-9]{64})$/i);
  return match ? match[1].toLowerCase() : null;
}

function selectReleaseAsset(release, { allowInsecureUrl = false } = {}) {
  if (!release || typeof release !== 'object') return null;
  if (release.draft || release.prerelease) return null;
  const parsed = parseVersion(release.tag_name || release.name || '');
  if (!parsed || parsed.prerelease.length) return null;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const zipAsset =
    assets.find(a => typeof a?.name === 'string' && /^(MulaNotes|MarkdownSticky)-.*-win-x64\.zip$/i.test(a.name)) ||
    assets.find(a => typeof a?.name === 'string' && /win-x64.*\.zip$/i.test(a.name));
  if (!zipAsset || !isAllowedUrl(zipAsset.browser_download_url, allowInsecureUrl)) return null;
  const sumsAsset = assets.find(a => typeof a?.name === 'string' && /^SHA256SUMS\.txt$/i.test(a.name));
  const sumsUrl = sumsAsset && isAllowedUrl(sumsAsset.browser_download_url, allowInsecureUrl)
    ? sumsAsset.browser_download_url
    : null;
  const releaseUrl = isAllowedUrl(release.html_url, allowInsecureUrl) ? release.html_url : null;
  return {
    version: parsed.normalized,
    releaseName: typeof release.name === 'string' && release.name.trim() ? release.name.trim() : `v${parsed.normalized}`,
    releaseUrl,
    releaseNotes: typeof release.body === 'string' ? release.body : '',
    assetName: zipAsset.name,
    downloadUrl: zipAsset.browser_download_url,
    assetSize: Number.isFinite(zipAsset.size) ? zipAsset.size : 0,
    assetDigest: parseDigestField(zipAsset.digest),
    sumsUrl,
  };
}

function validateZipEntryPath(entryPath) {
  if (typeof entryPath !== 'string' || !entryPath.trim()) {
    throw new Error('Archive contains an empty entry path');
  }
  const normalized = entryPath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`Unsafe absolute path in archive: ${entryPath}`);
  }
  const parts = normalized.split('/').filter(Boolean);
  if (!parts.length) return true;
  if (parts.some(p => p === '..' || p === '.')) {
    throw new Error(`Unsafe relative path in archive: ${entryPath}`);
  }
  const first = parts[0].toLowerCase();
  const second = (parts[1] || '').toLowerCase();
  if (first === 'data' || (first === 'win-unpacked' && second === 'data')) {
    throw new Error(`Release archive must not contain a data/ directory: ${entryPath}`);
  }
  return true;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function renameDirectoryWithRetry(src, dest, { attempts = 6, delayMs = 200, rename = fs.renameSync } = {}) {
  for (let i = 0; i < attempts; i++) {
    try {
      rename(src, dest);
      return;
    } catch (error) {
      const transient = error && (error.code === 'EPERM' || error.code === 'EBUSY' || error.code === 'EACCES');
      if (!transient || i === attempts - 1) throw error;
      await sleep(delayMs * (i + 1));
    }
  }
}

function resolveStagedAppRoot(stagedDir, exeName = DEFAULT_EXE_NAME) {
  const candidates = [stagedDir, path.join(stagedDir, 'win-unpacked')];
  for (const dir of candidates) {
    const exePath = path.join(dir, exeName);
    const asarPath = path.join(dir, 'resources', 'app.asar');
    if (fs.existsSync(exePath) && fs.existsSync(asarPath)) {
      if (fs.existsSync(path.join(dir, 'data'))) {
        throw new Error('Staged update unexpectedly contains a data directory');
      }
      return dir;
    }
  }
  throw new Error('Staged update is missing required application files');
}

function buildExtractScript() {
  return [
    'param([Parameter(Mandatory=$true)][string]$PlanPath)',
    '$ErrorActionPreference = "Stop"',
    '$plan = Get-Content -LiteralPath $PlanPath -Raw -Encoding UTF8 | ConvertFrom-Json',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$destRoot = [System.IO.Path]::GetFullPath($plan.destDir)',
    'if (Test-Path -LiteralPath $destRoot) { Remove-Item -LiteralPath $destRoot -Recurse -Force }',
    '[System.IO.Directory]::CreateDirectory($destRoot) | Out-Null',
    '$destPrefix = $destRoot.TrimEnd("\\", "/") + [System.IO.Path]::DirectorySeparatorChar',
    '$zip = [System.IO.Compression.ZipFile]::OpenRead($plan.zipPath)',
    'try {',
    '  foreach ($entry in $zip.Entries) {',
    '    $raw = $entry.FullName -replace "\\\\", "/"',
    '    if ([string]::IsNullOrWhiteSpace($raw)) { continue }',
    '    if ($raw.StartsWith("/") -or $raw -match "^[A-Za-z]:") { throw "Unsafe absolute zip entry: $($entry.FullName)" }',
    '    $parts = $raw.Split("/", [System.StringSplitOptions]::RemoveEmptyEntries)',
    '    if ($parts.Count -eq 0) { continue }',
    '    foreach ($seg in $parts) { if ($seg -eq ".." -or $seg -eq ".") { throw "Unsafe relative zip entry: $($entry.FullName)" } }',
    '    if ($parts[0].ToLowerInvariant() -eq "data" -or ($parts[0].ToLowerInvariant() -eq "win-unpacked" -and $parts.Count -gt 1 -and $parts[1].ToLowerInvariant() -eq "data")) {',
    '      throw "Archive contains forbidden data/ entry: $($entry.FullName)"',
    '    }',
    '    $relPath = [string]::Join([System.IO.Path]::DirectorySeparatorChar, $parts)',
    '    $target = [System.IO.Path]::GetFullPath((Join-Path $destRoot $relPath))',
    '    if (-not $target.StartsWith($destPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {',
    '      throw "Zip entry escapes destination: $($entry.FullName)"',
    '    }',
    '    if ($raw.EndsWith("/")) {',
    '      [System.IO.Directory]::CreateDirectory($target) | Out-Null',
    '    } else {',
    '      $parent = [System.IO.Path]::GetDirectoryName($target)',
    '      if ($parent) { [System.IO.Directory]::CreateDirectory($parent) | Out-Null }',
    '      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)',
    '    }',
    '  }',
    '} finally {',
    '  $zip.Dispose()',
    '}',
  ].join('\r\n') + '\r\n';
}

function buildApplyScript() {
  return [
    'param([Parameter(Mandatory=$true)][string]$PlanPath)',
    '$ErrorActionPreference = "Stop"',
    '$plan = Get-Content -LiteralPath $PlanPath -Raw -Encoding UTF8 | ConvertFrom-Json',
    '$logFile = $plan.logFile',
    'function Write-Log([string]$msg) {',
    '  try {',
    '    $dir = Split-Path -Parent $logFile',
    '    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }',
    '    $line = "$(Get-Date -Format "yyyy-MM-dd HH:mm:ss") [apply] $msg"',
    '    Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8',
    '  } catch {}',
    '}',
    'function Move-WithRetry([string]$src, [string]$dst, [int]$tries = 6) {',
    '  for ($i = 1; $i -le $tries; $i++) {',
    '    try { Move-Item -LiteralPath $src -Destination $dst -Force; return }',
    '    catch {',
    '      if ($i -eq $tries) { throw }',
    '      Start-Sleep -Milliseconds (250 * $i)',
    '    }',
    '  }',
    '}',
    'function Get-InstallDirProcesses([string]$dir, [string]$exeName) {',
    '  $targetExe = [System.IO.Path]::GetFullPath((Join-Path $dir $exeName))',
    '  $procName = [System.IO.Path]::GetFileNameWithoutExtension($exeName)',
    '  $matches = @()',
    '  try {',
    '    $procs = Get-Process -Name $procName -ErrorAction SilentlyContinue',
    '    foreach ($p in $procs) {',
    '      try {',
    '        $pPath = $p.Path',
    '        if ($pPath -and ([System.IO.Path]::GetFullPath($pPath) -ieq $targetExe)) { $matches += $p }',
    '      } catch {}',
    '    }',
    '  } catch {}',
    '  return $matches',
    '}',
    '$lockStream = $null',
    'try {',
    '  $lockDir = Split-Path -Parent $plan.lockFile',
    '  if ($lockDir -and -not (Test-Path -LiteralPath $lockDir)) { New-Item -ItemType Directory -Path $lockDir -Force | Out-Null }',
    '  try {',
    '    $lockStream = [System.IO.File]::Open($plan.lockFile, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)',
    '  } catch {',
    '    Write-Log "Another update helper is already running; aborting."',
    '    exit 0',
    '  }',
    '  Write-Log "Starting apply for v$($plan.version) (pid=$($plan.pid), relaunch=$($plan.relaunch))"',
    '  $initialPids = New-Object System.Collections.Generic.HashSet[int]',
    '  if ($plan.pid -gt 0) { [void]$initialPids.Add([int]$plan.pid) }',
    '  foreach ($p in (Get-InstallDirProcesses -dir $plan.installDir -exeName $plan.exeName)) { [void]$initialPids.Add([int]$p.Id) }',
    '  if ($plan.pid -gt 0) {',
    '    $deadline = (Get-Date).AddSeconds(20)',
    '    while ((Get-Date) -lt $deadline) {',
    '      $alive = Get-Process -Id $plan.pid -ErrorAction SilentlyContinue',
    '      if (-not $alive) { break }',
    '      Start-Sleep -Milliseconds 250',
    '    }',
    '    if (Get-Process -Id $plan.pid -ErrorAction SilentlyContinue) {',
    '      Write-Log "Original process $($plan.pid) did not exit within timeout; aborting safely."',
    '      exit 1',
    '    }',
    '  }',
    '  $subDeadline = (Get-Date).AddSeconds(12)',
    '  while ((Get-Date) -lt $subDeadline) {',
    '    $running = Get-InstallDirProcesses -dir $plan.installDir -exeName $plan.exeName',
    '    if ($running.Count -eq 0) { break }',
    '    foreach ($p in $running) {',
    '      if (-not $initialPids.Contains([int]$p.Id)) {',
    '        Write-Log "App was relaunched (pid=$($p.Id)) before replacement began; keeping staged files for later."',
    '        exit 0',
    '      }',
    '    }',
    '    Start-Sleep -Milliseconds 200',
    '  }',
    '  if ((Get-InstallDirProcesses -dir $plan.installDir -exeName $plan.exeName).Count -gt 0) {',
    '    Write-Log "App processes are still running in installDir; keeping staged files for later."',
    '    exit 0',
    '  }',
    '  Start-Sleep -Milliseconds 250',
    '  $installDir = [System.IO.Path]::GetFullPath($plan.installDir)',
    '  $stagedRoot = [System.IO.Path]::GetFullPath($plan.stagedRoot)',
    '  if (-not (Test-Path -LiteralPath (Join-Path $stagedRoot $plan.exeName)) -or -not (Test-Path -LiteralPath (Join-Path $stagedRoot "resources\\app.asar"))) {',
    '    throw "Staged update root is incomplete: $stagedRoot"',
    '  }',
    '  if (Test-Path -LiteralPath (Join-Path $stagedRoot "data")) {',
    '    throw "Staged update root unexpectedly contains data/"',
    '  }',
    '  $rollbackDir = [System.IO.Path]::GetFullPath($plan.rollbackDir)',
    '  if (Test-Path -LiteralPath $rollbackDir) { Remove-Item -LiteralPath $rollbackDir -Recurse -Force }',
    '  New-Item -ItemType Directory -Path $rollbackDir -Force | Out-Null',
    '  $movedOld = New-Object System.Collections.Generic.List[string]',
    '  $placedNew = New-Object System.Collections.Generic.List[string]',
    '  try {',
    '    $existingItems = Get-ChildItem -LiteralPath $installDir -Force',
    '    foreach ($item in $existingItems) {',
    '      if ($item.Name -ieq "data") { continue }',
    '      Move-WithRetry -src $item.FullName -dst (Join-Path $rollbackDir $item.Name)',
    '      $movedOld.Add($item.Name)',
    '    }',
    '    $newItems = Get-ChildItem -LiteralPath $stagedRoot -Force',
    '    foreach ($item in $newItems) {',
    '      if ($item.Name -ieq "data") { continue }',
    '      Move-WithRetry -src $item.FullName -dst (Join-Path $installDir $item.Name)',
    '      $placedNew.Add($item.Name)',
    '    }',
    '    if (-not (Test-Path -LiteralPath (Join-Path $installDir $plan.exeName)) -or -not (Test-Path -LiteralPath (Join-Path $installDir "resources\\app.asar"))) {',
    '      throw "Post-install verification failed"',
    '    }',
    '  } catch {',
    '    Write-Log "Replacement failed ($($_.Exception.Message)); rolling back previous version."',
    '    foreach ($name in $placedNew) {',
    '      $p = Join-Path $installDir $name',
    '      $back = Join-Path $stagedRoot $name',
    '      if (Test-Path -LiteralPath $p) {',
    '        try { Move-WithRetry -src $p -dst $back -tries 3 }',
    '        catch { try { Remove-Item -LiteralPath $p -Recurse -Force } catch {} }',
    '      }',
    '    }',
    '    foreach ($name in $movedOld) {',
    '      $src = Join-Path $rollbackDir $name',
    '      $dst = Join-Path $installDir $name',
    '      if (Test-Path -LiteralPath $src) { try { Move-WithRetry -src $src -dst $dst -tries 4 } catch {} }',
    '    }',
    '    throw',
    '  }',
    '  Write-Log "Installed v$($plan.version) successfully."',
    '  try { if (Test-Path -LiteralPath $rollbackDir) { Remove-Item -LiteralPath $rollbackDir -Recurse -Force } } catch {}',
    '  try { if ($plan.versionDir -and (Test-Path -LiteralPath $plan.versionDir)) { Remove-Item -LiteralPath $plan.versionDir -Recurse -Force } } catch {}',
    '  try { if (Test-Path -LiteralPath $PlanPath) { Remove-Item -LiteralPath $PlanPath -Force } } catch {}',
    '  if ($plan.relaunch) {',
    '    $exeFull = Join-Path $installDir $plan.exeName',
    '    Write-Log "Relaunching $exeFull"',
    '    Start-Process -FilePath $exeFull -WorkingDirectory $installDir',
    '  }',
    '} catch {',
    '  Write-Log "Error: $($_.Exception.Message)"',
    '  exit 1',
    '} finally {',
    '  if ($lockStream) { try { $lockStream.Close(); $lockStream.Dispose() } catch {} }',
    '  try { if (Test-Path -LiteralPath $plan.lockFile) { Remove-Item -LiteralPath $plan.lockFile -Force } } catch {}',
    '}',
  ].join('\r\n') + '\r\n';
}

function defaultExtractZip(zipPath, destDir, workDir) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(workDir, { recursive: true });
    const scriptPath = path.join(workDir, 'extract-update.ps1');
    const planPath = path.join(workDir, `extract-plan-${Date.now()}.json`);
    fs.writeFileSync(scriptPath, buildExtractScript(), 'utf8');
    fs.writeFileSync(planPath, JSON.stringify({ zipPath, destDir }, null, 2), 'utf8');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath, '-PlanPath', planPath],
      { windowsHide: true, timeout: 180000 },
      (error, _stdout, stderr) => {
        try { fs.unlinkSync(planPath); } catch {}
        if (error) {
          const detail = (stderr || error.message || '').trim();
          return reject(new Error(`Failed to extract update: ${detail}`));
        }
        resolve();
      }
    );
  });
}

const HOST_NAME = 'MulaNotes.Update.exe';

function defaultSpawnApplier(scriptPath, planPath, cwd, installDir) {
  // 从保留目录启动，释放安装目录。 / Launch from the preserved directory to unlock the install tree.
  const host = path.join(path.dirname(planPath), HOST_NAME);
  fs.copyFileSync(path.join(installDir, 'resources', HOST_NAME), host);
  const child = spawn(host, [], { detached: true, stdio: 'ignore', windowsHide: true, cwd });
  child.unref();
  return child;
}

class AutoUpdater {
  constructor(options) {
    this.currentVersion = options.currentVersion;
    this.runtimeDir = options.runtimeDir;
    this.installDir = options.installDir;
    this.isPackaged = !!options.isPackaged;
    this.exeName = options.exeName || DEFAULT_EXE_NAME;
    this.repo = options.repo || DEFAULT_REPO;
    this.apiUrl = options.apiUrl || process.env.MARKDOWN_STICKY_UPDATE_URL || `https://api.github.com/repos/${this.repo}/releases/latest`;
    this.allowInsecureUrl = !!options.allowInsecureUrl;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.extractZip = options.extractZip || ((zipPath, destDir) => defaultExtractZip(zipPath, destDir, this.updatesDir));
    this.spawnApplier = options.spawnApplier || defaultSpawnApplier;
    this.checkDelayMs = Number.isFinite(options.checkDelayMs) ? options.checkDelayMs : CHECK_DELAY_MS;
    this.checkIntervalMs = Number.isFinite(options.checkIntervalMs) ? options.checkIntervalMs : CHECK_INTERVAL_MS;
    this.requestTimeoutMs = Number.isFinite(options.requestTimeoutMs) ? options.requestTimeoutMs : REQUEST_TIMEOUT_MS;
    this.downloadTimeoutMs = Number.isFinite(options.downloadTimeoutMs) ? options.downloadTimeoutMs : DOWNLOAD_TIMEOUT_MS;
    this.onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : () => {};

    this.updatesDir = path.join(this.runtimeDir, 'updates');
    this.configPath = path.join(this.runtimeDir, 'updater-config.json');
    this.logPath = path.join(this.updatesDir, 'updater.log');
    this.activeCheck = null;
    this.activeDownload = null;
    this.pendingRelease = null;
    this.stagedInfo = null;
    this.explicitRelaunch = false;
    this.startTimer = null;
    this.pollTimer = null;

    fs.mkdirSync(this.updatesDir, { recursive: true });
    const config = this._readConfig();
    this.state = {
      status: 'idle',
      currentVersion: this.currentVersion,
      latestVersion: null,
      releaseName: null,
      releaseUrl: null,
      releaseNotes: null,
      progress: null,
      error: null,
      autoUpdate: config.autoUpdate,
      manual: false,
      dismissedVersion: null,
      canInstall: this.isPackaged && process.platform === 'win32',
      installOnQuit: false,
    };
    this._restoreExistingStaged();
  }

  _log(message) {
    try {
      fs.mkdirSync(this.updatesDir, { recursive: true });
      fs.appendFileSync(this.logPath, `${new Date().toISOString()} [main] ${message}\n`, 'utf8');
    } catch {}
  }

  _readConfig() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      return { autoUpdate: typeof raw.autoUpdate === 'boolean' ? raw.autoUpdate : true };
    } catch {
      return { autoUpdate: true };
    }
  }

  _writeConfig(config) {
    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      const tmp = this.configPath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ autoUpdate: !!config.autoUpdate }, null, 2), 'utf8');
      fs.renameSync(tmp, this.configPath);
    } catch (error) {
      this._log(`Failed to save config: ${error.message}`);
    }
  }

  _setState(patch) {
    this.state = { ...this.state, ...patch };
    try { this.onStateChange(this.getState()); } catch {}
    return this.getState();
  }

  getState() {
    return { ...this.state };
  }

  _versionDir(version) {
    return path.join(this.updatesDir, `v-${version}`);
  }

  _readReadyMarker(version) {
    try {
      const vDir = this._versionDir(version);
      const markerPath = path.join(vDir, 'ready.json');
      if (!fs.existsSync(markerPath)) return null;
      const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      if (marker.version !== version || !ALLOWED_SHA256.test(marker.sha256 || '')) return null;
      const stagedDir = path.join(vDir, 'staged');
      const appRoot = resolveStagedAppRoot(stagedDir, this.exeName);
      return { ...marker, versionDir: vDir, stagedDir, appRoot };
    } catch {
      return null;
    }
  }

  _restoreExistingStaged() {
    if (!fs.existsSync(this.updatesDir)) return;
    let best = null;
    for (const entry of fs.readdirSync(this.updatesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('v-')) continue;
      const version = entry.name.slice(2);
      const parsed = parseVersion(version);
      if (!parsed) continue;
      if (compareVersions(parsed, this.currentVersion) <= 0) {
        try { fs.rmSync(path.join(this.updatesDir, entry.name), { recursive: true, force: true }); } catch {}
        continue;
      }
      const ready = this._readReadyMarker(version);
      if (ready && (!best || compareVersions(ready.version, best.version) > 0)) {
        best = ready;
      }
    }
    if (best) {
      this.stagedInfo = best;
      this.state = {
        ...this.state,
        status: 'ready',
        latestVersion: best.version,
        releaseName: best.releaseName || `v${best.version}`,
        releaseUrl: best.releaseUrl || null,
        releaseNotes: best.releaseNotes || null,
        progress: 100,
        error: null,
        installOnQuit: this.state.autoUpdate && this.state.canInstall,
      };
    }
  }

  _cleanupOtherVersions(keepVersion) {
    if (!fs.existsSync(this.updatesDir)) return;
    for (const entry of fs.readdirSync(this.updatesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('v-') && entry.name !== `v-${keepVersion}`) {
        try { fs.rmSync(path.join(this.updatesDir, entry.name), { recursive: true, force: true }); } catch {}
      }
    }
  }

  start() {
    this.stop();
    if (!this.state.autoUpdate || !this.state.canInstall) return;
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      this.check({ manual: false }).catch(() => {});
    }, this.checkDelayMs);
    this.startTimer.unref?.();
    this.pollTimer = setInterval(() => {
      if (this.state.autoUpdate) this.check({ manual: false }).catch(() => {});
    }, this.checkIntervalMs);
    this.pollTimer.unref?.();
  }

  stop() {
    if (this.startTimer) { clearTimeout(this.startTimer); this.startTimer = null; }
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
  }

  setAutoUpdate(enabled) {
    const value = !!enabled;
    this._writeConfig({ autoUpdate: value });
    const patch = {
      autoUpdate: value,
      installOnQuit: value && this.state.status === 'ready' && this.state.canInstall && this.state.dismissedVersion !== this.state.latestVersion,
    };
    this._setState(patch);
    if (value) this.start(); else this.stop();
    return this.getState();
  }

  dismiss() {
    if (!this.state.latestVersion) return this.getState();
    this.explicitRelaunch = false;
    return this._setState({
      dismissedVersion: this.state.latestVersion,
      installOnQuit: false,
    });
  }

  async _fetchWithTimeout(url, timeoutMs, headers = {}) {
    if (typeof this.fetchImpl !== 'function') throw new Error('Fetch API is unavailable');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        headers: {
          'User-Agent': `MulaNotes/${this.currentVersion}`,
          ...headers,
        },
        redirect: 'follow',
        signal: controller.signal,
      });
      if (!response.ok) {
        const statusText = response.status === 403 || response.status === 429
          ? `GitHub rate limit (${response.status})`
          : `HTTP ${response.status}`;
        throw new Error(statusText);
      }
      return response;
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error('Update request timed out');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async _resolveExpectedSha256(asset) {
    if (asset.sumsUrl) {
      try {
        const res = await this._fetchWithTimeout(asset.sumsUrl, this.requestTimeoutMs, { Accept: 'text/plain' });
        const text = await res.text();
        const sums = parseSha256Sums(text);
        const fromSums = sums.get(asset.assetName);
        if (fromSums && ALLOWED_SHA256.test(fromSums)) return fromSums;
      } catch (error) {
        this._log(`Could not fetch SHA256SUMS.txt: ${error.message}`);
      }
    }
    if (asset.assetDigest && ALLOWED_SHA256.test(asset.assetDigest)) return asset.assetDigest;
    throw new Error('Release is missing a SHA-256 checksum');
  }

  async check({ manual = false } = {}) {
    if (this.activeCheck) return this.activeCheck;
    if (this.activeDownload) return this.getState();
    this.activeCheck = this._performCheck({ manual }).finally(() => { this.activeCheck = null; });
    return this.activeCheck;
  }

  async _performCheck({ manual }) {
    const prev = this.getState();
    this._setState({ status: 'checking', manual, error: null });
    try {
      const res = await this._fetchWithTimeout(this.apiUrl, this.requestTimeoutMs, {
        Accept: 'application/vnd.github+json',
      });
      const release = await res.json();
      const candidate = selectReleaseAsset(release, { allowInsecureUrl: this.allowInsecureUrl });
      if (!candidate) {
        return this._setState({
          status: 'up-to-date',
          latestVersion: this.currentVersion,
          progress: null,
          error: null,
          manual,
        });
      }
      if (compareVersions(candidate.version, this.currentVersion) <= 0) {
        return this._setState({
          status: 'up-to-date',
          latestVersion: candidate.version,
          releaseName: candidate.releaseName,
          releaseUrl: candidate.releaseUrl,
          releaseNotes: candidate.releaseNotes,
          progress: null,
          error: null,
          manual,
        });
      }

      const expectedSha256 = await this._resolveExpectedSha256(candidate);
      this.pendingRelease = { ...candidate, expectedSha256 };

      const existing = this._readReadyMarker(candidate.version);
      if (existing && existing.sha256 === expectedSha256) {
        this.stagedInfo = existing;
        return this._setState({
          status: 'ready',
          latestVersion: candidate.version,
          releaseName: candidate.releaseName,
          releaseUrl: candidate.releaseUrl,
          releaseNotes: candidate.releaseNotes,
          progress: 100,
          error: null,
          manual,
          dismissedVersion: manual ? null : prev.dismissedVersion,
          installOnQuit: this.state.autoUpdate && this.state.canInstall && (manual || prev.dismissedVersion !== candidate.version),
        });
      }

      this._setState({
        status: 'available',
        latestVersion: candidate.version,
        releaseName: candidate.releaseName,
        releaseUrl: candidate.releaseUrl,
        releaseNotes: candidate.releaseNotes,
        progress: null,
        error: null,
        manual,
        dismissedVersion: manual ? null : prev.dismissedVersion,
        installOnQuit: false,
      });

      if (this.state.canInstall && (this.state.autoUpdate || manual)) {
        return await this.download({ manual });
      }
      return this.getState();
    } catch (error) {
      const message = error?.message || String(error);
      this._log(`Check failed: ${message}`);
      if (!manual && prev.status === 'ready') {
        return this._setState({ status: 'ready', manual: false, error: null });
      }
      return this._setState({
        status: manual ? 'error' : 'idle',
        error: manual ? message : null,
        manual,
      });
    }
  }

  async download({ manual = true } = {}) {
    if (this.activeDownload) return this.activeDownload;
    if (!this.pendingRelease) throw new Error('No update is available to download');
    if (!this.state.canInstall) {
      throw new Error('Automatic installation is only available in the packaged Windows app');
    }
    this.activeDownload = this._performDownload(this.pendingRelease, { manual }).finally(() => {
      this.activeDownload = null;
    });
    return this.activeDownload;
  }

  async _performDownload(release, { manual }) {
    const vDir = this._versionDir(release.version);
    const partPath = path.join(vDir, 'package.zip.part');
    const zipPath = path.join(vDir, 'package.zip');
    const stagedTmp = path.join(vDir, `staged.tmp-${Date.now()}`);
    const stagedDir = path.join(vDir, 'staged');
    fs.mkdirSync(vDir, { recursive: true });
    this._setState({ status: 'downloading', progress: 0, error: null, manual });

    try {
      const res = await this._fetchWithTimeout(release.downloadUrl, this.downloadTimeoutMs);
      const total = Number(res.headers.get('content-length')) || release.assetSize || 0;
      if (total > MAX_ZIP_BYTES) throw new Error('Update archive exceeds size limit');
      if (!res.body) throw new Error('Empty response body while downloading update');

      const hash = createHash('sha256');
      let received = 0, lastProgress = 0, lastEmit = 0;
      const writer = fs.createWriteStream(partPath);
      const nodeStream = typeof res.body.getReader === 'function' ? Readable.fromWeb(res.body) : res.body;

      nodeStream.on('data', chunk => {
        received += chunk.length;
        if (received > MAX_ZIP_BYTES) {
          nodeStream.destroy(new Error('Update archive exceeds size limit'));
          return;
        }
        hash.update(chunk);
        if (total > 0) {
          const pct = Math.min(99, Math.floor((received / total) * 100));
          const now = Date.now();
          if (pct >= lastProgress + 2 || now - lastEmit >= 200) {
            lastProgress = pct; lastEmit = now;
            this._setState({ progress: pct });
          }
        }
      });

      await pipeline(nodeStream, writer);
      const actualSha256 = hash.digest('hex').toLowerCase();
      if (actualSha256 !== release.expectedSha256) {
        throw new Error(`Checksum mismatch (expected ${release.expectedSha256.slice(0, 12)}, got ${actualSha256.slice(0, 12)})`);
      }

      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
      fs.renameSync(partPath, zipPath);

      this._setState({ progress: 99 });
      await this.extractZip(zipPath, stagedTmp);
      resolveStagedAppRoot(stagedTmp, this.exeName);

      if (fs.existsSync(stagedDir)) fs.rmSync(stagedDir, { recursive: true, force: true });
      await renameDirectoryWithRetry(stagedTmp, stagedDir);
      const appRoot = resolveStagedAppRoot(stagedDir, this.exeName);

      const marker = {
        version: release.version,
        sha256: actualSha256,
        releaseName: release.releaseName,
        releaseUrl: release.releaseUrl,
        releaseNotes: release.releaseNotes,
        preparedAt: new Date().toISOString(),
      };
      const markerPath = path.join(vDir, 'ready.json');
      fs.writeFileSync(markerPath + '.tmp', JSON.stringify(marker, null, 2), 'utf8');
      fs.renameSync(markerPath + '.tmp', markerPath);

      try { fs.unlinkSync(zipPath); } catch {}
      this._cleanupOtherVersions(release.version);

      this.stagedInfo = { ...marker, versionDir: vDir, stagedDir, appRoot };
      this._log(`Prepared v${release.version} (sha256=${actualSha256.slice(0, 12)})`);

      return this._setState({
        status: 'ready',
        progress: 100,
        error: null,
        manual,
        dismissedVersion: manual ? null : this.state.dismissedVersion,
        installOnQuit: this.state.autoUpdate && this.state.canInstall && (manual || this.state.dismissedVersion !== release.version),
      });
    } catch (error) {
      const message = error?.message || String(error);
      this._log(`Download/stage failed for v${release.version}: ${message}`);
      try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
      try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch {}
      try { if (fs.existsSync(stagedTmp)) fs.rmSync(stagedTmp, { recursive: true, force: true }); } catch {}
      return this._setState({
        status: manual ? 'error' : 'available',
        progress: null,
        error: manual ? message : null,
        manual,
        installOnQuit: false,
      });
    }
  }

  verifyUpdateHost() {
    if (this.spawnApplier === defaultSpawnApplier &&
        !fs.existsSync(path.join(this.installDir, 'resources', HOST_NAME))) {
      throw new Error('缺少更新助手，请重新安装 / Update helper missing. Please reinstall MulaNotes.');
    }
  }

  requestRestartToUpdate() {
    if (this.state.status !== 'ready' || !this.stagedInfo || !this.state.canInstall) {
      throw new Error('No downloaded update is ready to install');
    }
    this.explicitRelaunch = true;
    this._setState({ dismissedVersion: null, installOnQuit: true });
    return true;
  }

  cancelPendingRelaunch() {
    this.explicitRelaunch = false;
  }

  shouldApplyOnQuit() {
    if (!this.state.canInstall || this.state.status !== 'ready' || !this.stagedInfo) return false;
    if (this.explicitRelaunch) return true;
    return !!(this.state.autoUpdate && this.state.installOnQuit && this.state.dismissedVersion !== this.state.latestVersion);
  }

  launchApplierIfScheduled(pid = process.pid) {
    if (!this.shouldApplyOnQuit()) return false;
    try {
      const appRoot = resolveStagedAppRoot(this.stagedInfo.stagedDir, this.exeName);
      const scriptPath = path.join(this.updatesDir, 'apply-update.ps1');
      const planPath = path.join(this.updatesDir, 'apply-plan.json');
      const rollbackDir = path.join(this.updatesDir, `rollback-${Date.now()}`);
      const lockFile = path.join(this.updatesDir, 'applying.lock');
      const plan = {
        pid,
        version: this.stagedInfo.version,
        installDir: this.installDir,
        stagedRoot: appRoot,
        versionDir: this.stagedInfo.versionDir,
        rollbackDir,
        lockFile,
        logFile: this.logPath,
        exeName: this.exeName,
        relaunch: !!this.explicitRelaunch,
      };
      fs.writeFileSync(scriptPath, buildApplyScript(), 'utf8');
      fs.writeFileSync(planPath, JSON.stringify(plan, null, 2), 'utf8');
      const cwd = path.dirname(this.installDir);
      const child = this.spawnApplier(scriptPath, planPath, cwd, this.installDir);
      child?.once?.('error', error => this._log('更新助手启动失败 / Update helper failed: ' + error.message));
      if (child && !child.pid) throw new Error('无法创建更新进程 / Could not create update process');
      this._log(`已请求更新 / Requested update helper for v${this.stagedInfo.version} (relaunch=${plan.relaunch})`);
      this.explicitRelaunch = false;
      this.state.installOnQuit = false;
      return true;
    } catch (error) {
      this._log(`Failed to launch update helper: ${error.message}`);
      return false;
    }
  }
}

module.exports = {
  AutoUpdater,
  DEFAULT_REPO,
  DEFAULT_EXE_NAME,
  parseVersion,
  compareVersions,
  parseSha256Sums,
  selectReleaseAsset,
  validateZipEntryPath,
  resolveStagedAppRoot,
  renameDirectoryWithRetry,
  buildExtractScript,
  buildApplyScript,
};
