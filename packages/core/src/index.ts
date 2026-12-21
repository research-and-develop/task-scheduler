// Public API. Everything else under src/ is internal and may change without notice.

export { createScheduler } from './scheduler/create-scheduler.ts';
export type { Scheduler, StopOptions } from './scheduler/api.ts';
export type { SchedulerControls } from './scheduler/controls.ts';
export type { SettledOptions } from './scheduler/settled.ts';
export type { TriggerOptions } from './task/trigger-options.ts';
export type { TaskPatch } from './task/patch.ts';
export type { SchedulerOptions } from './scheduler/options.ts';
export type { SchedulerState } from './scheduler/lifecycle.ts';

export type {
    ActionContext,
    ActionFn,
    DependencyCondition,
    DependentTaskDefinition,
    LogInput,
    OverlapPolicy,
    ScheduledTaskDefinition,
    TaskDefinition,
    TaskTrigger
} from './task/types.ts';
export type { RetrySettings, TaskSnapshot, TaskStatus } from './task/snapshot.ts';
export { describeTrigger } from './task/describe-trigger.ts';
export { defineTask } from './task/define.ts';
export type { AfterInput, InputOf, TaskName, TaskRef } from './task/define.ts';
export type { PauseReason } from './task/task-state.ts';
export type { CatchUpPolicy } from './task/catch-up-options.ts';

export { parseSchedule } from './schedule/parse.ts';
export { MAX_PREVIEW_RUNS, nextRun, nextRuns } from './schedule/next-run.ts';
export type { NextRunOptions } from './schedule/next-run.ts';
export { describeSchedule } from './schedule/describe.ts';
export type {
    BoundsInput,
    DayName,
    DayOfWeek,
    DaysInput,
    FieldInput,
    MonthName,
    MonthsInput,
    NthInput,
    Schedule,
    ScheduleBounds,
    ScheduleInput
} from './schedule/types.ts';

export type { RunError, RunOutcome, RunRecord, RunSummary, RunTrigger } from './run/types.ts';
export type { HistoryPage, RunQuery, StoreQuery } from './run/query.ts';
export type { RetryInput } from './task/retry.ts';
export type { RunSkippedEvent, SchedulerEvent, SchedulerEventMap, SkipReason, TaskPausedEvent } from './events/event-map.ts';

export { parseDuration } from './time/duration.ts';
export type { DurationInput } from './time/duration.ts';
export { systemClock } from './time/clock.ts';
export type { Clock, SystemClockOptions, Timer, TimerOptions } from './time/clock.ts';
export type { Random } from './time/random.ts';

export { consoleLogger, silentLogger } from './log/logger.ts';
export type { ConsoleLoggerOptions, LogEntry, Logger, LogLevel } from './log/logger.ts';

export { MemoryStore } from './store/memory-store.ts';
export type { MemoryStoreOptions } from './store/memory-store.ts';
export { FileStore } from './store/file-store.ts';
export type { FileStoreOptions } from './store/file-store.ts';
export type { LeaseRequest, Store, StoreClaim, StoredTask, StorePage } from './store/store.ts';

export { ErrorCode, ScheduleError, TaskFailure, TaskSchedulerError } from './errors.ts';
export type { TaskSchedulerErrorOptions } from './errors.ts';
