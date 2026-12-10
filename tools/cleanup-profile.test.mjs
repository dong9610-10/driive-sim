import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, writeFileSync, rmSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {profileDir} from './chrome.mjs';

test('deferred cleanup removes a profile after a Windows file lock is released', {skip: process.platform !== 'win32'}, async () => {
  const dir = profileDir('probe-9999'), file = join(dir, 'locked');
  writeFileSync(file, 'test');
  const lock = spawn('powershell.exe', ['-NoProfile', '-Command',
    '$f=[IO.File]::Open($env:TEST_PROFILE_LOCK_FILE,"Open","ReadWrite","None"); Write-Output "ready"; [Console]::In.ReadLine() | Out-Null; $f.Close()'],
  {windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'], env: {...process.env, TEST_PROFILE_LOCK_FILE: file}});
  try {
    await new Promise((resolve, reject) => { lock.stdout.once('data', resolve); lock.once('error', reject); lock.once('exit', c => reject(new Error(`lock process exited ${c}`))); });
    const helper = spawn(process.execPath, ['tools/cleanup-profile.mjs', dir], {windowsHide: true});
    await new Promise(resolve => setTimeout(resolve, 1200));
    assert.ok(existsSync(dir));
    lock.stdin.end('\n');
    const status = await new Promise((resolve, reject) => { helper.once('exit', resolve); helper.once('error', reject); });
    assert.equal(status, 0);
    assert.equal(existsSync(dir), false);
  } finally {
    lock.stdin.end('\n');
    rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
});

test('cleanup fallback started from an exit hook continues after its owner exits', async () => {
  const script = `
    import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
    import {profileDir, killTree} from './tools/chrome.mjs';
    const dir=profileDir('probe-9999'); console.log(dir);
    fs.rmSync=()=>{throw new Error('simulated lock')}; syncBuiltinESMExports();
    process.on('exit',()=>killTree({spawnargs:['chrome','--user-data-dir='+dir]}));
  `;
  const owner = spawn(process.execPath, ['--input-type=module', '-e', script], {windowsHide: true});
  let output = '';
  owner.stdout.on('data', data => { output += data; });
  const status = await new Promise((resolve, reject) => { owner.once('exit', resolve); owner.once('error', reject); });
  assert.equal(status, 0);
  const dir = output.trim();
  assert.ok(dir);
  for (let i = 0; i < 30 && existsSync(dir); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(existsSync(dir), false);
});
