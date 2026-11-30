/**
 * Testing scheduled code without waiting: a simulated week runs in milliseconds.
 *
 * `createFakeClock` and `seededRandom` come from the `/testing` subpath. With them the scheduler's
 * time and random choices are under your control. Advance the clock and every timer due on the way
 * fires in order, so assertions on what ran, and when, are exact. Use the same pattern in your own tests.
 *
 *   npm run build && node examples/core-testing/main.ts
 */
import assert from 'node:assert/strict';
import { createScheduler, silentLogger, type ActionContext } from '@research-and-develop/task-scheduler';
import { createFakeClock, seededRandom } from '@research-and-develop/task-scheduler/testing';

// Sunday 4 January 2026, midnight, local time.
const clock = createFakeClock(new Date(2026, 0, 4, 0, 0, 0));
let nextId = 0;
const ranAt: Record<string, Date[]> = {};
const record = (ctx: ActionContext) => {
    (ranAt[ctx.task.name] ??= []).push(new Date(clock.now()));
};

const scheduler = createScheduler({
    clock,
    random: seededRandom(42),
    createId: () => `run-${++nextId}`,
    logger: silentLogger
})
    .add({ name: 'standup', schedule: { cron: '0 9 * * Mon-Fri' }, action: record })
    .add({ name: 'lunch-check', schedule: { between: '12:00-13:00', days: 'weekdays' }, action: record })
    .add({ name: 'sync', schedule: { every: '6h' }, runOnStart: true, action: record })
    .add({ name: 'minutes', after: 'standup', action: record });

await scheduler.start();
console.log('next standup:', scheduler.get('standup')?.nextRunAt?.toString());

await clock.advance('1w');
await scheduler.stop();

const count = (task: string) => ranAt[task]?.length ?? 0;
console.log(Object.keys(ranAt).map(task => `${task}: ${count(task)} runs`).join(', '));

// Exactly once per weekday, at 09:00:00.
assert.equal(count('standup'), 5);
assert.ok(ranAt.standup!.every(d => d.getHours() === 9 && d.getMinutes() === 0 && d.getDay() >= 1 && d.getDay() <= 5));
// The dependent task followed each standup, at the same simulated instant.
assert.deepEqual(ranAt.minutes, ranAt.standup);
// A random time inside the window, once per weekday. The seed makes the times the same on every run.
assert.equal(count('lunch-check'), 5);
assert.ok(ranAt['lunch-check']!.every(d => d.getHours() === 12 || (d.getHours() === 13 && d.getMinutes() === 0)));
// Once at start, then every 6 hours for 7 days.
assert.equal(count('sync'), 1 + (7 * 24) / 6);

// Run ids come from createId, so history is predictable too.
const [lastStandup] = (await scheduler.history({ task: 'standup', limit: 1 })).runs;
assert.match(lastStandup?.id ?? '', /^run-\d+$/);
assert.equal(lastStandup?.outcome, 'success');
assert.equal(clock.pendingTimers(), 0, 'stop() disarms every timer');
console.log('last standup:', lastStandup?.id, lastStandup?.scheduledFor);
