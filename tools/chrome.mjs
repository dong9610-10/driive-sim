// Where headless Chrome lives on this machine, and the flags that differ by OS.
//
// The tools were written on macOS with the Chrome path, the Metal ANGLE backend and /tmp all
// hard-coded. This resolves each per platform so smoke/probe/birdseye/portrait/clip run on
// Windows and Linux too. Set CHROME=<path> to override the browser (any Chromium works, Edge included).
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {spawn, spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const CANDIDATES = {
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ],
  win32: [
    join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
    join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
    join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
    join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
  ],
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
};

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const found = (CANDIDATES[process.platform] || CANDIDATES.linux).find(p => p && existsSync(p));
  if (!found) {
    console.error(`No Chrome found for ${process.platform}. Set CHROME=<path to chrome executable>.`);
    process.exit(1);
  }
  return found;
}

export const CHROME = findChrome();

// GPU backend for WebGL in headless mode: Metal on macOS, Direct3D 11 on Windows, the default elsewhere.
export const ANGLE = {darwin: '--use-angle=metal', win32: '--use-angle=d3d11'}[process.platform] || '--use-angle=default';

// A throwaway Chrome profile directory in the OS temp folder (not /tmp, which Windows lacks).
const profiles = new Set();
export const profileDir = (name) => {
  const dir = mkdtempSync(join(tmpdir(), name + '-'));
  profiles.add(dir);
  return dir;
};

// Default output path in the OS temp folder.
export const tmpPath = (name) => join(tmpdir(), name);

// Kill a child and everything under it. On Windows a shell-spawned child (npx vite …) is a cmd.exe
// whose own kill() leaves the real process running, so take the whole tree down with taskkill.
const reaped = new WeakSet();
export function killTree(child) {
  if (!child) return;
  if (!reaped.has(child) && child.pid && child.exitCode === null && child.signalCode === null) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {stdio: 'ignore'});
    } else {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }
  }
  reaped.add(child);
  const arg = child.spawnargs?.find(value => value.startsWith('--user-data-dir='));
  const dir = arg?.slice('--user-data-dir='.length);
  if (profiles.has(dir)) {
    // One bounded cleanup attempt per profile, even when both reap() and the exit hook run.
    profiles.delete(dir);
    try {
      rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
    } catch (e) {
      // Windows can report Chrome as exited while its GPU process is still releasing files.
      // Do not hold the caller at Ctrl-C: retry this exact, freshly-created directory in a helper.
      try {
        const helper = spawn(process.execPath, [fileURLToPath(new URL('./cleanup-profile.mjs', import.meta.url)), dir],
          {detached: true, windowsHide: true, stdio: 'ignore'});
        helper.on('error', () => {});
        helper.unref();
        console.warn(`Chrome profile still locked; cleanup deferred: ${dir}`);
      } catch {
        console.error(`Could not remove temporary Chrome profile ${dir}: ${e.message}`);
      }
    }
  }
}
