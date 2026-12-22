/**
 * Compile-time checks of the public API. Not run by Vitest; `npm run typecheck` fails if any
 * `@ts-expect-error` stops being an error (or an allowed form stops compiling).
 */
import {
    createScheduler,
    describeSchedule,
    nextRun,
    nextRuns,
    type ActionContext,
    describeTrigger,
    type HistoryPage,
    type RetrySettings,
    type Store,
    type StorePage,
    type StoreQuery,
    type TaskPatch,
    type TaskSnapshot,
    type SettledOptions,
    type TriggerOptions,
    type DependencyCondition,
    type PauseReason,
    type RunError,
    type TaskPausedEvent,
    TaskFailure,
    type BoundsInput,
    type NthInput,
    type ScheduleBounds,
    type RunRecord,
    type SchedulerEventMap,
    type TaskDefinition,
    systemClock,
    type Clock,
    type TimerOptions,
    type LeaseRequest,
    type StoreClaim,
    type StoredTask,
    type CatchUpPolicy,
    type RunTrigger,
    type SkipReason,
    FileStore,
    type FileStoreOptions,
    ErrorCode
} from '../../src/index.ts';
import { createFakeClock, createMemoryStateStore, simulateCrash, storeContract, type ContractRunner, type FakeClock } from '../../src/testing.ts';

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

// catchUp and catchUpWithin go with `schedule` only, and a patch may only clear them
scheduler.add({ name: 'daily', schedule: { hours: 3 }, catchUp: 'once', catchUpWithin: '6h', action: () => 1 });
// @ts-expect-error: `catchUp` only goes with `schedule`
scheduler.add({ name: 'x', after: 'a', catchUp: 'once', action: () => 1 });
// @ts-expect-error: `catchUp` is 'skip' or 'once'
scheduler.add({ name: 'x', schedule: { hours: 3 }, catchUp: 'all', action: () => 1 });
const catchUpSnapshot: CatchUpPolicy | undefined = scheduler.get('daily')?.catchUp;
const withinMs: number | undefined = scheduler.get('daily')?.catchUpWithinMs;
void catchUpSnapshot;
void withinMs;
void scheduler.update('daily', { schedule: null, catchUp: null, catchUpWithin: null, after: 'a' });
// @ts-expect-error: update() can't set catchUp; it acts only at start()
void scheduler.update('daily', { catchUp: 'once' });
const catchUpTrigger: RunTrigger = 'catch-up';
const missedReason: SkipReason = 'missed';
void catchUpTrigger;
void missedReason;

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

// Day-of-month, month and cron-string schedules
scheduler
    .add({ name: 'monthly', schedule: { daysOfMonth: 1, hours: 6 }, action: () => 1 })
    .add({ name: 'yearly', schedule: { months: ['Jan', 7], daysOfMonth: '1,15' }, action: () => 1 })
    .add({ name: 'cron', schedule: { cron: '0 9 * * Mon-Fri' }, action: () => 1 });
// @ts-expect-error: cron strings go in `{ cron }`, not directly
scheduler.add({ name: 'x', schedule: '0 9 * * *', action: () => 1 });

// Days from the end of the month and the nth weekday
scheduler
    .add({ name: 'month-end', schedule: { daysOfMonth: 'L', hours: 18 }, action: () => 1 })
    .add({ name: 'ends', schedule: { daysOfMonth: [1, -1] }, action: () => 1 })
    .add({ name: 'last-friday', schedule: { days: 'Fri', nth: 'last', hours: 17 }, action: () => 1 })
    .add({ name: 'tuesdays', schedule: { days: 'Tue', nth: [2, 4] }, action: () => 1 })
    .add({ name: 'quartz', schedule: { cron: '0 17 * * FRI#L' }, action: () => 1 });
const nth: NthInput = [1, 'last'];
void nth;
// @ts-expect-error: nth is 1 to 5 or 'last'
scheduler.add({ name: 'x', schedule: { days: 'Fri', nth: 6 }, action: () => 1 });
// @ts-expect-error: one spelling only: 'last', not 'Last'
scheduler.add({ name: 'x', schedule: { days: 'Fri', nth: 'Last' }, action: () => 1 });

// Windows across midnight, and bounds on every repeating form
scheduler
    .add({ name: 'night', schedule: { between: '22:00-02:00', days: 'Fri', until: new Date(2027, 0, 1) }, action: () => 1 })
    .add({ name: 'advent', schedule: { every: '1h', from: '2026-12-01T09:00', until: '2026-12-24' }, action: () => 1 })
    .add({ name: 'four', schedule: { cron: '0 9 * * Mon', times: 4 }, action: () => 1 })
    .add({ name: 'start', schedule: { hours: 9, from: Date.now() }, action: () => 1 });
const bounds: BoundsInput = { from: new Date(), until: '2027-01-01', times: 3 };
const canonicalBounds: ScheduleBounds = { from: 0, until: 1, times: 2 };
void bounds;
void canonicalBounds;
// @ts-expect-error: times is a number
scheduler.add({ name: 'x', schedule: { every: '1h', times: '3' }, action: () => 1 });
const upcoming: Date[] = nextRuns({ cron: '@daily' }, 3);
const text: string = describeSchedule({ every: '5m' });
void upcoming;
void text;

// Retries, overlap and fan-in
scheduler
    .add({ name: 'r', schedule: { every: '1m' }, retry: { attempts: 3, delay: '10s', backoff: 'fixed' }, overlap: 'queue', action: () => 1 })
    .add({ name: 'f', after: ['a', 'b'], action: ctx => ctx.input });
// @ts-expect-error: unknown overlap policy
scheduler.add({ name: 'x', schedule: { every: 1 }, overlap: 'merge', action: () => 1 });
// @ts-expect-error: retry needs `attempts`
scheduler.add({ name: 'x', schedule: { every: 1 }, retry: { delay: '1s' }, action: () => 1 });

// Failure handling: when, retryable, pauseAfterFailures
scheduler
    .add({ name: 'alert', after: 'r', when: 'failed', overlap: 'queue', action: ctx => ctx.chain[0]?.error?.message })
    .add({ name: 'audit', after: ['a', 'b'], when: 'finished', action: ctx => ctx.chain.map(run => run.outcome) })
    .add({ name: 'sync', schedule: { every: '1m' }, pauseAfterFailures: 5, action: () => new TaskFailure('gone', { retryable: false }) });
const condition: DependencyCondition = 'finished';
const reason: PauseReason = 'failures';
void condition;
void reason;
scheduler.on('task:paused', (event: TaskPausedEvent) => event.reason === 'user');
const notRetryable: false | undefined = ({} as RunError).retryable;
void notRetryable;
// @ts-expect-error: `when` only goes with `after`
scheduler.add({ name: 'x', schedule: { every: 1 }, when: 'failed', action: () => 1 });
// @ts-expect-error: the values are past-tense verbs, not outcomes
scheduler.add({ name: 'x', after: 'a', when: 'failure', action: () => 1 });

// Runtime control
const manual: Promise<RunRecord | null> = scheduler.trigger('a');
void scheduler.trigger('save', { args: { to: 'me' }, input: [1, 2] });
const overrides: TriggerOptions = { args: undefined };
const waitOptions: SettledOptions = { signal: AbortSignal.timeout(1000) };
const allDone: Promise<void> = scheduler.settled(waitOptions);
void overrides;
void allDone;
// @ts-expect-error: settled takes an options object, not a timeout
void scheduler.settled(1000);

// update(): undefined leaves a key, null clears it
const snapshotAfter: TaskSnapshot = scheduler.update('sync', { schedule: { every: '5m' }, retry: null, timeout: undefined });
const patch: TaskPatch = { schedule: null, after: ['a', 'b'], when: 'finished', runOnStart: null };
void snapshotAfter;
void scheduler.update('report', patch);
scheduler.on('task:updated', (task: TaskSnapshot) => task.name);
// @ts-expect-error: a task's name can't change
scheduler.update('sync', { name: 'other' });
// @ts-expect-error: action can't be cleared
scheduler.update('sync', { action: null });

// Inspection: richer snapshots, describeTrigger, history pages
const shown = scheduler.get('sync');
const retrySettings: RetrySettings | undefined = shown?.retry;
const pauseInfo: { reason: PauseReason; at: Date } | undefined = shown?.pause;
const streak: number | undefined = shown?.consecutiveFailures;
const words: string = describeTrigger(shown!.trigger);
void [retrySettings, pauseInfo, streak, words, shown?.lastSuccess, shown?.lastFailure, shown?.timeoutMs];
const page: Promise<HistoryPage> = scheduler.history({ task: ['a', 'b'], trigger: 'manual', since: new Date(), limit: 50 });
void page.then(({ runs, next }) => [runs.length, next]);
const store: Store = {
    recordRun() {},
    listRuns: (query: StoreQuery): StorePage => ({ runs: [], ...(query.limit === 1 ? { next: 'opaque' } : {}) })
};
void store;
// @ts-expect-error: history returns a page, not an array
void scheduler.history().then(runs => runs.length);
// @ts-expect-error: since takes a Date
void scheduler.history({ since: '2026-01-01' });
const pausedNames: string[] = scheduler.pauseGroup('rates');
const cancelled: boolean = scheduler.cancel('run-id');
scheduler.pause('a');
scheduler.resume('a');
scheduler.remove('a');
scheduler.on('run:retrying', event => event.at.getTime() + event.attempt);
scheduler.on('run:skipped', event => event.reason satisfies 'overlap' | 'queue-full' | 'paused' | 'parent-failed' | 'updated' | 'missed');
void manual;
void pausedNames;
void cancelled;

// Clocks: a timer may ask not to keep the process alive; a custom clock may ignore the option.
const unrefOption: TimerOptions = { unref: true, elapsed: true };
// @ts-expect-error: elapsed is a boolean
const badElapsed: TimerOptions = { elapsed: 'yes' };
void badElapsed;
systemClock().setTimer(0, () => {}, unrefOption).cancel();
const customClock: Clock = { now: () => 0, setTimer: () => ({ cancel() {} }) };
void customClock;

// The fake clock: advance, jump (a frozen process) and setTime (a wall-clock step)
const fakeClock: FakeClock = createFakeClock(new Date(2026, 0, 5));
const asClock: Clock = fakeClock;
void asClock;
void fakeClock.advance('1h').then(() => fakeClock.jump('45s')).then(() => fakeClock.flush());
fakeClock.setTime(new Date(2026, 0, 5, 9));
fakeClock.setTime(0);
// @ts-expect-error: jump takes a duration
void fakeClock.jump(new Date());
const pending: number = fakeClock.pendingTimers();
void pending;

// The store contract runs on any runner with describe() and it()
const runner: ContractRunner = { describe: (_name, body) => body(), it: () => {} };
storeContract(runner, () => store);
// @ts-expect-error: createStore must return a store
storeContract(runner, () => 1);

// State stores: the four optional methods, sync or async
const stateStore: Store = {
    recordRun() {},
    listRuns: () => ({ runs: [] }),
    claim: async (request: LeaseRequest): Promise<StoreClaim> => ({ tasks: [], location: request.owner }),
    renew() {},
    saveTasks(_request: LeaseRequest, put: readonly StoredTask[], remove: readonly string[]) {
        void [put, remove];
    },
    release: async () => {}
};
const persistent = createScheduler({ store: stateStore, claimTimeout: '30s' });
createScheduler({ store: createMemoryStateStore({ historyLimit: 10 }) });
void simulateCrash(persistent);
const lockedCode: string = ErrorCode.STORE_LOCKED + ErrorCode.STORE_INVALID;
void lockedCode;
// @ts-expect-error: claimTimeout takes a duration
createScheduler({ claimTimeout: true });
// @ts-expect-error: a stored task's name is a string
const badTask: StoredTask = { name: 1, state: {} };
void badTask;

// FileStore: a state store in a directory
const fileOptions: FileStoreOptions = { dir: './data/scheduler', historyLimit: 50, flush: false };
const fileStore = new FileStore(fileOptions);
createScheduler({ store: fileStore });
const fileDir: string = fileStore.dir;
void fileDir;
// @ts-expect-error: FileStore needs a directory
new FileStore({ historyLimit: 5 });
const tookOver: StoreClaim = { tasks: [], tookOverFrom: { owner: 'host:1:abc', renewedAt: 0 } };
void tookOver;
