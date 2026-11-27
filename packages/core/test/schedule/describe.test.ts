import { describe, expect, it } from 'vitest';
import { describeSchedule } from '../../src/schedule/describe.ts';
import type { ScheduleInput } from '../../src/schedule/types.ts';
import { local } from '../helpers/local.ts';

describe('describeSchedule', () => {
    it.each<[ScheduleInput, string]>([
        [{ every: '5m' }, 'every 5 minutes'],
        [{ every: '1h' }, 'every hour'],
        [{ every: '90m' }, 'every 90 minutes'],
        [{ every: '2w' }, 'every 2 weeks'],
        [{ every: 1500 }, 'every 1500 milliseconds'],
        [{ at: local(2026, 1, 5, 9, 30) }, 'once at 2026-01-05 09:30:00'],
        [{ between: '09:00-11:30' }, 'once a day between 09:00 and 11:30'],
        [{ between: '09:00-11:30:30', days: 'weekdays' }, 'once between 09:00:00 and 11:30:30 on weekdays'],
        [{ between: '22:00-02:00' }, 'once a day between 22:00 and 02:00 the next day'],
        [{ between: '22:00-02:00', days: 'Fri' }, 'once between 22:00 and 02:00 the next day, starting on Friday'],
        [{ between: '23:30-00:00', days: 'weekdays' }, 'once between 23:30 and 00:00 the next day, starting on weekdays'],
        [{ hours: 9 }, 'at 09:00 every day'],
        [{ hours: '9,17', days: 'weekdays' }, 'at 09:00 and 17:00 on weekdays'],
        [{ hours: 9, minutes: 30, seconds: 15, days: 'Sat,Sun' }, 'at 09:30:15 on weekends'],
        [{ hours: 8, days: 'Mon,Wed,Fri' }, 'at 08:00 on Monday, Wednesday and Friday'],
        [{ hours: 8, days: 'Tue-Thu' }, 'at 08:00 on Tuesday to Thursday'],
        [{ seconds: '*' }, 'every second'],
        [{ seconds: '*/10' }, 'every 10 seconds'],
        [{ minutes: '*' }, 'every minute'],
        [{ minutes: '*/15' }, 'every 15 minutes'],
        [{ minutes: '*/15', hours: '9-17', days: 'weekdays' }, 'every 15 minutes, between 09:00 and 17:59 on weekdays'],
        [{ minutes: 5 }, 'at minute 5 of every hour'],
        [{ minutes: '5,10', seconds: 30 }, 'at second 30, at minute 5 and 10 of every hour'],
        [{ cron: '@hourly' }, 'every hour'],
        [{ minutes: 0, hours: '*/6' }, 'at 00:00, 06:00, 12:00 and 18:00 every day'],
        [{ minutes: 0, hours: '*/2' }, 'every 2 hours'],
        [{ minutes: '0,30', hours: '1,5,9,13' }, 'every 30 minutes, during hour 1, 5, 9 and 13'],
        // Regression: once an hour over a range of hours used to read as "between 09:00 and 17:59".
        [{ cron: '0 9-17 * * *' }, 'every hour from 09:00 to 17:00'],
        [{ cron: '0 8-17 * * Mon-Fri' }, 'every hour from 08:00 to 17:00 on weekdays'],
        [{ minutes: 0, hours: '1,3,4,8,10,12,14' }, 'at minute 0 during hour 1, 3, 4, 8, 10, 12 and 14'],
        [{ minutes: 30, hours: '9-17' }, 'at minute 30, between 09:00 and 17:59'],
        [{ daysOfMonth: 1 }, 'at 00:00 on day 1 of the month'],
        [{ daysOfMonth: '1,15', hours: 6 }, 'at 06:00 on day 1 and 15 of the month'],
        [{ months: 'Jan' }, 'at 00:00 on day 1 of the month in January'],
        [{ months: 'Jan-Mar', days: 'Mon', hours: 9 }, 'at 09:00 on Monday in January to March'],
        [{ daysOfMonth: '1-7', days: 'Mon', hours: 9 }, 'at 09:00 on the first Monday of the month'],
        [{ daysOfMonth: '1-7', days: 'Mon,Fri', hours: 9 }, 'at 09:00 on day 1 to 7 of the month, if it is a Monday or Friday'],
        [{ cron: '0 18 * * 1-5' }, 'at 18:00 on weekdays'],
        // Days counted from the end of the month, and the nth weekday.
        [{ daysOfMonth: 'L' }, 'at 00:00 on the last day of the month'],
        [{ cron: '0 18 L * *' }, 'at 18:00 on the last day of the month'],
        [{ daysOfMonth: 'L-1' }, 'at 00:00 on the 2nd-to-last day of the month'],
        [{ daysOfMonth: 'L-2,L' }, 'at 00:00 on the 3rd-to-last day and the last day of the month'],
        [{ daysOfMonth: 'L-2,L-1,L' }, 'at 00:00 on the last 3 days of the month'],
        [{ daysOfMonth: [1, -1] }, 'at 00:00 on day 1 and the last day of the month'],
        [{ daysOfMonth: '1,15,L' }, 'at 00:00 on day 1 and 15, and the last day of the month'],
        [{ daysOfMonth: 'L', days: 'Fri' }, 'at 00:00 on the last day of the month, if it is a Friday'],
        [{ days: 'Fri', nth: 'last', hours: 17 }, 'at 17:00 on the last Friday of the month'],
        [{ cron: '0 17 * * FRI#L' }, 'at 17:00 on the last Friday of the month'],
        [{ days: 'Tue', nth: [2, 4], hours: 9 }, 'at 09:00 on the second and fourth Tuesday of the month'],
        [{ days: 'Mon', nth: [1, 'last'] }, 'at 00:00 on the first and last Monday of the month'],
        [{ days: 'Sun', nth: 5, hours: 8 }, 'at 08:00 on the fifth Sunday of the month'],
        [{ days: 'Sun', nth: 2, months: 'Mar', hours: 2 }, 'at 02:00 on the second Sunday of the month in March'],
        [{ days: 'Mon', daysOfMonth: '1-14', hours: 9 }, 'at 09:00 on the first and second Monday of the month'],
        [{ days: 'Mon', daysOfMonth: '1-6', hours: 9 }, 'at 09:00 on day 1 to 6 of the month, if it is a Monday'],
        // Bounds come last.
        [{ every: '1h', from: '2026-12-01T09:00', until: '2026-12-24' }, 'every hour, from 1 Dec 2026 09:00, until the end of 24 Dec 2026'],
        [{ cron: '0 9 * * Mon', times: 4 }, 'at 09:00 on Monday, 4 times'],
        [{ hours: 9, times: 1 }, 'at 09:00 every day, once'],
        [{ hours: 9, from: '2026-12-01' }, 'at 09:00 every day, from 1 Dec 2026'],
        [{ minutes: '*/15', until: '2026-12-01T17:30:15' }, 'every 15 minutes, until 1 Dec 2026 17:30:15'],
        [{ between: '22:00-02:00', days: 'Fri', from: '2026-01-02', times: 3 }, 'once between 22:00 and 02:00 the next day, starting on Friday, from 2 Jan 2026, 3 times']
    ])('%j → %s', (input, expected) => {
        expect(describeSchedule(input)).toBe(expected);
    });

    it('throws for invalid schedules', () => {
        expect(() => describeSchedule({ hours: 25 })).toThrow(/schedule\.hours/);
    });
});
