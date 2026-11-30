/**
 * When runs fail: a failure handler (`when: 'failed'`), errors that mustn't be retried, a task that pauses
 * itself after repeated failures, fixing it with `update()`, and waiting for everything with `settled()`.
 * Tasks are typed with `defineTask`, so `ctx.input` and `trigger()` options are checked.
 *
 * The story: rates are fetched every 15 minutes from an upstream that goes down. Each failure pages
 * on-call; after three failures in a row the fetcher pauses itself; switching it to a mirror fixes it.
 *
 *   npm run build && node examples/core-failures/main.ts
 */
import assert from 'node:assert/strict';
import {
    createScheduler,
    defineTask,
    describeTrigger,
    silentLogger,
    TaskFailure,
    type RunRecord
} from '@research-and-develop/task-scheduler';
import { createFakeClock } from '@research-and-develop/task-scheduler/testing';

interface Rates {
    readonly usd: number;
    readonly source: string;
}

// A pretend upstream: each URL answers 'ok', 'down' (a 503, worth retrying) or 'gone' (a 404, not worth it).
const upstream: Record<string, 'ok' | 'down' | 'gone'> = { primary: 'ok', mirror: 'ok' };
function fetchFrom(url: string): Rates {
    const state = upstream[url];
    if (state === 'down') throw new Error(`${url}: 503 service unavailable`);
    // retryable: false ends the run sequence now, whatever `retry` allows. Waiting won't bring a 404 back.
    if (state === 'gone') throw new TaskFailure(`${url}: 404 not found`, { retryable: false });
    return { usd: 1.08, source: url };
}

const pages: string[] = [];
const saved: Rates[] = [];

const fetchRates = defineTask({
    name: 'fetch-rates',
    schedule: { minutes: '*/15' },
    args: { url: 'primary' },
    retry: { attempts: 2, delay: '1m' }, // each sequence: a try and one retry
    pauseAfterFailures: 3, // three failed sequences in a row pause the task
    action: ctx => fetchFrom(ctx.args.url)
});

// ctx.input is typed Rates | undefined from `after: fetchRates`.
const saveRates = defineTask({
    name: 'save-rates',
    after: fetchRates,
    action: ctx => {
        if (ctx.input) saved.push(ctx.input);
    }
});

// A failure handler. It runs once per failed sequence (after retries) and gets no input; the failed run is
// ctx.chain[0]. overlap: 'queue' makes sure no failure goes unreported if two arrive together.
const pageOnCall = defineTask({
    name: 'page-on-call',
    after: fetchRates,
    when: 'failed',
    overlap: 'queue',
    action: ctx => {
        const failed = ctx.chain[0];
        pages.push(`${failed?.task} ${failed?.outcome}: ${failed?.error?.message}`);
    }
});

// Monday 5 January 2026, 10:00 local time.
const clock = createFakeClock(new Date(2026, 0, 5, 10, 0, 0));
const scheduler = createScheduler({ clock, logger: silentLogger }).add(fetchRates).add(saveRates).add(pageOnCall);
const paused: string[] = [];
scheduler.on('task:paused', event => paused.push(`${event.task}: ${event.reason}`));

console.log(`${pageOnCall.name} runs ${describeTrigger(scheduler.get(pageOnCall)!.trigger)}`);
assert.equal(describeTrigger(scheduler.get(pageOnCall)!.trigger), 'after fetch-rates (when it failed)');

await scheduler.start();

// 10:15: all is well. The child got the rates.
await clock.advance('15m');
assert.deepEqual(saved, [{ usd: 1.08, source: 'primary' }]);

// The upstream goes down. 10:30, 10:45 and 11:00 each fail twice (try and retry): three failed sequences.
upstream.primary = 'down';
await clock.advance('50m');
console.log('pages:', pages);
assert.equal(pages.length, 3, 'one page per failed sequence, not per attempt');
assert.deepEqual(paused, ['fetch-rates: failures']);

const snapshot = scheduler.get(fetchRates)!;
console.log(`status ${snapshot.status}, ${snapshot.consecutiveFailures} failures in a row, paused at ${snapshot.pause?.at.toTimeString().slice(0, 5)}`);
assert.equal(snapshot.status, 'paused');
assert.equal(snapshot.pause?.reason, 'failures');
assert.equal(snapshot.lastFailure?.error?.message, 'primary: 503 service unavailable');
assert.equal(snapshot.nextRunAt, undefined, 'a paused task plans nothing');

// Fix it: point the task at the mirror. update() changes it in place; the schedule didn't change, so nothing
// is re-planned. Then resume(): after a pause for failures, the count starts again from 0.
scheduler.update(fetchRates, { args: { url: 'mirror' } });
scheduler.resume(fetchRates);
assert.equal(scheduler.get(fetchRates)?.consecutiveFailures, 0);

// Check it right away, then wait for the run and the children it triggers.
const check = await scheduler.trigger(fetchRates);
await scheduler.settled();
assert.equal(check?.outcome, 'success');
assert.deepEqual(saved.at(-1), { usd: 1.08, source: 'mirror' });

// Replay the child by hand with the rates it missed. trigger() options are typed by the ref: input must be Rates.
await scheduler.trigger(saveRates, { input: { usd: 1.07, source: 'backfill' } });
assert.deepEqual(saved.at(-1), { usd: 1.07, source: 'backfill' });

// A 404 isn't retried: one attempt, one page, and the sequence ends at once.
upstream.mirror = 'gone';
const gone = await scheduler.trigger(fetchRates);
await scheduler.settled();
assert.equal(gone?.attempt, 1);
assert.equal(gone?.error?.retryable, false);
assert.equal(pages.at(-1), 'fetch-rates failure: mirror: 404 not found');

// History pages through the failures, newest first: 3 sequences of 2 attempts, plus the 404.
const failures: RunRecord[] = [];
let cursor: string | undefined;
do {
    const page = await scheduler.history({ task: fetchRates.name, outcome: 'failure', limit: 4, ...(cursor ? { cursor } : {}) });
    failures.push(...page.runs);
    cursor = page.next;
} while (cursor !== undefined);
assert.equal(failures.length, 7);
assert.equal(failures[0]?.error?.message, 'mirror: 404 not found');

await scheduler.stop();
console.log(`${failures.length} failed attempts in history; ${pages.length} pages sent`);
