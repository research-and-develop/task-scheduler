/**
 * Task chains: `after` a single task, fan-in `after` several, `ctx.input`, `ctx.chain` and `args`.
 *
 * A small ETL pipeline. Two extract tasks feed a transform that waits for both (a join), and a
 * load runs after the transform. The extracts are triggered by hand here; in real use they'd
 * have schedules.
 *
 *   npm run build && node examples/core-chains/main.ts
 */
import assert from 'node:assert/strict';
import {
    createScheduler,
    ErrorCode,
    silentLogger,
    TaskSchedulerError,
    type RunRecord,
    type RunSkippedEvent,
    type Scheduler
} from '@research-and-develop/task-scheduler';

const HOURLY = { cron: '@hourly' };
let customersDown = false;

const scheduler = createScheduler({ logger: silentLogger })
    .add({
        name: 'orders',
        schedule: HOURLY,
        args: { region: 'eu' },
        action: ctx => ({ region: ctx.args.region, orders: 120 })
    })
    .add({
        name: 'customers',
        schedule: HOURLY,
        action: () => {
            if (customersDown) throw new Error('customers API is down');
            return { customers: 45 };
        }
    })
    .add({
        // A list waits for every parent to succeed since this task last ran; ctx.input is keyed by parent name.
        name: 'transform',
        after: ['orders', 'customers'],
        action: ctx => {
            const input = ctx.input as { orders: { orders: number }; customers: { customers: number } };
            console.log(`transform: input from ${ctx.chain.map(run => run.task).join(' + ')}`);
            return { ordersPerCustomer: input.orders.orders / input.customers.customers };
        }
    })
    .add({
        // A single name: ctx.input is that parent's result. ctx.chain also lists the parents' own parents.
        name: 'load',
        after: 'transform',
        action: ctx => {
            console.log(`load: ${JSON.stringify(ctx.input)}, chain: ${ctx.chain.map(run => run.task).join(' <- ')}`);
            assert.deepEqual(
                ctx.chain.map(run => run.task),
                ['transform', 'orders', 'customers']
            );
        }
    });

/** Resolves with the next `run:finished` or `run:skipped` event of `task`. */
function next(on: Scheduler, task: string): Promise<RunRecord | RunSkippedEvent> {
    return new Promise(resolve => {
        const offs = [
            on.on('run:finished', run => run.task === task && done(run)),
            on.on('run:skipped', event => event.task === task && done(event))
        ];
        const done = (value: RunRecord | RunSkippedEvent) => {
            offs.forEach(off => off());
            resolve(value);
        };
    });
}

await scheduler.start();

// 1. Only one parent has succeeded, so transform keeps waiting. Then the other one completes the join.
await scheduler.trigger('orders');
assert.equal((await scheduler.history({ task: 'transform' })).runs.length, 0);
const loaded = next(scheduler, 'load');
await scheduler.trigger('customers');
const load = (await loaded) as RunRecord;
assert.equal(load.outcome, 'success');
assert.equal(load.trigger, 'dependency');

// 2. A parent fails: the child is skipped with reason parent-failed. The other parent's success stays pending.
await scheduler.trigger('orders');
customersDown = true;
const skipped = next(scheduler, 'transform');
await scheduler.trigger('customers');
assert.equal(((await skipped) as RunSkippedEvent).reason, 'parent-failed');
console.log('transform skipped: customers failed');

customersDown = false;
const transformed = next(scheduler, 'transform');
await scheduler.trigger('customers');
const transform = (await transformed) as RunRecord;
console.log(`transform ran after runs ${transform.parentRunIds?.join(', ')}`);
assert.equal(transform.parentRunIds?.length, 2);
await next(scheduler, 'load');
await scheduler.stop();

// The graph is checked at start(): unknown parents and loops are rejected with a clear code.
const broken = createScheduler({ logger: silentLogger })
    .add({ name: 'a', after: 'c', action: () => {} })
    .add({ name: 'b', after: 'a', action: () => {} })
    .add({ name: 'c', after: 'b', action: () => {} });
await assert.rejects(broken.start(), (error: TaskSchedulerError) => {
    console.log(`start() refused: ${error.message}`);
    return error.code === ErrorCode.DEPENDENCY_CYCLE;
});
const orphan = createScheduler({ logger: silentLogger }).add({ name: 'report', after: 'missing', action: () => {} });
await assert.rejects(orphan.start(), { code: ErrorCode.UNKNOWN_PARENT });
