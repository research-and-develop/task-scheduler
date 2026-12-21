/**
 * Installs the packed packages (core and store-sqlite, together) into a throwaway project and uses them the
 * way consumers do: ESM import, CommonJS require, a short real-clock run, a restart across two processes on a
 * FileStore and a SqliteStore, and a strict TypeScript type-check with `skipLibCheck: false`.
 * Run after `npm run build`:
 *   node scripts/smoke-test.ts
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'task-scheduler-smoke-'));
const run = (command: string, args: string[], cwd: string) =>
    execFileSync(command, args, { cwd, stdio: 'pipe', encoding: 'utf8' });

// Run npm through Node directly: npm.cmd on Windows would need a shell, which breaks on paths with spaces.
// `npm run smoke` sets npm_execpath to npm's CLI script.
const npmCli = process.env.npm_execpath;
if (npmCli === undefined) {
    throw new Error('run this through npm: `npm run smoke`');
}
const npm = (args: string[], cwd: string) => run(process.execPath, [npmCli, ...args], cwd);

const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'smoke-consumer', private: true, type: 'module' }),

    'esm.mjs': `
import { createScheduler, nextRun, silentLogger } from '@research-and-develop/task-scheduler';
import { createFakeClock } from '@research-and-develop/task-scheduler/testing';
import assert from 'node:assert/strict';

assert.ok(nextRun({ every: '1s' }) instanceof Date);
assert.equal(typeof createFakeClock, 'function');

const seen = [];
const scheduler = createScheduler({ logger: silentLogger })
    .add({ name: 'tick', schedule: { every: 50 }, action: () => seen.push('tick') && 'payload' })
    .add({ name: 'after-tick', after: 'tick', action: ctx => seen.push('after:' + ctx.input) });
scheduler.on('run:finished', run => assert.equal(run.outcome, 'success'));
await scheduler.start();
await new Promise(resolve => setTimeout(resolve, 230));
await scheduler.stop();
assert.ok(seen.filter(s => s === 'tick').length >= 2, 'tick ran repeatedly: ' + seen);
assert.ok(seen.includes('after:payload'), 'dependent task got the parent result: ' + seen);
assert.equal(scheduler.state, 'stopped');
console.log('esm ok', seen.length, 'runs');
`,

    // Run twice, as two processes: "first" runs and saves, "second" must find what the first saved.
    'persist.mjs': `
import { createScheduler, FileStore, silentLogger } from '@research-and-develop/task-scheduler';
import { SqliteStore } from '@research-and-develop/task-scheduler-store-sqlite';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

const phase = process.argv[2];
const stores = { file: new FileStore({ dir: 'data/files' }), sqlite: new SqliteStore({ path: 'data/scheduler.db' }) };
const counts = phase === 'first' ? {} : JSON.parse(readFileSync('data/counts.json', 'utf8'));
for (const [kind, store] of Object.entries(stores)) {
    const scheduler = createScheduler({ store, logger: silentLogger })
        .add({ name: 'tick', schedule: { every: 50 }, action: () => 'ok' });
    await scheduler.start();
    if (phase === 'first') {
        await new Promise(resolve => setTimeout(resolve, 230));
    } else {
        const restored = scheduler.get('tick')?.runCount;
        assert.equal(restored, counts[kind], kind + ': runCount restored from the first process');
        const { runs } = await scheduler.history({ task: 'tick' });
        assert.equal(runs.length, counts[kind], kind + ': history from the first process');
    }
    await scheduler.stop();
    counts[kind] = scheduler.get('tick')?.runCount;
    assert.ok(counts[kind] >= 2, kind + ': tick ran repeatedly');
}
stores.sqlite.close();
writeFileSync('data/counts.json', JSON.stringify(counts));
console.log('persist ' + phase + ' ok', JSON.stringify(counts));
`,

    'cjs.cjs': `
const assert = require('node:assert/strict');
const core = require('@research-and-develop/task-scheduler');
const testing = require('@research-and-develop/task-scheduler/testing');
const sqlite = require('@research-and-develop/task-scheduler-store-sqlite');
assert.equal(typeof core.createScheduler, 'function');
assert.equal(typeof core.FileStore, 'function');
assert.equal(typeof testing.seededRandom, 'function');
assert.equal(typeof testing.storeContract, 'function');
assert.equal(typeof sqlite.SqliteStore, 'function');
console.log('cjs ok');
`,

    'consumer.ts': `
import { createScheduler, defineTask, type RunRecord, type TaskDefinition } from '@research-and-develop/task-scheduler';
import { createFakeClock } from '@research-and-develop/task-scheduler/testing';
const task: TaskDefinition<{ limit: number }> = {
    name: 'a', schedule: { every: '1s' }, args: { limit: 1 }, action: ctx => ctx.args.limit
};
const scheduler = createScheduler({ clock: createFakeClock() }).add(task);
scheduler.on('run:finished', (run: RunRecord) => run.outcome);

// Typed tasks through the published .d.ts: the ref's phantom types must survive packing.
const load = defineTask({ name: 'load', schedule: { every: '5m' }, action: async () => ({ usd: 1.1 }) });
const save = defineTask({ name: 'save', after: load, action: ctx => ctx.input?.usd.toFixed(2) });
scheduler.add(load).add(save);
void scheduler.trigger(save, { input: { usd: 2 } });
// @ts-expect-error: save's input is { usd: number }
void scheduler.trigger(save, { input: 'not rates' });

// State stores from both packages, and the store contract for a store of your own.
import { FileStore, type Store } from '@research-and-develop/task-scheduler';
import { SqliteStore } from '@research-and-develop/task-scheduler-store-sqlite';
import { storeContract } from '@research-and-develop/task-scheduler/testing';
const stores: Store[] = [new FileStore({ dir: 'data', flush: false }), new SqliteStore({ path: 'data.db' })];
createScheduler({ store: stores[0] });
storeContract({ describe: (_name, body) => body(), it: () => {} }, () => new SqliteStore({ path: ':memory:' }));
`,

    'tsconfig.json': JSON.stringify({
        compilerOptions: {
            strict: true,
            module: 'nodenext',
            moduleResolution: 'nodenext',
            target: 'es2022',
            noEmit: true,
            skipLibCheck: false,
            types: ['node'],
            typeRoots: [join(root, 'node_modules', '@types')]
        },
        files: ['consumer.ts']
    })
};

try {
    npm(['pack', '-w', 'packages/core', '-w', 'packages/store-sqlite', '--pack-destination', work], root);
    const tarballs = readdirSync(work).filter(name => name.endsWith('.tgz'));
    if (tarballs.length !== 2) throw new Error(`npm pack produced ${tarballs.length} tarball(s), expected 2`);

    const consumer = join(work, 'consumer');
    mkdirSync(consumer);
    for (const [name, content] of Object.entries(files)) {
        writeFileSync(join(consumer, name), content);
    }
    // Installed together, so store-sqlite's peer dependency is met by this core.
    npm(['install', ...tarballs.map(name => join(work, name)), '--no-audit', '--no-fund'], consumer);

    process.stdout.write(run(process.execPath, ['esm.mjs'], consumer));
    process.stdout.write(run(process.execPath, ['persist.mjs', 'first'], consumer));
    process.stdout.write(run(process.execPath, ['persist.mjs', 'second'], consumer));
    process.stdout.write(run(process.execPath, ['cjs.cjs'], consumer));
    run(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', '.'], consumer);
    console.log('typescript consumer ok');
    console.log('smoke test passed');
} catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message: string };
    console.error(`smoke test failed: ${failure.message}\n${failure.stdout ?? ''}${failure.stderr ?? ''}`);
    process.exitCode = 1;
} finally {
    rmSync(work, { recursive: true, force: true });
}
