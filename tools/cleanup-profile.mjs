// Detached fallback when Chrome's GPU process releases its profile after the caller exits.
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, resolve} from 'node:path';

const dir = resolve(process.argv[2] ?? '');
const name = basename(dir);
if (dirname(dir).toLowerCase() !== resolve(tmpdir()).toLowerCase() ||
    !/^(smoke|probe|bird|portrait|clip)-\d+-[a-zA-Z0-9]{6}$/.test(name)) process.exit(1);
for (let i = 0; i < 60; i++) {
  try { rmSync(dir, {recursive: true, force: true}); process.exit(0); }
  catch { await new Promise(r => setTimeout(r, 1000)); }
}
process.exit(1);
