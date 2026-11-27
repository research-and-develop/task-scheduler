/**
 * What happens when a task is due while it's still busy (`overlap`), and how `maxConcurrent` caps the
 * runs in progress across all tasks.
 *
 * The actions wait on a gate that the example opens, so "slow" doesn't depend on timing.
 *
 *   npm run build && node examples/core-overlap-and-concurrency/main.ts
 */
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { createScheduler, silentLogger, type SkipReason } from '@research-and-develop/task-scheduler';

function gate() {
    let open!: () => void;
    const opened = new Promise<void>(resolve => (open = resolve));
    return { opened, open };
}

/** An action that waits for `until` to open, counting how many of its runs are in progress at once. */
function slowAction(until: Promise<void>) {
    const stats = { running: 0, peak: 0, runs: 0 };
    const action = async () => {
        stats.running++;
        stats.peak = Math.max(stats.peak, stats.running);
        await until;
        stats.running--;
        stats.runs++;
    };
    return { action, stats };
}

const MANUAL = { cron: '@yearly' };

// --- overlap: 'skip' | 'queue' | 'allow' -------------------------------------------------------
const first = gate();
const skip = slowAction(first.opened);
const queue = slowAction(first.opened);
const allow = slowAction(first.opened);
const skipped: SkipReason[] = [];

const scheduler = createScheduler({ logger: silentLogger })
    .add({ name: 'skip', schedule: MANUAL, action: skip.action }) // 'skip' is the default
    .add({ name: 'queue', schedule: MANUAL, overlap: 'queue', action: queue.action })
    .add({ name: 'allow', schedule: MANUAL, overlap: 'allow', action: allow.action });
scheduler.on('run:skipped', event => skipped.push(event.reason));
await scheduler.start();

const triggered = ['skip', 'queue', 'allow'].map(name => [1, 2, 3].map(() => scheduler.trigger(name)));
// At most 100 runs wait in a queue. 'queue' has one running and two waiting, so 98 more fill
// the queue and the 99th is skipped as queue-full.
const overflow = Array.from({ length: 99 }, () => scheduler.trigger('queue'));
await tick();
console.log(scheduler.list().map(task => `${task.name}: ${task.status}`).join(', '));
assert.equal(scheduler.get('queue')?.status, 'running');

first.open();
const [skipResults] = await Promise.all(triggered.map(runs => Promise.all(runs)));
await Promise.all(overflow);
await scheduler.stop();

// skip: the busy task dropped the two extra triggers; trigger() resolved with null for them.
assert.deepEqual(skipResults!.map(record => record?.outcome ?? null), ['success', null, null]);
// queue: one at a time, every trigger ran except the one that found the queue full.
assert.equal(queue.stats.peak, 1);
assert.equal(queue.stats.runs, 1 + 100);
// allow: all three ran side by side.
assert.equal(allow.stats.peak, 3);
assert.deepEqual(skipped.sort(), ['overlap', 'overlap', 'queue-full']);
console.log(`skip ran ${skip.stats.runs}x, queue ran ${queue.stats.runs}x one at a time, allow peaked at ${allow.stats.peak}`);

// --- maxConcurrent: a cap across all tasks ------------------------------------------------------
const second = gate();
const reports = ['sales', 'stock', 'payroll', 'audit'].map(name => ({ name, ...slowAction(second.opened) }));
const capped = createScheduler({ logger: silentLogger, maxConcurrent: 2 });
for (const report of reports) capped.add({ name: report.name, schedule: MANUAL, action: report.action });
await capped.start();

const results = Promise.all(reports.map(report => capped.trigger(report.name)));
await tick();
// Runs over the cap wait their turn, first in first out, with status 'queued'. They aren't skipped.
const statuses = capped.list().map(task => task.status);
console.log('with maxConcurrent: 2 ->', statuses.join(', '));
assert.deepEqual(statuses, ['running', 'running', 'queued', 'queued']);

second.open();
assert.ok((await results).every(record => record?.outcome === 'success'));
await capped.stop();
