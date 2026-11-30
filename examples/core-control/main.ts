/**
 * Retries, fan-in, cron strings and runtime control.
 *
 * Two tasks fetch data every weekday at 09:00; a report runs once both have succeeded. The rates
 * source is flaky: it fails twice before it works, and retries take care of it. Instead of waiting
 * for 09:00, the example triggers both tasks by hand.
 *
 *   npm run build && node examples/core-control/main.ts
 */
import assert from 'node:assert/strict';
import { createScheduler, describeSchedule, nextRuns, silentLogger } from '@research-and-develop/task-scheduler';

const WEEKDAYS_AT_9 = { cron: '0 9 * * Mon-Fri' };
let rateCalls = 0;

const scheduler = createScheduler({ logger: silentLogger, maxConcurrent: 2 })
    .add({
        name: 'rates',
        group: 'fetch',
        schedule: WEEKDAYS_AT_9,
        retry: { attempts: 3, delay: '100ms' },
        action: () => {
            rateCalls++;
            if (rateCalls < 3) throw new Error(`rates API is down (call ${rateCalls})`);
            return { usd: 1.08 };
        }
    })
    .add({ name: 'prices', group: 'fetch', schedule: WEEKDAYS_AT_9, action: () => ({ btc: 97_000 }) })
    .add({
        name: 'report',
        after: ['rates', 'prices'],
        action: ctx => {
            console.log('report input:', ctx.input);
            return 'sent';
        }
    });

scheduler.on('run:retrying', event => console.log(`${event.task}: attempt ${event.attempt - 1} failed, retrying`));

console.log(`rates and prices run ${describeSchedule(WEEKDAYS_AT_9)}; next:`);
for (const date of nextRuns(WEEKDAYS_AT_9, 3)) console.log(`  ${date.toString()}`);

await scheduler.start();
const [rates, prices] = await Promise.all([scheduler.trigger('rates'), scheduler.trigger('prices')]);
assert.equal(rates?.outcome, 'success');
assert.equal(rates?.attempt, 3);
assert.equal(prices?.outcome, 'success');

console.log('paused:', scheduler.pauseGroup('fetch'));
console.log(scheduler.list().map(task => `${task.name}: ${task.status}`).join(', '));

await scheduler.stop();
const [report] = (await scheduler.history({ task: 'report' })).runs;
assert.equal(report?.outcome, 'success');
assert.equal(report?.parentRunIds?.length, 2);
console.log('report ran after', report?.parentRunIds);
