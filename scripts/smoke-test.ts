/**
 * Installs the packed core package into a throwaway project and uses it the way consumers do:
 * ESM import, CommonJS require, a short real-clock run, and a strict TypeScript type-check
 * with `skipLibCheck: false`. Run after `npm run build`:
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

    'cjs.cjs': `
const assert = require('node:assert/strict');
const core = require('@research-and-develop/task-scheduler');
const testing = require('@research-and-develop/task-scheduler/testing');
assert.equal(typeof core.createScheduler, 'function');
assert.equal(typeof testing.seededRandom, 'function');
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
    npm(['pack', '-w', 'packages/core', '--pack-destination', work], root);
    const tarball = readdirSync(work).find(name => name.endsWith('.tgz'));
    if (tarball === undefined) throw new Error('npm pack produced no tarball');

    const consumer = join(work, 'consumer');
    mkdirSync(consumer);
    for (const [name, content] of Object.entries(files)) {
        writeFileSync(join(consumer, name), content);
    }
    npm(['install', join(work, tarball), '--no-audit', '--no-fund'], consumer);

    process.stdout.write(run(process.execPath, ['esm.mjs'], consumer));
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
