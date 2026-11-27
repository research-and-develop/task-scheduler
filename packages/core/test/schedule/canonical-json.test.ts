import { describe, expect, it } from 'vitest';
import { parseSchedule } from '../../src/schedule/parse.ts';
import type { ScheduleInput } from '../../src/schedule/types.ts';

const list = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i).join(',');
const EVERY_DAY = `"daysOfMonth":[${list(1, 31)}],"months":[${list(1, 12)}]`;
const EVERY_HOUR = `[${list(0, 23)}]`;

/**
 * The canonical JSON of every schedule form that existed before the core API upgrade, captured from
 * that version. New optional fields must be left out when unset, so stored schedules keep loading
 * and hashing the same.
 */
describe('canonical JSON is unchanged for the schedule forms that existed before', () => {
    it.each<[ScheduleInput, string]>([
        [{ at: '2026-01-05T09:30:00Z' }, '{"kind":"once","at":1767605400000}'],
        [{ every: '5m' }, '{"kind":"interval","everyMs":300000}'],
        [
            { hours: 9 },
            `{"kind":"cron","seconds":[0],"minutes":[0],"hours":[9],${EVERY_DAY},"daysOfWeek":[0,1,2,3,4,5,6]}`
        ],
        [
            { hours: '9,17', days: 'weekdays' },
            `{"kind":"cron","seconds":[0],"minutes":[0],"hours":[9,17],${EVERY_DAY},"daysOfWeek":[1,2,3,4,5]}`
        ],
        [
            { daysOfMonth: '1-7', days: 'Mon', hours: 9 },
            `{"kind":"cron","seconds":[0],"minutes":[0],"hours":[9],"daysOfMonth":[1,2,3,4,5,6,7],"months":[${list(1, 12)}],"daysOfWeek":[1]}`
        ],
        [
            { months: 'Jan,Jul', daysOfMonth: 15, minutes: 30 },
            `{"kind":"cron","seconds":[0],"minutes":[30],"hours":${EVERY_HOUR},"daysOfMonth":[15],"months":[1,7],"daysOfWeek":[0,1,2,3,4,5,6]}`
        ],
        [
            { cron: '0 9 * * Mon-Fri' },
            `{"kind":"cron","seconds":[0],"minutes":[0],"hours":[9],${EVERY_DAY},"daysOfWeek":[1,2,3,4,5]}`
        ],
        [{ between: '09:00-11:30', days: 'Mon,Wed' }, '{"kind":"window","startSec":32400,"endSec":41400,"daysOfWeek":[1,3]}']
    ])('%j', (input, json) => {
        expect(JSON.stringify(parseSchedule(input))).toBe(json);
    });
});
