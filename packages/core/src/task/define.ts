import type { ScheduleInput } from '../schedule/types.ts';
import type { DurationInput } from '../time/duration.ts';
import type { CatchUpPolicy } from './catch-up-options.ts';
import type { RetryInput } from './retry.ts';
import type { ActionContext, DependencyCondition, OverlapPolicy } from './types.ts';

/** Module-private key for a ref's phantom types. Erasable: nothing exists at runtime. */
declare const types: unique symbol;

/**
 * A task as a typed handle: its `name`, plus the types of its result, args and input. `defineTask`
 * returns the definition typed as one. Every method that takes a task name also takes a ref, and
 * `after: ref` types the child's `ctx.input`. At runtime a ref is any object with a string `name`.
 */
export interface TaskRef<Name extends string = string, Result = unknown, Args = unknown, Input = unknown> {
    readonly name: Name;
    /** Types only; never set at runtime. */
    readonly [types]?: { readonly result: Result; readonly args: Args; readonly input: Input };
}

/** Any ref, whatever its types. */
export type AnyTaskRef = TaskRef<string, any, any, any>;
/** A task named by its name or a ref. */
export type TaskName = string | AnyTaskRef;
/** What `after` takes: a parent's name or ref, or a list of either. */
export type AfterInput = TaskName | readonly TaskName[];

type NameOf<P> = P extends string ? P : P extends TaskRef<infer N, any, any, any> ? N : never;
type ResultOf<P> = P extends TaskRef<string, infer R, any, any> ? R : unknown;
/** The result type of parent `N` among the parents `P` (`unknown` for a parent given by plain name). */
type ResultNamed<P, N> = P extends TaskRef<string, infer R, any, any> ? (NameOf<P> extends N ? R : never) : P extends N ? unknown : never;
type OrUndefined<T, When> = [When] extends ['finished'] ? T | undefined : T;

/**
 * `ctx.input` of a task that runs `after` the parents `A`, when `When`:
 * - one ref: its result; a plain name: `unknown`;
 * - a list: a record with each parent's result under its name;
 * - `when: 'finished'`: each result may be `undefined` (that parent failed);
 * - `when: 'failed'`: always `undefined`.
 */
export type InputOf<A, When = 'succeeded'> = [When] extends ['failed']
    ? undefined
    : A extends readonly TaskName[]
      ? { readonly [N in NameOf<A[number]>]: OrUndefined<ResultNamed<A[number], N>, When> }
      : OrUndefined<ResultOf<A>, When>;

/** The `trigger()` options a task takes: typed by a ref, `unknown` by a plain name. */
export type TriggerOptionsFor<T> = T extends TaskRef<string, any, infer Args, infer Input>
    ? { readonly args?: Args; readonly input?: Input }
    : { readonly args?: unknown; readonly input?: unknown };

interface DefinitionBase<Name extends string, Args> {
    readonly name: Name;
    readonly args?: Args;
    readonly group?: string;
    readonly timeout?: DurationInput;
    readonly retry?: RetryInput;
    readonly overlap?: OverlapPolicy;
    readonly pauseAfterFailures?: number;
}

/** A scheduled task as `defineTask` reads it. */
export interface ScheduledDefinition<Name extends string, Result, Args> extends DefinitionBase<Name, Args> {
    readonly schedule: ScheduleInput;
    readonly runOnStart?: boolean;
    readonly catchUp?: CatchUpPolicy;
    readonly catchUpWithin?: DurationInput;
    readonly after?: never;
    readonly when?: never;
    readonly action: (ctx: ActionContext<Args, undefined>) => Result | Promise<Result>;
}

/** A dependent task as `defineTask` reads it: `ctx.input` follows `after` and `when`. */
export interface DependentDefinition<Name extends string, Result, Args, A extends AfterInput, When extends DependencyCondition | undefined>
    extends DefinitionBase<Name, Args> {
    readonly after: A;
    readonly when?: When;
    readonly schedule?: never;
    readonly runOnStart?: never;
    readonly catchUp?: never;
    readonly catchUpWithin?: never;
    readonly action: (ctx: ActionContext<Args, InputOf<A, When>>) => Result | Promise<Result>;
}

/**
 * Types a task definition and returns it unchanged, so it can be passed to `add()` and used as a typed
 * handle: `after: load` gives the child `ctx.input` typed as `load`'s result, and `trigger(save, { input })`
 * checks `input`. The name is inferred as a literal, the result from the action, and `args` from `args`
 * (`undefined` without it). Validation happens in `add()`, as for any definition.
 *
 * ```ts
 * const load = defineTask({ name: 'load', schedule: { every: '5m' }, action: async () => fetchRates() });
 * const save = defineTask({ name: 'save', after: load, action: ctx => store(ctx.input) }); // ctx.input: Rates | undefined
 * scheduler.add(load).add(save);
 * ```
 */
export function defineTask<
    const Name extends string,
    Result,
    Args = undefined,
    const A extends AfterInput = never,
    When extends DependencyCondition | undefined = undefined
>(
    definition: [A] extends [never] ? ScheduledDefinition<Name, Result, Args> : DependentDefinition<Name, Result, Args, A, When>
): typeof definition & TaskRef<Name, Awaited<Result>, Args, [A] extends [never] ? undefined : InputOf<A, When>> {
    return definition as typeof definition & TaskRef<Name, Awaited<Result>, Args, never>;
}

/** The name of a task given by name or ref. Anything else comes back as is, for the caller's own check to reject. */
export function taskName(task: unknown): string {
    if (typeof task === 'object' && task !== null && typeof (task as { name?: unknown }).name === 'string') {
        return (task as { name: string }).name;
    }
    return task as string;
}
