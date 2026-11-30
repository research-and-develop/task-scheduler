import { describe, expect, it } from 'vitest';
import { normalizeTask } from '../../src/task/normalize.ts';
import type { TaskDefinition } from '../../src/task/types.ts';
import { initialTaskState } from '../../src/task/task-state.ts';
import { TaskRegistry } from '../../src/scheduler/registry.ts';
import { RUNAWAY_STARTS_PER_SECOND } from '../../src/scheduler/run-guards.ts';
import { deferred, makeScheduler } from '../helpers/scheduler.ts';

const fail = () => {
    throw new Error('x');
};

describe('the end of a run sequence', () => {
    it('runs children, then re-plans an every schedule', async () => {
        const { scheduler, clock } = makeScheduler();
        const order: string[] = [];
        scheduler
            .add({ name: 'parent', schedule: { every: '1h' }, action: () => 1 })
            .add({ name: 'child', after: 'parent', action: () => 2 });
        await scheduler.start();
        scheduler.on('run:finished', run => order.push(`finished ${run.task}`));
        scheduler.on('run:started', run => order.push(`started ${run.task}`));
        scheduler.on('task:scheduled', event => order.push(`scheduled ${event.task}`));
        await clock.advance('1h');
        expect(order).toEqual(['started parent', 'finished parent', 'started child', 'scheduled parent', 'finished child']);
    });

    it.each(['pause', 'remove', 'stop'] as const)('is quiet when %s() abandons a pending retry: no children run or skip', async how => {
        const { scheduler, clock } = makeScheduler();
        const skipped: string[] = [];
        scheduler
            .add({ name: 'parent', schedule: { every: '1h' }, retry: { attempts: 3, delay: '1m' }, action: fail })
            .add({ name: 'child', after: 'parent', action: () => 1 });
        scheduler.on('run:skipped', event => skipped.push(`${event.task}: ${event.reason}`));
        await scheduler.start();
        const result = scheduler.trigger('parent');
        await clock.flush();
        expect(scheduler.get('parent')?.status).toBe('retrying');
        if (how === 'pause') scheduler.pause('parent');
        if (how === 'remove') {
            scheduler.remove('child');
            scheduler.remove('parent');
        }
        if (how === 'stop') await scheduler.stop();
        const record = await result;
        expect(record).toMatchObject({ outcome: 'failure', attempt: 1 });
        expect(skipped).toEqual([]);
    });

    it('still skips children of a completed failed sequence (parent-failed)', async () => {
        const { scheduler, clock } = makeScheduler();
        const skipped: string[] = [];
        scheduler
            .add({ name: 'parent', schedule: { every: '1h' }, action: fail })
            .add({ name: 'child', after: 'parent', action: () => 1 });
        scheduler.on('run:skipped', event => skipped.push(`${event.task}: ${event.reason}`));
        await scheduler.start();
        await scheduler.trigger('parent');
        await clock.flush();
        expect(skipped).toEqual(['child: parent-failed']);
    });
});

describe('regressions found while building the core API upgrade', () => {
    it('the runaway guard tripping on a retry ends that sequence with its failed attempt, not null', async () => {
        const { scheduler, clock, errors } = makeScheduler();
        scheduler.add({
            name: 'loop',
            schedule: { every: '1h' },
            overlap: 'allow',
            retry: { attempts: 2, delay: 0 },
            action: fail
        });
        await scheduler.start();
        // Fill the guard's one-second budget with first attempts; the first retry to start trips it.
        const results = Array.from({ length: RUNAWAY_STARTS_PER_SECOND }, () => scheduler.trigger('loop'));
        await clock.flush();
        const records = await Promise.all(results);
        expect(records.every(record => record?.outcome === 'failure' && record.attempt === 1)).toBe(true);
        expect(scheduler.get('loop')?.status).toBe('disabled');
        expect(errors.map(error => (error as { code?: string }).code)).toContain('RUNAWAY_TASK');
    });

    it('task:paused comes before the run:skipped events of the runs the pause drops', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        const order: string[] = [];
        scheduler.add({ name: 'job', schedule: { every: '1h' }, overlap: 'queue', action: () => gate.promise });
        await scheduler.start();
        void scheduler.trigger('job');
        void scheduler.trigger('job'); // queued behind the first
        await clock.flush();
        scheduler.on('task:paused', () => order.push('task:paused'));
        scheduler.on('run:skipped', event => order.push(`run:skipped ${event.reason}`));
        scheduler.pause('job');
        expect(order).toEqual(['task:paused', 'run:skipped paused']);
        gate.resolve();
        await scheduler.stop();
    });

    it('a manual run queued while the task is paused still starts when the current run ends', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        let runs = 0;
        scheduler.add({ name: 'job', schedule: { every: '1h' }, overlap: 'queue', action: () => (runs++, gate.promise) });
        await scheduler.start();
        scheduler.pause('job');
        const first = scheduler.trigger('job');
        const second = scheduler.trigger('job');
        await clock.flush();
        gate.resolve();
        expect((await first)?.outcome).toBe('success');
        expect((await second)?.outcome).toBe('success');
        expect(runs).toBe(2);
    });
});

/** Adds a definition to a registry the way the scheduler does: normalized, plus the raw definition. */
const add = (registry: TaskRegistry, definition: TaskDefinition) => registry.add(normalizeTask(definition), definition);

describe('TaskRegistry.replace', () => {
    it('swaps the definition, the raw definition and the graph together, keeping the runtime state', () => {
        const registry = new TaskRegistry();
        add(registry, { name: 'a', schedule: { every: '1m' }, action: () => 1 });
        add(registry, { name: 'b', schedule: { every: '1m' }, action: () => 1 });
        const child = add(registry, { name: 'c', after: 'a', action: () => 1 });
        child.state.runCount = 3;
        expect(registry.children('a').map(runtime => runtime.task.name)).toEqual(['c']);

        const definition: TaskDefinition = { name: 'c', after: 'b', action: () => 2 };
        const replaced = registry.replace(normalizeTask(definition), definition);
        expect(replaced).toBe(child);
        expect(registry.raw('c')).toEqual(definition);
        expect(registry.raw('c')).not.toBe(definition);
        expect(Object.isFrozen(registry.raw('c'))).toBe(true);
        expect(child.state.runCount).toBe(3);
        expect(registry.children('a')).toEqual([]);
        expect(registry.children('b')).toEqual([child]);
        expect(registry.definitions().get('c')?.trigger).toMatchObject({ parents: ['b'] });
    });

    it('throws UNKNOWN_TASK for a task that was never added', () => {
        const registry = new TaskRegistry();
        const definition: TaskDefinition = { name: 'x', schedule: { every: '1m' }, action: () => 1 };
        expect(() => registry.replace(normalizeTask(definition), definition)).toThrow(
            expect.objectContaining({ code: 'UNKNOWN_TASK' })
        );
    });
});

describe('TaskState', () => {
    it('starts empty and survives a JSON round trip unchanged', () => {
        const state = initialTaskState();
        expect(state).toEqual({ runCount: 0, occurrences: 0, consecutiveFailures: 0 });
        expect(JSON.parse(JSON.stringify(state))).toEqual(state);
    });

    it('holds what snapshots report', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { every: '1h' }, action: () => 1 });
        await scheduler.start();
        const record = await scheduler.trigger('job');
        scheduler.pause('job');
        expect(scheduler.get('job')).toMatchObject({ status: 'paused', runCount: 1, lastRun: record });
        await scheduler.stop();
    });
});
