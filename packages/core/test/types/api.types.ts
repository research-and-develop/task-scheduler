/**
 * Compile-time checks of the public API. Not run by Vitest; `npm run typecheck` fails if any
 * `@ts-expect-error` stops being an error (or an allowed form stops compiling).
 */
import {
    createScheduler,
    nextRun,
    type ActionContext,
    type RunRecord,
    type SchedulerEventMap,
    type TaskDefinition
} from '../../src/index.ts';

const scheduler = createScheduler();

// Allowed forms
scheduler
    .add({ name: 'a', schedule: { every: '5m' }, runOnStart: true, action: () => 1 })
    .add({ name: 'b', after: 'a', action: ctx => ctx.input })
    .add({ name: 'c', schedule: { hours: 9, days: 'weekdays' }, timeout: '30s', action: async () => undefined })
    .add({ name: 'd', schedule: { between: '09:00-11:00', days: ['Monday', 'Wed'] }, action: () => 1 })
    .add({ name: 'e', schedule: { at: new Date() }, action: () => 1 });

// Args are inferred from `args`
scheduler.add({
    name: 'typed',
    schedule: { every: 1000 },
    args: { limit: 5 },
    action: ctx => {
        const limit: number = ctx.args.limit;
        // @ts-expect-error: `args` has no `offset`
        ctx.args.offset;
        return limit;
    }
});

// @ts-expect-error: `after` and `schedule` are exclusive
scheduler.add({ name: 'x', after: 'a', schedule: { every: 1 }, action: () => 1 });

// @ts-expect-error: `runOnStart` only goes with `schedule`
scheduler.add({ name: 'x', after: 'a', runOnStart: true, action: () => 1 });

// @ts-expect-error: a task needs either `schedule` or `after`
scheduler.add({ name: 'x', action: () => 1 });

// @ts-expect-error: `action` is required
scheduler.add({ name: 'x', schedule: { every: 1 } });

// @ts-expect-error: old option names are gone
const old: TaskDefinition = { name: 'x', runAt: { interval: 1 }, action: () => 1 };
void old;

// Event listeners get typed arguments
scheduler.on('run:finished', (run: RunRecord) => run.outcome);
scheduler.on('task:scheduled', event => event.at.getTime());
// @ts-expect-error: unknown event
scheduler.on('run:exploded', () => {});
const started: SchedulerEventMap['scheduler:started'] = [];
void started;

// The action context is read-only
const action = (ctx: ActionContext<{ id: number }>) => {
    // @ts-expect-error: context fields are readonly
    ctx.args = { id: 2 };
    return ctx.run.scheduledFor.toISOString();
};
void action;

const preview: Date | null = nextRun({ minutes: '*/15' });
void preview;
