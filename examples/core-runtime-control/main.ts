/**
 * Controlling tasks while the scheduler runs: pause and resume (one task or a group), run now,
 * add, remove, and stop with a grace period.
 *
 * It runs on the fake clock from `/testing`, so an hour of schedule takes milliseconds. The calls
 * are the same on the real clock.
 *
 *   npm run build && node examples/core-runtime-control/main.ts
 */
import assert from 'node:assert/strict';
import { createScheduler, ErrorCode, silentLogger } from '@research-and-develop/task-scheduler';
import { createFakeClock } from '@research-and-develop/task-scheduler/testing';

const clock = createFakeClock(new Date(2026, 0, 5, 8, 0, 0)); // Monday 08:00 local
const runs: Record<string, number> = {};
const count = (name: string) => () => void (runs[name] = (runs[name] ?? 0) + 1);

const scheduler = createScheduler({ clock, logger: silentLogger })
    .add({ name: 'heartbeat', group: 'monitoring', schedule: { every: '1m' }, action: count('heartbeat') })
    .add({ name: 'disk', group: 'monitoring', schedule: { cron: '*/5 * * * *' }, action: count('disk') })
    .add({ name: 'billing', schedule: { minutes: 0 }, action: count('billing') })
    .add({ name: 'invoice', after: 'billing', action: count('invoice') });

for (const event of ['task:paused', 'task:resumed', 'task:removed'] as const) {
    scheduler.on(event, ({ task }) => console.log(`${event} ${task}`));
}

// Calls that need a running scheduler say so.
await assert.rejects(scheduler.trigger('billing'), { code: ErrorCode.INVALID_STATE });
assert.equal(scheduler.state, 'idle');
await scheduler.start();
assert.equal(scheduler.state, 'running');

await clock.advance('10m');
assert.deepEqual({ ...runs }, { heartbeat: 10, disk: 2 });

// Pausing a group stops its automatic runs. It returns the tasks it changed.
assert.deepEqual(scheduler.pauseGroup('monitoring'), ['heartbeat', 'disk']);
assert.equal(scheduler.get('disk')?.status, 'paused');
assert.equal(scheduler.get('disk')?.nextRunAt, undefined);
await clock.advance('30m');
assert.deepEqual({ ...runs }, { heartbeat: 10, disk: 2 });

// A paused task can still be run by hand.
const manual = await scheduler.trigger('disk');
assert.equal(manual?.trigger, 'manual');
assert.equal(runs.disk, 3);

// Resuming plans the next run from now. The ticks missed while paused are not made up.
assert.deepEqual(scheduler.resumeGroup('monitoring'), ['heartbeat', 'disk']);
console.log('disk resumes at', scheduler.get('disk')?.nextRunAt?.toTimeString().slice(0, 8));
await clock.advance('5m');
assert.deepEqual({ ...runs }, { heartbeat: 15, disk: 4 });

// 09:00: billing runs, and invoice after it.
await clock.advanceTo(new Date(2026, 0, 5, 9, 0, 0));
assert.equal(runs.billing, 1);
assert.equal(runs.invoice, 1);

// A task can't be removed while another runs after it. Remove the dependent first.
assert.throws(() => scheduler.remove('billing'), { code: ErrorCode.HAS_DEPENDENTS });
scheduler.remove('invoice');
scheduler.remove('billing');
assert.equal(scheduler.get('billing'), undefined);
assert.equal((await scheduler.history({ task: 'billing' })).runs.length, 1, 'history outlives the task');
assert.throws(() => scheduler.pause('billing'), { code: ErrorCode.UNKNOWN_TASK });

// Tasks can be added while running. runOnStart then means "run as soon as it's added".
let stuckRun = '';
scheduler.add({
    name: 'stuck',
    schedule: { cron: '@daily' },
    runOnStart: true,
    action: ctx =>
        new Promise(() => {
            stuckRun = ctx.run.id; // never settles, and ignores ctx.signal
        })
});
await clock.flush();
assert.equal(scheduler.get('stuck')?.status, 'running');

// stop() waits up to the grace period for running tasks, then cancels them.
const stopped = scheduler.stop({ gracePeriod: '10s' });
assert.equal(scheduler.state, 'stopping');
await clock.advance('10s');
await stopped;
assert.equal(scheduler.state, 'stopped');
const [stuck] = (await scheduler.history({ task: 'stuck' })).runs;
assert.equal(stuck?.id, stuckRun);
assert.equal(stuck?.outcome, 'cancelled');
console.log('runs:', runs, '| stuck run:', stuck?.outcome);
assert.throws(() => scheduler.add({ name: 'late', schedule: { every: '1m' }, action: () => {} }), {
    code: ErrorCode.INVALID_STATE
});
