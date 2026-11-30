/**
 * A task that runs every half second, and a task that runs after it with its result.
 *
 *   npm run build && node examples/core-quick-start/main.ts
 */
import { createScheduler, describeSchedule } from '@research-and-develop/task-scheduler';

const scheduler = createScheduler()
    .add({
        name: 'fetch-rates',
        schedule: { every: '500ms' },
        runOnStart: true,
        timeout: '2s',
        action: async ctx => {
            await ctx.log(`fetching (${ctx.run.trigger} run)`);
            return { usd: 1.08 };
        }
    })
    .add({
        name: 'save-rates',
        after: 'fetch-rates',
        action: ctx => ctx.log(`saving ${JSON.stringify(ctx.input)}`)
    });

scheduler.on('run:finished', run => console.log(`  ${run.task}: ${run.outcome} in ${run.durationMs} ms`));

console.log(`fetch-rates runs ${describeSchedule({ every: '500ms' })}`);
await scheduler.start();
await new Promise(resolve => setTimeout(resolve, 1_200));
await scheduler.stop();

const runs = (await scheduler.history({ task: 'save-rates' })).runs;
if (runs.length < 2) throw new Error(`expected save-rates to run at least twice, ran ${runs.length} times`);
console.log(`save-rates ran ${runs.length} times`);
