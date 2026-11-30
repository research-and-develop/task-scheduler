import { describe, expect, it, vi } from 'vitest';
import type { RunSkippedEvent } from '../../src/events/event-map.ts';
import type { ActionContext } from '../../src/task/types.ts';
import { makeScheduler } from '../helpers/scheduler.ts';

/** Two manually triggered parents, `rates` and `prices`, and a `report` that runs after both. */
async function setup() {
    const made = makeScheduler();
    const { scheduler } = made;
    const report = vi.fn((ctx: ActionContext) => ctx.input);
    let failRates = false;
    scheduler
        .add({ name: 'rates', schedule: { hours: 12 }, action: ctx => (failRates ? new Error('down') : `rates ${ctx.run.id}`) })
        .add({ name: 'prices', schedule: { hours: 12 }, action: ctx => `prices ${ctx.run.id}` })
        .add({ name: 'report', after: ['rates', 'prices'], action: report });
    await scheduler.start();
    return { ...made, report, failNext: (fail: boolean) => void (failRates = fail) };
}

describe('fan-in (after: [...])', () => {
    it('runs once every parent has succeeded, with a record of their results as input', async () => {
        const { scheduler, clock, report } = await setup();
        await scheduler.trigger('rates');
        expect(report).not.toHaveBeenCalled();
        await scheduler.trigger('prices');
        await clock.flush();
        expect(report).toHaveBeenCalledTimes(1);
        const ctx = report.mock.calls[0]![0];
        expect(ctx.input).toEqual({ rates: 'rates run-1', prices: 'prices run-2' });
        expect(ctx.chain.map(link => link.task)).toEqual(['rates', 'prices']);
        const [run] = (await scheduler.history({ task: 'report' })).runs;
        expect(run).toMatchObject({ trigger: 'dependency', parentRunIds: ['run-1', 'run-2'] });
    });

    it('waits for all parents again before the next run, using each parent\'s latest result', async () => {
        const { scheduler, report } = await setup();
        await scheduler.trigger('rates');
        await scheduler.trigger('prices');
        await scheduler.trigger('rates');
        await scheduler.trigger('rates');
        expect(report).toHaveBeenCalledTimes(1);
        await scheduler.trigger('prices');
        expect(report).toHaveBeenCalledTimes(2);
        expect(report.mock.calls[1]![0].input).toEqual({ rates: 'rates run-5', prices: 'prices run-6' });
    });

    it('a parent failure drops that parent\'s pending success and reports the skip', async () => {
        const { scheduler, report, failNext } = await setup();
        const skipped: RunSkippedEvent[] = [];
        scheduler.on('run:skipped', event => skipped.push(event));
        await scheduler.trigger('rates');
        failNext(true);
        await scheduler.trigger('rates');
        expect(skipped).toEqual([{ task: 'report', reason: 'parent-failed', trigger: 'dependency', parentRunIds: ['run-2'] }]);
        await scheduler.trigger('prices');
        expect(report).not.toHaveBeenCalled(); // rates has no success since its failure
        failNext(false);
        await scheduler.trigger('rates');
        expect(report).toHaveBeenCalledTimes(1);
    });

    it('a diamond runs the join once per root run and lists the shared ancestor once', async () => {
        const { scheduler, clock } = makeScheduler();
        let seen: ActionContext | undefined;
        const join = vi.fn((ctx: ActionContext) => void (seen = ctx));
        scheduler
            .add({ name: 'root', schedule: { hours: 12 }, action: () => 'R' })
            .add({ name: 'left', after: 'root', action: ctx => `L(${String(ctx.input)})` })
            .add({ name: 'right', after: 'root', action: ctx => `R(${String(ctx.input)})` })
            .add({ name: 'join', after: ['left', 'right'], action: join });
        await scheduler.start();
        await scheduler.trigger('root');
        await clock.flush();
        expect(join).toHaveBeenCalledTimes(1);
        expect(seen?.input).toEqual({ left: 'L(R)', right: 'R(R)' });
        expect(seen?.chain.map(link => link.task)).toEqual(['left', 'right', 'root']);
    });

    it('rejects a fan-in that names an unknown task when the scheduler starts', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'a', schedule: { every: '1m' }, action: () => 1 }).add({ name: 'b', after: ['a', 'ghost'], action: () => 1 });
        await expect(scheduler.start()).rejects.toThrow(/runs after "ghost"/);
    });
});
