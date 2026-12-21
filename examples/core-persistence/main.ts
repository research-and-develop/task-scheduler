/**
 * Keeping task state across restarts with FileStore, and making up a run missed while stopped.
 *
 * A nightly report runs in a 01:00-03:00 window, and a sync runs every hour. The service runs for an
 * hour before midnight, is down overnight, and starts again at 08:00 on the same directory: counts and
 * history carry on, the missed nightly report is made up once (catchUp: 'once'), and the missed syncs
 * are reported. The fake clock from /testing makes the hours pass at once; FileStore writes real files.
 *
 *   npm run build && node examples/core-persistence/main.ts
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScheduler, FileStore, type LogEntry, type TaskDefinition } from '@research-and-develop/task-scheduler';
import { createFakeClock, seededRandom } from '@research-and-develop/task-scheduler/testing';

const dir = mkdtempSync(join(tmpdir(), 'task-scheduler-example-'));
const clock = createFakeClock(new Date(2026, 0, 5, 23, 0)); // Monday 23:00, local time

const tasks: TaskDefinition[] = [
    {
        name: 'nightly-report',
        schedule: { between: '01:00-03:00' },
        catchUp: 'once', // make up a missed night with one run...
        catchUpWithin: '12h', // ...if the night ended less than 12 hours ago
        action: ctx => console.log(`  report (${ctx.run.trigger}) due ${ctx.run.scheduledFor.toString()}`)
    },
    { name: 'sync', schedule: { every: '1h' }, action: () => 'synced' } // default catchUp: 'skip'
];

/** One "process": a scheduler on a FileStore in `dir`, printing what it logs at info and above. */
function boot(label: string) {
    const logger = {
        log: (entry: LogEntry) => {
            if (entry.level !== 'debug') console.log(`  [${label} ${entry.level}] ${entry.task ? `${entry.task}: ` : ''}${entry.message}`);
        }
    };
    const scheduler = createScheduler({ store: new FileStore({ dir }), clock, random: seededRandom(1), logger });
    for (const task of tasks) scheduler.add(task);
    return scheduler;
}

console.log('first process: runs from 23:00 to midnight');
const first = boot('first');
await first.start();
await clock.advance('1h');
await first.stop();
assert.equal(first.get('sync')?.runCount, 1);
assert.ok(existsSync(join(dir, 'state.json')), 'state.json holds every task');

await clock.advance('8h'); // down overnight: the 01:00-03:00 report window passes with nobody running it

console.log('second process: starts at 08:00 on the same directory');
const second = boot('second');
await second.start();
await clock.flush();
const report = second.get('nightly-report');
assert.equal(report?.runCount, 1, 'the missed night was made up once');
assert.equal(report?.lastRun?.trigger, 'catch-up');
assert.equal(second.get('sync')?.runCount, 1, 'missed syncs are reported, not run (catchUp: skip)');

await clock.advance('1h');
assert.equal(second.get('sync')?.runCount, 2, 'the hourly countdown starts again from the restart');

const history = await second.history();
assert.deepEqual(
    history.runs.map(run => `${run.task} (${run.trigger})`),
    ['sync (schedule)', 'nightly-report (catch-up)', 'sync (schedule)'],
    'history from both processes, newest first'
);
await second.stop();
rmSync(dir, { recursive: true, force: true });
console.log('done');
