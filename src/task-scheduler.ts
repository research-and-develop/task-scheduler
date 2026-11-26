import logger from './logger';
import { randomUUID } from 'crypto';
import { TaskSchedulerError } from './error';

// Types Section (These remain the same)
export type DayOfWeek =
    | 'Sunday'
    | 'Monday'
    | 'Tuesday'
    | 'Wednesday'
    | 'Thursday'
    | 'Friday'
    | 'Saturday';

export interface RunAt {
    immediate?: boolean;
    timeBetween?: string;
    time?: string;
    days?: DayOfWeek[] | string;
    hours?: string;
    minutes?: string;
    seconds?: string;
    interval?: number;
}

export type TaskStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface Task {
    id: string;
    group?: string;
    name: string;
    runCount: number;
    status: TaskStatus;
    actionArgs?: object;
    dependsOn?: string;
    timeout?: number;
    immediate?: boolean;
    interval?: number;
    repetition?: boolean;
    repetitionAttempts?: number;
    repetitionAttemptsMax?: number;
    runAt: RunAt;
    runTimeout: NodeJS.Timeout | null;
    startAt?: Date;
    endAt: Date | null;
    duration?: number;
    result?: any;
    exitCode: number | null;
    action: (
        actionArgs: any,
        dependArgs: any,
        schedulerArgs: SchedulerArgs | null
    ) => Promise<any> | any;
}

export type TaskExecutionChain = Pick<
    Task,
    'id' | 'name' | 'runCount' | 'status' | 'startAt' | 'endAt' | 'duration' | 'result' | 'exitCode'
>;

export type AddTaskInput = Omit<
    Task,
    | 'id'
    | 'runCount'
    | 'runTimeout'
    | 'status'
    | 'repetitionAttempts'
    | 'startAt'
    | 'endAt'
    | 'duration'
    | 'result'
    | 'exitCode'
>;

export type LogLevel = 'log' | 'crit' | 'error' | 'warn' | 'notice' | 'info' | 'debug';

export interface SchedulerArgs {
    task: { id: string; name: string };
    executionChain: TaskExecutionChain[];
    log: (message: string | { level: LogLevel; text: string; type?: string }) => Promise<void>;
}

// --- Utility Functions (mostly unchanged, some type adjustments) ---

export function noop(): void {}

export function isDate(val: any): val is Date {
    return val instanceof Date && !isNaN(val.getTime());
}

export function getDay(date: Date | null | undefined): number {
    if (date && isDate(date)) {
        const day = date.getDay();
        return day === 0 ? 7 : day;
    }
    return -1;
}

export function getRandomInt(min: number, max: number): number {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function getDaysDiff(next: number, current: number): number {
    if (next > current) {
        return next - current;
    }
    let diff = 0;
    while (current !== next) {
        diff++;
        current = current === 7 ? 1 : ++current;
    }
    return diff;
}

export function getNextDay(current: number, days: number[]): number {
    return days.find(day => day > current) ?? days[0];
}

export function getNextExecution(
    runAt: RunAt,
    currentDate: Date = new Date()
): { nextDateTimeout: number; nextDate: Date } {
    const parseValues = (str: string) => str.split(',').map(Number);
    const getValues = (str: string, max: number) =>
        str === '*' ? Array.from({ length: max }, (_, i) => i) : parseValues(str);

    const daysOfWeek = [
        'Sunday',
        'Monday',
        'Tuesday',
        'Wednesday',
        'Thursday',
        'Friday',
        'Saturday'
    ];

    // Ensure runAt.days is treated as string for splitting
    const days: string[] =
        typeof runAt.days === 'string'
            ? runAt.days === '*'
                ? daysOfWeek
                : runAt.days.split(',').map(d => d.trim())
            : daysOfWeek; // Default if days is not a string

    const hours = getValues(runAt.hours || '*', 24);
    const minutes = getValues(runAt.minutes || '*', 60);
    const seconds = getValues(runAt.seconds || '*', 60);

    if (
        runAt.days === '*' &&
        runAt.hours === '*' &&
        runAt.minutes === '*' &&
        runAt.seconds === '*'
    ) {
        const nextExecDate = new Date(currentDate);
        nextExecDate.setMilliseconds(0);
        nextExecDate.setSeconds(nextExecDate.getSeconds() + 1);
        const diff = nextExecDate.getTime() - currentDate.getTime();
        return { nextDateTimeout: diff, nextDate: nextExecDate };
    }

    const nextExecDate = new Date(currentDate);
    nextExecDate.setMilliseconds(0);

    const findNext = (current: number, values: number[]) => {
        const sorted = [...values].sort((a, b) => a - b);
        return sorted.find(v => v > current) ?? sorted[0];
    };

    let needsIncrement = false;

    const currentSeconds = currentDate.getSeconds();
    const nextSeconds = findNext(currentSeconds, seconds);
    nextExecDate.setSeconds(nextSeconds);
    needsIncrement = nextSeconds <= currentSeconds;

    const currentMinutes = currentDate.getMinutes();
    let nextMinutes;
    if (needsIncrement) {
        nextMinutes = findNext(currentMinutes, minutes);
        nextExecDate.setMinutes(nextMinutes);
        nextExecDate.setSeconds(seconds[0]);
        needsIncrement = nextMinutes <= currentMinutes;
    } else {
        nextMinutes = minutes.includes(currentMinutes)
            ? currentMinutes
            : findNext(currentMinutes, minutes);
        if (nextMinutes > currentMinutes) {
            nextExecDate.setSeconds(seconds[0]);
        }
        nextExecDate.setMinutes(nextMinutes);
        needsIncrement =
            nextMinutes < currentMinutes ||
            (nextMinutes === currentMinutes && nextSeconds <= currentSeconds);
    }

    const currentHours = currentDate.getHours();
    let nextHours;
    if (needsIncrement) {
        nextHours = findNext(currentHours, hours);
        nextExecDate.setHours(nextHours);
        nextExecDate.setMinutes(minutes[0]);
        nextExecDate.setSeconds(seconds[0]);
        needsIncrement = nextHours <= currentHours;
    } else {
        nextHours = hours.includes(currentHours) ? currentHours : findNext(currentHours, hours);
        if (nextHours > currentHours) {
            nextExecDate.setMinutes(minutes[0]);
            nextExecDate.setSeconds(seconds[0]);
        }
        nextExecDate.setHours(nextHours);
        needsIncrement =
            nextHours < currentHours ||
            (nextHours === currentHours &&
                nextMinutes <= currentMinutes &&
                nextSeconds <= currentSeconds);
    }

    if (needsIncrement || !days.includes(daysOfWeek[nextExecDate.getDay()])) {
        do {
            nextExecDate.setDate(nextExecDate.getDate() + 1);
            if (days.includes(daysOfWeek[nextExecDate.getDay()])) {
                nextExecDate.setHours(hours[0]);
                nextExecDate.setMinutes(minutes[0]);
                nextExecDate.setSeconds(seconds[0]);
                break;
            }
        } while (true);
    }

    let diff = nextExecDate.getTime() - currentDate.getTime();
    if (diff <= 0) {
        do {
            nextExecDate.setDate(nextExecDate.getDate() + 1);
            if (days.includes(daysOfWeek[nextExecDate.getDay()])) {
                nextExecDate.setHours(hours[0]);
                nextExecDate.setMinutes(minutes[0]);
                nextExecDate.setSeconds(seconds[0]);
                break;
            }
        } while (true);
        diff = nextExecDate.getTime() - currentDate.getTime();
    }

    return { nextDateTimeout: diff, nextDate: nextExecDate };
}

export function getNextExecutionDate(task: Task, currentDate: Date = new Date()): number | Error {
    const runAt = task.runAt;
    const daysMapping: Record<string, number> = {
        Monday: 1,
        Tuesday: 2,
        Wednesday: 3,
        Thursday: 4,
        Friday: 5,
        Saturday: 6,
        Sunday: 7,
        Mon: 1,
        Tue: 2,
        Wed: 3,
        Thu: 4,
        Fri: 5,
        Sat: 6,
        Sun: 7,
        Mo: 1,
        Tu: 2,
        We: 3,
        Th: 4,
        Fr: 5,
        Sa: 6,
        Su: 7,
        M: 1,
        T: 2,
        W: 3,
        R: 4,
        F: 5,
        S: 6,
        U: 7
    };

    if (runAt.days !== 'everyday' && runAt.days !== '*' && typeof runAt.days === 'string') {
        const days: number[] = runAt.days
            .split(',')
            .map((x: string) => daysMapping[x.trim()])
            .filter((x): x is number => typeof x === 'number') // Filter out undefined if any invalid day names
            .sort((a, b) => a - b);

        if (days.length === 0 || days.some(x => typeof x === 'undefined')) {
            // Check for invalid mapping results
            return new TaskSchedulerError('Invalid days configuration', 'INVALID_DAYS');
        }

        const currentDay = getDay(currentDate);
        const lastExecutionDay = getDay(task.endAt);
        const executionPassed = lastExecutionDay !== -1 && currentDay === lastExecutionDay;

        if (!days.includes(currentDay) || executionPassed) {
            const nextExecutionDay = getNextDay(currentDay, days);
            const daysDiff = getDaysDiff(nextExecutionDay, currentDay);
            return currentDate.getDate() + daysDiff;
        } else {
            return currentDate.getDate();
        }
    } else if (runAt.days === 'everyday' || runAt.days === '*') {
        return currentDate.getDate();
    }
    return currentDate.getDate(); // Default case
}

export function getNextExecutionTimeBetween(
    task: Task,
    currentDate: Date = new Date()
): 'next' | { hours: number; minutes: number; seconds: number } {
    const runAt = task.runAt;
    if (!runAt.timeBetween) {
        // This case should ideally be caught upstream by validation or lead to a clear error/default
        logger.error(
            `[TaskScheduler.getNextExecutionTimeBetween] runAt.timeBetween is undefined for task: ${task.name}`
        );
        return { hours: 0, minutes: 0, seconds: 0 }; // Fallback to a default time
    }

    const [minStr, maxStr] = runAt.timeBetween.split('-').map(x => x.trim());
    const [minHour, minMin] = minStr.split(':').map(Number);
    const [maxHour, maxMin] = maxStr.split(':').map(Number);

    // Basic validation for parsed times
    if (isNaN(minHour) || isNaN(minMin) || isNaN(maxHour) || isNaN(maxMin)) {
        logger.error(
            `[TaskScheduler.getNextExecutionTimeBetween] Invalid time format in timeBetween for task: ${task.name}, value: ${runAt.timeBetween}`
        );
        return { hours: 0, minutes: 0, seconds: 0 }; // Fallback
    }

    const currentHour = currentDate.getHours();
    const currentMin = currentDate.getMinutes();

    if (currentHour > maxHour || (currentHour === maxHour && currentMin >= maxMin)) {
        return 'next';
    }

    let execHour: number;
    let execMin: number;

    if (currentHour < minHour || (currentHour === minHour && currentMin < minMin)) {
        // Current time is before the timeBetween window starts today
        execHour = getRandomInt(minHour, maxHour);
        if (execHour === minHour) {
            execMin = getRandomInt(minMin, 59);
        } else if (execHour === maxHour) {
            execMin = getRandomInt(0, maxMin);
        } else {
            execMin = getRandomInt(0, 59);
        }
    } else {
        // Current time is within the timeBetween window
        execHour = getRandomInt(currentHour, maxHour);
        if (execHour === currentHour && execHour === maxHour) {
            execMin = getRandomInt(Math.max(currentMin, minMin), maxMin);
        } else if (execHour === currentHour) {
            execMin = getRandomInt(Math.max(currentMin, minMin), 59);
        } else if (execHour === maxHour) {
            execMin = getRandomInt(0, maxMin);
        } else {
            execMin = getRandomInt(0, 59);
        }
    }

    // Double check if generated time is within the window if currentHour was already past minHour
    if (execHour === minHour && execMin < minMin) execMin = minMin;
    if (execHour === maxHour && execMin > maxMin) execMin = maxMin;

    return { hours: execHour, minutes: execMin, seconds: 0 };
}

export function getNextExecutionTimeout(
    task: Task,
    currentDate: Date = new Date()
): number | Error {
    if (task.runAt.interval && task.runAt.interval > 0) {
        return Number(task.runAt.interval);
    }

    let executionDate: Date | null = null;
    if (task.runAt.timeBetween) {
        executionDate = getNextExecutionVariable(task, currentDate);
    } else if (task.runAt.time) {
        // TODO: time-based single trigger logic (implementation-dependent)
        logger.warn(
            `[TaskScheduler.getNextExecutionTimeout] Single-point time execution is not implemented for task: ${task.name}`
        );
        return new Error('Single-point time execution is not implemented');
    } else {
        const execution = getNextExecution(task.runAt, currentDate);
        executionDate = execution.nextDate;
    }
    if (!executionDate) return new Error('Failed to get execution date');
    return executionDate.getTime() - currentDate.getTime();
}

export function getNextExecutionVariable(task: Task, currentDate: Date = new Date()): Date {
    const executionDate = new Date(currentDate);

    while (true) {
        const execDateResult = getNextExecutionDate(task, currentDate);
        const execTimeResult = getNextExecutionTimeBetween(task, currentDate);

        if (execDateResult instanceof Error) {
            logger.error(
                `[TaskScheduler.getNextExecutionVariable] Error getting next execution date for task ${task.name}: ${execDateResult.message}`
            );
            // Fallback to next day if date calculation fails
            executionDate.setDate(currentDate.getDate() + 1);
            executionDate.setHours(0, 0, 0, 0);
            break;
        }

        if (execTimeResult === 'next') {
            currentDate.setDate(currentDate.getDate() + 1); // Advance day to find next window
            // Recalculate execDate with the advanced date
            const nextDayExecDateResult = getNextExecutionDate(task, currentDate);
            if (nextDayExecDateResult instanceof Error) {
                logger.error(
                    `[TaskScheduler.getNextExecutionVariable] Error getting next day execution date for task ${task.name}: ${nextDayExecDateResult.message}`
                );
                executionDate.setDate(currentDate.getDate() + 1);
                executionDate.setHours(0, 0, 0, 0);
                break;
            }
            // For time, restart from beginning of day if date was advanced
            const zeroTime = new Date(2000, 0, 1, 0, 0, 0, 0); // Represents start of a day
            const nextDayExecTimeResult = getNextExecutionTimeBetween(task, zeroTime);

            executionDate.setDate(nextDayExecDateResult);
            if (nextDayExecTimeResult !== 'next') {
                executionDate.setHours(
                    nextDayExecTimeResult.hours,
                    nextDayExecTimeResult.minutes,
                    nextDayExecTimeResult.seconds,
                    0
                );
            } else {
                // Should not happen if timeBetween logic is sound for zeroTime, but as a safeguard
                executionDate.setHours(0, 0, 0, 0);
            }
        } else {
            executionDate.setDate(execDateResult);
            executionDate.setHours(
                execTimeResult.hours,
                execTimeResult.minutes,
                execTimeResult.seconds,
                0
            );
        }

        if (executionDate.getTime() > currentDate.getTime()) {
            break;
        } else {
            // If the calculated executionDate is not in the future, advance by a minute and retry or advance a day
            currentDate.setMinutes(currentDate.getMinutes() + 1);
        }
    }
    return executionDate;
}

// --- Functional Scheduler Implementation ---

export interface TaskScheduler {
    add(taskInput: AddTaskInput): void;
    get(params: { id?: string; name?: string }): Task | null;
    destroy(): void;
}

export interface TaskSchedulerOptions {
    onError?: (task: Task | Error) => void;
    onLog?: (
        msg: string | { level: LogLevel; text: string; type?: string }
    ) => Promise<void | boolean> | void | boolean;
}

export function createTaskScheduler(options: TaskSchedulerOptions = {}): TaskScheduler {
    const tasks: Task[] = [];
    const onError = options.onError || noop;
    const onLog = options.onLog || noop;

    const _getExecutionChain = (task: Task): TaskExecutionChain[] => {
        if (!task.dependsOn) return [];
        const chain: TaskExecutionChain[] = [];
        let parentTaskName: string | undefined = task.dependsOn;

        while (parentTaskName) {
            const parentTask = tasks.find(x => x.name === parentTaskName);
            if (!parentTask) break;

            chain.push({
                id: parentTask.id,
                name: parentTask.name,
                result: parentTask.result,
                exitCode: parentTask.exitCode,
                duration: parentTask.duration,
                startAt: parentTask.startAt,
                endAt: parentTask.endAt,
                status: parentTask.status,
                runCount: parentTask.runCount
            });
            parentTaskName = parentTask.dependsOn;
        }
        return chain;
    };

    const log = async (
        message: string | { level: LogLevel; text: string; type?: string }
    ): Promise<void> => {
        const preventDefault = await onLog(message);
        if (preventDefault) return;

        if (typeof message === 'string') {
            logger.info(message);
        } else if (typeof message === 'object' && message.level && message.text) {
            logger[message.level](message.text);
        }
    };

    const _executeTask = async (task: Task): Promise<void> => {
        logger.info(`[TaskScheduler.executeTask] ${task.name}`);
        try {
            const dependArgs = tasks.find(x => x.name === task.dependsOn)?.result;
            const schedulerArgs: SchedulerArgs = {
                task: { id: task.id, name: task.name },
                executionChain: _getExecutionChain(task),
                log
            };

            task.status = 'running';
            task.startAt = new Date();
            task.result = await task.action(task.actionArgs, dependArgs, schedulerArgs); // Direct call, no .call(null)
            task.status = 'completed';
            task.runCount++;

            if (task.runTimeout) clearTimeout(task.runTimeout);

            if (task.result instanceof Error) {
                task.exitCode =
                    typeof (task.result as any).exitCode !== 'undefined'
                        ? (task.result as any).exitCode
                        : 1;
                logger.error(`[TaskScheduler.executeTask] ${task.name} error`);
                logger.error(task.result);
                onError(task);
            } else {
                task.exitCode = 0;
            }
            task.endAt = new Date();
            task.duration = task.endAt.getTime() - (task.startAt ? task.startAt.getTime() : 0);
            logger.info(
                `[TaskScheduler.executeTask] ${task.name} completed, exitCode=${task.exitCode}`
            );
        } catch (error) {
            logger.error(`[TaskScheduler.executeTask] ${task.name} caught error`);
            logger.error(error);
            task.status = 'failed';
            task.exitCode = 1; // Indicate a failure
            task.endAt = new Date();
            task.duration = task.endAt.getTime() - (task.startAt ? task.startAt.getTime() : 0) || 0;
            onError(error as Error);
        }

        _scheduleTask(task);

        if (task.exitCode && task.exitCode > 0) return;

        const dependents = tasks.filter(x => x.dependsOn === task.name);
        for (const childTask of dependents) {
            await _executeTask(childTask);
        }
    };

    const _scheduleTask = (task: Task): void => {
        if (task.immediate && task.runCount === 0) {
            process.nextTick(() => {
                _executeTask(task);
            });
        } else {
            if (task.dependsOn) {
                logger.info(
                    `[TaskScheduler.scheduleTask] ${task.name} waiting for ${task.dependsOn}`
                );
                return;
            }
            const timeout = getNextExecutionTimeout(task);
            if (timeout instanceof Error) {
                logger.error(
                    `Failed to calculate next execution timeout for ${task.name}: ${timeout.message}`
                );
                onError(timeout);
                return;
            }
            const scheduleDate = new Date();
            scheduleDate.setTime(scheduleDate.getTime() + timeout);
            logger.info(
                `[TaskScheduler.scheduleTask] ${
                    task.name
                } scheduled for ${scheduleDate.toLocaleString()}`
            );
            task.runTimeout = setTimeout(() => {
                _executeTask(task);
            }, timeout);
        }
    };

    const add = (taskInput: AddTaskInput): void => {
        if (typeof taskInput !== 'object' || taskInput === null) {
            logger.warn(`[TaskScheduler.add] Invalid task input: ${taskInput}`);
            return;
        }

        if (typeof taskInput.action !== 'function') {
            logger.warn(
                `[TaskScheduler.add] Task action is not a function for task: ${taskInput.name}`
            );
            return;
        }
        
        if (typeof taskInput.name !== 'string' || taskInput.name.length >= 80) {
            logger.warn(`[TaskScheduler.add] Invalid task name for task: ${taskInput.name}`);
            return;
        }

        const task: Task = {
            ...taskInput,
            id: randomUUID(),
            status: 'pending',
            runCount: 0,
            endAt: null,
            runTimeout: null,
            repetitionAttempts: 0,
            duration: 0,
            result: null,
            exitCode: null,
            runAt: taskInput.runAt ?? {}
        };

        if (!task.runAt.timeBetween && !task.runAt.time) {
            if (!task.runAt.hours) task.runAt.hours = '*';
            if (!task.runAt.minutes) task.runAt.minutes = '*';
            if (!task.runAt.seconds) task.runAt.seconds = '*';
        }

        tasks.push(task);
        _scheduleTask(task);
        logger.info(`[TaskScheduler.add] Task ${task.name} added and scheduled.`);
    };

    const get = (params: { id?: string; name?: string }): Task | null => {
        if (params.id) {
            return tasks.find(task => task.id === params.id) ?? null;
        }
        if (params.name) {
            return tasks.find(task => task.name === params.name) ?? null;
        }
        return null;
    };

    const destroy = (): void => {
        tasks.forEach(task => {
            if (task.runTimeout) clearTimeout(task.runTimeout);
        });
        tasks.length = 0;
        logger.info('[TaskScheduler.destroy] All tasks cleared and timeouts cancelled.');
    };

    return {
        add,
        get,
        destroy
    };
}
