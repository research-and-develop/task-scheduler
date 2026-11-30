/**
 * How runs fail, time out, get retried and get cancelled.
 *
 * - A run fails when its action throws or returns an Error. `TaskFailure` sets the exit code.
 * - `timeout` fails it as `timeout` and aborts `ctx.signal`.
 * - `retry` tries again with backoff. Every attempt is its own record in the history.
 * - `cancel(runId)` aborts one run; a cancelled run is never retried.
 *
 *   npm run build && node examples/core-retries-and-timeouts/main.ts
 */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createScheduler, ErrorCode, silentLogger, TaskFailure } from '@research-and-develop/task-scheduler';

const MANUAL = { cron: '@yearly' };
let flakyCalls = 0;

const scheduler = createScheduler({ logger: silentLogger })
    .add({
        // Fails three times, then works. Waits 50ms, 100ms, then 150ms (200ms capped by maxDelay),
        // each shortened by up to half at random (jitter) so many tasks don't retry in lockstep.
        name: 'flaky',
        schedule: MANUAL,
        retry: { attempts: 4, delay: '50ms', backoff: 'exponential', maxDelay: '150ms', jitter: true },
        action: ctx => {
            flakyCalls++;
            if (ctx.run.attempt < 4) throw new Error(`upstream 503 on attempt ${ctx.run.attempt}`);
            return 'ok';
        }
    })
    .add({
        name: 'disk-check',
        schedule: MANUAL,
        action: () => {
            throw new TaskFailure('disk is 97% full', { exitCode: 3 });
        }
    })
    .add({
        // Returning an Error fails the run too, without throwing.
        name: 'validate',
        schedule: MANUAL,
        action: () => new Error('3 rows have no id')
    })
    .add({
        // Pass ctx.signal to anything that can be aborted; here a 10s sleep stops at the 100ms timeout.
        name: 'slow-export',
        schedule: MANUAL,
        timeout: '100ms',
        retry: { attempts: 2, delay: '10ms', backoff: 'fixed' },
        action: async ctx => {
            await sleep(10_000, undefined, { signal: ctx.signal });
        }
    })
    .add({
        name: 'long-report',
        schedule: MANUAL,
        retry: { attempts: 5 },
        action: async ctx => {
            await sleep(10_000, undefined, { signal: ctx.signal });
        }
    });

scheduler.on('run:retrying', event => console.log(`${event.task}: attempt ${event.attempt} at ${event.at.toISOString()}`));
scheduler.on('run:started', run => {
    if (run.task === 'long-report') scheduler.cancel(run.id);
});

await scheduler.start();
const [flaky, disk, validate, slow, cancelled] = await Promise.all(
    ['flaky', 'disk-check', 'validate', 'slow-export', 'long-report'].map(name => scheduler.trigger(name))
);

// trigger() resolves with the final attempt once retries are over. It never rejects for a failed run.
assert.equal(flaky?.outcome, 'success');
assert.equal(flaky?.attempt, 4);
assert.equal(flakyCalls, 4);

assert.equal(disk?.outcome, 'failure');
assert.equal(disk?.exitCode, 3);
assert.equal(disk?.error?.name, 'TaskFailure');

assert.equal(validate?.outcome, 'failure');
assert.equal(validate?.exitCode, 1);

assert.equal(slow?.outcome, 'timeout');
assert.equal(slow?.attempt, 2);
assert.equal(slow?.error?.code, ErrorCode.TIMEOUT);

assert.equal(cancelled?.outcome, 'cancelled');
assert.equal(cancelled?.attempt, 1, 'a cancelled run is not retried');
assert.equal(cancelled?.error?.code, ErrorCode.CANCELLED);
assert.equal(scheduler.cancel('no-such-run'), false);

for (const record of [flaky, disk, validate, slow, cancelled]) {
    console.log(`${record?.task}: ${record?.outcome} on attempt ${record?.attempt}${record?.error ? ` (${record.error.message})` : ''}`);
}

await scheduler.stop();

// Every attempt is in the history, newest first, and can be filtered by outcome.
const attempts = (await scheduler.history({ task: 'flaky' })).runs;
assert.deepEqual(attempts.map(run => [run.attempt, run.outcome]), [
    [4, 'success'],
    [3, 'failure'],
    [2, 'failure'],
    [1, 'failure']
]);
const timeouts = (await scheduler.history({ outcome: 'timeout' })).runs;
assert.deepEqual(timeouts.map(run => `${run.task}#${run.attempt}`), ['slow-export#2', 'slow-export#1']);
