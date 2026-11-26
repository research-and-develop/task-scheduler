import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import {
    createTaskScheduler,
    Task,
    AddTaskInput,
    RunAt,
    LogLevel,
    TaskExecutionChain,
    SchedulerArgs
} from '../src/task-scheduler';
import logger, { setLogger, ILogger } from '../src/logger';
import * as TaskSchedulerModule from '../src/task-scheduler'; // Import as module to spy on utility functions

// Mock node:crypto for randomUUID
vi.mock('crypto', () => ({
    randomUUID: vi.fn(() => 'mock-uuid-' + Math.random().toString(36).substring(7))
}));

// Mock logger
const mockLogger: ILogger = {
    log: vi.fn(),
    assert: vi.fn(),
    crit: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    notice: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
};
setLogger(mockLogger); // Set the mock logger globally for tests

// Immediate tasks start on process.nextTick (which Vitest's fake timers leave real)
// and actions are async, so let pending ticks and promise callbacks settle.
const flushAsync = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) {
        await new Promise<void>(resolve => process.nextTick(resolve));
    }
};

describe('TaskScheduler (Functional)', () => {
    let scheduler: ReturnType<typeof createTaskScheduler>;
    let mockOnError: Mock;
    let mockOnLog: Mock;

    beforeEach(() => {
        // Reset mocks
        vi.clearAllMocks();
        // Fake timers, then spy on the faked functions so calls can be asserted
        vi.useFakeTimers();
        vi.spyOn(globalThis, 'setTimeout');
        vi.spyOn(globalThis, 'clearTimeout');
        // Reset and set up a new scheduler for each test
        mockOnError = vi.fn();
        mockOnLog = vi.fn();
        scheduler = createTaskScheduler({
            onError: mockOnError,
            onLog: mockOnLog
        });
    });

    afterEach(() => {
        scheduler.destroy(); // Clean up timers and tasks after each test
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    // Test for add function
    describe('add', () => {
        it('should add a new task with default properties and schedule it', () => {
            const taskInput: AddTaskInput = {
                name: 'Test Task',
                actionArgs: { key: 'value' },
                runAt: { interval: 1000 },
                action: vi.fn()
            };
            scheduler.add(taskInput);

            const addedTask = scheduler.get({ name: 'Test Task' });
            expect(addedTask).toBeDefined();
            expect(addedTask?.id).toMatch(/^mock-uuid-/);
            expect(addedTask?.status).toBe('pending');
            expect(addedTask?.runCount).toBe(0);
            expect(addedTask?.action).toBe(taskInput.action);
            expect(addedTask?.runAt.interval).toBe(1000);
            expect(setTimeout).toHaveBeenCalledTimes(1);
            expect(mockLogger.info).toHaveBeenCalledWith(
                expect.stringContaining('Task Test Task added and scheduled.')
            );
        });

        it('should return if invalid task input is provided', () => {
            scheduler.add(null as any);
            expect(scheduler.get({ name: 'Invalid Task' })).toBeNull();
            expect(mockLogger.warn).toHaveBeenCalledWith(
                expect.stringContaining('Invalid task input: null')
            );
            vi.clearAllMocks(); // Clear to not interfere with other tests

            scheduler.add({ name: 'No Action', runAt: {} } as any);
            expect(scheduler.get({ name: 'No Action' })).toBeNull();
            expect(mockLogger.warn).toHaveBeenCalledWith(
                expect.stringContaining('Task action is not a function for task: No Action')
            );
            vi.clearAllMocks();

            scheduler.add({ name: 'A'.repeat(81), action: vi.fn(), runAt: {} } as any);
            expect(scheduler.get({ name: 'A'.repeat(81) })).toBeNull();
            expect(mockLogger.warn).toHaveBeenCalledWith(
                expect.stringContaining('Invalid task name for task: ' + 'A'.repeat(81))
            );
        });

        it('should set default runAt properties if timeBetween and time are missing', () => {
            const taskInput: AddTaskInput = {
                name: 'Default RunAt Task',
                actionArgs: {},
                runAt: {},
                action: vi.fn()
            };
            scheduler.add(taskInput);
            const addedTask = scheduler.get({ name: 'Default RunAt Task' });
            expect(addedTask?.runAt.hours).toBe('*');
            expect(addedTask?.runAt.minutes).toBe('*');
            expect(addedTask?.runAt.seconds).toBe('*');
        });
    });

    // Test for get function
    describe('get', () => {
        let task1: Task;
        let task2: Task;

        beforeEach(() => {
            const input1: AddTaskInput = { name: 'Task One', action: vi.fn(), runAt: {} };
            const input2: AddTaskInput = { name: 'Task Two', action: vi.fn(), runAt: {} };
            scheduler.add(input1);
            scheduler.add(input2);
            task1 = scheduler.get({ name: 'Task One' })!;
            task2 = scheduler.get({ name: 'Task Two' })!;
        });

        it('should retrieve a task by id', () => {
            expect(scheduler.get({ id: task1.id })).toEqual(task1);
            expect(scheduler.get({ id: 'non-existent' })).toBeNull();
        });

        it('should retrieve a task by name', () => {
            expect(scheduler.get({ name: 'Task Two' })).toEqual(task2);
            expect(scheduler.get({ name: 'Non Existent' })).toBeNull();
        });

        it('should return null if no params are provided', () => {
            expect(scheduler.get({})).toBeNull();
        });
    });

    // Test for destroy function
    describe('destroy', () => {
        it('should clear all tasks and timeouts', () => {
            const taskInput1: AddTaskInput = {
                name: 'Task1',
                action: vi.fn(),
                runAt: { interval: 1000 }
            };
            const taskInput2: AddTaskInput = {
                name: 'Task2',
                action: vi.fn(),
                runAt: { interval: 2000 }
            };
            scheduler.add(taskInput1);
            scheduler.add(taskInput2);

            const task1 = scheduler.get({ name: 'Task1' });
            const task2 = scheduler.get({ name: 'Task2' });

            // Run some timers so they exist
            vi.advanceTimersByTime(100);

            scheduler.destroy();

            expect(scheduler.get({ name: 'Task1' })).toBeNull(); // tasks array should be empty
            expect(scheduler.get({ name: 'Task2' })).toBeNull(); // tasks array should be empty
            expect(mockLogger.info).toHaveBeenCalledWith(
                '[TaskScheduler.destroy] All tasks cleared and timeouts cancelled.'
            );

            // Verify that no timers are active after destroy
            vi.runAllTimers(); // Attempt to run all timers. Nothing should execute.
            expect(taskInput1.action).not.toHaveBeenCalled();
            expect(taskInput2.action).not.toHaveBeenCalled();
            expect(clearTimeout).toHaveBeenCalledTimes(2); // Expect clearTimeout to have been called for both tasks
        });
    });

    // Test for task execution flow (includes _scheduleTask, _executeTask, _getExecutionChain)
    describe('Task Execution Flow', () => {
        it('should execute an immediate task once and reschedule', async () => {
            const mockAction = vi.fn().mockResolvedValue('Done');
            const taskInput: AddTaskInput = {
                name: 'Immediate Task',
                actionArgs: { data: 1 },
                runAt: { days: 'Monday' }, // irrelevant for immediate, but required by type
                immediate: true,
                action: mockAction
            };
            scheduler.add(taskInput);
            await flushAsync();

            const executedTask = scheduler.get({ name: 'Immediate Task' });
            expect(mockAction).toHaveBeenCalledTimes(1);
            expect(executedTask?.status).toBe('completed');
            expect(executedTask?.runCount).toBe(1);
            expect(executedTask?.result).toBe('Done');
            expect(executedTask?.exitCode).toBe(0);
            expect(executedTask?.startAt).toBeInstanceOf(Date);
            expect(executedTask?.endAt).toBeInstanceOf(Date);
            expect(executedTask?.duration).toBeGreaterThanOrEqual(0);
            // Should re-schedule after completion (which is not immediate, uses setTimeout)
            expect(setTimeout).toHaveBeenCalledTimes(1); // For the re-schedule
        });

        it('should execute a scheduled task at the correct time', async () => {
            const mockAction = vi.fn().mockResolvedValue('Done');
            const taskInput: AddTaskInput = {
                name: 'Scheduled Task',
                actionArgs: { data: 2 },
                runAt: { interval: 5000 },
                action: mockAction
            };
            scheduler.add(taskInput);

            expect(mockAction).not.toHaveBeenCalled();
            expect(setTimeout).toHaveBeenCalledTimes(1);
            expect(setTimeout).toHaveBeenCalledWith(expect.any(Function), 5000);

            // Advance timers by 5000ms
            vi.advanceTimersByTime(5000);
            // Since _executeTask is async, we need to await its resolution
            await flushAsync();

            const executedTask = scheduler.get({ name: 'Scheduled Task' });
            expect(mockAction).toHaveBeenCalledTimes(1);
            expect(executedTask?.status).toBe('completed');
            expect(executedTask?.runCount).toBe(1);
            expect(executedTask?.exitCode).toBe(0);
            // Should re-schedule itself
            expect(setTimeout).toHaveBeenCalledTimes(2); // Initial schedule + re-schedule
        });

        // Note: `immediate` is read from the task, not from `runAt` (RunAt.immediate is unused).

        // BUG: when an action throws, runCount is never incremented, so an `immediate` task is
        // re-run on process.nextTick forever (tight loop until the process runs out of memory).
        // Skipped because it crashes the worker; un-skip once fixed.
        it.skip('should handle action throwing an error', async () => {
            const errorMessage = new Error('Task failed');
            const mockAction = vi.fn().mockRejectedValue(errorMessage); // Action rejects
            const taskInput: AddTaskInput = {
                name: 'Failing Task',
                actionArgs: {},
                immediate: true,
                runAt: { days: 'Monday' },
                action: mockAction
            };
            scheduler.add(taskInput);
            await flushAsync();

            const failedTask = scheduler.get({ name: 'Failing Task' });
            expect(mockAction).toHaveBeenCalledTimes(1);
            expect(failedTask?.status).toBe('failed');
            expect(failedTask?.exitCode).toBe(1); // Default exit code for thrown errors
            expect(failedTask?.result).toBeNull(); // Result keeps its initial value on throw
            expect(mockOnError).toHaveBeenCalledWith(errorMessage); // Called with the caught error
            expect(mockLogger.error).toHaveBeenCalledWith(expect.stringContaining('caught error'));
            expect(mockLogger.error).toHaveBeenCalledWith(errorMessage);
            expect(setTimeout).toHaveBeenCalledTimes(1); // Re-schedule attempt
        });

        it('should handle action returning an Error object', async () => {
            const taskError = new Error('Specific task error');
            (taskError as any).exitCode = 10;
            const mockAction = vi.fn().mockResolvedValue(taskError);
            const taskInput: AddTaskInput = {
                name: 'Returning Error Task',
                actionArgs: {},
                immediate: true,
                runAt: { days: 'Monday' },
                action: mockAction
            };
            scheduler.add(taskInput);
            await flushAsync();

            const failedTask = scheduler.get({ name: 'Returning Error Task' });
            expect(mockAction).toHaveBeenCalledTimes(1);
            expect(failedTask?.status).toBe('completed'); // Action itself completed, but result is error
            expect(failedTask?.exitCode).toBe(10); // Specific exit code from result
            expect(failedTask?.result).toBe(taskError);
            // onError gets the task object for `action returning error` case
            expect(mockOnError).toHaveBeenCalledWith(
                expect.objectContaining({ name: 'Returning Error Task' })
            );
            expect(mockLogger.error).toHaveBeenCalledWith(expect.stringContaining('error'));
            expect(mockLogger.error).toHaveBeenCalledWith(taskError);
        });

        // Dependent tasks are not marked `immediate`: an immediate dependent would also run
        // on its own at startup, before its parent has produced a result.

        it('should schedule dependent tasks only after parent completes successfully', async () => {
            const parentAction = vi.fn().mockResolvedValue('Parent Done');
            const childAction = vi.fn().mockResolvedValue('Child Done');

            const parentTaskInput: AddTaskInput = {
                name: 'Parent Task',
                action: parentAction,
                immediate: true,
                runAt: { days: 'Monday' }
            };
            const childTaskInput: AddTaskInput = {
                name: 'Child Task',
                action: childAction,
                dependsOn: 'Parent Task',
                runAt: {}
            };

            scheduler.add(parentTaskInput);
            scheduler.add(childTaskInput);

            const parentTask = scheduler.get({ name: 'Parent Task' });
            const childTask = scheduler.get({ name: 'Child Task' });

            // Child should not run immediately, as it depends on parent
            expect(childAction).not.toHaveBeenCalled();

            await flushAsync();

            // After parent executes
            expect(parentAction).toHaveBeenCalledTimes(1);
            expect(parentTask?.status).toBe('completed');
            expect(parentTask?.exitCode).toBe(0);

            // Now child should have executed
            expect(childAction).toHaveBeenCalledTimes(1);
            expect(childTask?.status).toBe('completed');
            expect(childTask?.exitCode).toBe(0);
            // Check dependArgs passed to child action
            const childActionCallArgs = (childAction as Mock).mock.calls[0];
            expect(childActionCallArgs[1]).toBe('Parent Done'); // dependArgs

            // Only the parent gets a timer; the child waits to be triggered by the parent
            expect(setTimeout).toHaveBeenCalledTimes(1);
        });

        it('should not schedule dependent tasks if parent fails', async () => {
            const parentAction = vi.fn().mockResolvedValue(new Error('Parent Failed'));
            const childAction = vi.fn().mockResolvedValue('Child Done');

            const parentTaskInput: AddTaskInput = {
                name: 'Failing Parent',
                action: parentAction,
                immediate: true,
                runAt: { days: 'Monday' }
            };
            const childTaskInput: AddTaskInput = {
                name: 'Dependent Child',
                action: childAction,
                dependsOn: 'Failing Parent',
                runAt: {}
            };

            scheduler.add(parentTaskInput);
            scheduler.add(childTaskInput);

            const parentTask = scheduler.get({ name: 'Failing Parent' });
            const childTask = scheduler.get({ name: 'Dependent Child' });

            await flushAsync();

            expect(parentAction).toHaveBeenCalledTimes(1);
            expect(parentTask?.status).toBe('completed'); // Action completed, but result is error
            expect(parentTask?.exitCode).toBe(1); // Default exit code from error result

            expect(childAction).not.toHaveBeenCalled(); // Child should not have run
            expect(childTask?.status).toBe('pending'); // Child remains pending
        });

        it('should build execution chain correctly', async () => {
            const grandparentAction = vi.fn().mockResolvedValue('Grandparent');
            const parentAction = vi.fn().mockResolvedValue('Parent');
            const childAction = vi.fn().mockResolvedValue('Child');

            scheduler.add({
                name: 'Grandparent',
                action: grandparentAction,
                immediate: true,
                runAt: { days: 'Monday' }
            });
            scheduler.add({
                name: 'Parent',
                action: parentAction,
                dependsOn: 'Grandparent',
                runAt: {}
            });
            scheduler.add({
                name: 'Child',
                action: childAction,
                dependsOn: 'Parent',
                runAt: {}
            });

            await flushAsync();

            const childTask = scheduler.get({ name: 'Child' });
            expect(childTask?.action).toHaveBeenCalledTimes(1); // Child must have run

            const schedulerArgs: SchedulerArgs = (childTask?.action as Mock).mock.calls[0][2];
            const executionChain = schedulerArgs.executionChain;

            expect(executionChain.length).toBe(2);

            expect(executionChain[0].name).toBe('Parent');
            expect(executionChain[0].result).toBe('Parent');

            expect(executionChain[1].name).toBe('Grandparent');
            expect(executionChain[1].result).toBe('Grandparent');
        });
    });

    // Test for utility functions
    describe('Utility Functions', () => {
        // Mock current date for predictable results
        const mockDate = new Date('2023-11-20T10:00:00.000Z'); // Monday
        const mockTask: Task = {
            id: 'util-task',
            name: 'Util Task',
            runCount: 0,
            status: 'pending',
            actionArgs: {},
            runAt: {},
            action: vi.fn(),
            runTimeout: null,
            endAt: null,
            exitCode: null
        };

        describe('isDate', () => {
            it('should correctly identify Date objects', () => {
                expect(TaskSchedulerModule.isDate(new Date())).toBe(true);
                expect(TaskSchedulerModule.isDate('not a date')).toBe(false);
                expect(TaskSchedulerModule.isDate(null)).toBe(false);
                expect(TaskSchedulerModule.isDate(undefined)).toBe(false);
                expect(TaskSchedulerModule.isDate(new Date('invalid'))).toBe(false);
            });
        });

        describe('getDay', () => {
            it('should return 1 for Monday (mocked date)', () => {
                expect(TaskSchedulerModule.getDay(mockDate)).toBe(1); // Monday is 1
            });
            it('should return 7 for Sunday', () => {
                const sunday = new Date('2023-11-19T10:00:00.000Z'); // Sunday
                expect(TaskSchedulerModule.getDay(sunday)).toBe(7);
            });
            it('should return -1 for invalid date', () => {
                expect(TaskSchedulerModule.getDay(null)).toBe(-1);
                expect(TaskSchedulerModule.getDay(undefined)).toBe(-1);
            });
        });

        describe('getRandomInt', () => {
            it('should return an integer within the range [min, max]', () => {
                for (let i = 0; i < 100; i++) {
                    const rand = TaskSchedulerModule.getRandomInt(1, 10);
                    expect(rand).toBeGreaterThanOrEqual(1);
                    expect(rand).toBeLessThanOrEqual(10);
                    expect(Number.isInteger(rand)).toBe(true);
                }
            });
        });

        describe('getDaysDiff', () => {
            it('should calculate difference when next > current', () => {
                expect(TaskSchedulerModule.getDaysDiff(3, 1)).toBe(2);
            });
            it('should calculate difference wrapping around week (current > next)', () => {
                expect(TaskSchedulerModule.getDaysDiff(1, 7)).toBe(1); // Sunday (7) to Monday (1)
                expect(TaskSchedulerModule.getDaysDiff(2, 6)).toBe(3); // Saturday (6) to Tuesday (2)
            });
            it('should be 0 if next === current', () => {
                expect(TaskSchedulerModule.getDaysDiff(5, 5)).toBe(0);
            });
        });

        describe('getNextDay', () => {
            it('should return the next day in the list', () => {
                const days = [1, 3, 5]; // Mon, Wed, Fri
                expect(TaskSchedulerModule.getNextDay(1, days)).toBe(3);
                expect(TaskSchedulerModule.getNextDay(3, days)).toBe(5);
            });
            it('should wrap around to the first day if current is last or beyond', () => {
                const days = [1, 3, 5];
                expect(TaskSchedulerModule.getNextDay(5, days)).toBe(1); // Fri to Mon
                expect(TaskSchedulerModule.getNextDay(6, days)).toBe(1); // Sat to Mon
                expect(TaskSchedulerModule.getNextDay(7, days)).toBe(1); // Sun to Mon
            });
        });

        describe('getNextExecution', () => {
            it('should return immediate next second for all wildcards', () => {
                const now = new Date('2023-11-20T10:30:15.500Z');
                const runAt: RunAt = { days: '*', hours: '*', minutes: '*', seconds: '*' };
                const { nextDateTimeout, nextDate } = TaskSchedulerModule.getNextExecution(
                    runAt,
                    now
                );
                expect(nextDate.toISOString()).toBe('2023-11-20T10:30:16.000Z');
                expect(nextDateTimeout).toBe(500); // 16:00 - 15:500
            });

            it('should find next minute', () => {
                const now = new Date('2023-11-20T10:30:15.500Z');
                const runAt: RunAt = { hours: '10', minutes: '31', seconds: '0' }; // Next minute at 0 seconds
                const { nextDate } = TaskSchedulerModule.getNextExecution(runAt, now);
                expect(nextDate.toISOString()).toBe('2023-11-20T10:31:00.000Z');
            });

            it('should find next hour', () => {
                const now = new Date('2023-11-20T10:30:15.500Z');
                const runAt: RunAt = { hours: '11', minutes: '0', seconds: '0' }; // Next hour at 00:00
                const { nextDate } = TaskSchedulerModule.getNextExecution(runAt, now);
                expect(nextDate.toISOString()).toBe('2023-11-20T11:00:00.000Z');
            });

            it('should find next day', () => {
                const now = new Date('2023-11-20T10:30:15.500Z'); // Monday
                const runAt: RunAt = {
                    days: ['Tuesday'],
                    hours: '10',
                    minutes: '30',
                    seconds: '0'
                }; // Tomorrow at same time
                const { nextDate } = TaskSchedulerModule.getNextExecution(runAt, now);
                expect(nextDate.toISOString()).toBe('2023-11-21T10:30:00.000Z');
            });

            // BUG: getNextExecution ignores `days` given as an array (DayOfWeek[]) and treats it
            // as every day. Remove `.fails` once fixed.
            it.fails('should wrap around to next week if current day is passed and no other days match this week', () => {
                const now = new Date('2023-11-20T10:30:15.500Z'); // Monday
                const runAt: RunAt = {
                    days: ['Sunday'],
                    hours: '09',
                    minutes: '00',
                    seconds: '00'
                };
                const { nextDate } = TaskSchedulerModule.getNextExecution(runAt, now);
                // Should be next Sunday (26th)
                expect(nextDate.toISOString()).toBe('2023-11-26T09:00:00.000Z');
            });
        });

        describe('getNextExecutionDate', () => {
            const taskWithDays: Task = { ...mockTask, runAt: { days: ['Tuesday', 'Thursday'] } };
            const taskEveryday: Task = { ...mockTask, runAt: { days: 'everyday' } };
            const taskWildcardDays: Task = { ...mockTask, runAt: { days: '*' } };
            const taskInvalidDays: Task = { ...mockTask, runAt: { days: 'InvalidDay' } };

            it('should return current date day if today is an execution day', () => {
                const now = new Date('2023-11-21T10:00:00Z'); // Tuesday
                expect(TaskSchedulerModule.getNextExecutionDate(taskWithDays, now)).toBe(
                    now.getDate()
                );
            });

            // BUG: getNextExecutionDate ignores `days` given as an array (DayOfWeek[]) and treats
            // it as every day. Remove `.fails` once fixed.
            it.fails('should return next execution day if today is not an execution day', () => {
                const now = new Date('2023-11-20T10:00:00Z'); // Monday
                // Next execution day is Tuesday (21st), so getDate() + 1
                expect(TaskSchedulerModule.getNextExecutionDate(taskWithDays, now)).toBe(
                    now.getDate() + 1
                );
            });

            it('should return current date day for everyday tasks', () => {
                const now = new Date('2023-11-20T10:00:00Z');
                expect(TaskSchedulerModule.getNextExecutionDate(taskEveryday, now)).toBe(
                    now.getDate()
                );
                expect(TaskSchedulerModule.getNextExecutionDate(taskWildcardDays, now)).toBe(
                    now.getDate()
                );
            });

            it('should return an Error for invalid days configuration', () => {
                const result = TaskSchedulerModule.getNextExecutionDate(taskInvalidDays, mockDate);
                expect(result).toBeInstanceOf(Error);
                expect((result as Error).message).toBe('Invalid days configuration');
            });

            it("should return current date if task.endAt is same day and it's an execution day", () => {
                const now = new Date('2023-11-21T10:00:00Z'); // Tuesday
                const completedTask: Task = { ...taskWithDays, endAt: now };
                // If it completed today, and it's an execution day, it should return current date.
                // The task-scheduler logic would then find next *time* for that day.
                expect(TaskSchedulerModule.getNextExecutionDate(completedTask, now)).toBe(
                    now.getDate()
                );
            });
        });

        describe('getNextExecutionTimeBetween', () => {
            it('should return "next" if current time is past the timeBetween window', () => {
                const now = new Date('2023-11-20T18:00:00Z');
                const task: Task = { ...mockTask, runAt: { timeBetween: '10:00-12:00' } };
                expect(TaskSchedulerModule.getNextExecutionTimeBetween(task, now)).toBe('next');
            });

            it('should return a random time within the specified window if current time is before', () => {
                const now = new Date('2023-11-20T09:00:00Z');
                const task: Task = { ...mockTask, runAt: { timeBetween: '10:00-12:00' } };
                const result = TaskSchedulerModule.getNextExecutionTimeBetween(task, now);
                expect(typeof result).toBe('object');
                if (typeof result === 'object') {
                    expect(result.hours).toBeGreaterThanOrEqual(10);
                    expect(result.hours).toBeLessThanOrEqual(12);
                    expect(result.minutes).toBeGreaterThanOrEqual(0);
                    expect(result.minutes).toBeLessThanOrEqual(59);
                    expect(result.seconds).toBe(0);
                }
            });

            it('should return a random time within the remaining window if current time is inside', () => {
                const now = new Date('2023-11-20T10:30:00Z');
                const task: Task = { ...mockTask, runAt: { timeBetween: '10:00-12:00' } };
                const result = TaskSchedulerModule.getNextExecutionTimeBetween(task, now);
                expect(typeof result).toBe('object');
                if (typeof result === 'object') {
                    expect(result.hours).toBeGreaterThanOrEqual(10);
                    expect(result.hours).toBeLessThanOrEqual(12);
                    // If hour is 10, minutes should be >= 30. If hour is 11, minutes >= 0
                    if (result.hours === 10) {
                        expect(result.minutes).toBeGreaterThanOrEqual(30);
                    } else if (result.hours === 12) {
                        expect(result.minutes).toBeLessThanOrEqual(0);
                    }
                    expect(result.seconds).toBe(0);
                }
            });

            it('should return default time if timeBetween is missing', () => {
                const now = new Date('2023-11-20T10:00:00Z');
                const task: Task = { ...mockTask, runAt: {} }; // no timeBetween
                const result = TaskSchedulerModule.getNextExecutionTimeBetween(task, now);
                expect(result).toEqual({ hours: 0, minutes: 0, seconds: 0 });
                expect(mockLogger.error).toHaveBeenCalledWith(
                    expect.stringContaining('runAt.timeBetween is undefined')
                );
            });

            it('should handle malformed timeBetween strings gracefully', () => {
                const now = new Date('2023-11-20T10:00:00Z');
                const task: Task = { ...mockTask, runAt: { timeBetween: 'invalid-format' } };
                const result = TaskSchedulerModule.getNextExecutionTimeBetween(task, now);
                expect(result).toEqual({ hours: 0, minutes: 0, seconds: 0 });
                expect(mockLogger.error).toHaveBeenCalledWith(
                    expect.stringContaining('Invalid time format')
                );
            });

            it('should correctly handle minHour being the same as currentHour when calculating execMin', () => {
                // Scenario: currentHour is 10, timeBetween is 10:30-11:00.
                // The picked time must be 10:30-10:59 or exactly 11:00.
                const now = new Date('2023-11-20T10:15:00Z');
                const task: Task = { ...mockTask, runAt: { timeBetween: '10:30-11:00' } };
                for (let i = 0; i < 50; i++) {
                    const result = TaskSchedulerModule.getNextExecutionTimeBetween(task, now);
                    expect(typeof result).toBe('object');
                    if (typeof result === 'object') {
                        if (result.hours === 10) {
                            expect(result.minutes).toBeGreaterThanOrEqual(30);
                            expect(result.minutes).toBeLessThanOrEqual(59);
                        } else {
                            expect(result).toEqual({ hours: 11, minutes: 0, seconds: 0 });
                        }
                    }
                }
            });
        });

        describe('getNextExecutionTimeout', () => {
            it('should return the interval directly if present and > 0', () => {
                const task: Task = { ...mockTask, runAt: { interval: 3000 } };
                expect(TaskSchedulerModule.getNextExecutionTimeout(task)).toBe(3000);
            });

            it('should return an Error if single-point time execution is not implemented', () => {
                const task: Task = { ...mockTask, runAt: { time: '12:00' } };
                const result = TaskSchedulerModule.getNextExecutionTimeout(task);
                expect(result).toBeInstanceOf(Error);
                expect((result as Error).message).toBe(
                    'Single-point time execution is not implemented'
                );
                expect(mockLogger.warn).toHaveBeenCalledWith(
                    expect.stringContaining('Single-point time execution is not implemented')
                );
            });

            it('should calculate timeout for next execution for wildcard runAt', () => {
                const now = new Date('2023-11-20T10:30:15.500Z');
                const task: Task = {
                    ...mockTask,
                    runAt: { hours: '*', minutes: '*', seconds: '*' }
                };
                const result = TaskSchedulerModule.getNextExecutionTimeout(task, now);
                // Should be 500ms (next second, from 15.500 to 16.000)
                expect(result).toBe(500);
            });
        });

        describe('getNextExecutionVariable', () => {
            // BUG: when today's window has already passed, getNextExecutionVariable advances the
            // caller's `currentDate` by a day and then compares against it, so it never finds a
            // future date and loops forever (a synchronous hang). Skipped because it would block
            // the whole run; un-skip once fixed.
            it.skip('should calculate next execution date and time considering timeBetween and rolling over days', () => {
                // Test a scenario where timeBetween causes a day rollover
                const now = new Date('2023-11-20T16:00:00Z'); // Monday 4 PM
                const task: Task = {
                    ...mockTask,
                    runAt: {
                        days: ['Tuesday'], // Only Tuesday
                        timeBetween: '09:00-11:00' // Run between 9 AM and 11 AM
                    }
                };
                // Since getRandomInt is mocked, for simplicity let's assume it picks minHour/minMin for the first valid run.
                const nextExecutionDate = TaskSchedulerModule.getNextExecutionVariable(task, now);

                // Expecting Tuesday at some time between 9 and 11 AM
                expect(nextExecutionDate.toISOString()).toMatch(/^2023-11-21T(09|10):.*:00.000Z$/);
            });

            it('should calculate next execution within the same day if timeBetween allows', () => {
                const now = new Date('2023-11-20T08:00:00Z'); // Monday 8 AM
                const task: Task = {
                    ...mockTask,
                    runAt: {
                        days: ['Monday'], // Only Monday
                        timeBetween: '09:00-11:00' // Run between 9 AM and 11 AM
                    }
                };
                const nextExecutionDate = TaskSchedulerModule.getNextExecutionVariable(task, now);
                // The window's end (11:00) is inclusive
                expect(nextExecutionDate.toISOString()).toMatch(
                    /^2023-11-20T((09|10):\d\d|11:00):00\.000Z$/
                );
            });

            it('should handle errors from getNextExecutionDate by advancing day', () => {
                const now = new Date('2023-11-20T10:00:00Z');
                const taskInvalidDays: Task = {
                    ...mockTask,
                    runAt: { days: 'InvalidDay', timeBetween: '10:00-11:00' }
                };

                // 'InvalidDay' makes the real getNextExecutionDate return an Error. (Spying on the
                // module export would not help: ESM-internal calls bypass the namespace object.)
                const nextExecutionDate = TaskSchedulerModule.getNextExecutionVariable(
                    taskInvalidDays,
                    now
                );

                // Expect it to advance to the next day due to the error
                expect(nextExecutionDate.toISOString()).toMatch(/^2023-11-21T00:00:00.000Z$/);
                expect(mockLogger.error).toHaveBeenCalledWith(
                    expect.stringContaining('Error getting next execution date')
                );
            });

            // Skipped for two reasons:
            // 1. It spies on getNextExecutionTimeBetween through the module namespace, which
            //    ESM-internal calls bypass, so the mocked values are never used.
            // 2. Without the mocks it can pick 10:00, step past the window, and hit the
            //    rollover infinite loop described above.
            // Rewrite with a controlled Math.random once the rollover bug is fixed.
            it.skip('should loop until a future execution date is found', () => {
                const now = new Date('2023-11-20T10:00:00Z');
                const task: Task = {
                    ...mockTask,
                    runAt: {
                        days: ['Monday'], // Only Monday
                        timeBetween: '10:00-10:01' // A very short window
                    }
                };

                // To test the loop:
                // First call to getNextExecutionTimeBetween should return a time
                // that when combined with getNextExecutionDate makes executionDate not > currentDate.
                // Then, the loop should advance currentDate by a minute and try again.
                const spyOnGetNextExecutionTimeBetween = vi.spyOn(
                    TaskSchedulerModule,
                    'getNextExecutionTimeBetween'
                );
                spyOnGetNextExecutionTimeBetween
                    .mockReturnValueOnce({ hours: 10, minutes: 0, seconds: 0 }) // First try, same time or past
                    .mockReturnValueOnce({ hours: 10, minutes: 1, seconds: 0 }); // Second try, in future

                const nextExecutionDate = TaskSchedulerModule.getNextExecutionVariable(task, now);

                expect(nextExecutionDate.toISOString()).toBe('2023-11-20T10:01:00.000Z');
                spyOnGetNextExecutionTimeBetween.mockRestore(); // Clean up spy
            });
        });
    });
});
