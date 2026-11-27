/**
 * Runs every `examples/<name>/main.ts` with Node (type stripping, so Node 24+) against the built
 * packages, and fails if any example exits non-zero or takes too long. Run after `npm run build`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const EXAMPLES = join(ROOT, 'examples');
const TIMEOUT_MS = 30_000;

const examples = readdirSync(EXAMPLES, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => join('examples', entry.name, 'main.ts'))
    .filter(file => existsSync(join(ROOT, file)));

if (examples.length === 0) {
    console.error('run-examples: no examples/<name>/main.ts found');
    process.exit(1);
}

const failed: string[] = [];
for (const file of examples) {
    const result = spawnSync(process.execPath, [file], { cwd: ROOT, encoding: 'utf8', timeout: TIMEOUT_MS });
    const ok = result.status === 0;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${file}`);
    if (!ok) {
        failed.push(file);
        console.log(result.stdout, result.stderr, result.error ?? '');
    }
}

if (failed.length > 0) {
    console.error(`run-examples: ${failed.length} of ${examples.length} failed`);
    process.exit(1);
}
console.log(`run-examples: ${examples.length} example(s) passed`);
