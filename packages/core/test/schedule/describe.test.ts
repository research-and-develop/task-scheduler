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
        [{ daysOfMonth: 1 }, 'at 00:00 on day 1 of the month'],
        [{ daysOfMonth: '1,15', hours: 6 }, 'at 06:00 on day 1 and 15 of the month'],
        [{ months: 'Jan' }, 'at 00:00 on day 1 of the month in January'],
        [{ months: 'Jan-Mar', days: 'Mon', hours: 9 }, 'at 09:00 on Monday in January to March'],
        [{ daysOfMonth: '1-7', days: 'Mon', hours: 9 }, 'at 09:00 on day 1 to 7 of the month, if it is a Monday'],
        [{ daysOfMonth: '1-7', days: 'Mon,Fri', hours: 9 }, 'at 09:00 on day 1 to 7 of the month, if it is a Monday or Friday'],
        [{ cron: '0 18 * * 1-5' }, 'at 18:00 on weekdays']
    ])('%j → %s', (input, expected) => {
        expect(describeSchedule(input)).toBe(expected);
    });

    it('throws for invalid schedules', () => {
        expect(() => describeSchedule({ hours: 25 })).toThrow(/schedule\.hours/);
    });
});
