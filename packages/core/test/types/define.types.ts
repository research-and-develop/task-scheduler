/**
 * Compile-time checks of `defineTask` and task refs. Not run by Vitest; `npm run typecheck` fails if an
 * `@ts-expect-error` stops being an error, or an allowed form stops compiling.
 */
import { createScheduler, defineTask, type TaskRef } from '../../src/index.ts';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const check = <T extends true>(): T => true as T;

interface Rates {
    usd: number;
}
declare function fetchRates(): Promise<Rates>;

const load = defineTask({ name: 'load', schedule: { every: '5m' }, action: async () => fetchRates() });
check<Equal<typeof load.name, 'load'>>();
check<Equal<typeof load extends TaskRef<'load', Rates, undefined, undefined> ? true : false, true>>();

// One ref: the parent's result. The run may also be manual, so it can be undefined.
const save = defineTask({
    name: 'save',
    after: load,
    action: ctx => {
        check<Equal<typeof ctx.input, Rates | undefined>>();
        return ctx.input?.usd ?? 0;
    }
});
check<Equal<typeof save extends TaskRef<'save', number, undefined, Rates> ? true : false, true>>();

// A list: a record by parent name.
const report = defineTask({
    name: 'report',
    after: [load, save],
    action: ctx => {
        check<Equal<typeof ctx.input, { readonly load: Rates; readonly save: number } | undefined>>();
    }
});
void report;

// A plain name: unknown. A list mixing a ref and a name keeps the ref's type.
defineTask({ name: 'plain', after: 'load', action: ctx => check<Equal<typeof ctx.input, unknown>>() });
defineTask({
    name: 'mixed',
    after: [load, 'other'],
    action: ctx => check<Equal<typeof ctx.input, { readonly load: Rates; readonly other: unknown } | undefined>>()
});

// when: 'failed' gives undefined; 'finished' makes each value possibly undefined.
defineTask({ name: 'alert', after: [load, save], when: 'failed', action: ctx => check<Equal<typeof ctx.input, undefined>>() });
defineTask({ name: 'log', after: load, when: 'finished', action: ctx => check<Equal<typeof ctx.input, Rates | undefined>>() });
defineTask({
    name: 'audit',
    after: [load, save],
    when: 'finished',
    action: ctx => check<Equal<typeof ctx.input, { readonly load: Rates | undefined; readonly save: number | undefined } | undefined>>()
});

// Args are inferred from `args`, and undefined without it.
const mail = defineTask({ name: 'mail', schedule: { hours: 9 }, args: { to: 'ops' }, action: ctx => ctx.args.to });
check<Equal<typeof mail extends TaskRef<'mail', string, { to: string }, undefined> ? true : false, true>>();
defineTask({ name: 'no-args', schedule: { hours: 9 }, action: ctx => check<Equal<typeof ctx.args, undefined>>() });

// A widened name: string makes the record key string.
declare const anyName: string;
const loose = defineTask({ name: anyName, schedule: { every: 1 }, action: () => 1 });
defineTask({ name: 'x', after: [loose], action: ctx => check<Equal<typeof ctx.input, { readonly [x: string]: number } | undefined>>() });

// Refs work with add() and every method that takes a task name.
const scheduler = createScheduler().add(load).add(save).add(mail);
scheduler.get(load);
scheduler.pause(save);
scheduler.resume(save);
scheduler.update(mail, { args: { to: 'me' } });
scheduler.remove(mail);
void scheduler.trigger(save, { input: { usd: 1 } });
void scheduler.trigger(mail, { args: { to: 'someone' } });
void scheduler.trigger('save', { input: 'anything goes with a plain name' });
// @ts-expect-error: save's input is Rates
void scheduler.trigger(save, { input: 'not rates' });
// @ts-expect-error: mail's args are { to: string }
void scheduler.trigger(mail, { args: { to: 1 } });

// Inline add() keeps ctx.input unknown: use defineTask for typing.
scheduler.add({ name: 'inline', after: 'load', action: ctx => check<Equal<typeof ctx.input, unknown>>() });

// Misuse
// @ts-expect-error: a dependent task can't have a schedule
defineTask({ name: 'bad', after: load, schedule: { every: 1 }, action: () => 1 });
// @ts-expect-error: when only goes with after
defineTask({ name: 'bad', schedule: { every: 1 }, when: 'failed', action: () => 1 });
// @ts-expect-error: a task needs an action
defineTask({ name: 'bad', schedule: { every: 1 } });
