/**
 * Every way to write a schedule, previewed without running anything.
 *
 * `nextRuns`, `nextRun` and `describeSchedule` use the same pure functions as the scheduler. They are
 * handy in a CLI, a dashboard or a test. Dates are local wall-clock time.
 *
 *   npm run build && node examples/core-schedules/main.ts
 */
import assert from 'node:assert/strict';
import {
    describeSchedule,
    ErrorCode,
    nextRun,
    nextRuns,
    parseDuration,
    parseSchedule,
    ScheduleError,
    type ScheduleInput
} from '@research-and-develop/task-scheduler';
import { seededRandom } from '@research-and-develop/task-scheduler/testing';

/** Previews start from Monday 5 January 2026, 08:00 local time, so the output is the same every day. */
const FROM = new Date(2026, 0, 5, 8, 0, 0);
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const show = (date: Date) =>
    `${DAY[date.getDay()]} ${date.toLocaleDateString('en-CA')} ${date.toTimeString().slice(0, 8)}`;

function preview(label: string, schedule: ScheduleInput, count = 3): Date[] {
    const runs = nextRuns(schedule, count, { after: FROM, random: seededRandom(7) });
    console.log(`${label}\n  "${describeSchedule(schedule)}"\n  ${runs.map(show).join('\n  ')}`);
    return runs;
}

// One-off: a Date, an ISO string or epoch ms. It runs once, then the schedule is over.
const once = preview('One-off', { at: new Date(2026, 0, 5, 12, 30) });
assert.equal(once.length, 1);
assert.equal(nextRun({ at: new Date(2020, 0, 1) }, { after: FROM }), null, 'a one-off in the past never runs');

// Fixed delay. In a scheduler it counts from when the previous run finished; previews assume runs take no time.
const every = preview('Every 90 minutes', { every: '1h30m' });
assert.equal(every[1]!.getTime() - every[0]!.getTime(), parseDuration('90m'));

// Cron-like fields. Fields finer than the finest one given default to their minimum: { hours: 9 } is 09:00:00.
const weekdays = preview('Weekdays at 09:00', { days: 'Mon-Fri', hours: 9 }, 5);
assert.deepEqual(weekdays.map(d => d.getDay()), [1, 2, 3, 4, 5]);

preview('Every 15 minutes during office hours', { days: 'weekdays', hours: '9-17', minutes: '*/15' });
preview('On the hour during office hours', { cron: '0 9-17 * * Mon-Fri' });

// All given fields must match (AND, unlike classic cron): the first Monday of every month.
const firstMonday = preview('First Monday of the month at 07:30', {
    days: 'Mon',
    daysOfMonth: '1-7',
    hours: 7,
    minutes: 30
});
assert.ok(firstMonday.every(d => d.getDay() === 1 && d.getDate() <= 7));

// Counting from the end of the month: 'L' is the last day, 'L-1' the day before. Negative numbers work too (-1).
const monthEnd = preview('Last day of the month at 18:00', { daysOfMonth: 'L', hours: 18 });
assert.deepEqual(monthEnd.map(d => d.getDate()), [31, 28, 31]);

// The nth weekday: `days` names one weekday, `nth` takes 1-5, 'last' or a list.
const lastFriday = preview('Last Friday of the month at 17:00', { days: 'Fri', nth: 'last', hours: 17 });
assert.ok(lastFriday.every(d => d.getDay() === 5 && d.getDate() + 7 > new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
assert.deepEqual(nextRuns({ cron: '0 17 * * FRI#L' }, 3, { after: FROM }), lastFriday, 'the Quartz form is the same');
preview('2nd and 4th Tuesday at 09:00', { days: 'Tue', nth: [2, 4], hours: 9 }, 4);

const quarterly = preview('Quarterly, on the 1st at midnight', { months: 'Jan,Apr,Jul,Oct', daysOfMonth: 1 });
assert.deepEqual(quarterly.map(d => d.getMonth() + 1), [4, 7, 10]);

// Cron strings: 5 fields, or 6 with seconds first. Names work for months and days, 7 is Sunday too.
preview('Cron, 5 fields', { cron: '30 18 * * Fri' });
preview('Cron, 6 fields', { cron: '*/20 * * * * *' });
const yearly = preview('Cron macro', { cron: '@yearly' }, 2);
assert.equal(yearly[0]!.getMonth(), 0);

// A random second inside a daily window, at most once per window. The random source is injectable.
const lunch = preview('Random time in a window', { between: '12:00-13:30', days: 'weekdays' });
assert.ok(lunch.every(d => d.getHours() * 60 + d.getMinutes() >= 12 * 60 && d.getHours() < 14));

// A window may cross midnight. `days` names the day it starts: Friday night into Saturday morning.
const fridayNight = preview('Random time on Friday night', { between: '22:00-02:00', days: 'Fri' });
assert.ok(fridayNight.every(d => (d.getDay() === 5 && d.getHours() >= 22) || (d.getDay() === 6 && d.getHours() <= 2)));

// Limited schedules: from, until and times work on every form except { at }. A date-only `until` is the end of that day.
const advent = preview('Daily at 18:00 in Advent', { hours: 18, from: '2026-12-01', until: '2026-12-24' }, 30);
assert.equal(advent.length, 24);
const fourMondays = preview('The next four Mondays', { cron: '0 9 * * Mon', times: 4 }, 10);
assert.equal(fourMondays.length, 4, 'previews stop after `times` runs');

// parseSchedule turns any input into the canonical, frozen form. The canonical form is accepted as input too.
const canonical = parseSchedule({ cron: '0 9 * * Mon-Fri' });
console.log('Canonical form of "0 9 * * Mon-Fri":', JSON.stringify(canonical));
assert.equal(canonical.kind, 'cron');
assert.deepEqual(nextRuns(canonical, 5, { after: FROM }), weekdays);

// Mistakes fail when the schedule is parsed, with the code and the path of the bad field.
const mistakes: ScheduleInput[] = [
    { days: 'Funday', hours: 9 },
    { daysOfMonth: 31, months: 'Feb' },
    { cron: '0 9 1 * Mon' },
    { hours: 25 },
    { days: 'Mon-Fri', nth: 1 }, // nth needs exactly one weekday
    { daysOfMonth: 29, months: 'Feb', days: 'Mon' } // once in 28 years: too rare to plan
];
for (const bad of mistakes) {
    try {
        parseSchedule(bad);
        assert.fail(`expected ${JSON.stringify(bad)} to be rejected`);
    } catch (error) {
        assert.ok(error instanceof ScheduleError);
        assert.equal(error.code, ErrorCode.INVALID_SCHEDULE);
        assert.ok(error.path.startsWith('schedule'));
        console.log(`Rejected ${JSON.stringify(bad)}\n  ${error.message}`);
    }
}
