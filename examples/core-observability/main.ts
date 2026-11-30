/**
 * Seeing what the scheduler does: loggers, `ctx.log()`, events, snapshots, history and custom stores.
 *
 * - A logger receives structured entries. This one sends entries tagged `meta.type: 'alert'` to an
 *   "alerts" sink and the rest to the console.
 * - A store receives every finished run. This one keeps an audit trail of JSON lines and answers
 *   queries from a MemoryStore that keeps the last 3 runs per task.
 *
 *   npm run build && node examples/core-observability/main.ts
 */
import assert from 'node:assert/strict';
import {
    consoleLogger,
    createScheduler,
    MemoryStore,
    type LogEntry,
    type Logger,
    type RunRecord,
    type SchedulerEvent,
    type Store,
    type StoreQuery
} from '@research-and-develop/task-scheduler';
import { createFakeClock } from '@research-and-develop/task-scheduler/testing';

const alerts: LogEntry[] = [];
const console_ = consoleLogger({ minLevel: 'notice' });
const logger: Logger = {
    // Returning a promise makes ctx.log() wait until the entry is delivered.
    async log(entry) {
        if (entry.meta?.type === 'alert') alerts.push(entry);
        else await console_.log(entry);
    }
};

class AuditStore implements Store {
    readonly lines: string[] = [];
    readonly #recent = new MemoryStore({ historyLimit: 3 });
    recordRun(run: RunRecord) {
        this.lines.push(JSON.stringify(run)); // records are JSON-safe: dates are ISO strings
        return this.#recent.recordRun(run);
    }
    // `history()` checks the query and hands the store its canonical form: tasks as a list, times in ms, a limit,
    // and the opaque cursor this store made for the previous page.
    listRuns(query: StoreQuery) {
        return this.#recent.listRuns(query);
    }
}

const clock = createFakeClock(new Date(2026, 0, 5, 8, 0, 0));
const store = new AuditStore();
let nextId = 0;
const seen = new Map<SchedulerEvent, number>();
let temperature = 68;

{
    // `await using` stops the scheduler when the block ends, even if something in it throws.
    await using scheduler = createScheduler({ clock, logger, store, createId: () => `run-${++nextId}` }).add({
        name: 'thermostat',
        group: 'sensors',
        schedule: { every: '1m' },
        action: async ctx => {
            temperature += 4;
            await ctx.log(`reading ${temperature}°F`); // level info: below the console's minLevel
            if (temperature > 75) {
                await ctx.log({ level: 'warn', message: 'too hot', meta: { type: 'alert', temperature } });
            }
            return temperature;
        }
    });

    const events: SchedulerEvent[] = [
        'scheduler:started', 'scheduler:stopping', 'scheduler:stopped', 'scheduler:error',
        'task:scheduled', 'run:started', 'run:finished', 'run:log'
    ];
    for (const event of events) scheduler.on(event, () => void seen.set(event, (seen.get(event) ?? 0) + 1));

    // A listener that throws is reported as scheduler:error; scheduling carries on.
    const errors: Error[] = [];
    scheduler.on('scheduler:error', error => errors.push(error));
    const off = scheduler.on('run:finished', () => {
        throw new Error('dashboard is offline');
    });

    await scheduler.start();
    await clock.advance('1m');
    off(); // on() returns the unsubscribe function
    await clock.advance('4m');
    assert.equal(errors.length, 1);
    assert.equal((errors[0]!.cause as Error).message, 'dashboard is offline');

    // Snapshots for listings and dashboards.
    const snap = scheduler.get('thermostat')!;
    console.log(`${snap.name} [${snap.group}] ${snap.status}, ${snap.runCount} runs, next at ${snap.nextRunAt?.toISOString()}`);
    assert.equal(snap.runCount, 5);
    assert.equal(snap.trigger.kind, 'schedule');
    assert.equal(snap.lastRun?.outcome, 'success');
    assert.deepEqual(scheduler.list().map(task => task.name), ['thermostat']);
}

// The block ended, so the scheduler stopped.
assert.equal(seen.get('scheduler:stopped'), 1);
assert.equal(seen.get('run:finished'), 5);
assert.equal(seen.get('run:log'), 5 + 4); // five readings, four alerts (76 to 88°F)
console.log('events:', Object.fromEntries(seen));

assert.deepEqual(alerts.map(entry => entry.meta?.temperature), [76, 80, 84, 88]);
assert.ok(alerts.every(entry => entry.task === 'thermostat' && entry.runId !== undefined));

// The audit trail has every run; queries come from the MemoryStore, which kept the last 3.
assert.equal(store.lines.length, 5);
const recent = await store.listRuns({ tasks: ['thermostat'], limit: 10 });
assert.deepEqual(recent.runs.map(run => run.id), ['run-5', 'run-4', 'run-3']);
console.log('last audit line:', store.lines.at(-1));
